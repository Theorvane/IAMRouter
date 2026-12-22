import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { type ClientRequest, type IncomingMessage, request as nodeRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import {
  createInMemoryJevConfigStore,
  JevOriginChangeRequiresTokenError,
  type ManagementJevConfigStorePort,
  normalizeJevEndpointUrl,
  parseJevConfigTestInput,
  parseJevConfigWriteInput,
} from '../src/gateway/builtin-management-jev-config.ts';
import {
  createProtectedJevChoiceClient,
  type ManagementJevChoicePort,
} from '../src/gateway/builtin-management-jev-custody.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { createPostgresBuiltinJevConfigStore } from '../src/gateway/postgres-builtin-jev-config.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createI18n, en, ko } from '../src/management/i18n/index.ts';
import type { HttpsRequestPort } from '../src/providers/public-endpoint-network.ts';
import {
  createValidatedJevTransport,
  executeJevConnectionTest,
} from '../src/routing/sanhouse-choice.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const origin = 'https://management.synthetic.test';
const hostHeader = new URL(origin).host;
const syntheticJevToken1 = 'jev_live_secret_token_alpha_1190';
const syntheticJevToken2 = 'jev_live_secret_token_beta_1190';
const syntheticEnvToken = 'jev_env_fallback_secret_1190';

const observedJevResponse = {
  model: 'dhtocks/malkuth-2b',
  revision: '37ae1672eebcf9ee5417418bd0be49f2e53d9087',
  index: 1,
  choice: 'probe-strong',
  probabilities: [0.08, 0.92],
  inference_ms: 42.1,
  server_ms: 44.3,
  queue_ms: 0.2,
  truncated: false,
  license: 'CC-BY-NC-4.0',
  commercial_use_authorized: false,
  action_authorization: false,
  probabilities_calibrated: false,
};

function pgliteConnection(db: PGlite): PostgresConnection {
  return {
    query: (sql, params) => db.query(sql, [...params]),
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params = []) => tx.query(sql, [...params]),
        }),
      ),
    close: async () => {},
  };
}

async function createTempWrappingKeyFile(): Promise<{
  readonly dir: string;
  readonly filePath: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-jev-cfg-'));
  const filePath = join(dir, 'wrapping-keys.json');
  const payload = {
    version: 1,
    activeKeyId: 'k-2026-01',
    keys: {
      'k-2026-01': '11'.repeat(32),
      'k-2026-02': '22'.repeat(32),
    },
  };
  await writeFile(filePath, JSON.stringify(payload), { mode: 0o600 });
  await chmod(filePath, 0o600);
  return { dir, filePath };
}

async function applyJevConfigSqlContracts(db: PGlite): Promise<void> {
  const encryptedSql = await readFile(
    resolve(process.cwd(), 'contracts/sql/encrypted-provider-storage.sql'),
    'utf8',
  );
  const jevConfigSql = await readFile(
    resolve(process.cwd(), 'contracts/sql/management-jev-config.sql'),
    'utf8',
  );
  await db.exec(encryptedSql);
  await db.exec(jevConfigSql);
}

async function setupManagementFixture(options: {
  readonly usePostgresStore?: boolean;
  readonly envJevPort?: ManagementJevChoicePort;
  readonly jevFetcher?: typeof fetch;
  readonly jevResolveHost?: (
    hostname: string,
  ) => Promise<readonly { readonly address: string; readonly family: number }[]>;
}) {
  const db = new PGlite();
  const conn = pgliteConnection(db);
  let nowMs = 1_760_000_000_000;
  const sources = await loadPostgresMigrationSources();
  await applyPostgresMigrations(conn, sources, () => nowMs);

  let tempDir: string | undefined;
  let jevConfigStore: ManagementJevConfigStorePort = createInMemoryJevConfigStore({
    now: () => nowMs,
  });

  if (options.usePostgresStore) {
    await applyJevConfigSqlContracts(db);
    const keyCustody = await createTempWrappingKeyFile();
    tempDir = keyCustody.dir;
    jevConfigStore = createPostgresBuiltinJevConfigStore({
      connection: conn,
      wrappingKeyFile: keyCustody.filePath,
      now: () => nowMs,
    });
  }

  const principalId = 'user:jev-admin';
  const passwordRecord = await hashManagementPassword('StrongPass!2026#Jev');
  await db.query(
    `INSERT INTO iam_principals (principal_id, kind, active) VALUES ($1, 'human', true)
     ON CONFLICT (principal_id) DO UPDATE SET active = true`,
    [principalId],
  );
  await db.query(
    `INSERT INTO management_credentials
       (account_name, principal_id, password_record, revision, enabled)
     VALUES ($1, $2, $3, $4, true)`,
    ['jevadmin', principalId, passwordRecord, 'rev-1'],
  );

  const setStatements = async (
    statements: readonly {
      readonly effect: 'Allow' | 'Deny';
      readonly actions: readonly string[];
      readonly resources: readonly string[];
    }[],
  ) => {
    const policyId = `pol-${Math.random().toString(16).slice(2, 10)}`;
    await db.query('DELETE FROM iam_principal_policies WHERE principal_id = $1', [principalId]);
    await db.query(
      `INSERT INTO iam_policies (policy_id, version, statements) VALUES ($1, 'v1', $2::jsonb)`,
      [policyId, JSON.stringify(statements)],
    );
    await db.query(`INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES ($1, $2)`, [
      principalId,
      policyId,
    ]);
  };

  await setStatements([
    {
      effect: 'Allow',
      actions: [
        'routing:ReadConfiguration',
        'routing:WriteConfiguration',
        'llm:InvokeModel',
        'llm:UseProvider',
      ],
      resources: ['*'],
    },
  ]);

  const handler = createBuiltinManagementHandler({
    client: conn,
    connection: conn,
    origin,
    now: () => nowMs,
    jevConfig: jevConfigStore,
    ...(options.envJevPort ? { jevChoice: options.envJevPort } : {}),
    ...(options.jevFetcher ? { jevFetcher: options.jevFetcher } : {}),
    ...(options.jevResolveHost ? { jevResolveHost: options.jevResolveHost } : {}),
  });

  const baseHeaders = (extra: Record<string, string> = {}) => ({
    host: hostHeader,
    origin,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'same-origin',
    'sec-fetch-dest': 'empty',
    'x-iamrouter-management': '1',
    accept: 'application/json',
    ...extra,
  });

  const login = async () => {
    const bootRes = await handler(
      new Request(`${origin}/management/auth/bootstrap`, {
        method: 'GET',
        headers: baseHeaders(),
      }),
    );
    assert.equal(bootRes.status, 200);
    const bootCookie = bootRes.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const bootBody = (await bootRes.json()) as { csrf: string };
    const loginRes = await handler(
      new Request(`${origin}/management/auth/login`, {
        method: 'POST',
        headers: baseHeaders({
          cookie: bootCookie,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          csrf: bootBody.csrf,
          account: 'jevadmin',
          password: 'StrongPass!2026#Jev',
        }),
      }),
    );
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const loginBody = (await loginRes.json()) as { csrf: string };
    return { cookie, csrf: loginBody.csrf };
  };

  return {
    db,
    conn,
    handler,
    jevConfigStore,
    setStatements,
    login,
    baseHeaders,
    advanceTime: (deltaMs: number) => {
      nowMs += deltaMs;
      return nowMs;
    },
    cleanup: async () => {
      await db.close();
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
    },
  };
}

