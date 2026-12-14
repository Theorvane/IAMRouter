import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import type { Socket } from 'node:net';
import pg from 'pg';
import { z } from 'zod';
import { managementOrigin } from './builtin-management-http.ts';
import { offlineDockerControl } from './offline-docker-control.ts';
import { type OfflineOperation, superviseOfflineOperation } from './offline-supervision.ts';
import { claimOfflineTarget } from './offline-supervision-state.ts';

const identifier = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,48}$/u)
  .refine((value) => !value.startsWith('pg_') && value !== 'postgres');
const managementReleaseSchema = z.strictObject({
  kind: z.literal('management').optional(),
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  factoryModule: z.string().startsWith('/'),
});
const ownedReleaseSchema = z.strictObject({
  kind: z.literal('owned-chat'),
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  factoryModule: z
    .string()
    .regex(/^\/app\/[a-zA-Z0-9_/-]+\.ts$/u)
    .refine((p) => !p.includes('..')),
  factorySha256: z.string().regex(/^[a-f0-9]{64}$/u),
  feature: z.enum(['enabled', 'disabled']),
});
const releaseSchema = z.union([managementReleaseSchema, ownedReleaseSchema]);
const configSchema = z
  .strictObject({
    version: z.literal(1),
    managementOrigin: z
      .string()
      .max(2048)
      .refine((value) => {
        try {
          return managementOrigin(value) === value;
        } catch {
          return false;
        }
      }),
    stateDirectory: z.string().startsWith('/'),
    dockerSocketPath: z.string().startsWith('/'),
    database: z.strictObject({
      host: z.string().min(1),
      port: z.number().int().min(1).max(65535),
      workloadHost: z.string().regex(/^[a-zA-Z0-9_.-]+$/u),
      workloadPort: z.number().int().min(1).max(65535),
      database: z.string().min(1),
      user: z.string().min(1),
      password: z.string().min(1),
      systemIdentifier: z.string().regex(/^[0-9]+$/u),
      databaseOid: z.number().int().positive(),
    }),
    network: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u)
      .refine((value) => !['host', 'bridge', 'none'].includes(value)),
    runtimeRole: identifier,
    migrationRole: identifier,
    ingressPort: z.number().int().min(1024).max(65535),
    containerPort: z
      .number()
      .int()
      .min(1024)
      .max(65535)
      .refine((port) => port !== 8082),
    deploy: releaseSchema,
    rollback: releaseSchema,
  })
  .superRefine((config, ctx) => {
    if (config.deploy.kind === 'owned-chat' || config.rollback.kind === 'owned-chat') {
      if (
        config.deploy.kind !== 'owned-chat' ||
        config.rollback.kind !== 'owned-chat' ||
        config.deploy.feature !== 'enabled' ||
        config.rollback.feature !== 'disabled' ||
        config.containerPort === 8081
      )
        ctx.addIssue({ code: 'custom', message: 'Invalid owned workload pair' });
    }
  });

export function parseOfflineSupervisorConfig(value: unknown) {
  return configSchema.parse(value);
}

type Config = ReturnType<typeof parseOfflineSupervisorConfig>;

