import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { build as esbuild } from 'esbuild';
import {
  attestOwnedConfiguration,
  discoverApprovedConfigurationRegistry,
  hydrateOwnedConfigurationProviders,
  parseOwnedConfiguration,
} from '../src/configuration/owned-configuration.ts';
import {
  createBuiltinManagementPortsFromEnv,
  parseJevChoiceConfig,
} from '../src/gateway/builtin-management-bootstrap-config.ts';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import {
  createProtectedJevChoiceClient,
  readProtectedJevToken,
  validateJevOrigin,
  validateProtectedJevTokenFile,
} from '../src/gateway/builtin-management-jev-custody.ts';
import { loadProtectedApprovedRegistryFile } from '../src/gateway/builtin-management-routing-registry.ts';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createI18n, en, ko } from '../src/management/i18n/index.ts';
import { executeRoutingDryRun } from '../src/routing/dry-run.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
import { createRoutingTargetStateStore } from '../src/routing/target-state.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';

const origin = 'https://management.synthetic.test';
const hostHeader = new URL(origin).host;
const syntheticJwt =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJqZXYtc3ludGhldGljIn0.synthetic-signature-1187';

const sampleRegistryWithJev = {
  version: 'reg-jev-2026-01',
  providers: [
    {
      id: 'openai',
      kind: 'openai' as const,
      origin: 'https://api.openai.com',
      credentialRef: 'secret:openai',
    },
    {
      id: 'anthropic',
      kind: 'anthropic' as const,
      origin: 'https://api.anthropic.com',
      credentialRef: 'secret:anthropic',
    },
  ],
  mappings: [
    {
      alias: 'auto',
      transportProviderId: 'openai',
      providerId: 'openai',
      upstreamModelId: 'gpt-4o',
      providerSlug: null,
      verified: true as const,
    },
    {
      alias: 'auto',
      transportProviderId: 'anthropic',
      providerId: 'anthropic',
      upstreamModelId: 'claude-sonnet',
      providerSlug: null,
      verified: true as const,
    },
  ],
  jev: {
    origin: 'https://jev.sanhouse.kr' as const,
    credentialRefs: ['jev:z-secondary', 'jev:sanhouse-research'],
  },
};

