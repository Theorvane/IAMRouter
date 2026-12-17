import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createBuiltinManagementPortsFromEnv,
  parseProviderAccountsWriterConfig,
  parseRoutingWriterConfig,
} from '../src/gateway/builtin-management-bootstrap-config.ts';
import { loadProtectedApprovedRegistryFile } from '../src/gateway/builtin-management-routing-registry.ts';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import {
  createProtectedWrappingKeyResolver,
  readProtectedWrappingKeyCustody,
} from '../src/gateway/builtin-management-wrapping-key-custody.ts';
import { runPrivateManagementService } from '../src/gateway/private-management-service.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { createEncryptedProviderStore } from '../src/storage/encrypted-provider-storage.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';

const origin = 'https://management.synthetic.test';
const hostHeader = new URL(origin).host;
const ownerPassword = 'isolated synthetic custody password 1167';
const ownerPrincipal = 'human:owner.custody';

const sampleRegistry = {
  version: 'approved-reg-2026-01',
  providers: [
    {
      id: 'openai-primary',
      kind: 'openai',
      origin: 'https://api.openai.com',
      credentialRef: 'secret:synthetic-openai-ref',
    },
    {
      id: 'anthropic-backup',
      kind: 'anthropic',
      origin: 'https://api.anthropic.com',
      credentialRef: 'secret:synthetic-anthropic-ref',
    },
  ],
  mappings: [
    {
      alias: 'chat/primary',
      transportProviderId: 'openai-primary',
      providerId: 'openai-primary',
      upstreamModelId: 'gpt-4.1-mini',
      providerSlug: null,
      verified: true,
    },
    {
      alias: 'chat/primary',
      transportProviderId: 'anthropic-backup',
      providerId: 'anthropic-backup',
      upstreamModelId: 'claude-3-7-sonnet',
      providerSlug: null,
      verified: true,
    },
  ],
};

function pgliteConnection(db: PGlite, onClose?: () => void): PostgresConnection {
  return {
    query: (sql, params) => db.query(sql, [...params]),
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params = []) => tx.query(sql, [...params]),
        }),
      ),
    close: async () => {
      onClose?.();
    },
  };
}