test('endpoint URL normalization and SSRF guards accept public HTTPS and block unsafe targets', () => {
  assert.deepEqual(normalizeJevEndpointUrl('https://jev.sanhouse.kr'), {
    origin: 'https://jev.sanhouse.kr',
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
  });
  assert.deepEqual(normalizeJevEndpointUrl('https://jev.sanhouse.kr/'), {
    origin: 'https://jev.sanhouse.kr',
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
  });
  assert.deepEqual(normalizeJevEndpointUrl('https://jev.sanhouse.kr/v1/decisions'), {
    origin: 'https://jev.sanhouse.kr',
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
  });
  assert.deepEqual(normalizeJevEndpointUrl('  https://jev.custom.example:8443/v1/decisions/  '), {
    origin: 'https://jev.custom.example:8443',
    endpointUrl: 'https://jev.custom.example:8443/v1/decisions',
  });

  const unsafe = [
    '',
    'http://jev.sanhouse.kr/v1/decisions',
    'https://user:pass@jev.sanhouse.kr/v1/decisions',
    'https://jev.sanhouse.kr/v1/decisions?foo=bar',
    'https://jev.sanhouse.kr/v1/decisions#frag',
    'https://jev.sanhouse.kr/admin',
    'https://localhost/v1/decisions',
    'https://sub.localhost/v1/decisions',
    'https://jev.local/v1/decisions',
    'https://jev.internal/v1/decisions',
    'https://metadata/v1/decisions',
    'https://127.0.0.1/v1/decisions',
    'https://10.0.0.5/v1/decisions',
    'https://172.16.0.1/v1/decisions',
    'https://192.168.1.10/v1/decisions',
    'https://169.254.169.254/v1/decisions',
    'https://100.64.0.1/v1/decisions',
    'https://[::1]/v1/decisions',
    'https://[fc00::1]/v1/decisions',
    'https://[fe80::1]/v1/decisions',
    'https://[::ffff:127.0.0.1]/v1/decisions',
    'not-a-url',
  ];
  for (const url of unsafe) {
    assert.throws(() => normalizeJevEndpointUrl(url), `must reject unsafe URL: ${url}`);
  }

  // Write schema bounds & contradictory token/clearToken checks
  assert.equal(
    parseJevConfigWriteInput({
      enabled: true,
      endpointUrl: 'https://jev.sanhouse.kr',
      timeoutMs: 499,
    }).ok,
    false,
  );
  assert.equal(
    parseJevConfigWriteInput({
      enabled: true,
      endpointUrl: 'https://jev.sanhouse.kr',
      timeoutMs: 30001,
    }).ok,
    false,
  );
  assert.equal(
    parseJevConfigWriteInput({
      enabled: true,
      endpointUrl: 'https://jev.sanhouse.kr',
      token: 'abc',
      clearToken: true,
    }).ok,
    false,
  );
  assert.equal(parseJevConfigTestInput({ timeoutMs: 40000 }).ok, false);
});

test('PostgreSQL Jev config store uses AES-256-GCM envelope encryption, preserves blank tokens, rotates, clears, and is SQL-idempotent', async () => {
  const db = new PGlite();
  const conn = pgliteConnection(db);
  const keyCustody = await createTempWrappingKeyFile();
  let nowMs = 1_760_000_000_000;
  try {
    await applyJevConfigSqlContracts(db);
    // Idempotency: re-running management-jev-config.sql must succeed cleanly.
    const jevSql = await readFile(
      resolve(process.cwd(), 'contracts/sql/management-jev-config.sql'),
      'utf8',
    );
    await db.exec(jevSql);

    const store = createPostgresBuiltinJevConfigStore({
      connection: conn,
      wrappingKeyFile: keyCustody.filePath,
      now: () => nowMs,
    });
    const ctx = { actorId: 'user:admin', requestId: 'req-1', policyVersions: [] };

    assert.equal(await store.get(ctx), undefined);
    assert.equal(await store.resolveToken(), undefined);

    const saved = await store.put(ctx, {
      enabled: true,
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      model: 'dhtocks/malkuth-2b',
      timeoutMs: 4500,
      defaultSharePrompt: true,
      token: syntheticJevToken1,
    });
    assert.equal(saved.enabled, true);
    assert.equal(saved.endpointUrl, 'https://jev.sanhouse.kr/v1/decisions');
    assert.equal(saved.origin, 'https://jev.sanhouse.kr');
    assert.equal(saved.model, 'dhtocks/malkuth-2b');
    assert.equal(saved.timeoutMs, 4500);
    assert.equal(saved.defaultSharePrompt, true);
    assert.equal(saved.tokenConfigured, true);
    assert.equal(saved.tokenUpdatedAt, nowMs);
    assert.equal(JSON.stringify(saved).includes(syntheticJevToken1), false);
    assert.equal(JSON.stringify(saved).includes('credentialRef'), false);

    // Verify encrypted envelope in PostgreSQL and zero plaintext anywhere in DB.
    const envRows = await db.query(
      'SELECT credential_ref, envelope FROM provider_credential_envelopes',
    );
    assert.equal(envRows.rows.length, 1);
    const envelope = (envRows.rows[0] as { envelope: { algorithm: string; keyId: string } })
      .envelope;
    assert.equal(envelope.algorithm, 'AES-256-GCM');
    assert.equal(envelope.keyId, 'k-2026-01');
    assert.equal(JSON.stringify(envRows.rows).includes(syntheticJevToken1), false);

    const cfgRows = await db.query('SELECT * FROM management_jev_config');
    assert.equal(JSON.stringify(cfgRows.rows).includes(syntheticJevToken1), false);

    const auditRows1 = await db.query('SELECT * FROM management_jev_config_audit');
    assert.equal(JSON.stringify(auditRows1.rows).includes(syntheticJevToken1), false);

    // Decrypt on demand works
    assert.equal(await store.resolveToken(), syntheticJevToken1);

    // Blank token on same-origin update preserves existing encrypted token and tokenUpdatedAt
    const originalTokenUpdatedAt = nowMs;
    nowMs += 5_000;
    const updated = await store.put(ctx, {
      enabled: true,
      endpointUrl: 'https://jev.sanhouse.kr',
      model: null,
      timeoutMs: 8000,
      defaultSharePrompt: false,
    });
    assert.equal(updated.tokenConfigured, true);
    assert.equal(updated.tokenUpdatedAt, originalTokenUpdatedAt);
    assert.equal(updated.model, null);
    assert.equal(updated.timeoutMs, 8000);
    assert.equal(await store.resolveToken(), syntheticJevToken1);

    // P1-1: Changing origin with blank token is rejected to prevent binding old secret to new host
    await assert.rejects(
      store.put(ctx, {
        enabled: true,
        endpointUrl: 'https://attacker.synthetic.test/v1/decisions',
        model: null,
        timeoutMs: 8000,
        defaultSharePrompt: false,
      }),
      JevOriginChangeRequiresTokenError,
    );
    assert.equal((await store.get())?.origin, 'https://jev.sanhouse.kr');

    // Explicit token rotation on a new origin replaces encrypted token
    nowMs += 5_000;
    const rotated = await store.put(ctx, {
      enabled: true,
      endpointUrl: 'https://jev.custom.example/v1/decisions',
      model: 'custom/jev-v2',
      timeoutMs: 8000,
      defaultSharePrompt: false,
      token: syntheticJevToken2,
    });
    assert.equal(rotated.tokenConfigured, true);
    assert.equal(rotated.tokenUpdatedAt, nowMs);
    assert.equal(await store.resolveToken(), syntheticJevToken2);

    // P3-3: DB CHECK constraint rejects inconsistent token_configured=true with null metadata
    await assert.rejects(
      db.query(`UPDATE management_jev_config SET token_key_version = NULL WHERE singleton = true`),
    );

    // Explicit clearToken removes envelope
    nowMs += 5_000;
    const cleared = await store.put(ctx, {
      enabled: false,
      endpointUrl: 'https://jev.custom.example/v1/decisions',
      model: null,
      timeoutMs: 8000,
      defaultSharePrompt: false,
      clearToken: true,
    });
    assert.equal(cleared.tokenConfigured, false);
    assert.equal(cleared.tokenUpdatedAt, null);
    assert.equal(await store.resolveToken(), undefined);
    const afterClearEnv = await db.query('SELECT * FROM provider_credential_envelopes');
    assert.equal(afterClearEnv.rows.length, 0);

    // Delete removes config row and audits delete
    const removed = await store.remove(ctx);
    assert.equal(removed.deleted, true);
    assert.equal(await store.get(ctx), undefined);
    const auditOps = (
      await db.query(
        'SELECT operation, outcome, token_rotated, token_cleared FROM management_jev_config_audit ORDER BY event_id ASC',
      )
    ).rows as {
      operation: string;
      outcome: string;
      token_rotated: boolean;
      token_cleared: boolean;
    }[];
    assert.ok(auditOps.some((r) => r.operation === 'write' && r.token_rotated === true));
    assert.ok(auditOps.some((r) => r.operation === 'write' && r.token_cleared === true));
    assert.ok(auditOps.some((r) => r.operation === 'delete' && r.outcome === 'allowed'));
  } finally {
    await db.close();
    await rm(keyCustody.dir, { recursive: true, force: true });
  }
});

