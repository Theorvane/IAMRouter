import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Server } from 'node:http';
import { isAbsolute } from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import { managementBrowserResponse } from '../management/builtin-management-browser.ts';
import { createPostgresConnection } from '../storage/postgres-connection.ts';
import { createBuiltinManagementHandler, managementOrigin } from './builtin-management-http.ts';
import { createBuiltinManagementServer } from './builtin-management-server.ts';
import {
  closeCustodiedManagementResources,
  listenCustodiedManagement,
} from './custodied-management-lifetime.ts';
import { preflight } from './management-019-preflight.ts';
import { requirePrivatePath } from './offline-supervision-state.ts';

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,48}$/u);
const credential = z.strictObject({ user: identifier, password: z.string().min(1).max(4096) });
const schema = z
  .strictObject({
    version: z.literal(1),
    origin: z
      .string()
      .max(2048)
      .refine((value) => {
        try {
          return managementOrigin(value) === value;
        } catch {
          return false;
        }
      }),
    port: z.number().int().min(1024).max(65535),
    target: z.strictObject({
      systemIdentifier: z.string().regex(/^[0-9]+$/u),
      databaseOid: z.number().int().positive(),
    }),
    ddlOwner: identifier,
    database: z.strictObject({
      host: z.string().min(1).max(1024),
      port: z.number().int().min(1).max(65535),
      database: identifier,
    }),
    custody: credential,
    reader: credential,
  })
  .refine(
    (value) => value.custody.user !== value.reader.user && value.reader.user !== value.ddlOwner,
  );
const unavailable = () => new Error('Custodied management unavailable');
export function parseCustodiedManagementConfig(value: unknown) {
  try {
    return schema.parse(value);
  } catch {
    throw unavailable();
  }
}

/** The unchanged private-path rule also applies to descriptor-bound intake. */
export async function readCustodiedManagementConfig(path: string) {
  try {
    if (!isAbsolute(path)) throw unavailable();
    await requirePrivatePath(path, false);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o077) !== 0 ||
        stat.size < 1 ||
        stat.size > 65536
      )
        throw unavailable();
      const bytes = Buffer.alloc(65537);
      try {
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        if (bytesRead !== stat.size || bytesRead > 65536) throw unavailable();
        return parseCustodiedManagementConfig(
          JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)),
          ),
        );
      } finally {
        bytes.fill(0);
      }
    } finally {
      await file.close();
    }
  } catch {
    throw unavailable();
  }
}

// Every application relation read by the pinned base profile or canonical preflight.
const custodyTables = [
  'schema_migrations',
  'owned_configuration_revisions',
  'owned_configuration_publication',
  'owned_configuration_audit',
  'reservation_principals',
  'routing_reservations',
  'routing_reservation_attempts',
  'protected_import_namespaces',
  'protected_import_snapshots',
  'protected_import_rows',
  'protected_import_audit',
  'management_credentials',
  'management_auth_audit',
  'iam_principals',
  'iam_roles',
  'iam_policies',
  'iam_principal_policies',
  'iam_principal_roles',
  'iam_role_policies',
  'catalog_models',
  'catalog_routes',
] as const;
const bindingSql = `SELECT system_identifier::text AS system,
 (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid FROM pg_control_system()`;