async function writePrivateJson(dir: string, name: string, value: unknown): Promise<string> {
  const filePath = join(dir, name);
  await writeFile(filePath, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
  await chmod(filePath, 0o600);
  return filePath;
}

function httpCall(
  port: number,
  path: string,
  init: {
    method?: 'GET' | 'POST';
    cookie?: string;
    csrf?: string;
    body?: unknown;
  } = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}> {
  const method = init.method ?? 'GET';
  const payload = init.body === undefined ? undefined : JSON.stringify(init.body);
  return new Promise((resolveCall, rejectCall) => {
    const req = nodeRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          host: hostHeader,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-opengranter-management': '1',
          accept: 'application/json',
          ...(method === 'POST' ? { origin } : {}),
          ...(payload !== undefined
            ? {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(payload)),
              }
            : {}),
          ...(init.cookie ? { cookie: init.cookie } : {}),
          ...(init.csrf !== undefined ? { 'x-csrf-token': init.csrf } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolveCall({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectCall);
    req.end(payload);
  });
}

test('opt-in routing and provider-account env parsers stay disabled by default and fail closed when partial', () => {
  assert.equal(parseRoutingWriterConfig({}), undefined);
  assert.equal(parseRoutingWriterConfig({ OPENGRANTER_MANAGEMENT_ROUTING_WRITES: '' }), undefined);
  assert.equal(parseProviderAccountsWriterConfig({}), undefined);
  assert.equal(
    parseProviderAccountsWriterConfig({ OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS: '' }),
    undefined,
  );

  for (const bad of ['0', 'true', ' 1']) {
    assert.throws(() =>
      parseRoutingWriterConfig({
        OPENGRANTER_MANAGEMENT_ROUTING_WRITES: bad,
        OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGUSER: 'og_routing_writer',
        OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGPASSWORD: 'pw',
        OPENGRANTER_MANAGEMENT_APPROVED_REGISTRY_FILE: '/private/registry.json',
      }),
    );
    assert.throws(() =>
      parseProviderAccountsWriterConfig({
        OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS: bad,
        OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGUSER: 'og_provider_writer',
        OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGPASSWORD: 'pw',
        OPENGRANTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE: '/private/keys.json',
      }),
    );
  }

  // Missing file or relative path fails closed
  assert.throws(() =>
    parseRoutingWriterConfig({
      OPENGRANTER_MANAGEMENT_ROUTING_WRITES: '1',
      OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGUSER: 'og_routing_writer',
      OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGPASSWORD: 'pw',
      OPENGRANTER_MANAGEMENT_APPROVED_REGISTRY_FILE: 'relative/registry.json',
    }),
  );
  assert.throws(() =>
    parseProviderAccountsWriterConfig({
      OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS: '1',
      OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGUSER: 'og_provider_writer',
      OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGPASSWORD: 'pw',
      OPENGRANTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE: 'relative/keys.json',
    }),
  );

  // Missing separate writer password fails closed
  assert.throws(() =>
    parseRoutingWriterConfig({
      OPENGRANTER_MANAGEMENT_ROUTING_WRITES: '1',
      OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGUSER: 'og_routing_writer',
      OPENGRANTER_MANAGEMENT_APPROVED_REGISTRY_FILE: '/private/registry.json',
    }),
  );
  assert.throws(() =>
    parseProviderAccountsWriterConfig({
      OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS: '1',
      OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGUSER: 'og_provider_writer',
      OPENGRANTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE: '/private/keys.json',
    }),
  );

  const ports = createBuiltinManagementPortsFromEnv({
    OPENGRANTER_MANAGEMENT_ORIGIN: origin,
    OPENGRANTER_MANAGEMENT_ROUTING_WRITES: '1',
    OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGUSER: 'og_routing_writer',
    OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGPASSWORD: 'synthetic-routing-pw',
    OPENGRANTER_MANAGEMENT_APPROVED_REGISTRY_FILE: '/private/registry.json',
    OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS: '1',
    OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGUSER: 'og_provider_writer',
    OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGPASSWORD: 'synthetic-provider-pw',
    OPENGRANTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE: '/private/wrapping-keys.json',
  });
  assert.equal(typeof ports.routingWrites?.openConnection, 'function');
  assert.equal(typeof ports.routingWrites?.loadRegistry, 'function');
  assert.equal(typeof ports.providerAccounts, 'object');

  const defaultPorts = createBuiltinManagementPortsFromEnv({
    OPENGRANTER_MANAGEMENT_ORIGIN: origin,
  });
  assert.equal(Object.hasOwn(defaultPorts, 'routingWrites'), false);
  assert.equal(Object.hasOwn(defaultPorts, 'providerAccounts'), false);
});

test('protected registry and wrapping-key custody enforce strict private file guards and schema bounds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'og-custody-guards-'));
  try {
    const key1 = randomBytes(32).toString('hex');
    const regFile = await writePrivateJson(dir, 'registry.json', sampleRegistry);
    const keyFile = await writePrivateJson(dir, 'keys.json', {
      version: 1,
      activeKeyId: 'wk-1',
      keys: { 'wk-1': key1 },
    });

    const loadedReg = await loadProtectedApprovedRegistryFile(regFile);
    assert.equal(loadedReg.version, 'approved-reg-2026-01');
    assert.equal(loadedReg.providers.length, 2);

    const custody = await readProtectedWrappingKeyCustody(keyFile);
    assert.equal(custody.activeKeyId, 'wk-1');
    const resolved = await createProtectedWrappingKeyResolver(keyFile)('wk-1');
    assert.ok(resolved instanceof Uint8Array);
    assert.equal(Buffer.from(resolved).toString('hex'), key1);
    assert.equal(await createProtectedWrappingKeyResolver(keyFile)('unknown-key'), undefined);

    // Symlink rejected
    const regLink = join(dir, 'reg-link.json');
    const keyLink = join(dir, 'key-link.json');
    await symlink(regFile, regLink);
    await symlink(keyFile, keyLink);
    await assert.rejects(() => loadProtectedApprovedRegistryFile(regLink));
    await assert.rejects(() => readProtectedWrappingKeyCustody(keyLink));

    // Group/world-readable file rejected
    await chmod(regFile, 0o644);
    await chmod(keyFile, 0o640);
    await assert.rejects(() => loadProtectedApprovedRegistryFile(regFile));
    await assert.rejects(() => readProtectedWrappingKeyCustody(keyFile));

    // All-zero key rejected
    const zeroKeyFile = await writePrivateJson(dir, 'zero-keys.json', {
      version: 1,
      activeKeyId: 'wk-zero',
      keys: { 'wk-zero': '00'.repeat(32) },
    });
    await assert.rejects(() => readProtectedWrappingKeyCustody(zeroKeyFile));

    // Missing activeKeyId in keys map rejected
    const badActiveFile = await writePrivateJson(dir, 'bad-active.json', {
      version: 1,
      activeKeyId: 'wk-missing',
      keys: { 'wk-1': key1 },
    });
    await assert.rejects(() => readProtectedWrappingKeyCustody(badActiveFile));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('end-to-end runtime persists ordered routing fallbacks and PR 1161 encrypted provider accounts across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'og-custody-e2e-'));
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
    // Apply opt-in offline SQL contracts (never run by runtime migrations)
    const encryptedSql = await readFile(
      resolve(process.cwd(), 'contracts/sql/encrypted-provider-storage.sql'),
      'utf8',
    );
    const providerAccountsSql = await readFile(
      resolve(process.cwd(), 'contracts/sql/management-provider-accounts.sql'),
      'utf8',
    );
    await db.exec(encryptedSql);
    await db.exec(providerAccountsSql);

    await db.exec(`INSERT INTO iam_principals VALUES ('${ownerPrincipal}','human',true)`);
    await createBuiltinManagementStore(pgliteConnection(db)).enroll(
      'owner.root',
      ownerPrincipal,
      await hashManagementPassword(ownerPassword),
      'setup',
    );
    await db.query('INSERT INTO iam_policies VALUES ($1,$2,$3::jsonb)', [
      'owner-workflows',
      'v1',
      JSON.stringify([
        {
          effect: 'Allow',
          actions: [
            'routing:ReadConfiguration',
            'routing:WriteConfiguration',
            'routing:PublishConfiguration',
          ],
          resources: ['routing-configuration:organization'],
        },
      ]),
    ]);
    await db.query('INSERT INTO iam_principal_policies VALUES ($1,$2)', [
      ownerPrincipal,
      'owner-workflows',
    ]);

    const regFile = await writePrivateJson(dir, 'registry.json', sampleRegistry);
    const key1Hex = randomBytes(32).toString('hex');
    const key2Hex = randomBytes(32).toString('hex');
    const keyFile = await writePrivateJson(dir, 'wrapping-keys.json', {
      version: 1,
      activeKeyId: 'wk-1',
      keys: { 'wk-1': key1Hex },
    });

    let now = 800_000;
    let closedWriters = 0;

    // Start first runtime instance on ephemeral loopback port
    const startInstance = async () => {
      const port = 49200 + Math.floor(Math.random() * 5000);
      const runtime = await startBuiltinManagementRuntime({
        origin,
        host: '127.0.0.1',
        port,
        now: () => now,
        openConnection: () => pgliteConnection(db),
        routingWrites: {
          openConnection: () =>
            pgliteConnection(db, () => {
              closedWriters++;
            }),
          loadRegistry: async () => loadProtectedApprovedRegistryFile(regFile),
          validateStartup: async () => {
            await loadProtectedApprovedRegistryFile(regFile);
          },
        },
        providerAccounts: {
          openConnection: () =>
            pgliteConnection(db, () => {
              closedWriters++;
            }),
          wrappingKeyFile: keyFile,
        },
      });
      return { runtime, port };
    };

    const first = await startInstance();
    const secretV1 = 'synthetic-provider-api-key-v1-never-expose';
    const secretV2 = 'synthetic-provider-api-key-v2-rotated-secret';
    try {
      const login = async (port: number) => {
        const boot = await httpCall(port, '/management/auth/bootstrap');
        assert.equal(boot.status, 200);
        const setCookie = Array.isArray(boot.headers['set-cookie'])
          ? boot.headers['set-cookie'][0]
          : boot.headers['set-cookie'];
        const controlCookie = setCookie?.split(';')[0] ?? '';
        const controlCsrf = (JSON.parse(boot.text) as { csrf: string }).csrf;
        const auth = await httpCall(port, '/management/auth/login', {
          method: 'POST',
          cookie: controlCookie,
          body: { account: 'owner.root', password: ownerPassword, csrf: controlCsrf },
        });
        assert.equal(auth.status, 200);
        const authCookieHeader = Array.isArray(auth.headers['set-cookie'])
          ? auth.headers['set-cookie'][0]
          : auth.headers['set-cookie'];
        return {
          cookie: authCookieHeader?.split(';')[0] ?? '',
          csrf: (JSON.parse(auth.text) as { csrf: string }).csrf,
        };
      };

      // Anonymous denied (401)
      assert.equal((await httpCall(first.port, '/management/v1/provider-accounts')).status, 401);

      const session = await login(first.port);
      const sessRes = await httpCall(first.port, '/management/auth/session', {
        cookie: session.cookie,
      });
      assert.equal(sessRes.status, 200);
      const caps = (JSON.parse(sessRes.text) as { capabilities: Record<string, boolean> })
        .capabilities;
      assert.equal(caps.routingWrites, true);
      assert.equal(caps.providerAccounts, true);

      // Missing CSRF denied (403)
      assert.equal(
        (
          await httpCall(first.port, '/management/v1/provider-accounts/write', {
            method: 'POST',
            cookie: session.cookie,
            body: { action: 'set-enabled', accountId: 'openai-prod', enabled: false },
          })
        ).status,
        403,
      );

      // 1) Save & publish ordered fallback routing revision omitting credentialRef
      const createRouting = await httpCall(
        first.port,
        '/management/v1/routing-configurations/create',
        {
          method: 'POST',
          cookie: session.cookie,
          csrf: session.csrf,
          body: {
            configuration: {
              schemaVersion: 1,
              providers: [
                { id: 'openai-primary', kind: 'openai', origin: 'https://api.openai.com' },
                { id: 'anthropic-backup', kind: 'anthropic', origin: 'https://api.anthropic.com' },
              ],
              routes: [
                {
                  id: 'route-chat-primary',
                  alias: 'chat/primary',
                  strategy: 'administrator-priority',
                  candidates: [
                    {
                      id: 'cand-anthropic',
                      transportProviderId: 'anthropic-backup',
                      providerId: 'anthropic-backup',
                      upstreamModelId: 'claude-3-7-sonnet',
                      providerSlug: null,
                      priority: 0,
                    },
                    {
                      id: 'cand-openai',
                      transportProviderId: 'openai-primary',
                      providerId: 'openai-primary',
                      upstreamModelId: 'gpt-4.1-mini',
                      providerSlug: null,
                      priority: 10,
                    },
                  ],
                  research: { enabled: false, environment: 'research', sharePrompt: false },
                },
              ],
            },
          },
        },
      );
      assert.equal(createRouting.status, 201);
      assert.deepEqual(JSON.parse(createRouting.text), { revision: 1 });

      const pubRes = await httpCall(first.port, '/management/v1/routing-configurations/publish', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        body: { revision: 1, expectedRevision: null, expectedGeneration: 0 },
      });
      assert.equal(pubRes.status, 200);

      // 2) Create encrypted provider account via PR #1161 envelope store
      const createdAccount = await httpCall(first.port, '/management/v1/provider-accounts/write', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        body: {
          action: 'create',
          accountId: 'openai-prod',
          providerKind: 'openai',
          label: 'OpenAI Primary Key',
          origin: 'https://api.openai.com',
          enabled: true,
          credential: secretV1,
        },
      });
      assert.equal(createdAccount.status, 201);
      assert.doesNotMatch(createdAccount.text, new RegExp(secretV1, 'u'));
      assert.doesNotMatch(createdAccount.text, /credentialRef|credential_ref/u);
      assert.equal(
        (JSON.parse(createdAccount.text) as { account: { credentialKeyVersion: string } }).account
          .credentialKeyVersion,
        'wk-1',
      );

      // Verify exact PR #1161 ciphertext envelope in PostgreSQL (never plaintext!)
      const envRows = await db.query<{ credential_ref: string; envelope: Record<string, unknown> }>(
        'SELECT credential_ref, envelope FROM provider_credential_envelopes',
      );
      assert.equal(envRows.rows.length, 1);
      assert.equal(envRows.rows[0]?.credential_ref, 'provider-account:openai-prod');
      assert.doesNotMatch(JSON.stringify(envRows.rows), new RegExp(secretV1, 'u'));
      assert.doesNotMatch(JSON.stringify(envRows.rows), new RegExp(key1Hex, 'u'));

      // Verify PR #1161 store decrypts exact original secret using protected wrapping-key resolver
      const directStore = createEncryptedProviderStore(
        pgliteConnection(db),
        createProtectedWrappingKeyResolver(keyFile),
      );
      assert.equal(await directStore.read('provider-account:openai-prod'), secretV1);

      // Rotate external wrapping key file to wk-2 (keeping wk-1 for recovery) and rotate provider secret
      await writePrivateJson(dir, 'wrapping-keys.json', {
        version: 1,
        activeKeyId: 'wk-2',
        keys: { 'wk-1': key1Hex, 'wk-2': key2Hex },
      });
      now += 5000;
      const rotated = await httpCall(first.port, '/management/v1/provider-accounts/write', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        body: {
          action: 'rotate-credential',
          accountId: 'openai-prod',
          credential: secretV2,
        },
      });
      assert.equal(rotated.status, 200);
      assert.doesNotMatch(rotated.text, new RegExp(secretV2, 'u'));
      assert.equal(
        (JSON.parse(rotated.text) as { account: { credentialKeyVersion: string } }).account
          .credentialKeyVersion,
        'wk-2',
      );
      assert.equal(await directStore.read('provider-account:openai-prod'), secretV2);

      // Audit tables contain durable entries and ZERO secrets
      const acctAudit = await db.query<{ operation: string; outcome: string }>(
        'SELECT operation, outcome FROM management_provider_account_audit ORDER BY event_id',
      );
      assert.deepEqual(
        acctAudit.rows.map((r) => `${r.operation}:${r.outcome}`),
        ['create:allowed', 'rotate-credential:allowed'],
      );
      assert.doesNotMatch(
        JSON.stringify(acctAudit.rows),
        new RegExp(`${secretV1}|${secretV2}`, 'u'),
      );
      const authAudit = await db.query('SELECT * FROM management_auth_audit');
      assert.doesNotMatch(
        JSON.stringify(authAudit.rows),
        new RegExp(`${secretV1}|${secretV2}`, 'u'),
      );

      // Unavailable custody dependency (corrupt/missing wrapping key file) fails closed with 503
      await writeFile(keyFile, '{not-json', { encoding: 'utf8', mode: 0o600 });
      const failedRotate = await httpCall(first.port, '/management/v1/provider-accounts/write', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        body: {
          action: 'rotate-credential',
          accountId: 'openai-prod',
          credential: 'should-not-overwrite-v2',
        },
      });
      assert.equal(failedRotate.status, 503);
      assert.doesNotMatch(failedRotate.text, /should-not-overwrite-v2/u);

      // Restore wrapping-key file and confirm v2 ciphertext was NOT corrupted
      await writePrivateJson(dir, 'wrapping-keys.json', {
        version: 1,
        activeKeyId: 'wk-2',
        keys: { 'wk-1': key1Hex, 'wk-2': key2Hex },
      });
      assert.equal(await directStore.read('provider-account:openai-prod'), secretV2);
    } finally {
      await first.runtime.close();
    }
    assert.equal(closedWriters, 2);

    // 3) Restart a brand-new runtime instance against the same DB -> persistence & fallback order survive reload!
    const second = await startInstance();
    try {
      const boot = await httpCall(second.port, '/management/auth/bootstrap');
      const controlCookie =
        (Array.isArray(boot.headers['set-cookie'])
          ? boot.headers['set-cookie'][0]
          : boot.headers['set-cookie']
        )?.split(';')[0] ?? '';
      const controlCsrf = (JSON.parse(boot.text) as { csrf: string }).csrf;
      const auth = await httpCall(second.port, '/management/auth/login', {
        method: 'POST',
        cookie: controlCookie,
        body: { account: 'owner.root', password: ownerPassword, csrf: controlCsrf },
      });
      const cookie =
        (Array.isArray(auth.headers['set-cookie'])
          ? auth.headers['set-cookie'][0]
          : auth.headers['set-cookie']
        )?.split(';')[0] ?? '';
      const csrf = (JSON.parse(auth.text) as { csrf: string }).csrf;

      // Published routing fallback order persisted
      const readRouting = await httpCall(
        second.port,
        '/management/v1/routing-configurations/read',
        {
          method: 'POST',
          cookie,
          csrf,
          body: { revision: 1 },
        },
      );
      assert.equal(readRouting.status, 200);
      assert.doesNotMatch(readRouting.text, /credentialRef|secret:synthetic/u);
      const routes = JSON.parse(readRouting.text) as {
        publication: { revision: number };
        configuration: { routes: { candidates: { id: string; priority: number }[] }[] };
      };
      assert.equal(routes.publication.revision, 1);
      assert.deepEqual(
        routes.configuration.routes[0]?.candidates.map((c) => ({ id: c.id, priority: c.priority })),
        [
          { id: 'cand-anthropic', priority: 0 },
          { id: 'cand-openai', priority: 10 },
        ],
      );

      // Redacted provider account inventory persisted
      const listAccounts = await httpCall(second.port, '/management/v1/provider-accounts', {
        cookie,
      });
      assert.equal(listAccounts.status, 200);
      assert.doesNotMatch(
        listAccounts.text,
        new RegExp(`${secretV1}|${secretV2}|credentialRef`, 'u'),
      );
      const listed = JSON.parse(listAccounts.text) as {
        data: { accountId: string; credentialKeyVersion: string; enabled: boolean }[];
      };
      assert.deepEqual(
        listed.data.map((a) => ({
          id: a.accountId,
          ver: a.credentialKeyVersion,
          enabled: a.enabled,
        })),
        [{ id: 'openai-prod', ver: 'wk-2', enabled: true }],
      );

      // Explicit Deny on routing:WriteConfiguration blocks provider writes and leaves stored ciphertext intact
      await db.query('DELETE FROM iam_principal_policies WHERE principal_id=$1', [ownerPrincipal]);
      await db.query('INSERT INTO iam_policies VALUES ($1,$2,$3::jsonb)', [
        'owner-deny-write',
        'v1',
        JSON.stringify([
          {
            effect: 'Allow',
            actions: ['routing:*'],
            resources: ['*'],
          },
          {
            effect: 'Deny',
            actions: ['routing:WriteConfiguration'],
            resources: ['routing-configuration:organization'],
          },
        ]),
      ]);
      await db.query('INSERT INTO iam_principal_policies VALUES ($1,$2)', [
        ownerPrincipal,
        'owner-deny-write',
      ]);
      assert.equal(
        (
          await httpCall(second.port, '/management/v1/provider-accounts/write', {
            method: 'POST',
            cookie,
            csrf,
            body: { action: 'set-enabled', accountId: 'openai-prod', enabled: false },
          })
        ).status,
        403,
      );
      const deniedAuthRows = await db.query<{ outcome: string }>(
        "SELECT outcome FROM management_auth_audit WHERE operation='session' ORDER BY event_id",
      );
      assert.equal(deniedAuthRows.rows.at(-1)?.outcome, 'denied');
      const deniedProviderRows = await db.query<{ outcome: string; operation: string }>(
        'SELECT operation, outcome FROM management_provider_account_audit ORDER BY event_id',
      );
      assert.equal(deniedProviderRows.rows.at(-1)?.outcome, 'denied');

      // Audit durability violation fails closed with 503 for both allowed reads and IAM denials
      await db.exec('SET synchronous_commit=off');
      assert.equal(
        (await httpCall(second.port, '/management/v1/provider-accounts', { cookie })).status,
        503,
      );
      assert.equal(
        (
          await httpCall(second.port, '/management/v1/provider-accounts/write', {
            method: 'POST',
            cookie,
            csrf,
            body: { action: 'set-enabled', accountId: 'openai-prod', enabled: false },
          })
        ).status,
        503,
      );
      await db.exec('SET synchronous_commit=on');
    } finally {
      await second.runtime.close();
    }

    // 4) Reversible disablement: restarting without routingWrites/providerAccounts returns 404 while preserving stored rows!
    const disabledPort = 49200 + Math.floor(Math.random() * 5000);
    const disabledRuntime = await startBuiltinManagementRuntime({
      origin,
      host: '127.0.0.1',
      port: disabledPort,
      now: () => now,
      openConnection: () => pgliteConnection(db),
    });
    try {
      const boot = await httpCall(disabledPort, '/management/auth/bootstrap');
      const controlCookie =
        (Array.isArray(boot.headers['set-cookie'])
          ? boot.headers['set-cookie'][0]
          : boot.headers['set-cookie']
        )?.split(';')[0] ?? '';
      const controlCsrf = (JSON.parse(boot.text) as { csrf: string }).csrf;
      const auth = await httpCall(disabledPort, '/management/auth/login', {
        method: 'POST',
        cookie: controlCookie,
        body: { account: 'owner.root', password: ownerPassword, csrf: controlCsrf },
      });
      const cookie =
        (Array.isArray(auth.headers['set-cookie'])
          ? auth.headers['set-cookie'][0]
          : auth.headers['set-cookie']
        )?.split(';')[0] ?? '';
      assert.equal(
        (await httpCall(disabledPort, '/management/v1/provider-accounts', { cookie })).status,
        404,
      );
      const stillPresent = await db.query(
        'SELECT credential_ref FROM provider_credential_envelopes',
      );
      assert.equal(stillPresent.rows.length, 1);
    } finally {
      await disabledRuntime.close();
    }
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('runtime fails closed before listening and closes writer pools when custody schema or files are missing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'og-custody-failclosed-'));
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
    // Deliberately DO NOT apply optional encrypted-provider-storage.sql / management-provider-accounts.sql
    const keyFile = await writePrivateJson(dir, 'keys.json', {
      version: 1,
      activeKeyId: 'wk-1',
      keys: { 'wk-1': randomBytes(32).toString('hex') },
    });
    let closed = 0;
    await assert.rejects(
      startBuiltinManagementRuntime({
        origin,
        host: '127.0.0.1',
        port: 0,
        now: Date.now,
        openConnection: () =>
          pgliteConnection(db, () => {
            closed++;
          }),
        providerAccounts: {
          openConnection: () =>
            pgliteConnection(db, () => {
              closed++;
            }),
          wrappingKeyFile: keyFile,
        },
      }),
    );
    assert.equal(
      closed,
      2,
      'both runtime and provider writer connections must close on failed probe',
    );

    // Corrupt registry file also fails startup before listening and closes pools
    const badRegFile = join(dir, 'bad-registry.json');
    await writeFile(badRegFile, '{broken', { encoding: 'utf8', mode: 0o600 });
    closed = 0;
    await assert.rejects(
      startBuiltinManagementRuntime({
        origin,
        host: '127.0.0.1',
        port: 0,
        now: Date.now,
        openConnection: () =>
          pgliteConnection(db, () => {
            closed++;
          }),
        routingWrites: {
          openConnection: () =>
            pgliteConnection(db, () => {
              closed++;
            }),
          loadRegistry: async () => loadProtectedApprovedRegistryFile(badRegFile),
          validateStartup: async () => {
            await loadProtectedApprovedRegistryFile(badRegFile);
          },
        },
      }),
    );
    assert.equal(
      closed,
      2,
      'both runtime and routing writer connections must close on bad registry',
    );
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('private launcher rejects malformed providerAccounts port before opening any connection', async () => {
  let opened = 0;
  const exits: number[] = [];
  await runPrivateManagementService({
    env: {
      OPENGRANTER_MANAGEMENT_BOOTSTRAP_MODULE: '/trusted/synthetic-bootstrap.ts',
      OPENGRANTER_MANAGEMENT_PORT: '49183',
    },
    signals: new EventEmitter(),
    report: () => {},
    exit: (code) => {
      exits.push(code);
    },
    loadModule: async () => ({
      createBuiltinManagementPorts: () => ({
        origin,
        openConnection: () => {
          opened++;
          throw new Error('should not open');
        },
        providerAccounts: { openConnection: 'invalid', wrappingKeyFile: 123 },
      }),
    }),
  });
  assert.equal(opened, 0);
  assert.deepEqual(exits, [1]);
});