/** Trusted single-host adapter; never expose config, Docker, or DB authority to requesters. */
export async function runDockerOfflineOperation(
  config: Config,
  operation: OfflineOperation,
): Promise<void> {
  const release = operation === 'rollback' ? config.rollback : config.deploy;
  let identity = '';
  let name = '';
  let role = '';
  let password = '';
  let containerId: string | undefined;
  let ready = false;
  let ownershipLost = false;
  const waitCancellation = new AbortController();
  let upstreamHost = '';
  const sockets = new Set<Socket>();
  const ingress = createServer((incoming, outgoing) => {
    if (!ready) {
      outgoing.writeHead(503).end();
      return;
    }
    if (incoming.url === '/readyz') {
      outgoing.writeHead(200).end('ready');
      return;
    }
    const upstream = request(
      {
        hostname: upstreamHost,
        port: config.containerPort,
        path: incoming.url,
        method: incoming.method,
        headers: incoming.headers,
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on('error', () => outgoing.destroy());
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  });
  ingress.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const docker = offlineDockerControl(config.dockerSocketPath);
  const connect = async () => {
    const client = new pg.Client({
      ...config.database,
      connectionTimeoutMillis: 1500,
      query_timeout: 1500,
      statement_timeout: 1500,
      application_name: 'og-offline-supervisor',
    });
    client.on('error', () => {});
    try {
      await client.connect();
      const result = await client.query(
        'SELECT system_identifier::text AS system, (SELECT oid::int FROM pg_database WHERE datname = current_database()) AS oid FROM pg_control_system()',
      );
      if (
        result.rows[0]?.system !== config.database.systemIdentifier ||
        result.rows[0]?.oid !== config.database.databaseOid
      )
        throw new Error();
      return client;
    } catch {
      await client.end().catch(() => {});
      throw new Error();
    }
  };
  const withAdmin = async <T>(callback: (client: pg.Client) => Promise<T>): Promise<T> => {
    const client = await connect();
    try {
      return await callback(client);
    } finally {
      await client.end();
    }
  };
  const findWorkload = async () => {
    const matches = z
      .array(z.object({ Id: z.string() }))
      .parse(
        await docker(
          'GET',
          `/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify({ name: [`^/${name}$`] }))}`,
        ),
      );
    if (matches.length === 0) return undefined;
    if (matches.length !== 1) throw new Error();
    const ids = matches[0]?.Id ?? '';
    if (!/^[a-f0-9]{64}$/u.test(ids) || (containerId !== undefined && containerId !== ids))
      throw new Error();
    const metadata = await docker('GET', `/containers/${ids}/json`);
    const parsed = z
      .object({
        Image: z.literal(release.imageId),
        Config: z.object({ Labels: z.record(z.string(), z.string()) }),
        State: z.object({ Running: z.boolean() }),
      })
      .parse(metadata);
    if (parsed.Config.Labels['org.opengranter.operation'] !== identity) throw new Error();
    return { id: ids, running: parsed.State.Running };
  };
  try {
    await superviseOfflineOperation(operation, {
      claim: async () => {
        const claim = await claimOfflineTarget(config.stateDirectory, operation, {
          systemIdentifier: config.database.systemIdentifier,
          databaseOid: config.database.databaseOid,
          imageId: release.imageId,
          bundleDigest: release.bundleDigest,
          network: config.network,
          workloadKind: release.kind ?? 'management',
          ...(release.kind === 'owned-chat'
            ? { factorySha256: release.factorySha256, feature: release.feature }
            : {}),
        });
        identity = claim.identity;
        name = `ogop-${identity}`;
        role = `ogop_${identity}`;
        return claim;
      },
      acquire: async (onLoss) => {
        const client = await connect();
        let closed = false;
        let timer: NodeJS.Timeout | undefined;
        const lost = () => {
          if (!closed) {
            ownershipLost = true;
            onLoss();
          }
        };
        const signal = () => lost();
        const assertHeld = async () => {
          try {
            const result = await client.query(
              "SELECT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND classid = 1150 AND objid = 1 AND objsubid = 2 AND granted) AS held",
            );
            if (result.rows[0]?.held !== true) throw new Error();
          } catch {
            lost();
            throw new Error();
          }
        };
        client.on('error', lost);
        client.on('end', lost);
        try {
          const acquired = await client.query('SELECT pg_try_advisory_lock(1150, 1) AS acquired');
          if (acquired.rows[0]?.acquired !== true) throw new Error();
        } catch {
          closed = true;
          await client.end().catch(() => {});
          throw new Error();
        }
        process.on('SIGTERM', signal);
        process.on('SIGINT', signal);
        const heartbeat = async () => {
          try {
            await assertHeld();
          } catch {
            return;
          }
          if (!closed)
            timer = setTimeout(() => {
              void heartbeat();
            }, 500);
        };
        timer = setTimeout(() => {
          void heartbeat();
        }, 500);
        return {
          assertHeld,
          close: async () => {
            closed = true;
            clearTimeout(timer);
            process.off('SIGTERM', signal);
            process.off('SIGINT', signal);
            await client.end();
          },
        };
      },
      prepare: async () => {
        z.object({ Id: z.literal(release.imageId) }).parse(
          await docker('GET', `/images/${release.imageId}/json`),
        );
        z.object({ Internal: z.literal(true) }).parse(
          await docker('GET', `/networks/${config.network}`),
        );
        password = randomBytes(32).toString('hex');
        await withAdmin(async (client) => {
          // Attribute-bearing or LOGIN base roles are outside this reference capability model.
          const base = operation === 'migrate' ? config.migrationRole : config.runtimeRole;
          const authority = await client.query(
            `WITH RECURSIVE reachable(oid) AS (
            SELECT oid FROM pg_roles WHERE rolname = $1
            UNION SELECT roleid FROM pg_auth_members JOIN reachable ON member = reachable.oid
          ) SELECT r.* FROM pg_roles r JOIN reachable ON reachable.oid = r.oid`,
            [base],
          );
          if (
            authority.rowCount === 0 ||
            authority.rows.some(
              (row) =>
                row.rolcanlogin ||
                row.rolsuper ||
                row.rolcreatedb ||
                row.rolcreaterole ||
                row.rolreplication ||
                row.rolbypassrls,
            )
          )
            throw new Error();
          // Role names are validated fixed config or supervisor-generated hex; passwords are generated hex.
          await client.query(
            `CREATE ROLE ${role} LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`,
          );
          await client.query(
            `GRANT ${operation === 'migrate' ? config.migrationRole : config.runtimeRole} TO ${role}`,
          );
        });
      },
      start: async () => {
        const environment = [
          `PGHOST=${config.database.workloadHost}`,
          `PGPORT=${config.database.workloadPort}`,
          `PGDATABASE=${config.database.database}`,
          `PGUSER=${role}`,
          `PGPASSWORD=${password}`,
          `PGAPPNAME=${role}`,
          `OPENGRANTER_OFFLINE_BUNDLE_SHA256=${release.bundleDigest}`,
          `OPENGRANTER_SUPERVISED_FORWARD_PORT=${config.containerPort}`,
          ...(operation === 'migrate'
            ? [`OPENGRANTER_MIGRATION_ROLE=${config.migrationRole}`]
            : release.kind === 'owned-chat'
              ? [
                  `OPENGRANTER_OWNED_FACTORY=${release.factoryModule}`,
                  `OPENGRANTER_OWNED_FACTORY_SHA256=${release.factorySha256}`,
                  `OPENGRANTER_OWNED_FEATURE=${release.feature}`,
                  `OPENGRANTER_TARGET_SYSTEM=${config.database.systemIdentifier}`,
                  `OPENGRANTER_TARGET_OID=${config.database.databaseOid}`,
                ]
              : []),
          ...(release.kind !== 'owned-chat'
            ? [
                `OPENGRANTER_MANAGEMENT_BOOTSTRAP_MODULE=${release.factoryModule}`,
                'OPENGRANTER_MANAGEMENT_AUTH_MODE=builtin',
                `OPENGRANTER_MANAGEMENT_ORIGIN=${config.managementOrigin}`,
                'OPENGRANTER_MANAGEMENT_HOST=127.0.0.1',
                'OPENGRANTER_MANAGEMENT_PORT=8082',
              ]
            : []),
        ];
        containerId = z.object({ Id: z.string() }).parse(
          await docker('POST', `/containers/create?name=${name}`, {
            Image: release.imageId,
            Entrypoint: ['node'],
            Cmd: [
              '--experimental-strip-types',
              operation === 'migrate'
                ? 'scripts/migrate-offline-management.ts'
                : release.kind === 'owned-chat'
                  ? 'scripts/start-offline-owned-chat.ts'
                  : 'scripts/start-offline-private-management.ts',
            ],
            Env: environment,
            Labels: { 'org.opengranter.operation': identity },
            HostConfig: {
              NetworkMode: config.network,
              ReadonlyRootfs: true,
              CapDrop: ['ALL'],
              SecurityOpt: ['no-new-privileges'],
              RestartPolicy: { Name: 'no' },
            },
          }),
        ).Id;
        if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error();
        await findWorkload();
        await docker('POST', `/containers/${containerId}/start`);
        if (operation !== 'migrate') {
          const forward = z.object({ Id: z.string().regex(/^[a-f0-9]{64}$/u) }).parse(
            await docker('POST', `/containers/${containerId}/exec`, {
              Cmd: [
                'node',
                '--experimental-strip-types',
                release.kind === 'owned-chat'
                  ? 'scripts/forward-supervised-owned-chat.ts'
                  : 'scripts/forward-supervised-management.ts',
              ],
            }),
          );
          await docker('POST', `/exec/${forward.Id}/start`, { Detach: true });
        }
        const id = containerId;
        return {
          wait: async () => {
            // No timeout for normal serving; failed wait still triggers independent fencing.
            z.object({ StatusCode: z.literal(0) }).parse(
              await docker(
                'POST',
                `/containers/${id}/wait?condition=not-running`,
                undefined,
                true,
                waitCancellation.signal,
              ),
            );
          },
        };
      },
      publish: async () => {
        if (!containerId) throw new Error();
        const mapping = z
          .object({
            NetworkSettings: z.object({
              Networks: z.record(z.string(), z.object({ IPAddress: z.string().ipv4() })),
            }),
          })
          .parse(await docker('GET', `/containers/${containerId}/json`));
        upstreamHost = mapping.NetworkSettings.Networks[config.network]?.IPAddress ?? '';
        if (!upstreamHost) throw new Error();
        // Confirm the actual gated listener before publishing; any response is only liveness, not IAM acceptance.
        let listening = false;
        for (let attempt = 0; attempt < 50; attempt++) {
          if (ownershipLost) throw new Error();
          const workload = await findWorkload();
          if (!workload?.running) throw new Error();
          try {
            await new Promise<void>((resolve, reject) => {
              const probe = request(
                { hostname: upstreamHost, port: config.containerPort, path: '/', timeout: 300 },
                (response) => {
                  response.resume();
                  resolve();
                },
              );
              probe.on('timeout', () => probe.destroy());
              probe.on('error', reject);
              probe.end();
            });
            listening = true;
            break;
          } catch {
            await new Promise<void>((resolve) => setTimeout(resolve, 100));
          }
        }
        if (!listening) throw new Error();
        await new Promise<void>((resolve, reject) => {
          ingress.once('error', reject);
          ingress.listen(config.ingressPort, '127.0.0.1', resolve);
        });
        if (ownershipLost) throw new Error();
        ready = true;
      },
      withdraw: () => {
        ready = false;
        waitCancellation.abort();
        for (const socket of sockets) socket.destroy();
      },
      fenceWorkload: async () => {
        let workload = await findWorkload();
        if (workload?.running) {
          await docker('POST', `/containers/${workload.id}/stop?t=3`);
          workload = await findWorkload();
          if (workload?.running) throw new Error();
        }
        if (workload) await docker('DELETE', `/containers/${workload.id}`);
        if (await findWorkload()) throw new Error();
      },
      fenceDatabase: async () =>
        withAdmin(async (client) => {
          const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
          if (exists.rowCount === 0) return;
          await client.query(`ALTER ROLE ${role} NOLOGIN`);
          await client.query(
            'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND pid <> pg_backend_pid()',
            [role],
          );
          const remaining = await client.query(
            'SELECT count(*)::int AS count FROM pg_stat_activity WHERE usename = $1',
            [role],
          );
          if (remaining.rows[0]?.count !== 0) throw new Error();
          await client.query(`DROP ROLE ${role}`);
        }),
    });
  } catch {
    throw new Error('Offline operation unavailable');
  } finally {
    ready = false;
    ingress.close();
    for (const socket of sockets) socket.destroy();
  }
}