/** Fixed management-only PostgreSQL factory; no dynamic modules or authority receipts. */
export async function startCustodiedManagement(value: unknown, signal?: AbortSignal) {
  const config = parseCustodiedManagementConfig(value);
  if (signal?.aborted) throw unavailable();
  const database = {
    ...config.database,
    connectionTimeoutMillis: 1500,
    query_timeout: 3000,
    statement_timeout: 3000,
    options: '-c search_path=pg_catalog,public -c synchronous_commit=on',
  };
  const custody = new pg.Client({
    ...database,
    ...config.custody,
    application_name: 'og-custodied-management',
  });
  const reader = createPostgresConnection({
    ...database,
    ...config.reader,
    max: 1,
    application_name: 'og-custodied-reader',
  });
  let server: Server | undefined;
  let listening: Promise<void> | undefined;
  let live = false;
  let timer: NodeJS.Timeout | undefined;
  let closing: Promise<void> | undefined;
  let failed = false;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const withdraw = () => {
    live = false;
    clearTimeout(timer);
    server?.closeAllConnections();
  };
  const close = (): Promise<void> => {
    withdraw();
    closing ??= (async () => {
      try {
        signal?.removeEventListener('abort', abort);
        await closeCustodiedManagementResources({
          server,
          listening,
          closeReader: () => reader.close(),
          closeCustody: () => custody.end(),
        });
      } catch {
        failed = true;
        throw unavailable();
      } finally {
        finish();
      }
    })();
    return closing;
  };
  const abort = () => {
    if (closing) return;
    failed = !signal?.aborted;
    withdraw();
    void close().catch(() => {});
  };
  custody.on('error', abort);
  custody.on('end', abort);
  signal?.addEventListener('abort', abort, { once: true });
  const bind = (row: unknown) => {
    if (
      !row ||
      typeof row !== 'object' ||
      !('system' in row) ||
      row.system !== config.target.systemIdentifier ||
      !('oid' in row) ||
      row.oid !== config.target.databaseOid
    )
      throw unavailable();
  };
  const assertAuthority = async () => {
    if (!live || signal?.aborted) throw unavailable();
    const held = await custody.query(
      "SELECT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND classid=1150 AND objid=1 AND objsubid=2 AND granted) AS held",
    );
    if (held.rows[0]?.held !== true) throw unavailable();
    bind((await custody.query(bindingSql)).rows[0]);
    bind((await reader.query(bindingSql, [])).rows[0]);
    const owner = await custody.query(
      'SELECT rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=$1',
      [config.ddlOwner],
    );
    if (
      owner.rows.length !== 1 ||
      Object.values(owner.rows[0] as object).some((value) => value !== false)
    )
      throw unavailable();
    await preflight(reader, config.ddlOwner);
    if (!live || signal?.aborted) throw unavailable();
  };
  try {
    await custody.connect();
    bind((await custody.query(bindingSql)).rows[0]);
    if ((await custody.query('SELECT pg_try_advisory_lock(1150,1) AS held')).rows[0]?.held !== true)
      throw unavailable();
    await custody.query('BEGIN');
    await custody.query(`SET LOCAL ROLE ${config.ddlOwner}`);
    await custody.query(
      `LOCK TABLE ${custodyTables.map((table) => `public.${table}`).join(',')} IN SHARE UPDATE EXCLUSIVE MODE NOWAIT`,
    );
    const owners = await custody.query(
      `SELECT c.relname, pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[])`,
      [[...custodyTables]],
    );
    if (
      owners.rows.length !== custodyTables.length ||
      owners.rows.some((row) => row.owner !== config.ddlOwner)
    )
      throw unavailable();
    const readerAuthority = await custody.query(
      `WITH RECURSIVE reachable(oid) AS (
      SELECT oid FROM pg_roles WHERE rolname=$1 UNION SELECT roleid FROM pg_auth_members JOIN reachable ON member=reachable.oid
    ) SELECT r.rolname,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolreplication,r.rolbypassrls,has_schema_privilege($1,'public','CREATE') AS creates FROM pg_roles r JOIN reachable ON r.oid=reachable.oid`,
      [config.reader.user],
    );
    if (
      readerAuthority.rows.length === 0 ||
      readerAuthority.rows.some(
        (row) =>
          row.rolname === config.ddlOwner ||
          row.rolsuper ||
          row.rolcreatedb ||
          row.rolcreaterole ||
          row.rolreplication ||
          row.rolbypassrls ||
          row.creates,
      )
    )
      throw unavailable();
    const publicCreate = await custody.query(
      "SELECT EXISTS(SELECT FROM pg_namespace n, aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE n.nspname='public' AND a.grantee=0 AND a.privilege_type='CREATE') AS allowed",
    );
    if (publicCreate.rows[0]?.allowed !== false) throw unavailable();
    live = true;
    await assertAuthority();
    const handle = createBuiltinManagementHandler({
      client: reader,
      connection: reader,
      origin: config.origin,
    });
    server = createBuiltinManagementServer(
      config.origin,
      async (request) => {
        try {
          await assertAuthority();
          const response =
            managementBrowserResponse(request, config.origin) ?? (await handle(request));
          await assertAuthority();
          return response;
        } catch {
          abort();
          return new Response(null, { status: 503 });
        }
      },
      (response) => live && handle.canCommit(response),
    );
    listening = listenCustodiedManagement(
      server,
      config.port,
      () => live && !closing && !signal?.aborted,
    );
    await listening;
    await assertAuthority();
    const heartbeat = async () => {
      try {
        await assertAuthority();
      } catch {
        abort();
        return;
      }
      if (live)
        timer = setTimeout(() => {
          void heartbeat();
        }, 250);
    };
    timer = setTimeout(() => {
      void heartbeat();
    }, 250);
    return {
      close,
      wait: async () => {
        await finished;
        if (failed) throw unavailable();
      },
      get ready() {
        return live;
      },
    };
  } catch {
    await close().catch(() => {});
    throw unavailable();
  }
}