const observedJevResponse = {
  model: 'dhtocks/malkuth-2b',
  revision: '37ae1672eebcf9ee5417418bd0be49f2e53d9087',
  index: 1,
  choice: 'an-secondary',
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

function textOf(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('discoverApprovedConfigurationRegistry and loadProtectedApprovedRegistryFile preserve jev for hydration and attestation', async () => {
  const discovered = discoverApprovedConfigurationRegistry(sampleRegistryWithJev);
  assert.deepEqual(discovered.jev, {
    origin: 'https://jev.sanhouse.kr',
    credentialRefs: ['jev:sanhouse-research', 'jev:z-secondary'],
  });

  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-jev-reg-'));
  try {
    const regFile = join(dir, 'approved-registry.json');
    await writeFile(regFile, JSON.stringify(sampleRegistryWithJev), { mode: 0o600 });
    await chmod(regFile, 0o600);
    const loaded = await loadProtectedApprovedRegistryFile(regFile);
    assert.deepEqual(loaded.jev, {
      origin: 'https://jev.sanhouse.kr',
      credentialRefs: ['jev:sanhouse-research', 'jev:z-secondary'],
    });

    const singleRefRegistry = {
      ...sampleRegistryWithJev,
      jev: {
        origin: 'https://jev.sanhouse.kr' as const,
        credentialRefs: ['jev:sanhouse-research'],
      },
    };
    const loadedSingle = discoverApprovedConfigurationRegistry(singleRefRegistry);
    const hydrated = hydrateOwnedConfigurationProviders(
      {
        schemaVersion: 1,
        providers: [
          { id: 'openai', kind: 'openai', origin: 'https://api.openai.com' },
          { id: 'anthropic', kind: 'anthropic', origin: 'https://api.anthropic.com' },
        ],
        routes: [
          {
            id: 'route-auto',
            alias: 'auto',
            strategy: 'jev-research',
            candidates: [
              {
                id: 'oa-primary',
                transportProviderId: 'openai',
                providerId: 'openai',
                upstreamModelId: 'gpt-4o',
                providerSlug: null,
                priority: 1,
              },
              {
                id: 'an-secondary',
                transportProviderId: 'anthropic',
                providerId: 'anthropic',
                upstreamModelId: 'claude-sonnet',
                providerSlug: null,
                priority: 1,
              },
            ],
            research: { enabled: true, environment: 'research', sharePrompt: false },
          },
        ],
      },
      loadedSingle,
    );
    assert.equal(
      attestOwnedConfiguration(parseOwnedConfiguration(hydrated), loadedSingle),
      loadedSingle.version,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Jev bootstrap env parsing and custody guards default disabled and fail closed on invalid origin or unprotected token file', async () => {
  assert.equal(parseJevChoiceConfig({}), undefined);
  assert.equal(parseJevChoiceConfig({ IAMROUTER_MANAGEMENT_JEV_ENABLED: '' }), undefined);

  for (const badFlag of ['0', 'true', 'yes', ' 1']) {
    assert.throws(() =>
      parseJevChoiceConfig({
        IAMROUTER_MANAGEMENT_JEV_ENABLED: badFlag,
        IAMROUTER_MANAGEMENT_JEV_TOKEN_FILE: '/custody/jev-api.jwt',
        IAMROUTER_MANAGEMENT_JEV_ORIGIN: 'https://jev.sanhouse.kr',
      }),
    );
  }

  for (const badOrigin of [
    '',
    'http://jev.sanhouse.kr',
    'https://127.0.0.1',
    'https://localhost',
    'https://169.254.169.254',
    'https://10.0.0.5',
    'https://evil.example.com',
    'https://user:pass@jev.sanhouse.kr',
    'https://jev.sanhouse.kr/v1/decisions',
    'https://jev.sanhouse.kr?x=1',
  ]) {
    assert.throws(() => validateJevOrigin(badOrigin), `expected reject for ${badOrigin}`);
    assert.throws(() =>
      parseJevChoiceConfig({
        IAMROUTER_MANAGEMENT_JEV_ENABLED: '1',
        IAMROUTER_MANAGEMENT_JEV_TOKEN_FILE: '/custody/jev-api.jwt',
        IAMROUTER_MANAGEMENT_JEV_ORIGIN: badOrigin,
      }),
    );
  }

  // Relative path or missing token file fails closed
  assert.throws(() =>
    parseJevChoiceConfig({
      IAMROUTER_MANAGEMENT_JEV_ENABLED: '1',
      IAMROUTER_MANAGEMENT_JEV_TOKEN_FILE: 'relative/jev.jwt',
      IAMROUTER_MANAGEMENT_JEV_ORIGIN: 'https://jev.sanhouse.kr',
    }),
  );
  assert.throws(() =>
    parseJevChoiceConfig({
      IAMROUTER_MANAGEMENT_JEV_ENABLED: '1',
      IAMROUTER_MANAGEMENT_JEV_TOKEN_FILE: '/custody/jev-api.jwt',
      IAMROUTER_MANAGEMENT_JEV_ORIGIN: 'https://jev.sanhouse.kr',
      IAMROUTER_MANAGEMENT_JEV_CREDENTIAL_REF: 'bad ref with space',
    }),
  );

  const parsed = parseJevChoiceConfig({
    IAMROUTER_MANAGEMENT_JEV_ENABLED: '1',
    IAMROUTER_MANAGEMENT_JEV_TOKEN_FILE: '/custody/jev-api.jwt',
    IAMROUTER_MANAGEMENT_JEV_ORIGIN: 'https://jev.sanhouse.kr',
    IAMROUTER_MANAGEMENT_JEV_CREDENTIAL_REF: 'jev:sanhouse-research',
  });
  assert.deepEqual(parsed, {
    origin: 'https://jev.sanhouse.kr',
    tokenFile: '/custody/jev-api.jwt',
    credentialRef: 'jev:sanhouse-research',
  });

  const ports = createBuiltinManagementPortsFromEnv({
    IAMROUTER_MANAGEMENT_ORIGIN: origin,
    IAMROUTER_MANAGEMENT_JEV_ENABLED: '1',
    IAMROUTER_MANAGEMENT_JEV_TOKEN_FILE: '/custody/jev-api.jwt',
    IAMROUTER_MANAGEMENT_JEV_ORIGIN: 'https://jev.sanhouse.kr',
    IAMROUTER_MANAGEMENT_JEV_CREDENTIAL_REF: 'jev:sanhouse-research',
  });
  assert.deepEqual(ports.jevChoice, {
    origin: 'https://jev.sanhouse.kr',
    tokenFile: '/custody/jev-api.jwt',
    credentialRef: 'jev:sanhouse-research',
  });

  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-jev-custody-'));
  try {
    const validFile = join(dir, 'jev-api.jwt');
    await writeFile(validFile, `${syntheticJwt}\n`, { mode: 0o400 });
    await chmod(validFile, 0o400);
    assert.equal(await readProtectedJevToken(validFile), syntheticJwt);
    await validateProtectedJevTokenFile(validFile);

    // World/group-readable fails closed without leaking path or token
    const worldFile = join(dir, 'world.jwt');
    await writeFile(worldFile, syntheticJwt, { mode: 0o644 });
    await chmod(worldFile, 0o644);
    await assert.rejects(
      () => readProtectedJevToken(worldFile),
      (err: Error) => {
        assert.equal(err.message.includes(worldFile), false);
        assert.equal(err.message.includes(syntheticJwt), false);
        return true;
      },
    );

    const groupFile = join(dir, 'group.jwt');
    await writeFile(groupFile, syntheticJwt, { mode: 0o640 });
    await chmod(groupFile, 0o640);
    await assert.rejects(() => readProtectedJevToken(groupFile));

    // Symlink fails closed
    const symFile = join(dir, 'sym.jwt');
    await symlink(validFile, symFile);
    await assert.rejects(() => readProtectedJevToken(symFile));

    // Hardlink (nlink > 1) fails closed
    const hardFile = join(dir, 'hard.jwt');
    await link(validFile, hardFile);
    await assert.rejects(() => readProtectedJevToken(validFile));
    await assert.rejects(() => readProtectedJevToken(hardFile));
    await rm(hardFile);

    // Empty / whitespace-containing token fails closed
    const emptyFile = join(dir, 'empty.jwt');
    await writeFile(emptyFile, '   \n', { mode: 0o600 });
    await chmod(emptyFile, 0o600);
    await assert.rejects(() => readProtectedJevToken(emptyFile));

    const spaceFile = join(dir, 'space.jwt');
    await writeFile(spaceFile, 'token with spaces', { mode: 0o600 });
    await chmod(spaceFile, 0o600);
    await assert.rejects(() => readProtectedJevToken(spaceFile));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('startBuiltinManagementRuntime validates Jev custody file and cross-checks approvedRegistry.jev at startup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-jev-runtime-'));
  const db = new PGlite();
  try {
    const conn = pgliteConnection(db);
    await applyPostgresMigrations(conn, await loadPostgresMigrationSources(), () => 10_000);

    const tokenFile = join(dir, 'jev-api.jwt');
    await writeFile(tokenFile, `${syntheticJwt}\n`, { mode: 0o400 });
    await chmod(tokenFile, 0o400);

    // Approved registry without jev entry fails closed at startup
    await assert.rejects(() =>
      startBuiltinManagementRuntime({
        origin,
        host: '127.0.0.1',
        port: 0,
        now: () => 10_000,
        openConnection: () => conn,
        routingWrites: {
          openConnection: () => conn,
          loadRegistry: async () => ({
            version: 'v1',
            providers: sampleRegistryWithJev.providers,
            mappings: sampleRegistryWithJev.mappings,
          }),
        },
        jevChoice: {
          origin: 'https://jev.sanhouse.kr',
          tokenFile,
          credentialRef: 'jev:sanhouse-research',
        },
      }),
    );

    // Approved registry with mismatched credentialRef fails closed at startup
    await assert.rejects(() =>
      startBuiltinManagementRuntime({
        origin,
        host: '127.0.0.1',
        port: 0,
        now: () => 10_000,
        openConnection: () => conn,
        routingWrites: {
          openConnection: () => conn,
          loadRegistry: async () => sampleRegistryWithJev,
        },
        jevChoice: {
          origin: 'https://jev.sanhouse.kr',
          tokenFile,
          credentialRef: 'jev:unapproved-ref',
        },
      }),
    );

    // Matching approvedRegistry.jev + 0400 token file starts cleanly
    const started = await startBuiltinManagementRuntime({
      origin,
      host: '127.0.0.1',
      port: 0,
      now: () => 10_000,
      openConnection: () => conn,
      routingWrites: {
        openConnection: () => conn,
        loadRegistry: async () => sampleRegistryWithJev,
      },
      jevChoice: {
        origin: 'https://jev.sanhouse.kr',
        tokenFile,
        credentialRef: 'jev:sanhouse-research',
      },
    });
    await started.close();
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('management HTTP exposes capabilities.jevChoice, runs live Jev dry-run with fallback, and leaks zero secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-jev-http-'));
  const db = await openMigrationTestDatabase();
  const client = {
    transaction: db.transaction,
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, params)),
  };
  let now = 30_000;
  await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);

  const passwordHash = await hashManagementPassword('StrongPassphrase!2026');
  await db.exec(`
    INSERT INTO iam_principals VALUES ('admin', 'human', true), ('denied', 'human', true);
    INSERT INTO iam_policies VALUES
      ('admin-pol', 'v1', '[{"effect":"Allow","actions":["*"],"resources":["*"]}]'),
      ('denied-pol', 'v1', '[{"effect":"Deny","actions":["*"],"resources":["*"]}]');
    INSERT INTO iam_principal_policies VALUES ('admin', 'admin-pol'), ('denied', 'denied-pol');
  `);
  await client.query(
    'INSERT INTO management_credentials (account_name, principal_id, password_record, revision, enabled) VALUES ($1,$2,$3,$4,true),($5,$6,$7,$8,true)',
    ['admin', 'admin', passwordHash, 'rev-1', 'denied', 'denied', passwordHash, 'rev-1'],
  );

  const config = {
    schemaVersion: 1,
    providers: sampleRegistryWithJev.providers,
    routes: [
      {
        id: 'route-jev',
        alias: 'auto',
        strategy: 'jev-research',
        policy: { maxAttempts: 4, totalTimeoutMs: 45_000 },
        candidates: [
          {
            id: 'oa-primary',
            transportProviderId: 'openai',
            providerId: 'openai',
            upstreamModelId: 'gpt-4o',
            providerSlug: null,
            priority: 1,
            weight: 2,
          },
          {
            id: 'an-secondary',
            transportProviderId: 'anthropic',
            providerId: 'anthropic',
            upstreamModelId: 'claude-sonnet',
            providerSlug: null,
            priority: 1,
            weight: 1,
          },
        ],
        research: {
          enabled: true,
          environment: 'research',
          sharePrompt: false,
          credentialRef: 'jev:sanhouse-research',
          minProbability: 0.7,
          minMargin: 0.2,
          timeoutMs: 100,
          onUndecided: 'priority',
        },
      },
      {
        id: 'route-priority',
        alias: 'plain',
        strategy: 'priority',
        candidates: [
          {
            id: 'oa-plain',
            transportProviderId: 'openai',
            providerId: 'openai',
            upstreamModelId: 'gpt-4o',
            providerSlug: null,
            priority: 1,
          },
          {
            id: 'an-plain',
            transportProviderId: 'anthropic',
            providerId: 'anthropic',
            upstreamModelId: 'claude-sonnet',
            providerSlug: null,
            priority: 2,
          },
        ],
        research: { enabled: false, environment: 'research', sharePrompt: false },
      },
    ],
  };
  await client.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
     VALUES(1,$1::jsonb,'reg-jev-2026-01',$2,'admin','[]')`,
    [JSON.stringify(config), now],
  );
  await db.exec(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
  );

  const tokenFile = join(dir, 'jev-api.jwt');
  await writeFile(tokenFile, `${syntheticJwt}\n`, { mode: 0o400 });
  await chmod(tokenFile, 0o400);

  let mode: 'ok' | 'low-confidence' | 'error' | 'timeout' = 'ok';
  let fetchCalls = 0;
  let lastAuthHeader: string | null = null;
  let lastRedirect: string | undefined;
  let lastUrl: string | undefined;

  const jevClient = createProtectedJevChoiceClient({
    origin: 'https://jev.sanhouse.kr',
    tokenFile,
    credentialRef: 'jev:sanhouse-research',
    fetcher: async (url, init) => {
      fetchCalls++;
      lastUrl = String(url);
      lastRedirect = init?.redirect;
      lastAuthHeader = new Headers(init?.headers).get('authorization');
      if (mode === 'error') {
        return new Response('upstream error', { status: 503 });
      }
      if (mode === 'timeout') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        });
      }
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { options?: string[] };
      const opts = parsedBody.options ?? [];
      if (mode === 'low-confidence') {
        return Response.json({
          ...observedJevResponse,
          index: 0,
          choice: opts[0] ?? 'an-secondary',
          probabilities: [0.55, 0.45],
        });
      }
      const targetIdx = opts.indexOf('oa-primary');
      return Response.json({
        ...observedJevResponse,
        index: targetIdx,
        choice: 'oa-primary',
        probabilities: opts.map((id) => (id === 'oa-primary' ? 0.92 : 0.08)),
      });
    },
  });

  const handle = createBuiltinManagementHandler({
    client,
    connection: client,
    origin,
    now: () => (now += 15),
    targetStateStore: createRoutingTargetStateStore(),
    traceStore: createRoutingTraceStore(),
    jevChoice: jevClient,
  });
  const server = createBuiltinManagementServer(origin, handle, handle.canCommit);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;

  function rawRequest(
    path: string,
    method: 'GET' | 'POST',
    headers: Record<string, string>,
    body?: string,
  ): Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    text: string;
  }> {
    return new Promise((resolve, reject) => {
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
            'x-iamrouter-management': '1',
            accept: 'application/json',
            ...(body !== undefined
              ? { 'content-length': String(Buffer.byteLength(body, 'utf8')) }
              : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  async function login(account: string) {
    const boot = await rawRequest('/management/auth/bootstrap', 'GET', {});
    const bootCookie = (boot.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';
    const bootJson = JSON.parse(boot.text) as { csrf: string };
    const loginRes = await rawRequest(
      '/management/auth/login',
      'POST',
      { origin, cookie: bootCookie, 'content-type': 'application/json' },
      JSON.stringify({ csrf: bootJson.csrf, account, password: 'StrongPassphrase!2026' }),
    );
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';
    const { csrf } = JSON.parse(loginRes.text) as { csrf: string };
    return { cookie, csrf };
  }

  async function mgmt(
    session: { cookie: string; csrf: string },
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
  ) {
    const res = await rawRequest(
      path,
      method,
      {
        cookie: session.cookie,
        ...(method === 'POST'
          ? { origin, 'x-csrf-token': session.csrf, 'content-type': 'application/json' }
          : {}),
      },
      body === undefined ? undefined : JSON.stringify(body),
    );
    return {
      status: res.status,
      text: res.text,
      json: () => JSON.parse(res.text) as Record<string, unknown>,
    };
  }

  try {
    const admin = await login('admin');
    const denied = await login('denied');

    // 1. /management/auth/session exposes capabilities.jevChoice + non-secret origin only (no credentialRef), gated by routingRead
    const sess = await mgmt(admin, '/management/auth/session', 'GET');
    assert.equal(sess.status, 200);
    assert.equal(sess.text.includes(syntheticJwt), false);
    assert.equal(sess.text.includes(tokenFile), false);
    assert.equal(sess.text.includes('jev:sanhouse-research'), false);
    const sessJson = sess.json() as {
      capabilities: Record<string, boolean>;
      jevChoice?: { configured: boolean; origin: string; credentialRef?: string };
    };
    assert.equal(sessJson.capabilities.jevChoice, true);
    assert.deepEqual(sessJson.jevChoice, {
      configured: true,
      origin: 'https://jev.sanhouse.kr',
    });

    // Unprivileged principal with Deny * never receives jevChoice metadata or credentialRef
    const deniedSess = await mgmt(denied, '/management/auth/session', 'GET');
    assert.equal(deniedSess.status, 200);
    assert.equal(deniedSess.text.includes('jev:sanhouse-research'), false);
    assert.equal(deniedSess.text.includes('https://jev.sanhouse.kr'), false);
    const deniedSessJson = deniedSess.json() as {
      capabilities: Record<string, boolean>;
      jevChoice?: unknown;
    };
    assert.equal(deniedSessJson.jevChoice, undefined);

    // 2. /management/v1/routing/state exposes capabilities.jevChoice + non-secret jev origin only (no credentialRef)
    const state = await mgmt(admin, '/management/v1/routing/state', 'GET');
    assert.equal(state.status, 200);
    assert.equal(state.text.includes(syntheticJwt), false);
    assert.equal(state.text.includes(tokenFile), false);
    assert.equal(state.text.includes('jev:sanhouse-research'), false);
    const stateJson = state.json() as {
      capabilities?: { jevChoice?: boolean };
      jev?: { configured: boolean; origin?: string; credentialRef?: string };
    };
    assert.equal(stateJson.capabilities?.jevChoice, true);
    assert.deepEqual(stateJson.jev, {
      configured: true,
      origin: 'https://jev.sanhouse.kr',
    });

    // Conflicting liveJev: true + simulatedJev is rejected with HTTP 400 and zero Jev calls (P3-1)
    const conflictDry = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      liveJev: true,
      simulatedJev: { mode: 'ok' },
    });
    assert.equal(conflictDry.status, 400);
    assert.equal(fetchCalls, 0);

    // 3. Unauthorized principal cannot trigger Jev call
    const deniedDry = await mgmt(denied, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      liveJev: true,
    });
    assert.equal(deniedDry.status, 403);
    assert.equal(fetchCalls, 0);

    // 4. Non-Jev route makes zero external calls
    const plainDry = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'plain',
      liveJev: true,
    });
    assert.equal(plainDry.status, 200);
    assert.equal(fetchCalls, 0);

    // 5. Simulated override makes zero external calls even on Jev route
    const simDry = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      simulatedJev: { mode: 'ok', choice: 'oa-primary' },
    });
    assert.equal(simDry.status, 200);
    assert.equal(fetchCalls, 0);

    // 6. Live Jev dry-run success
    mode = 'ok';
    const liveOk = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      liveJev: true,
    });
    assert.equal(liveOk.status, 200);
    assert.equal(fetchCalls, 1);
    assert.equal(lastUrl, 'https://jev.sanhouse.kr/v1/decisions');
    assert.equal(lastRedirect, 'error');
    assert.equal(lastAuthHeader, `Bearer ${syntheticJwt}`);
    assert.equal(liveOk.text.includes(syntheticJwt), false);
    assert.equal(liveOk.text.includes(tokenFile), false);
    const liveOkJson = liveOk.json() as {
      attemptsPlanned: { candidateId: string }[];
      jev?: {
        outcome: string;
        choice: string | null;
        mode?: string;
        probabilities_calibrated?: boolean;
        latencyMs?: number;
      };
      trace: { jev?: { probabilities_calibrated?: boolean; choice: string | null; mode?: string } };
    };
    assert.equal(liveOkJson.jev?.outcome, 'selected');
    assert.equal(liveOkJson.jev?.choice, 'oa-primary');
    assert.equal(liveOkJson.jev?.mode, 'live');
    assert.equal(liveOkJson.jev?.probabilities_calibrated, false);
    assert.equal(typeof liveOkJson.jev?.latencyMs, 'number');
    assert.equal(liveOkJson.trace.jev?.probabilities_calibrated, false);
    // Jev chose oa-primary over alphabetical first an-secondary, reordering attemptsPlanned!
    assert.equal(liveOkJson.attemptsPlanned[0]?.candidateId, 'oa-primary');

    // 7. Live Jev low-confidence falls back cleanly to ordered candidates
    mode = 'low-confidence';
    const liveLow = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      liveJev: true,
    });
    assert.equal(liveLow.status, 200);
    assert.equal(liveLow.text.includes(syntheticJwt), false);
    const liveLowJson = liveLow.json() as {
      attemptsPlanned: { candidateId: string }[];
      jev?: {
        outcome: string;
        choice: string | null;
        fallbackReason?: string;
        fallbackStrategy: string;
        probabilities_calibrated?: boolean;
      };
    };
    assert.equal(liveLowJson.jev?.outcome, 'low-confidence');
    assert.equal(liveLowJson.jev?.choice, null);
    assert.equal(liveLowJson.jev?.fallbackReason, 'below-threshold');
    assert.equal(liveLowJson.jev?.fallbackStrategy, 'priority');
    assert.equal(liveLowJson.jev?.probabilities_calibrated, false);
    assert.deepEqual(
      liveLowJson.attemptsPlanned.map((a) => a.candidateId),
      ['an-secondary', 'oa-primary'],
    );

    // 8. Live Jev upstream error falls back cleanly without leaking secrets
    mode = 'error';
    const liveErr = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      liveJev: true,
    });
    assert.equal(liveErr.status, 200);
    assert.equal(liveErr.text.includes(syntheticJwt), false);
    const liveErrJson = liveErr.json() as {
      attemptsPlanned: { candidateId: string }[];
      jev?: { outcome: string; choice: string | null; fallbackReason?: string };
    };
    assert.equal(liveErrJson.jev?.outcome, 'error');
    assert.equal(liveErrJson.jev?.choice, null);
    assert.ok(liveErrJson.jev?.fallbackReason);
    assert.equal(liveErrJson.attemptsPlanned.length, 2);

    // 9. Live Jev timeout aborts cleanly and falls back to ordered candidate
    mode = 'timeout';
    const liveTimeout = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      liveJev: true,
    });
    assert.equal(liveTimeout.status, 200);
    assert.equal(liveTimeout.text.includes(syntheticJwt), false);
    const liveTimeoutJson = liveTimeout.json() as {
      attemptsPlanned: { candidateId: string }[];
      jev?: { outcome: string; choice: string | null; fallbackReason?: string };
    };
    assert.equal(liveTimeoutJson.jev?.outcome, 'timeout');
    assert.equal(liveTimeoutJson.jev?.choice, null);
    assert.equal(liveTimeoutJson.jev?.fallbackReason, 'timeout');
    assert.equal(liveTimeoutJson.attemptsPlanned.length, 2);
  } finally {
    server.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('built-in dashboard and shadcn Routing/Playground views reflect live capabilities.jevChoice in en and ko', async () => {
  const ssrBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PreferencesProvider } from './src/management/shadcn/lib/preferences.tsx';
        import { RoutingView } from './src/management/shadcn/views/RoutingView.tsx';
        import { PlaygroundView } from './src/management/shadcn/views/PlaygroundView.tsx';
        const noopRequest = async () => new Response('{}', { status: 200 });
        export function renderShadcn(locale: 'en' | 'ko', jevChoice: boolean) {
          const routingHtml = renderToStaticMarkup(
            React.createElement(
              PreferencesProvider,
              { initialLocale: locale },
              React.createElement(RoutingView, {
                request: noopRequest,
                jevChoiceEnabled: jevChoice,
                ...(jevChoice ? { jevChoiceOrigin: 'https://jev.sanhouse.kr' } : {}),
                onUnauthenticated: () => {},
              }),
            ),
          );
          const playgroundHtml = renderToStaticMarkup(
            React.createElement(
              PreferencesProvider,
              { initialLocale: locale },
              React.createElement(PlaygroundView, {
                request: noopRequest,
                jevChoiceEnabled: jevChoice,
                ...(jevChoice ? { jevChoiceOrigin: 'https://jev.sanhouse.kr' } : {}),
                onUnauthenticated: () => {},
              }),
            ),
          );
          return { routingHtml, playgroundHtml };
        }
      `,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });
  const ssrCode = ssrBuild.outputFiles[0]?.text ?? '';
  const modObj: {
    exports: {
      renderShadcn?: (
        locale: 'en' | 'ko',
        jevChoice: boolean,
      ) => { routingHtml: string; playgroundHtml: string };
    };
  } = { exports: {} };
  const fn = new Function('exports', 'module', 'require', 'process', 'Buffer', ssrCode);
  fn(modObj.exports, modObj, createRequire(import.meta.url), process, Buffer);
  const renderShadcn = modObj.exports.renderShadcn;
  assert.ok(renderShadcn);

  for (const locale of ['en', 'ko'] as const) {
    for (const jevChoice of [true, false]) {
      const root = new FakeNode('div');
      const i18n = createI18n({ initialLocale: locale });
      const env: DashboardEnv = {
        document: {
          createElement: (tag) => new FakeNode(tag),
          createElementNS: (ns, tag) => new FakeNode(tag, ns),
        },
        root,
        now: () => 1000,
        unauthorized: () => {},
        signOut: async () => {},
        download: () => {},
        copy: async () => {},
        i18n: {
          getLocale: () => i18n.getLocale(),
          setLocale: (next) => i18n.setLocale(next),
          t: (key, fallback, vars) => i18n.translateDynamic(key, fallback, vars),
          subscribe: (listener) => i18n.subscribe(listener),
        },
        async request(path) {
          if (path === '/management/v1/routing-configurations/read') {
            return {
              status: 200,
              ok: true,
              json: async () => ({
                publication: { revision: 1, generation: 1 },
                revisions: [],
                nextCursor: null,
              }),
              text: async () => '',
              headers: { get: () => null },
            };
          }
          return {
            status: 200,
            ok: true,
            json: async () => ({ data: [], targets: [], capabilities: { jevChoice } }),
            text: async () => '',
            headers: { get: () => null },
          };
        },
      };
      const dash = mountManagementDashboard(env);
      const session: DashboardSession = {
        principalId: 'admin',
        authMethod: 'standard',
        capabilities: {
          usage: true,
          audit: true,
          routingConfiguration: true,
          approvedRegistry: true,
          tokenWrites: false,
          routingWrites: true,
          routingDryRun: true,
          routingState: true,
          routingTraces: true,
          jevChoice,
        },
        ...(jevChoice
          ? { jevChoice: { configured: true, origin: 'https://jev.sanhouse.kr' } }
          : {}),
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
      dash.open(session);
      await flush();

      const navRouting = all(root).find((node) => node.attributes['data-view'] === 'routing');
      assert.ok(navRouting, `expected Routing nav button in ${locale}`);
      navRouting.click();
      await flush();

      const routingText = textOf(root);
      if (jevChoice) {
        assert.ok(
          routingText.includes(
            locale === 'en' ? 'Research-only · configured' : '연구 전용 · 구성됨',
          ),
          `expected active Jev badge in built-in dashboard (${locale}), got: ${routingText.slice(0, 400)}`,
        );
        assert.ok(routingText.includes('https://jev.sanhouse.kr'));
      } else {
        assert.ok(
          routingText.includes(
            locale === 'en' ? 'Research-only · disabled' : '연구 전용 · 비활성화됨',
          ),
          `expected disabled Jev badge in built-in dashboard (${locale})`,
        );
      }

      // Built-in dashboard Playground defaults Jev mode to 'live' when jevChoice is configured (P3-2)
      const navPlayground = all(root).find((node) => node.attributes['data-view'] === 'playground');
      assert.ok(navPlayground, `expected Playground nav button in ${locale}`);
      navPlayground.click();
      await flush();
      const jevSelect = all(root).find(
        (node) => node.attributes['data-field'] === 'playground-jev-mode',
      );
      assert.ok(jevSelect, `expected playground-jev-mode select in ${locale}`);
      assert.equal(jevSelect.value, jevChoice ? 'live' : 'ok');

      const { routingHtml, playgroundHtml } = renderShadcn(locale, jevChoice);
      if (jevChoice) {
        assert.ok(
          routingHtml.includes(locale === 'en' ? 'Jev Choice · Configured' : 'Jev Choice · 설정됨'),
          `expected active Jev badge in shadcn RoutingView (${locale})`,
        );
        assert.ok(
          playgroundHtml.includes(
            locale === 'en' ? 'Jev Choice · Configured' : 'Jev Choice · 설정됨',
          ),
          `expected active Jev badge in shadcn PlaygroundView (${locale})`,
        );
        assert.ok(playgroundHtml.includes('value="live"'));
      } else {
        assert.ok(
          routingHtml.includes(
            locale === 'en' ? 'Jev Choice · Disabled' : 'Jev Choice · 비활성화됨',
          ),
          `expected disabled Jev badge in shadcn RoutingView (${locale})`,
        );
        assert.ok(
          playgroundHtml.includes(
            locale === 'en' ? 'Jev Choice · Disabled' : 'Jev Choice · 비활성화됨',
          ),
          `expected disabled Jev badge in shadcn PlaygroundView (${locale})`,
        );
        assert.equal(playgroundHtml.includes('value="live"'), false);
      }
    }
  }
});