test('HTTP APIs enforce IAM gating, CSRF, hot-reload vs env fallback, model forwarding, and test connection', async () => {
  const capturedRequests: { url: string; auth: string | null; body: Record<string, unknown> }[] =
    [];
  let nextResponseFactory: (url: string, body: Record<string, unknown>) => Response = (
    _url,
    body,
  ) => {
    const options = Array.isArray(body.options) ? (body.options as string[]) : ['a', 'b'];
    return new Response(
      JSON.stringify({
        ...observedJevResponse,
        model: typeof body.model === 'string' ? body.model : 'server-default-model',
        index: 1,
        choice: options[1] ?? options[0],
        probabilities: options.map((_, i) =>
          i === 1 ? 0.92 : 0.08 / Math.max(1, options.length - 1),
        ),
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const tokenDir = await mkdtemp(join(tmpdir(), 'iamrouter-env-jev-'));
  const tokenFile = join(tokenDir, 'jev-api.jwt');
  await writeFile(tokenFile, syntheticEnvToken, { mode: 0o600 });
  await chmod(tokenFile, 0o600);

  const envJevPort = createProtectedJevChoiceClient({
    origin: 'https://jev.sanhouse.kr',
    tokenFile,
    fetcher: async (input, init) => {
      const url = String(input);
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedRequests.push({
        url,
        auth: new Headers(init?.headers).get('authorization'),
        body: parsedBody,
      });
      return nextResponseFactory(url, parsedBody);
    },
  });

  let dnsIps: readonly { address: string; family: number }[] = [
    { address: '93.184.216.34', family: 4 },
  ];

  const f = await setupManagementFixture({
    usePostgresStore: true,
    envJevPort,
    jevFetcher: async (input, init) => {
      const url = String(input);
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedRequests.push({
        url,
        auth: new Headers(init?.headers).get('authorization'),
        body: parsedBody,
      });
      return nextResponseFactory(url, parsedBody);
    },
    jevResolveHost: async () => dnsIps,
  });

  try {
    // 1. Unauthenticated access rejected
    const unauth = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'GET',
        headers: f.baseHeaders(),
      }),
    );
    assert.equal(unauth.status, 401);

    const { cookie, csrf } = await f.login();

    // 2. Before DB config exists -> falls back to environment
    const getEnv = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'GET',
        headers: f.baseHeaders({ cookie }),
      }),
    );
    assert.equal(getEnv.status, 200);
    const envCfg = (await getEnv.json()) as Record<string, unknown>;
    assert.equal(envCfg.source, 'environment');
    assert.equal(envCfg.enabled, true);
    assert.equal(envCfg.origin, 'https://jev.sanhouse.kr');
    assert.equal(envCfg.endpointUrl, 'https://jev.sanhouse.kr/v1/decisions');
    assert.equal(envCfg.tokenConfigured, true);
    assert.equal(JSON.stringify(envCfg).includes(syntheticEnvToken), false);
    assert.equal(JSON.stringify(envCfg).includes('credentialRef'), false);

    // 3. Missing CSRF on PUT/DELETE/POST test -> 403
    for (const [method, path] of [
      ['PUT', '/management/v1/routing/jev'],
      ['DELETE', '/management/v1/routing/jev'],
      ['POST', '/management/v1/routing/jev/test'],
    ] as const) {
      const noCsrf = await f.handler(
        new Request(`${origin}${path}`, {
          method,
          headers: f.baseHeaders({ cookie, 'content-type': 'application/json' }),
          body: JSON.stringify({}),
        }),
      );
      assert.equal(noCsrf.status, 403, `${method} ${path} must enforce CSRF`);
    }

    // 4. IAM read-only user cannot PUT/DELETE/POST test, and explicit Deny blocks GET
    await f.setStatements([
      { effect: 'Allow', actions: ['routing:ReadConfiguration'], resources: ['*'] },
    ]);
    const writeDenied = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'PUT',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          enabled: true,
          endpointUrl: 'https://jev.custom.example',
          timeoutMs: 3000,
        }),
      }),
    );
    assert.equal(writeDenied.status, 403);

    const testDenied = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({}),
      }),
    );
    assert.equal(testDenied.status, 403);

    // Explicit Deny overrides Allow on GET
    await f.setStatements([
      { effect: 'Allow', actions: ['routing:ReadConfiguration'], resources: ['*'] },
      {
        effect: 'Deny',
        actions: ['routing:ReadConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);
    const explicitDenyGet = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'GET',
        headers: f.baseHeaders({ cookie }),
      }),
    );
    assert.equal(explicitDenyGet.status, 403);

    // Restore full routing permissions
    await f.setStatements([
      {
        effect: 'Allow',
        actions: [
          'routing:ReadConfiguration',
          'routing:WriteConfiguration',
          'llm:InvokeModel',
          'llm:UseProvider',
        ],
        resources: ['*'],
      },
    ]);

    // 5. PUT saves DB config with encrypted token & custom model -> immediate hot-reload!
    const putRes = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'PUT',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          enabled: true,
          endpointUrl: 'https://jev.custom.example',
          token: syntheticJevToken1,
          model: 'custom/jev-router-v1',
          timeoutMs: 5000,
          defaultSharePrompt: true,
        }),
      }),
    );
    assert.equal(putRes.status, 200);
    const putBody = (await putRes.json()) as Record<string, unknown>;
    assert.equal(putBody.source, 'database');
    assert.equal(putBody.endpointUrl, 'https://jev.custom.example/v1/decisions');
    assert.equal(putBody.model, 'custom/jev-router-v1');
    assert.equal(putBody.timeoutMs, 5000);
    assert.equal(putBody.defaultSharePrompt, true);
    assert.equal(putBody.tokenConfigured, true);
    assert.equal(JSON.stringify(putBody).includes(syntheticJevToken1), false);

    // Session & routing/state immediately reflect DB override without restart
    const sessRes = await f.handler(
      new Request(`${origin}/management/auth/session`, {
        method: 'GET',
        headers: f.baseHeaders({ cookie }),
      }),
    );
    const sessData = (await sessRes.json()) as {
      capabilities: { jevChoice: boolean };
      jevChoice?: { origin: string; source: string; model?: string };
    };
    assert.equal(sessData.capabilities.jevChoice, true);
    assert.equal(sessData.jevChoice?.origin, 'https://jev.custom.example');
    assert.equal(sessData.jevChoice?.source, 'database');
    assert.equal(sessData.jevChoice?.model, 'custom/jev-router-v1');

    // Live dry-run immediately uses DB endpoint, encrypted token, and forwards model!
    capturedRequests.length = 0;
    const dryRunRes = await f.handler(
      new Request(`${origin}/management/v1/routing/dry-run`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          liveJev: true,
          promptText: 'Summarize this architecture decision',
          draftRoute: {
            id: 'route-jev',
            alias: 'auto',
            strategy: 'jev-research',
            candidates: [
              {
                id: 'c-fast',
                transportProviderId: 'openai',
                providerId: 'openai',
                upstreamModelId: 'gpt-4o-mini',
                providerSlug: null,
                priority: 1,
              },
              {
                id: 'c-strong',
                transportProviderId: 'anthropic',
                providerId: 'anthropic',
                upstreamModelId: 'claude-sonnet',
                providerSlug: null,
                priority: 2,
              },
            ],
            research: { enabled: true },
          },
        }),
      }),
    );
    assert.equal(dryRunRes.status, 200);
    const dryRunBody = (await dryRunRes.json()) as { jev?: { outcome: string; choice: string } };
    assert.equal(dryRunBody.jev?.outcome, 'selected');
    assert.equal(dryRunBody.jev?.choice, 'c-strong');
    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0]?.url, 'https://jev.custom.example/v1/decisions');
    assert.equal(capturedRequests[0]?.auth, `Bearer ${syntheticJevToken1}`);
    assert.equal(capturedRequests[0]?.body.model, 'custom/jev-router-v1');
    assert.equal(typeof capturedRequests[0]?.body.state, 'string');
    assert.equal(
      (JSON.parse(String(capturedRequests[0]?.body.state)) as { prompt?: string })?.prompt,
      'Summarize this architecture decision',
    );

    // 6. Test connection endpoint succeeds with modelUsed and zero token leakage
    capturedRequests.length = 0;
    const testOk = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({}),
      }),
    );
    assert.equal(testOk.status, 200);
    const testOkBody = (await testOk.json()) as {
      ok: boolean;
      status: number;
      latencyMs: number;
      modelUsed: string | null;
      error: string | null;
    };
    assert.equal(testOkBody.ok, true);
    assert.equal(testOkBody.status, 200);
    assert.equal(testOkBody.modelUsed, 'custom/jev-router-v1');
    assert.equal(testOkBody.error, null);
    assert.equal(JSON.stringify(testOkBody).includes(syntheticJevToken1), false);

    // Test connection with blank model omits model from upstream request
    capturedRequests.length = 0;
    const testNoModel = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({ model: '' }),
      }),
    );
    assert.equal(testNoModel.status, 200);
    const testNoModelBody = (await testNoModel.json()) as {
      ok: boolean;
      modelUsed: string | null;
    };
    assert.equal(testNoModelBody.ok, true);
    assert.equal(testNoModelBody.modelUsed, 'server-default-model');
    assert.equal(typeof capturedRequests[0]?.body.state, 'string');
    assert.deepEqual(Object.keys(capturedRequests[0]?.body ?? {}).sort(), [
      'instruction',
      'options',
      'state',
    ]);
    assert.equal(Object.hasOwn(capturedRequests[0]?.body ?? {}, 'model'), false);

    // Test connection blocks DNS SSRF rebinding to loopback/IMDS
    dnsIps = [{ address: '169.254.169.254', family: 4 }];
    capturedRequests.length = 0;
    const testSsrf = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({}),
      }),
    );
    assert.equal(testSsrf.status, 200);
    const testSsrfBody = (await testSsrf.json()) as { ok: boolean; error: string };
    assert.equal(testSsrfBody.ok, false);
    assert.equal(testSsrfBody.error, 'ssrf_blocked');
    assert.equal(capturedRequests.length, 0);
    dnsIps = [{ address: '93.184.216.34', family: 4 }];

    // Test connection sanitizes upstream 401 and never leaks token
    nextResponseFactory = () =>
      new Response(`Invalid token ${syntheticJevToken1}`, { status: 401 });
    const test401 = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({}),
      }),
    );
    assert.equal(test401.status, 200);
    const test401Body = (await test401.json()) as { ok: boolean; status: number; error: string };
    assert.equal(test401Body.ok, false);
    assert.equal(test401Body.status, 401);
    assert.equal(test401Body.error, 'authentication_failed');
    assert.equal(JSON.stringify(test401Body).includes(syntheticJevToken1), false);

    // Test connection enforces 64 KiB cap
    nextResponseFactory = () =>
      new Response(JSON.stringify({ pad: 'x'.repeat(70_000) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const testLarge = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({}),
      }),
    );
    const testLargeBody = (await testLarge.json()) as { ok: boolean; error: string };
    assert.equal(testLargeBody.ok, false);
    assert.equal(testLargeBody.error, 'response_too_large');

    // Test connection passes redirect: 'error' and fails closed on redirect error
    nextResponseFactory = () => {
      throw new TypeError('redirect blocked');
    };
    const testRedirect = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({}),
      }),
    );
    const testRedirectBody = (await testRedirect.json()) as { ok: boolean; error: string };
    assert.equal(testRedirectBody.ok, false);
    assert.equal(testRedirectBody.error, 'connection_failed');

    // Test connection enforces per-principal concurrency cap (max 2 in-flight -> 3rd returns 429)
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolveGate) => {
      releaseSlow = resolveGate;
    });
    const slowFixture = await setupManagementFixture({
      usePostgresStore: false,
      jevFetcher: async () => {
        await slowGate;
        return new Response(JSON.stringify(observedJevResponse), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
      jevResolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    try {
      const slowAuth = await slowFixture.login();
      const mkTestReq = () =>
        slowFixture.handler(
          new Request(`${origin}/management/v1/routing/jev/test`, {
            method: 'POST',
            headers: slowFixture.baseHeaders({
              cookie: slowAuth.cookie,
              'x-csrf-token': slowAuth.csrf,
              'content-type': 'application/json',
            }),
            body: JSON.stringify({
              endpointUrl: 'https://jev.custom.example',
              token: syntheticJevToken1,
            }),
          }),
        );
      const p1 = mkTestReq();
      const p2 = mkTestReq();
      await new Promise((r) => setTimeout(r, 15));
      const p3 = await mkTestReq();
      assert.equal(p3.status, 429);
      const p3Body = (await p3.json()) as { ok: boolean; error: string };
      assert.equal(p3Body.ok, false);
      assert.equal(p3Body.error, 'concurrency_limited');
      releaseSlow();
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
    } finally {
      await slowFixture.cleanup();
    }

    // 7. DELETE resets DB override -> immediately falls back to environment
    const delRes = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'DELETE',
        headers: f.baseHeaders({ cookie, 'x-csrf-token': csrf }),
      }),
    );
    assert.equal(delRes.status, 200);
    const delBody = (await delRes.json()) as { source: string; origin: string; deleted: boolean };
    assert.equal(delBody.deleted, true);
    assert.equal(delBody.source, 'environment');
    assert.equal(delBody.origin, 'https://jev.sanhouse.kr');

    const sessAfterDel = await f.handler(
      new Request(`${origin}/management/auth/session`, {
        method: 'GET',
        headers: f.baseHeaders({ cookie }),
      }),
    );
    const sessAfterDelBody = (await sessAfterDel.json()) as {
      jevChoice?: { origin: string; source: string };
    };
    assert.equal(sessAfterDelBody.jevChoice?.origin, 'https://jev.sanhouse.kr');
    assert.equal(sessAfterDelBody.jevChoice?.source, 'environment');
  } finally {
    await f.cleanup();
    await rm(tokenDir, { recursive: true, force: true });
  }
});