test('P2-2/P2-3/P3 review regressions: draftRoute sharePrompt guard, concurrency/rate caps, sanitized top-level jev, abort propagation, and Playground wording', async () => {
  // P2-3: executeRoutingDryRun returns sanitized trace.jev on top-level result.jev
  const injectedDecision = {
    outcome: 'selected' as const,
    choice: 'oa-primary\u0000',
    options: [
      { candidateId: 'oa-primary\u0007', probability: 0.92 },
      { candidateId: 'an-secondary', probability: 0.08 },
    ],
    margin: 0.92 - 0.08, // 0.8400000000000001 in IEEE-754
    thresholds: { minProbability: 0.7, minMargin: 0.2 },
    latencyMs: 42.7,
    fallbackStrategy: 'priority' as const,
    probabilities_calibrated: false,
    mode: 'live' as const,
    extraLeakedField: 'should-be-stripped',
  };
  const dryRes = executeRoutingDryRun({
    requestId: 'san-1',
    principalId: 'admin',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    route: {
      id: 'route-jev',
      alias: 'auto',
      strategy: 'jev-research',
      candidates: [
        {
          id: 'oa-primary',
          transportProviderId: 'openai',
          providerId: 'openai',
          upstreamModelId: 'gpt-4o',
          providerSlug: null,
          priority: 1,
        },
        {
          id: 'an-secondary',
          transportProviderId: 'anthropic',
          providerId: 'anthropic',
          upstreamModelId: 'claude-sonnet',
          providerSlug: null,
          priority: 1,
        },
      ],
      research: { enabled: true, sharePrompt: false },
    },
    routeVersion: 'draft',
    now: 1000,
    jevDecision: injectedDecision,
  });
  assert.deepEqual(dryRes.jev, dryRes.trace.jev);
  assert.equal(dryRes.jev?.margin, 0.84);
  assert.equal(dryRes.jev?.choice, 'oa-primary');
  assert.equal(Object.hasOwn(dryRes.jev ?? {}, 'extraLeakedField'), false);

  // P3-4: Playground wording clarifies LLM provider calls rather than claiming zero upstream calls
  assert.match(en['playground.scenarioDesc'], /Zero LLM provider calls or billing/u);
  assert.match(ko['playground.scenarioDesc'], /LLM 공급자 호출이나 과금이 발생하지 않습니다/u);

  // P3-3: Client abort signal propagates into live Jev fetcher immediately
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-jev-reg2-'));
  const db = await openMigrationTestDatabase();
  const client = {
    transaction: db.transaction,
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, params)),
  };
  let now = 50_000;
  try {
    await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);
    const passwordHash = await hashManagementPassword('StrongPassphrase!2026');
    await db.exec(`
      INSERT INTO iam_principals VALUES ('admin', 'human', true), ('reader', 'human', true);
      INSERT INTO iam_policies VALUES
        ('admin-pol', 'v1', '[{"effect":"Allow","actions":["*"],"resources":["*"]}]'),
        ('reader-pol', 'v1', '[{"effect":"Allow","actions":["routing:ReadConfiguration","llm:InvokeModel","llm:UseProvider"],"resources":["*"]}]');
      INSERT INTO iam_principal_policies VALUES ('admin', 'admin-pol'), ('reader', 'reader-pol');
    `);
    await client.query(
      'INSERT INTO management_credentials (account_name, principal_id, password_record, revision, enabled) VALUES ($1,$2,$3,$4,true),($5,$6,$7,$8,true)',
      ['admin', 'admin', passwordHash, 'rev-1', 'reader', 'reader', passwordHash, 'rev-1'],
    );
    const config = {
      schemaVersion: 1,
      providers: sampleRegistryWithJev.providers,
      routes: [
        {
          id: 'route-jev',
          alias: 'auto',
          strategy: 'jev-research' as const,
          candidates: [
            {
              id: 'oa-primary',
              transportProviderId: 'openai',
              providerId: 'openai',
              upstreamModelId: 'gpt-4o',
              providerSlug: null,
              priority: 1,
            },
            {
              id: 'an-secondary',
              transportProviderId: 'anthropic',
              providerId: 'anthropic',
              upstreamModelId: 'claude-sonnet',
              providerSlug: null,
              priority: 1,
            },
          ],
          research: {
            enabled: true,
            environment: 'research' as const,
            sharePrompt: false,
            credentialRef: 'jev:sanhouse-research',
            timeoutMs: 3000,
            onUndecided: 'priority' as const,
          },
        },
      ],
    };
    await client.query(
      `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
       VALUES(1,$1::jsonb,'reg-jev-2026-01',$2,'admin','[]')`,
      [JSON.stringify(config), now],
    );
    await db.exec(
      'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
    );

    const tokenFile = join(dir, 'jev-api.jwt');
    await writeFile(tokenFile, `${syntheticJwt}\n`, { mode: 0o400 });
    await chmod(tokenFile, 0o400);

    // Verify abort signal propagation directly on createProtectedJevChoiceClient
    let seenSignal: AbortSignal | undefined;
    let markFetchStarted: (() => void) | undefined;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const abortClient = createProtectedJevChoiceClient({
      origin: 'https://jev.sanhouse.kr',
      tokenFile,
      credentialRef: 'jev:sanhouse-research',
      fetcher: async (_url, init) => {
        seenSignal = init?.signal ?? undefined;
        markFetchStarted?.();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('client-aborted')), {
            once: true,
          });
        });
      },
    });
    const externalAbort = new AbortController();
    const jevRoute = config.routes[0];
    assert.ok(jevRoute);
    const pendingDecision = abortClient.decide({
      // This case measures caller cancellation after fetch starts, not a short
      // credential-file I/O deadline under a heavily concurrent CI test run.
      route: { ...jevRoute, research: { ...jevRoute.research, timeoutMs: 30000 } },
      candidates: [
        { id: 'oa-primary', priority: 1, providerId: 'openai', upstreamModelId: 'gpt-4o' },
        {
          id: 'an-secondary',
          priority: 1,
          providerId: 'anthropic',
          upstreamModelId: 'claude-sonnet',
        },
      ],
      signal: externalAbort.signal,
      now: () => now,
    });
    await Promise.race([
      fetchStarted,
      pendingDecision.then((decision) => {
        throw new Error(`Jev decision settled before controlled abort: ${decision.outcome}`);
      }),
    ]);
    externalAbort.abort();
    const abortedDecision = await pendingDecision;
    assert.equal(seenSignal?.aborted, true);
    assert.equal(abortedDecision.outcome, 'error');

    // P2-2: draftRoute sharePrompt: true restricted to routing:WriteConfiguration + concurrency & rate caps
    let holdGate: (() => void) | undefined;
    let holdCalls = false;
    let liveFetchCount = 0;
    let markTwoCallsHeld: (() => void) | undefined;
    const twoCallsHeld = new Promise<void>((resolve) => {
      markTwoCallsHeld = resolve;
    });
    const guardedClient = createProtectedJevChoiceClient({
      origin: 'https://jev.sanhouse.kr',
      tokenFile,
      credentialRef: 'jev:sanhouse-research',
      fetcher: async (_url, init) => {
        liveFetchCount++;
        if (holdCalls) {
          await new Promise<void>((resolve, reject) => {
            const signal = init?.signal;
            const abort = () => reject(new Error('synthetic held request aborted'));
            signal?.addEventListener('abort', abort, { once: true });
            const prev = holdGate;
            holdGate = () => {
              prev?.();
              signal?.removeEventListener('abort', abort);
              resolve();
            };
            if (signal?.aborted) abort();
            if (liveFetchCount === 2) markTwoCallsHeld?.();
          });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { options?: string[] };
        const opts = body.options ?? [];
        return Response.json({
          ...observedJevResponse,
          index: 0,
          choice: opts[0] ?? 'an-secondary',
          probabilities: [0.9, 0.1],
        });
      },
    });

    const handle = createBuiltinManagementHandler({
      client,
      connection: client,
      origin,
      now: () => (now += 10),
      targetStateStore: createRoutingTargetStateStore(),
      traceStore: createRoutingTraceStore(),
      jevChoice: guardedClient,
    });
    const server = createBuiltinManagementServer(origin, handle, handle.canCommit);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;

    const rawReq = (
      path: string,
      method: 'GET' | 'POST',
      headers: Record<string, string>,
      body?: string,
    ) =>
      new Promise<{
        status: number;
        headers: Record<string, string | string[] | undefined>;
        text: string;
      }>((resolve, reject) => {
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
              'x-iamrouter-management': '1',
              accept: 'application/json',
              ...(body !== undefined
                ? { 'content-length': String(Buffer.byteLength(body, 'utf8')) }
                : {}),
              ...headers,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                text: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        if (body !== undefined) req.write(body);
        req.end();
      });

    const login = async (account: string) => {
      const boot = await rawReq('/management/auth/bootstrap', 'GET', {});
      const bootCookie = (boot.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';
      const bootJson = JSON.parse(boot.text) as { csrf: string };
      const res = await rawReq(
        '/management/auth/login',
        'POST',
        { origin, cookie: bootCookie, 'content-type': 'application/json' },
        JSON.stringify({ csrf: bootJson.csrf, account, password: 'StrongPassphrase!2026' }),
      );
      assert.equal(res.status, 200);
      const cookie = (res.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';
      const { csrf } = JSON.parse(res.text) as { csrf: string };
      return { cookie, csrf };
    };

    const postDryRun = (sess: { cookie: string; csrf: string }, payload: unknown) =>
      rawReq(
        '/management/v1/routing/dry-run',
        'POST',
        {
          origin,
          cookie: sess.cookie,
          'x-csrf-token': sess.csrf,
          'content-type': 'application/json',
        },
        JSON.stringify(payload),
      );

    try {
      const reader = await login('reader');
      const admin = await login('admin');

      // Read-only routing:ReadConfiguration caller CANNOT force draftRoute sharePrompt: true or custom rubric
      const draftSharePromptDenied = await postDryRun(reader, {
        liveJev: true,
        promptText: 'custom prompt text',
        draftRoute: {
          id: 'draft-jev',
          alias: 'auto',
          strategy: 'jev-research',
          candidates: jevRoute.candidates,
          research: { enabled: true, sharePrompt: true, question: 'pick cheapest' },
        },
      });
      assert.equal(draftSharePromptDenied.status, 403);
      assert.equal(liveFetchCount, 0);

      // Concurrency cap: 3 concurrent live Jev calls from same principal -> 3rd fails open with concurrency-limited
      holdCalls = true;
      const c1 = postDryRun(admin, { alias: 'auto', liveJev: true });
      const c2 = postDryRun(admin, { alias: 'auto', liveJev: true });
      await Promise.race([
        twoCallsHeld,
        c1.then(() => {
          throw new Error('First request settled before both requests were held');
        }),
        c2.then(() => {
          throw new Error('Second request settled before both requests were held');
        }),
      ]);
      const c3 = await postDryRun(admin, { alias: 'auto', liveJev: true });
      assert.equal(c3.status, 200);
      const c3Json = JSON.parse(c3.text) as {
        jev?: { outcome: string; fallbackReason?: string };
        attemptsPlanned: { candidateId: string }[];
      };
      assert.equal(c3Json.jev?.outcome, 'circuit-open');
      assert.equal(c3Json.jev?.fallbackReason, 'concurrency-limited');
      assert.equal(c3Json.attemptsPlanned.length, 2);

      // Release held calls
      holdCalls = false;
      holdGate?.();
      const [r1, r2] = await Promise.all([c1, c2]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);

      // Per-principal rate cap (>20 calls/min fails open with rate-limited without calling fetcher)
      let rateLimitedFound = false;
      const beforeRateLoop = liveFetchCount;
      for (let i = 0; i < 22; i++) {
        const res = await postDryRun(admin, { alias: 'auto', liveJev: true });
        assert.equal(res.status, 200);
        const body = JSON.parse(res.text) as {
          jev?: { outcome: string; fallbackReason?: string };
        };
        if (body.jev?.fallbackReason === 'rate-limited') {
          assert.equal(body.jev.outcome, 'circuit-open');
          rateLimitedFound = true;
          break;
        }
      }
      assert.equal(rateLimitedFound, true, 'expected per-principal rate limit to trigger');
      assert.ok(liveFetchCount - beforeRateLoop <= 20);
    } finally {
      holdCalls = false;
      holdGate?.();
      server.close();
    }
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