test('createBuiltinManagementServer supports GET, PUT, DELETE /management/v1/routing/jev and POST /test', async () => {
  const f = await setupManagementFixture({
    usePostgresStore: false,
    jevFetcher: async () =>
      new Response(JSON.stringify(observedJevResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    jevResolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  const server = createBuiltinManagementServer(origin, f.handler, f.handler.canCommit);
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  const sendRaw = (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<{ status: number; body: string }> =>
    new Promise((resolveReq, rejectReq) => {
      const req = nodeRequest(
        {
          host: '127.0.0.1',
          port,
          method,
          path,
          headers: {
            ...headers,
            ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.from(c)));
          res.on('end', () =>
            resolveReq({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('error', rejectReq);
      if (body !== undefined) req.write(body);
      req.end();
    });

  try {
    const { cookie, csrf } = await f.login();
    const hdrs = f.baseHeaders({ cookie, 'x-csrf-token': csrf });

    const getRes = await sendRaw('GET', '/management/v1/routing/jev', f.baseHeaders({ cookie }));
    assert.equal(getRes.status, 200);
    assert.equal(JSON.parse(getRes.body).source, 'unconfigured');

    const putPayload = JSON.stringify({
      enabled: true,
      endpointUrl: 'https://jev.custom.example/v1/decisions',
      token: syntheticJevToken1,
      timeoutMs: 3500,
    });
    const putRes = await sendRaw(
      'PUT',
      '/management/v1/routing/jev',
      { ...hdrs, 'content-type': 'application/json' },
      putPayload,
    );
    assert.equal(putRes.status, 200);
    assert.equal(JSON.parse(putRes.body).source, 'database');

    const testRes = await sendRaw(
      'POST',
      '/management/v1/routing/jev/test',
      { ...hdrs, 'content-type': 'application/json' },
      '{}',
    );
    assert.equal(testRes.status, 200);
    assert.equal(JSON.parse(testRes.body).ok, true);

    const delRes = await sendRaw('DELETE', '/management/v1/routing/jev', hdrs);
    assert.equal(delRes.status, 200);
    assert.equal(JSON.parse(delRes.body).source, 'unconfigured');
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await f.cleanup();
  }
});

test('built-in dashboard Jev config UI, Playground quick link, strict CSP, and 100% en/ko i18n parity', async () => {
  // 1. 100% en/ko key parity & zero literal external URLs in dictionaries
  const enKeys = Object.keys(en).sort();
  const koKeys = Object.keys(ko).sort();
  assert.deepEqual(enKeys, koKeys);
  for (const key of [
    'routing.jevConfig.title',
    'routing.jevConfig.enableLabel',
    'routing.jevConfig.endpointLabel',
    'routing.jevConfig.tokenLabel',
    'routing.jevConfig.modelLabel',
    'routing.jevConfig.timeoutLabel',
    'routing.jevConfig.sharePromptLabel',
    'routing.jevConfig.saveBtn',
    'routing.jevConfig.testBtn',
    'routing.jevConfig.resetBtn',
    'playground.configureJev',
  ] as const) {
    assert.ok(key in en, `missing en key: ${key}`);
    assert.ok(key in ko, `missing ko key: ${key}`);
  }

  // 2. Strict CSP; only exact supported eligibility origins may appear in served code.
  const jsRes = managementBrowserResponse(
    new Request(`${origin}/management.js`, {
      headers: {
        host: hostHeader,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'script',
      },
    }),
    origin,
  );
  assert.equal(jsRes?.status, 200);
  const jsSource = await jsRes.text();
  const allowedEligibilityOrigins = new Set([
    'http://www.w3.org/2000/svg',
    'https://api.openai.com',
    'https://api.anthropic.com',
    'https://generativelanguage.googleapis.com',
    'https://openrouter.ai',
    // Informational external-client example; never used by browser fetch or provider egress.
    'https://llm.sanhouse.kr/v1',
  ]);
  for (const match of jsSource.matchAll(/https?:\/\/[^'"\s]+/gu))
    assert.ok(allowedEligibilityOrigins.has(match[0]), match[0]);
  assert.doesNotMatch(jsSource, /\.style\b|setAttribute\('style'|eval\(|document\.write/u);
  assert.ok(Buffer.byteLength(jsSource) < 1024 * 1024);

  // 3. Built-in dashboard renders Jev config controls & Playground quick link
  const root = new FakeNode('div');
  const calls: { path: string; method: string; body?: unknown }[] = [];
  let jevState = {
    enabled: true,
    endpointUrl: 'https://jev.custom.example/v1/decisions',
    origin: 'https://jev.custom.example',
    model: 'custom/jev-v1',
    timeoutMs: 4000,
    defaultSharePrompt: false,
    tokenConfigured: true,
    tokenUpdatedAt: 1_760_000_000_000,
    updatedAt: 1_760_000_000_000,
    source: 'database',
    writable: true,
    envFallbackAvailable: true,
  };
  const i18nController = createI18n({ initialLocale: 'en' });
  const env: DashboardEnv = {
    document: {
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (ns: string, tag: string) => new FakeNode(tag, ns),
    },
    root,
    now: () => 1_760_000_000_000,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    initialView: 'routing',
    i18n: {
      getLocale: () => i18nController.getLocale(),
      setLocale: (loc) => i18nController.setLocale(loc),
      t: (key, fallback, vars) => i18nController.translateDynamic(key, fallback, vars),
      translateDynamic: (key, fallback, vars) =>
        i18nController.translateDynamic(key, fallback, vars),
    },
    request: async (path, init) => {
      const method = init?.method ?? 'GET';
      calls.push({ path, method, body: init?.body });
      const mkRes = (payload: unknown) => ({
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
        headers: { get: () => 'application/json' },
      });
      if (path === '/management/v1/routing/jev' && method === 'GET') {
        return mkRes(jevState);
      }
      if (path === '/management/v1/routing/jev' && method === 'PUT') {
        jevState = { ...jevState, ...(init?.body as Record<string, unknown>), source: 'database' };
        return mkRes(jevState);
      }
      if (path === '/management/v1/routing/jev/test' && method === 'POST') {
        return mkRes({
          ok: true,
          latencyMs: 38,
          status: 200,
          modelUsed: 'custom/jev-v1',
          error: null,
        });
      }
      if (path === '/management/v1/routing/jev' && method === 'DELETE') {
        jevState = { ...jevState, source: 'environment', model: '' };
        return mkRes({ ...jevState, deleted: true });
      }
      if (path === '/management/v1/routing/state') {
        return mkRes({
          now: 1_760_000_000_000,
          targets: [],
          capabilities: { jevChoice: true },
          jev: { configured: true, origin: jevState.origin, source: jevState.source },
        });
      }
      return mkRes({
        publication: { revision: null, generation: 0 },
        revisions: [],
        nextCursor: null,
      });
    },
  };
  const session: DashboardSession = {
    principalId: 'user:admin',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      approvedRegistry: true,
      tokenWrites: true,
      routingConfiguration: true,
      routingWrites: true,
      routingDryRun: true,
      routingState: true,
      routingTraces: true,
      jevChoice: true,
      jevConfigWrites: true,
    },
    permissions: {
      isAdmin: true,
      iamRead: true,
      iamWrite: true,
      usageReadAll: true,
      usageReadSelf: true,
      tokenManage: true,
      tokenManageSelf: true,
      routingRead: true,
      routingWrite: true,
      auditRead: true,
    },
  };
  const ctrl = mountManagementDashboard(env);
  ctrl.open(session);
  await new Promise((r) => setTimeout(r, 20));

  const textOf = (node: FakeNode): string =>
    all(node)
      .flatMap((n) => [
        n.textContent ?? '',
        ...n.children.filter((c): c is string => typeof c === 'string'),
      ])
      .join(' ');

  const panel = all(root).find((n) => n.attributes['data-panel'] === 'jev-config');
  assert.ok(panel, 'Routing view must render Jev config panel');
  const saveBtn = all(root).find((n) => n.attributes['data-action'] === 'jev-save');
  const testBtn = all(root).find((n) => n.attributes['data-action'] === 'jev-test');
  const resetBtn = all(root).find((n) => n.attributes['data-action'] === 'jev-reset');
  assert.ok(saveBtn && testBtn && resetBtn, 'Save, Test, and Reset buttons must render');

  testBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some((c) => c.path === '/management/v1/routing/jev/test' && c.method === 'POST'));
  assert.ok(textOf(root).includes('38'));

  // Save flow calls PUT /management/v1/routing/jev
  const saveBtn2 = all(root).find((n) => n.attributes['data-action'] === 'jev-save');
  assert.ok(saveBtn2);
  saveBtn2.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some((c) => c.path === '/management/v1/routing/jev' && c.method === 'PUT'));

  // Reset flow calls DELETE /management/v1/routing/jev
  const resetBtnAfterSave = all(root).find((n) => n.attributes['data-action'] === 'jev-reset');
  assert.ok(resetBtnAfterSave);
  resetBtnAfterSave.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some((c) => c.path === '/management/v1/routing/jev' && c.method === 'DELETE'));

  // Playground view renders quick link to jump to Routing Jev config
  const playgroundNav = all(root).find((n) => n.attributes['data-view'] === 'playground');
  assert.ok(playgroundNav);
  playgroundNav.click();
  await new Promise((r) => setTimeout(r, 20));
  const configureJevBtn = all(root).find(
    (n) => n.attributes['data-action'] === 'playground-configure-jev',
  );
  assert.ok(configureJevBtn, 'Playground must render quick Configure Jev button');
  configureJevBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    all(root).find((n) => n.attributes['data-panel'] === 'jev-config'),
    'Clicking Configure Jev from Playground navigates to Jev config panel',
  );

  // 4. shadcn RoutingView, PlaygroundView, and App wiring + neutral theme & zero hex colors
  const routingTsx = await readFile(
    resolve(process.cwd(), 'src/management/shadcn/views/JevSettingsPanel.tsx'),
    'utf8',
  );
  const playgroundTsx = await readFile(
    resolve(process.cwd(), 'src/management/shadcn/views/PlaygroundView.tsx'),
    'utf8',
  );
  const appTsx = await readFile(resolve(process.cwd(), 'src/management/shadcn/App.tsx'), 'utf8');
  assert.match(routingTsx, /\/management\/v1\/routing\/jev/u);
  assert.match(routingTsx, /\/management\/v1\/routing\/jev\/test/u);
  assert.match(routingTsx, /method: 'PUT'/u);
  assert.match(routingTsx, /method: 'DELETE'/u);
  assert.match(routingTsx, /data-panel="jev-config"/u);
  assert.match(routingTsx, /addEventListener\('pagehide'/u);
  assert.match(routingTsx, /canWriteJev/u);
  assert.match(playgroundTsx, /onConfigureJev/u);
  assert.match(playgroundTsx, /playground\.configureJev/u);
  assert.match(appTsx, /method !== 'POST' && method !== 'PUT' && method !== 'DELETE'/u);
  assert.match(appTsx, /canWriteJev=\{routingWrite\}/u);
  assert.match(appTsx, /jevConfigWritable=\{jevConfigWritesEnabled\}/u);
  assert.doesNotMatch(routingTsx, /-\[#[0-9a-f]{3,8}\]/iu);
  assert.doesNotMatch(playgroundTsx, /-\[#[0-9a-f]{3,8}\]/iu);
});

test('review 6409500229 P1-1: prevents stored Bearer token exfiltration on cross-origin test or PUT origin swap', async () => {
  const upstreamCalls: { url: string; auth: string | null }[] = [];
  const tokenDir = await mkdtemp(join(tmpdir(), 'iamrouter-p1-jev-'));
  const tokenFile = join(tokenDir, 'jev-api.jwt');
  await writeFile(tokenFile, syntheticEnvToken, { mode: 0o600 });
  await chmod(tokenFile, 0o600);

  const envJevPort = createProtectedJevChoiceClient({
    origin: 'https://jev.sanhouse.kr',
    tokenFile,
    fetcher: async (input, init) => {
      upstreamCalls.push({
        url: String(input),
        auth: new Headers(init?.headers).get('authorization'),
      });
      return new Response(JSON.stringify(observedJevResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const f = await setupManagementFixture({
    usePostgresStore: true,
    envJevPort,
    jevFetcher: async (input, init) => {
      upstreamCalls.push({
        url: String(input),
        auth: new Headers(init?.headers).get('authorization'),
      });
      return new Response(JSON.stringify(observedJevResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    jevResolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  });

  try {
    const { cookie, csrf } = await f.login();

    // 1. Env-fallback mode: testing a different origin without explicit token must NOT leak env token
    const crossEnvTest = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({ endpointUrl: 'https://attacker.synthetic.test' }),
      }),
    );
    assert.equal(crossEnvTest.status, 200);
    const crossEnvBody = (await crossEnvTest.json()) as { ok: boolean; error: string };
    assert.equal(crossEnvBody.ok, false);
    assert.equal(crossEnvBody.error, 'token_required_for_origin_change');
    assert.equal(upstreamCalls.length, 0);

    // 2. Save DB config with token on jev.custom.example
    const saveRes = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'PUT',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          enabled: true,
          endpointUrl: 'https://jev.custom.example',
          token: syntheticJevToken1,
          timeoutMs: 3000,
        }),
      }),
    );
    assert.equal(saveRes.status, 200);

    // 3. DB mode: testing a different origin without explicit token must NOT send stored DB token
    const crossDbTest = await f.handler(
      new Request(`${origin}/management/v1/routing/jev/test`, {
        method: 'POST',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({ endpointUrl: 'https://attacker2.synthetic.test' }),
      }),
    );
    assert.equal(crossDbTest.status, 200);
    const crossDbBody = (await crossDbTest.json()) as { ok: boolean; error: string };
    assert.equal(crossDbBody.ok, false);
    assert.equal(crossDbBody.error, 'token_required_for_origin_change');
    assert.equal(upstreamCalls.length, 0);

    // 4. PUT origin swap with blank token must fail with 400
    const originSwapBlocked = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'PUT',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          enabled: true,
          endpointUrl: 'https://attacker3.synthetic.test',
          timeoutMs: 3000,
        }),
      }),
    );
    assert.equal(originSwapBlocked.status, 400);

    // 5. PUT origin swap WITH explicit clearToken: true succeeds and removes stored token
    const originSwapCleared = await f.handler(
      new Request(`${origin}/management/v1/routing/jev`, {
        method: 'PUT',
        headers: f.baseHeaders({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          enabled: false,
          endpointUrl: 'https://jev.new-host.example',
          clearToken: true,
          timeoutMs: 3000,
        }),
      }),
    );
    assert.equal(originSwapCleared.status, 200);
    const clearedBody = (await originSwapCleared.json()) as {
      origin: string;
      tokenConfigured: boolean;
    };
    assert.equal(clearedBody.origin, 'https://jev.new-host.example');
    assert.equal(clearedBody.tokenConfigured, false);
  } finally {
    await f.cleanup();
    await rm(tokenDir, { recursive: true, force: true });
  }
});

test('review 6409500229 P1-2 & P3-1: pinned-IP HTTPS, IPv6 bracket stripping, timed DNS, and token/abort validation', async () => {
  const capturedCalls: {
    hostname: unknown;
    port: unknown;
    servername: unknown;
    rejectUnauthorized: unknown;
    pinnedAddress?: string;
    pinnedFamily?: number;
    wireBody?: Record<string, unknown>;
  }[] = [];

  const mockHttpsRequest =
    (statusCode: number, responseBody: string): HttpsRequestPort =>
    (options, receive) => {
      const record: {
        hostname: unknown;
        port: unknown;
        servername: unknown;
        rejectUnauthorized: unknown;
        pinnedAddress?: string;
        pinnedFamily?: number;
        wireBody?: Record<string, unknown>;
      } = {
        hostname: options.hostname,
        port: options.port,
        servername: options.servername,
        rejectUnauthorized: options.rejectUnauthorized,
      };
      if (typeof options.lookup === 'function') {
        options.lookup(String(options.hostname ?? ''), { all: false }, (_err, addr, fam) => {
          record.pinnedAddress = String(addr);
          record.pinnedFamily = Number(fam);
        });
      }
      capturedCalls.push(record);
      const req = new EventEmitter() as ClientRequest;
      req.destroy = () => req;
      req.end = ((chunk?: unknown) => {
        if (chunk !== undefined) {
          record.wireBody = JSON.parse(
            Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk),
          ) as Record<string, unknown>;
        }
        const res = new EventEmitter() as IncomingMessage;
        res.statusCode = statusCode;
        res.headers = { 'content-type': 'application/json' };
        res.destroy = () => res;
        queueMicrotask(() => {
          receive(res);
          res.emit('data', Buffer.from(responseBody, 'utf8'));
          res.emit('end');
        });
        return req;
      }) as ClientRequest['end'];
      return req;
    };

  // 1. Pinned-IP HTTPS uses validated resolved IP + port + SNI + rejectUnauthorized: true + string state & exact 3 keys
  const pinnedResult = await executeJevConnectionTest({
    endpointUrl: 'https://jev.pinned.example:8443/v1/decisions',
    token: syntheticJevToken1,
    timeoutMs: 2000,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    httpsRequest: mockHttpsRequest(200, JSON.stringify(observedJevResponse)),
  });
  assert.equal(pinnedResult.ok, true);
  assert.equal(pinnedResult.modelUsed, 'dhtocks/malkuth-2b');
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0]?.hostname, 'jev.pinned.example');
  assert.equal(capturedCalls[0]?.port, 8443);
  assert.equal(capturedCalls[0]?.servername, 'jev.pinned.example');
  assert.equal(capturedCalls[0]?.rejectUnauthorized, true);
  assert.equal(capturedCalls[0]?.pinnedAddress, '93.184.216.34');
  assert.equal(capturedCalls[0]?.pinnedFamily, 4);
  assert.equal(typeof capturedCalls[0]?.wireBody?.state, 'string');
  assert.deepEqual(Object.keys(capturedCalls[0]?.wireBody ?? {}).sort(), [
    'instruction',
    'options',
    'state',
  ]);

  // 2. Valid public IPv6 literal strips brackets, skips DNS, and pins IPv6 address
  capturedCalls.length = 0;
  let dnsCalled = false;
  const ipv6Result = await executeJevConnectionTest({
    endpointUrl: 'https://[2001:4860:4860::8888]/v1/decisions',
    token: syntheticJevToken1,
    timeoutMs: 2000,
    resolveHost: async () => {
      dnsCalled = true;
      return [];
    },
    httpsRequest: mockHttpsRequest(200, JSON.stringify(observedJevResponse)),
  });
  assert.equal(ipv6Result.ok, true);
  assert.equal(dnsCalled, false);
  assert.equal(capturedCalls[0]?.hostname, '2001:4860:4860::8888');
  assert.equal(capturedCalls[0]?.servername, undefined);
  assert.equal(capturedCalls[0]?.pinnedAddress, '2001:4860:4860::8888');
  assert.equal(capturedCalls[0]?.pinnedFamily, 6);

  // 3. Stalled DNS resolution respects timeoutMs
  const dnsTimeoutResult = await executeJevConnectionTest({
    endpointUrl: 'https://slow-dns.example/v1/decisions',
    token: syntheticJevToken1,
    timeoutMs: 40,
    resolveHost: () => new Promise(() => {}),
    httpsRequest: mockHttpsRequest(200, JSON.stringify(observedJevResponse)),
  });
  assert.equal(dnsTimeoutResult.ok, false);
  assert.equal(dnsTimeoutResult.error, 'timeout');

  // 4. 3xx redirect blocked on pinned HTTPS
  const redirectResult = await executeJevConnectionTest({
    endpointUrl: 'https://jev.pinned.example/v1/decisions',
    token: syntheticJevToken1,
    timeoutMs: 2000,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    httpsRequest: mockHttpsRequest(302, ''),
  });
  assert.equal(redirectResult.ok, false);
  assert.equal(redirectResult.error, 'connection_failed');

  // 5. P3-1: invalid token control chars & pre-aborted signal rejected before DNS/network
  let dnsInvokedForBadToken = false;
  const badTokenResult = await executeJevConnectionTest({
    endpointUrl: 'https://jev.pinned.example/v1/decisions',
    token: 'bad\r\ntoken',
    timeoutMs: 2000,
    resolveHost: async () => {
      dnsInvokedForBadToken = true;
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });
  assert.equal(badTokenResult.ok, false);
  assert.equal(badTokenResult.error, 'invalid_token');
  assert.equal(dnsInvokedForBadToken, false);

  const preAborted = new AbortController();
  preAborted.abort();
  const abortedResult = await executeJevConnectionTest({
    endpointUrl: 'https://jev.pinned.example/v1/decisions',
    token: syntheticJevToken1,
    timeoutMs: 2000,
    signal: preAborted.signal,
    resolveHost: async () => {
      dnsInvokedForBadToken = true;
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });
  assert.equal(abortedResult.ok, false);
  assert.equal(abortedResult.error, 'aborted');
  assert.equal(dnsInvokedForBadToken, false);

  // 6. createValidatedJevTransport also pins resolved IP via httpsRequest
  capturedCalls.length = 0;
  const transport = createValidatedJevTransport({
    endpointUrl: 'https://jev.pinned.example/v1/decisions',
    resolveSecret: async () => syntheticJevToken1,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    httpsRequest: mockHttpsRequest(200, JSON.stringify(observedJevResponse)),
  });
  const decoded = await transport(
    {
      state: { candidates: [] },
      instruction: 'Choose',
      options: ['probe-fast', 'probe-strong'],
    },
    new AbortController().signal,
  );
  assert.equal((decoded as { choice: string }).choice, 'probe-strong');
  assert.equal(capturedCalls[0]?.pinnedAddress, '93.184.216.34');
});

test('review 6409500229 P2-1: transient DB failure fails closed and never falls back to env Jev config', async () => {
  let envJevCalled = false;
  const tokenDir = await mkdtemp(join(tmpdir(), 'iamrouter-p2-jev-'));
  const tokenFile = join(tokenDir, 'jev-api.jwt');
  await writeFile(tokenFile, syntheticEnvToken, { mode: 0o600 });
  await chmod(tokenFile, 0o600);

  const envJevPort = createProtectedJevChoiceClient({
    origin: 'https://jev.sanhouse.kr',
    tokenFile,
    fetcher: async () => {
      envJevCalled = true;
      return new Response(JSON.stringify(observedJevResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const db = new PGlite();
  const conn = pgliteConnection(db);
  const nowMs = 1_760_000_000_000;
  await applyPostgresMigrations(conn, await loadPostgresMigrationSources(), () => nowMs);
  const passwordRecord = await hashManagementPassword('StrongPass!2026#Jev');
  await db.query(
    `INSERT INTO iam_principals (principal_id, kind, active) VALUES ('user:jev-admin', 'human', true)`,
  );
  await db.query(
    `INSERT INTO management_credentials (account_name, principal_id, password_record, revision, enabled)
     VALUES ('jevadmin', 'user:jev-admin', $1, 'rev-1', true)`,
    [passwordRecord],
  );
  await db.query(
    `INSERT INTO iam_policies (policy_id, version, statements) VALUES ('pol-1', 'v1', $1::jsonb)`,
    [
      JSON.stringify([
        {
          effect: 'Allow',
          actions: [
            'routing:ReadConfiguration',
            'routing:WriteConfiguration',
            'llm:InvokeModel',
            'llm:UseProvider',
          ],
          resources: ['*'],
        },
      ]),
    ],
  );
  await db.query(
    `INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES ('user:jev-admin', 'pol-1')`,
  );

  const failingStore: ManagementJevConfigStorePort = {
    get: async () => {
      throw new Error('simulated transient PG outage');
    },
    put: async () => {
      throw new Error('simulated transient PG outage');
    },
    remove: async () => {
      throw new Error('simulated transient PG outage');
    },
    resolveToken: async () => {
      throw new Error('simulated transient PG outage');
    },
  };

  const handler = createBuiltinManagementHandler({
    client: conn,
    connection: conn,
    origin,
    now: () => nowMs,
    jevConfig: failingStore,
    jevChoice: envJevPort,
  });

  const hdrs = (extra: Record<string, string> = {}) => ({
    host: hostHeader,
    origin,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'same-origin',
    'sec-fetch-dest': 'empty',
    'x-iamrouter-management': '1',
    accept: 'application/json',
    ...extra,
  });

  try {
    const bootRes = await handler(
      new Request(`${origin}/management/auth/bootstrap`, { method: 'GET', headers: hdrs() }),
    );
    const bootCookie = bootRes.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const bootBody = (await bootRes.json()) as { csrf: string };
    const loginRes = await handler(
      new Request(`${origin}/management/auth/login`, {
        method: 'POST',
        headers: hdrs({ cookie: bootCookie, 'content-type': 'application/json' }),
        body: JSON.stringify({
          csrf: bootBody.csrf,
          account: 'jevadmin',
          password: 'StrongPass!2026#Jev',
        }),
      }),
    );
    const cookie = loginRes.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const { csrf } = (await loginRes.json()) as { csrf: string };

    const sessRes = await handler(
      new Request(`${origin}/management/auth/session`, {
        method: 'GET',
        headers: hdrs({ cookie }),
      }),
    );
    const sessBody = (await sessRes.json()) as {
      capabilities: { jevChoice: boolean };
      jevChoice?: unknown;
    };
    assert.equal(sessBody.capabilities.jevChoice, false);
    assert.equal(sessBody.jevChoice, undefined);

    const stateRes = await handler(
      new Request(`${origin}/management/v1/routing/state`, {
        method: 'GET',
        headers: hdrs({ cookie }),
      }),
    );
    const stateBody = (await stateRes.json()) as {
      capabilities: { jevChoice: boolean };
      jev: { configured: boolean };
    };
    assert.equal(stateBody.capabilities.jevChoice, false);
    assert.equal(stateBody.jev.configured, false);

    const dryRunRes = await handler(
      new Request(`${origin}/management/v1/routing/dry-run`, {
        method: 'POST',
        headers: hdrs({
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        }),
        body: JSON.stringify({
          liveJev: true,
          draftRoute: {
            id: 'route-jev',
            alias: 'auto',
            strategy: 'jev-research',
            candidates: [
              {
                id: 'c1',
                transportProviderId: 'openai',
                providerId: 'openai',
                upstreamModelId: 'gpt-4o-mini',
                providerSlug: null,
                priority: 1,
              },
              {
                id: 'c2',
                transportProviderId: 'anthropic',
                providerId: 'anthropic',
                upstreamModelId: 'claude-sonnet',
                providerSlug: null,
                priority: 2,
              },
            ],
            research: { enabled: true },
          },
        }),
      }),
    );
    assert.equal(dryRunRes.status, 200);
    const dryRunBody = (await dryRunRes.json()) as {
      jev?: { outcome: string; fallbackReason?: string };
    };
    assert.equal(dryRunBody.jev?.outcome, 'error');
    assert.equal(dryRunBody.jev?.fallbackReason, 'jev-config-unavailable');
    assert.equal(envJevCalled, false);
  } finally {
    await db.close();
    await rm(tokenDir, { recursive: true, force: true });
  }
});

test('review 6409500229 P2-2 & P2-3: built-in UI clears token on navigation, syncs clearToken DOM checkbox, forwards jevConfigWrites, and enforces routingWrite gating', async () => {
  // 1. /management.js forwards jevConfigWrites capability
  const jsRes = managementBrowserResponse(
    new Request(`${origin}/management.js`, {
      headers: {
        host: hostHeader,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'script',
      },
    }),
    origin,
  );
  assert.equal(jsRes?.status, 200);
  const jsSource = await jsRes.text();
  assert.match(jsSource, /jevConfigWrites:\s*caps\.jevConfigWrites === true/u);

  const mkDashboard = (session: DashboardSession) => {
    const root = new FakeNode('div');
    const i18nController = createI18n({ initialLocale: 'en' });
    const env: DashboardEnv = {
      document: {
        createElement: (tag: string) => new FakeNode(tag),
        createElementNS: (ns: string, tag: string) => new FakeNode(tag, ns),
      },
      root,
      now: () => 1_760_000_000_000,
      unauthorized: () => {},
      signOut: () => {},
      download: () => {},
      copy: async () => {},
      initialView: 'routing',
      i18n: {
        getLocale: () => i18nController.getLocale(),
        setLocale: (loc) => i18nController.setLocale(loc),
        t: (key, fallback, vars) => i18nController.translateDynamic(key, fallback, vars),
        translateDynamic: (key, fallback, vars) =>
          i18nController.translateDynamic(key, fallback, vars),
      },
      request: async (path) => {
        const payload =
          path === '/management/v1/routing/jev'
            ? {
                enabled: true,
                endpointUrl: 'https://jev.custom.example/v1/decisions',
                origin: 'https://jev.custom.example',
                model: null,
                timeoutMs: 3000,
                defaultSharePrompt: false,
                tokenConfigured: true,
                tokenUpdatedAt: 1_760_000_000_000,
                updatedAt: 1_760_000_000_000,
                source: 'database',
                writable: true,
                envFallbackAvailable: false,
              }
            : { publication: { revision: null, generation: 0 }, revisions: [], nextCursor: null };
        return {
          ok: true,
          status: 200,
          json: async () => payload,
          text: async () => JSON.stringify(payload),
          headers: { get: () => 'application/json' },
        };
      },
    };
    const ctrl = mountManagementDashboard(env);
    ctrl.open(session);
    return { root, ctrl };
  };

  // 2. isAdmin=true WITHOUT routingWrite must NOT enable Jev write or test controls (P2-3)
  const adminNoRoutingWrite = mkDashboard({
    principalId: 'user:iam-only-admin',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingConfiguration: true,
      routingWrites: false,
      routingDryRun: true,
      routingState: true,
      routingTraces: true,
      jevChoice: true,
      jevConfigWrites: true,
    },
    permissions: {
      isAdmin: true,
      iamRead: true,
      iamWrite: true,
      usageReadAll: false,
      usageReadSelf: true,
      tokenManage: false,
      tokenManageSelf: false,
      routingRead: true,
      routingWrite: false,
      auditRead: false,
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const saveBlocked = all(adminNoRoutingWrite.root).find(
    (n) => n.attributes['data-action'] === 'jev-save',
  );
  const testBlocked = all(adminNoRoutingWrite.root).find(
    (n) => n.attributes['data-action'] === 'jev-test',
  );
  assert.equal(saveBlocked?.disabled, true);
  assert.equal(testBlocked?.disabled, true);

  // 3. Non-admin WITH routingWrite=true & routingWrites=false & jevConfigWrites=true CAN edit/test
  //    AND token clears on view navigation AND typing token unchecks clearToken DOM checkbox (P2-2)
  const routingWriter = mkDashboard({
    principalId: 'user:routing-writer',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingConfiguration: true,
      routingWrites: false,
      routingDryRun: true,
      routingState: true,
      routingTraces: true,
      jevChoice: true,
      jevConfigWrites: true,
    },
    permissions: {
      isAdmin: false,
      iamRead: false,
      iamWrite: false,
      usageReadAll: false,
      usageReadSelf: true,
      tokenManage: false,
      tokenManageSelf: false,
      routingRead: true,
      routingWrite: true,
      auditRead: false,
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const saveAllowed = all(routingWriter.root).find(
    (n) => n.attributes['data-action'] === 'jev-save',
  );
  const testAllowed = all(routingWriter.root).find(
    (n) => n.attributes['data-action'] === 'jev-test',
  );
  assert.equal(saveAllowed?.disabled, false);
  assert.equal(testAllowed?.disabled, false);

  // Check clearToken checkbox, then type a new token -> DOM checkbox must uncheck
  const clearBox = all(routingWriter.root).find(
    (n) => n.attributes['data-field'] === 'jev-clear-token',
  ) as FakeNode & { checked?: boolean };
  clearBox.checked = true;
  clearBox.fire('change');
  const clearBoxAfterChange = all(routingWriter.root).find(
    (n) => n.attributes['data-field'] === 'jev-clear-token',
  ) as FakeNode & { checked?: boolean };
  const tokenInput = all(routingWriter.root).find(
    (n) => n.attributes['data-field'] === 'jev-token',
  );
  assert.equal(clearBoxAfterChange.checked, true);
  assert.ok(tokenInput);
  tokenInput.value = 'pasted-secret-token';
  tokenInput.fire('input');
  assert.equal(clearBoxAfterChange.checked, false);

  // Navigate Routing -> Overview -> Routing -> pasted token must be cleared
  const overviewNav = all(routingWriter.root).find((n) => n.attributes['data-view'] === 'overview');
  const routingNav = all(routingWriter.root).find((n) => n.attributes['data-view'] === 'routing');
  assert.ok(overviewNav && routingNav);
  overviewNav.click();
  routingNav.click();
  await new Promise((r) => setTimeout(r, 20));
  const tokenInputAfterNav = all(routingWriter.root).find(
    (n) => n.attributes['data-field'] === 'jev-token',
  );
  assert.equal(tokenInputAfterNav?.value, '');
});
