import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as nodeRequest } from 'node:http';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresGatewayAuditStore } from '../src/audit/postgres-gateway-audit.ts';
import {
  type BuiltinManagementPorts,
  createBuiltinManagementHandler,
} from '../src/gateway/builtin-management-http.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import { captureHealthPolicy, createHealthCollector } from '../src/routing/automatic-health.ts';
import type { MigrationConnection } from '../src/storage/postgres-migrations.ts';
import { createPostgresUsageLedger } from '../src/usage/postgres-ledger.ts';
import { buildUsageRecord } from '../src/usage/record-usage.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';
import { descriptiveModel } from './model-descriptive-metadata-fixture.ts';

const origin = 'https://management.synthetic.test';
const password = 'isolated synthetic dashboard password';
const human = 'synthetic-human';
const provider = {
  id: 'openai',
  kind: 'openai' as const,
  origin: 'https://api.openai.com',
  credentialRef: 'secret:synthetic-openai-reference',
};
const registry = {
  version: 'registry-v1',
  providers: [provider],
  mappings: [
    {
      alias: 'chat',
      transportProviderId: 'openai',
      providerId: 'openai',
      upstreamModelId: 'gpt-fixture',
      providerSlug: null,
      verified: true as const,
    },
  ],
};
const configuration = () => ({
  schemaVersion: 1,
  providers: [provider],
  routes: [
    {
      id: 'owned-chat',
      alias: 'chat',
      strategy: 'administrator-priority',
      candidates: [
        {
          id: 'candidate-1',
          transportProviderId: 'openai',
          providerId: 'openai',
          upstreamModelId: 'gpt-fixture',
          providerSlug: null,
          priority: 0,
        },
      ],
    },
  ],
});

const healthDestination = {
  id: 'approved-destination',
  transportProviderId: 'openai',
  providerId: 'openai',
  upstreamModelId: 'private-model',
};
const healthSnapshot = () => ({
  destination: healthDestination,
  policy: {
    version: 'health-v1',
    mode: 'passive',
    windowMs: 10000,
    freshnessMs: 5000,
    minimumSamples: 1,
    maxSamples: 10,
    maxFailurePermille: 0,
    pollIntervalMs: 1000,
    timeoutMs: 100,
    backoffBaseMs: 1000,
    backoffMaxMs: 2000,
  },
  approvedAt: 90000,
  validUntil: 200000,
  evidence: {
    destination: healthDestination,
    policyVersion: 'health-v1',
    healthy: true,
    reason: 'healthy',
    passiveObservedAt: 99999,
    statusObservedAt: null,
  },
});

test('health readback requires an explicit destination grant and current approved evidence', async () => {
  const collector = createHealthCollector({
    policy: captureHealthPolicy(healthSnapshot().policy),
    destinations: [healthDestination],
    now: () => 100000,
  });
  assert.equal(
    collector.ingest(healthDestination.id, {
      id: 'synthetic-observation',
      observedAt: 99999,
      outcome: 'success',
    }),
    true,
  );
  let snapshot: unknown = {
    ...healthSnapshot(),
    evidence: collector.evidence(healthDestination.id),
  };
  let reads = 0;
  const f = await fixture({
    readHealth: async () => {
      reads++;
      return snapshot;
    },
  });
  try {
    const session = await f.login();
    const read = (target = 'approved-destination') =>
      f.request(`/management/v1/health?destination=${target}`, { cookie: session.cookie });
    await f.grant([{ effect: 'Allow', actions: ['routing:*', 'usage:*'], resources: ['*'] }]);
    assert.equal((await read()).status, 403);
    assert.equal(reads, 0);
    await f.grant([
      {
        effect: 'Allow',
        actions: ['health:Read'],
        resources: ['health-destination:approved-destination'],
      },
    ]);
    const result = await read();
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      destinationId: 'approved-destination',
      policyVersion: 'health-v1',
      observedAt: 100000,
      passiveObservedAt: 99999,
      statusObservedAt: null,
      status: 'healthy',
    });
    assert.equal((await read('foreign-tenant')).status, 403);
    for (const bad of [
      undefined,
      { ...healthSnapshot(), validUntil: 100000 },
      { ...healthSnapshot(), approvedAt: 100001 },
      { ...healthSnapshot(), evidence: { ...healthSnapshot().evidence, passiveObservedAt: 95000 } },
      { ...healthSnapshot(), evidence: { ...healthSnapshot().evidence, statusObservedAt: 100001 } },
      { ...healthSnapshot(), evidence: { ...healthSnapshot().evidence, passiveObservedAt: null } },
      { ...healthSnapshot(), evidence: { ...healthSnapshot().evidence, healthy: false } },
      { ...healthSnapshot(), policy: { ...healthSnapshot().policy, mode: 'both' } },
      { ...healthSnapshot(), evidence: { ...healthSnapshot().evidence, policyVersion: 'wrong' } },
      {
        ...healthSnapshot(),
        evidence: {
          ...healthSnapshot().evidence,
          destination: { ...healthDestination, providerId: 'foreign' },
        },
      },
    ]) {
      snapshot = bad;
      assert.equal((await read()).status, 503);
    }
    await f.grant([
      { effect: 'Allow', actions: ['health:Read'], resources: ['*'] },
      {
        effect: 'Deny',
        actions: ['health:Read'],
        resources: ['health-destination:approved-destination'],
      },
    ]);
    assert.equal((await read()).status, 403);
    await f.grant([{ effect: 'Allow', actions: ['health:Read'], resources: ['*'] }]);
    snapshot = {
      ...healthSnapshot(),
      evidence: { ...healthSnapshot().evidence, healthy: false, reason: 'unhealthy' },
    };
    assert.equal(((await (await read()).json()) as { status: string }).status, 'unhealthy');
    await f.db.exec('SET synchronous_commit=off');
    assert.equal((await read()).status, 503);
  } finally {
    await f.db.close();
  }
});

type QueryResult = { readonly rows: readonly unknown[] };
type InterceptQuery = (
  sql: string,
  params: readonly unknown[],
  fallback: () => Promise<QueryResult>,
) => Promise<QueryResult>;
function connectionFor(
  db: PGlite,
  interceptQuery?: InterceptQuery,
): MigrationConnection & {
  query: (sql: string, params: readonly unknown[]) => Promise<QueryResult>;
} {
  return {
    query: (sql, params) => {
      const fallback = () => db.query(sql, [...params]);
      return interceptQuery ? interceptQuery(sql, params, fallback) : fallback();
    },
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => {
            const fallback = () => tx.query(sql, [...params]);
            return interceptQuery ? interceptQuery(sql, params, fallback) : fallback();
          },
        }),
      ),
  };
}

test('readback never releases expired evidence and missing sources remain unavailable', async () => {
  let now = 100000;
  const f = await fixture({ clock: () => now, readHealth: async () => healthSnapshot() });
  try {
    assert.equal(
      (await f.request('/management/v1/health?destination=approved-destination')).status,
      401,
    );
    const session = await f.login();
    await f.grant([
      { effect: 'Allow', actions: ['health:Read', 'reservations:ReadSelf'], resources: ['*'] },
    ]);
    const response = await f.request('/management/v1/health?destination=approved-destination', {
      cookie: session.cookie,
    });
    assert.equal(response.status, 200);
    assert.equal(f.handle.canCommit(response), true);
    now = 104999;
    assert.equal(f.handle.canCommit(response), false);
    assert.equal(
      (await f.request('/management/v1/reservations', { cookie: session.cookie })).status,
      503,
    );
    await f.db.query('UPDATE management_credentials SET enabled=false WHERE principal_id=$1', [
      human,
    ]);
    assert.equal(
      (
        await f.request('/management/v1/health?destination=approved-destination', {
          cookie: session.cookie,
        })
      ).status,
      401,
    );
  } finally {
    await f.db.close();
  }
  const absent = await fixture({ connection: false });
  try {
    const session = await absent.login();
    await absent.grant([
      { effect: 'Allow', actions: ['health:Read', 'reservations:ReadSelf'], resources: ['*'] },
    ]);
    assert.equal(
      (
        await absent.request('/management/v1/health?destination=approved-destination', {
          cookie: session.cookie,
        })
      ).status,
      503,
    );
    assert.equal(
      (await absent.request('/management/v1/reservations', { cookie: session.cookie })).status,
      503,
    );
  } finally {
    await absent.db.close();
  }
});

test('readback GET paths cross the bounded loopback socket with session authorization', async () => {
  const f = await fixture({ readHealth: async () => healthSnapshot() });
  const server = createBuiltinManagementServer(origin, f.handle, f.handle.canCommit);
  try {
    const session = await f.login();
    await f.grant([
      { effect: 'Allow', actions: ['health:Read', 'reservations:ReadSelf'], resources: ['*'] },
    ]);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const port = address.port;
    const wire = (path: string) =>
      new Promise<number>((resolve, reject) => {
        const request = nodeRequest(
          {
            host: '127.0.0.1',
            port,
            path,
            headers: {
              host: new URL(origin).host,
              cookie: session.cookie,
              'sec-fetch-site': 'same-origin',
              'sec-fetch-mode': 'same-origin',
              'sec-fetch-dest': 'empty',
              'x-iamrouter-management': '1',
              accept: 'application/json',
            },
          },
          (response) => {
            response.resume();
            response.once('end', () => resolve(response.statusCode ?? 0));
          },
        );
        request.once('error', reject);
        request.end();
      });
    assert.equal(await wire('/management/v1/health?destination=approved-destination'), 200);
    assert.equal(await wire('/management/v1/reservations'), 503);
    assert.equal(await wire('/management/v1/reservations?principalId=other-human'), 403);
    await f.grant([{ effect: 'Deny', actions: ['health:Read'], resources: ['*'] }]);
    assert.equal(await wire('/management/v1/health?destination=approved-destination'), 403);
  } finally {
    server.closeAllConnections();
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    await f.db.close();
  }
});

async function fixture(
  options: {
    tokenWrites?: boolean;
    routingWrites?: boolean;
    connection?: boolean;
    clock?: () => number;
    readHealth?: (id: string) => Promise<unknown>;
    runtimeModelCatalog?: BuiltinManagementPorts['runtimeModelCatalog'];
    interceptOwnerQuery?: InterceptQuery;
  } = {},
) {
  const db = new PGlite();
  await applyPgliteTestMigrations(db);
  await db.exec(
    `INSERT INTO iam_principals VALUES ('${human}','human',true),('other-human','human',true),('service-a','service',true)`,
  );
  const connection = connectionFor(db, options.interceptOwnerQuery);
  await createBuiltinManagementStore(connection).enroll(
    'synthetic.user',
    human,
    await hashManagementPassword(password),
    'setup',
  );
  const ledger = createPostgresUsageLedger(connection);
  for (const [principalId, attemptId, occurredAt] of [
    [human, 'attempt-a', 1000],
    [human, 'attempt-b', 2000],
    ['other-human', 'foreign', 3000],
  ] as const)
    await ledger(
      buildUsageRecord({
        principalId,
        attemptId,
        occurredAt,
        modelAlias: 'chat',
        credentialId: 'existing-proxy-credential',
        policyVersions: [{ id: 'original', version: 'v1' }],
        requestId: `chat-${attemptId}`,
        routeKind: 'managed',
        upstreamModelId: 'gpt',
        selectedCandidateId: 'candidate',
        actualInferenceProviderId: 'openai',
        latencyMs: 5,
        outcome: 'succeeded',
        possiblyBilled: true,
        possibleDuplicate: false,
        providerUsage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  const gatewayAudit = createPostgresGatewayAuditStore(connection, () => 5000);
  for (const [principalId, requestId] of [
    [human, 'gateway-first'],
    ['other-human', 'gateway-foreign'],
  ] as const)
    await gatewayAudit.append({
      kind: 'models-listed',
      principalId,
      requestId,
      credentialId: 'historical-proxy',
      policyVersions: [{ id: 'original', version: 'v1' }],
      count: 1,
    });
  const now = 100000;
  const handle = createBuiltinManagementHandler({
    ...(options.runtimeModelCatalog ? { runtimeModelCatalog: options.runtimeModelCatalog } : {}),
    ...(options.readHealth ? { readHealth: options.readHealth } : {}),
    client: connection,
    origin,
    now: options.clock ?? (() => now),
    monotonic: () => now,
    ...(options.connection === false ? {} : { connection }),
    ...(options.tokenWrites ? { tokenWrites: { connection } } : {}),
    ...(options.routingWrites
      ? { routingWrites: { connection, loadRegistry: async () => registry } }
      : {}),
  });
  const request = (
    path: string,
    init: {
      method?: string;
      cookie?: string;
      body?: unknown;
      rawBody?: string;
      csrf?: string;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const method = init.method ?? 'GET';
    return handle(
      new Request(`${origin}${path}`, {
        method,
        headers: {
          host: new URL(origin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          ...(method === 'POST' ? { 'content-type': 'application/json', origin } : {}),
          ...(init.cookie ? { cookie: init.cookie } : {}),
          ...(init.csrf === undefined ? {} : { 'x-csrf-token': init.csrf }),
          ...init.headers,
        },
        ...(init.rawBody !== undefined
          ? { body: init.rawBody }
          : init.body === undefined
            ? {}
            : { body: JSON.stringify(init.body) }),
      }),
    );
  };
  async function login() {
    const boot = await request('/management/auth/bootstrap');
    const control = {
      cookie: boot.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: ((await boot.json()) as { csrf: string }).csrf,
    };
    const response = await request('/management/auth/login', {
      method: 'POST',
      cookie: control.cookie,
      body: { account: 'synthetic.user', password, csrf: control.csrf },
    });
    assert.equal(response.status, 200);
    return {
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: ((await response.json()) as { csrf: string }).csrf,
    };
  }
  async function grant(statements: unknown[]) {
    await db.query('DELETE FROM iam_principal_policies WHERE principal_id=$1', [human]);
    await db.query('DELETE FROM iam_policies WHERE policy_id=$1', ['dashboard']);
    await db.query('INSERT INTO iam_policies VALUES ($1,$2,$3::jsonb)', [
      'dashboard',
      `v${Math.random().toString(36).slice(2, 8)}`,
      JSON.stringify(statements),
    ]);
    await db.query('INSERT INTO iam_principal_policies VALUES ($1,$2)', [human, 'dashboard']);
  }
  return { db, handle, request, login, grant };
}

test('reservation readback requires its own grant and preserves exact self quota semantics', async () => {
  const f = await fixture();
  try {
    const session = await f.login();
    const read = (query = '') =>
      f.request(`/management/v1/reservations${query}`, { cookie: session.cookie });
    await f.grant([{ effect: 'Allow', actions: ['usage:*', 'routing:*'], resources: ['*'] }]);
    assert.equal((await read()).status, 403);
    await f.grant([
      { effect: 'Allow', actions: ['reservations:ReadSelf'], resources: [`principal:${human}`] },
    ]);
    assert.equal((await read()).status, 503);
    await f.db.query('INSERT INTO reservation_principals VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
      human,
      'policy-v1',
      'USD',
      10000,
      0,
      '0.1234567890123456789',
      200000,
      true,
    ]);
    await f.db.query('INSERT INTO reservation_principals VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
      'other-human',
      'foreign-policy',
      'EUR',
      10000,
      999,
      '999999',
      200000,
      false,
    ]);
    for (const [requestId, principalId, window] of [
      ['old-hold', human, 90000],
      ['current-debit', human, 100000],
      ['old-debit', human, 90000],
      ['foreign', 'other-human', 100000],
    ] as const) {
      await f.db.query(
        'INSERT INTO routing_reservations VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb)',
        [
          requestId,
          principalId,
          window,
          principalId === human ? 'USD' : 'EUR',
          10000,
          95000,
          null,
          '{}',
          'policy-v1',
          '{}',
        ],
      );
      await f.db.query(
        'INSERT INTO routing_reservation_attempts (request_id,candidate_id,liability,debit) VALUES ($1,$2,$3,$4)',
        [requestId, 'candidate', '0.1', requestId === 'old-hold' ? null : '0.02'],
      );
    }
    const response = await read();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      observedAt: 100000,
      policyVersion: 'policy-v1',
      currency: 'USD',
      windowStart: 100000,
      windowMs: 10000,
      requestLimit: 0,
      admittedRequests: 1,
      budget: '0.1234567890123456789',
      monetaryExposure: '0.12',
      validUntil: 200000,
      blocked: true,
    });
    assert.equal((await read('?principalId=other-human')).status, 403);
    await f.grant([
      { effect: 'Allow', actions: ['reservations:ReadSelf'], resources: ['principal:other-human'] },
    ]);
    assert.equal((await read()).status, 403);
    await f.grant([
      { effect: 'Allow', actions: ['reservations:ReadSelf'], resources: ['*'] },
      { effect: 'Deny', actions: ['reservations:ReadSelf'], resources: [`principal:${human}`] },
    ]);
    assert.equal((await read()).status, 403);
    const audit = await f.db.query<{ outcome: string }>(
      "SELECT outcome FROM management_auth_audit WHERE operation='session'",
    );
    assert.ok(audit.rows.some((row) => row.outcome === 'denied'));
    await f.grant([
      { effect: 'Allow', actions: ['reservations:ReadSelf'], resources: [`principal:${human}`] },
    ]);
    await f.db.query(
      'UPDATE reservation_principals SET valid_until_ms=100000 WHERE principal_id=$1',
      [human],
    );
    assert.equal((await read()).status, 503);
    await f.db.query(
      'UPDATE reservation_principals SET valid_until_ms=200000, currency=$2 WHERE principal_id=$1',
      [human, 'EUR'],
    );
    assert.equal((await read()).status, 503);
    await f.db.query('UPDATE reservation_principals SET currency=$2 WHERE principal_id=$1', [
      human,
      'USD',
    ]);
    await f.db.query('UPDATE iam_principals SET active=false WHERE principal_id=$1', [human]);
    assert.equal((await read()).status, 401);
  } finally {
    await f.db.close();
  }
});

test('session usage history returns the caller page with ReadSelf and audits admission plus decision', async () => {
  const f = await fixture();
  try {
    const session = await f.login();
    await f.grant([
      { effect: 'Allow', actions: ['usage:ReadSelf'], resources: [`principal:${human}`] },
    ]);
    const response = await f.request('/management/v1/usage?limit=10', { cookie: session.cookie });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = (await response.json()) as {
      data: { attemptId: string }[];
      has_more: boolean;
      next_cursor: string | null;
    };
    assert.deepEqual(
      body.data.map((row) => row.attemptId),
      ['attempt-b', 'attempt-a'],
    );
    assert.equal(body.has_more, false);
    const decisions = await f.db.query<{ request_id: string; outcome: string; mode: string }>(
      'SELECT request_id, outcome, mode FROM sso_usage_audit_events',
    );
    assert.equal(decisions.rows.length, 1);
    assert.equal(decisions.rows[0]?.outcome, 'ready');
    assert.equal(decisions.rows[0]?.mode, 'self');
    const admission = await f.db.query<{ outcome: string; principal_id: string }>(
      "SELECT outcome, principal_id FROM management_auth_audit WHERE operation='session' AND request_id=$1",
      [decisions.rows[0]?.request_id],
    );
    assert.deepEqual(admission.rows, [{ outcome: 'allowed', principal_id: human }]);

    const csv = await f.request('/management/v1/usage?format=csv', { cookie: session.cookie });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type') ?? '', /^text\/csv/u);
    assert.equal(csv.headers.get('x-has-more'), 'false');

    const other = await f.request('/management/v1/usage?principal_id=other-human', {
      cookie: session.cookie,
    });
    assert.equal(other.status, 403);
    assert.equal(
      (await f.request('/management/v1/usage?bogus=1', { cookie: session.cookie })).status,
      400,
    );
    await f.grant([]);
    assert.equal((await f.request('/management/v1/usage', { cookie: session.cookie })).status, 403);
    assert.equal((await f.request('/management/v1/usage')).status, 401);
  } finally {
    await f.db.close();
  }
});

test('session audit history is principal-scoped by audit:Read and explicit Deny wins', async () => {
  const f = await fixture();
  try {
    const session = await f.login();
    await f.grant([
      { effect: 'Allow', actions: ['audit:Read'], resources: [`principal:${human}`] },
    ]);
    const response = await f.request('/management/v1/audit?limit=5', { cookie: session.cookie });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: { requestId: string }[] };
    assert.deepEqual(
      body.data.map((event) => event.requestId),
      ['gateway-first'],
    );
    assert.equal(
      (await f.request('/management/v1/audit?principal_id=other-human', { cookie: session.cookie }))
        .status,
      403,
    );
    await f.grant([
      { effect: 'Allow', actions: ['audit:Read'], resources: ['principal:*'] },
      { effect: 'Deny', actions: ['audit:Read'], resources: [`principal:${human}`] },
    ]);
    assert.equal((await f.request('/management/v1/audit', { cookie: session.cookie })).status, 403);
    const access = await f.db.query<{ outcome: string }>(
      'SELECT outcome FROM sso_audit_history_access_events ORDER BY event_id',
    );
    assert.deepEqual(
      access.rows.map((row) => row.outcome),
      ['ready', 'forbidden', 'forbidden'],
    );
  } finally {
    await f.db.close();
  }
});

test('model list and detail project published metadata while IAM hides denied models', async () => {
  const f = await fixture();
  try {
    const metadata = descriptiveModel(undefined, 'chat').openRouterMetadata;
    await f.db.query(
      `INSERT INTO catalog_models(alias,created_at_seconds,enabled,openrouter_metadata) VALUES ('chat',1,true,$1::jsonb)`,
      [JSON.stringify(metadata)],
    );
    await f.db.exec(`INSERT INTO catalog_routes(route_id,alias,kind,version,candidates) VALUES ('r1','chat','managed','v1','[{"id":"c1","kind":"managed","upstreamModelId":"private-upstream","providerId":"openai"}]');
      UPDATE catalog_models SET active_route_id='r1';`);
    const session = await f.login();
    await f.grant([
      {
        effect: 'Allow',
        actions: ['llm:InvokeModel', 'llm:UseProvider'],
        resources: ['model:*', 'provider:*'],
      },
    ]);
    const list = (await (
      await f.request('/management/v1/models', { cookie: session.cookie })
    ).json()) as {
      data: Record<string, unknown>[];
    };
    assert.equal(list.data[0]?.id, 'chat');
    assert.equal(list.data[0]?.name, metadata?.name);
    assert.ok(
      Array.isArray(
        (list.data[0]?.architecture as { input_modalities: unknown })?.input_modalities,
      ),
    );
    assert.equal(Object.hasOwn(list.data[0] ?? {}, 'description'), false);
    const detail = await f.request('/management/v1/models/chat', { cookie: session.cookie });
    assert.equal(detail.status, 200);
    const model = (await detail.json()) as Record<string, unknown>;
    assert.equal(model.id, 'chat');
    assert.equal(model.description, metadata?.description);
    assert.doesNotMatch(JSON.stringify(model), /private-upstream/u);
    assert.equal(
      (await f.request('/management/v1/models/unknown', { cookie: session.cookie })).status,
      404,
    );
    await f.grant([
      {
        effect: 'Allow',
        actions: ['llm:InvokeModel', 'llm:UseProvider'],
        resources: ['model:*', 'provider:*'],
      },
      { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:openai'] },
    ]);
    assert.equal(
      (await f.request('/management/v1/models/chat', { cookie: session.cookie })).status,
      404,
    );
    assert.equal((await f.request('/management/v1/models/chat')).status, 401);
    assert.equal(
      (await f.request('/management/v1/models/chat?x=1', { cookie: session.cookie })).status,
      403,
    );
  } finally {
    await f.db.close();
  }
});

test('routing read requires header CSRF, routing:ReadConfiguration and strips credential references', async () => {
  const f = await fixture({ routingWrites: true });
  try {
    const session = await f.login();
    const read = (body: unknown, csrf: string | null = session.csrf) =>
      f.request('/management/v1/routing-configurations/read', {
        method: 'POST',
        cookie: session.cookie,
        body,
        ...(csrf === null ? {} : { csrf }),
      });
    assert.equal((await read({ revision: null }, null)).status, 403);
    assert.equal((await read({ revision: null }, 'wrong')).status, 403);
    assert.equal((await read({ revision: null })).status, 403);
    await f.grant([
      {
        effect: 'Allow',
        actions: [
          'routing:ReadConfiguration',
          'routing:WriteConfiguration',
          'routing:PublishConfiguration',
        ],
        resources: ['routing-configuration:organization'],
      },
    ]);
    assert.equal((await read({ revision: null }, null)).status, 403);
    assert.equal((await read({ revision: null }, `${session.csrf}x`)).status, 403);
    const current = await read({ revision: null });
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), { publication: { revision: null, generation: 0 } });

    const created = await f.request('/management/v1/routing-configurations/create', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { configuration: configuration() },
    });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), { revision: 1 });
    const saved = await read({ revision: 1 });
    assert.equal(saved.status, 200);
    const text = await saved.text();
    assert.doesNotMatch(text, /credentialRef|secret:synthetic/u);
    assert.match(text, /candidate-1/u);
    const reg = await read({ view: 'approved-registry' });
    assert.equal(reg.status, 200);
    assert.doesNotMatch(await reg.text(), /credentialRef|secret:synthetic/u);

    const conflict = await f.request('/management/v1/routing-configurations/publish', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { revision: 1, expectedRevision: null, expectedGeneration: 7 },
    });
    assert.equal(conflict.status, 409);
    const published = await f.request('/management/v1/routing-configurations/publish', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { revision: 1, expectedRevision: null, expectedGeneration: 0 },
    });
    assert.equal(published.status, 200);
    assert.deepEqual(await published.json(), { revision: 1, generation: 1 });
    const audit = await f.db.query<{ operation: string; outcome: string }>(
      'SELECT operation, outcome FROM owned_configuration_audit ORDER BY event_id',
    );
    assert.ok(audit.rows.some((row) => row.operation === 'publish' && row.outcome === 'conflict'));
  } finally {
    await f.db.close();
  }
});

test('routing settings save uses session CSRF and existing Write and Publish permissions with redacted current settings', async () => {
  const f = await fixture({ routingWrites: true });
  try {
    const session = await f.login();
    const save = (csrf: string | null = session.csrf) =>
      f.request('/management/v1/routing-configurations/save', {
        method: 'POST',
        cookie: session.cookie,
        ...(csrf === null ? {} : { csrf }),
        body: { configuration: configuration(), expectedRevision: null, expectedGeneration: 0 },
      });
    assert.equal((await save(null)).status, 403);
    assert.equal((await save()).status, 403);
    await f.grant([
      {
        effect: 'Allow',
        actions: ['routing:ReadConfiguration', 'routing:WriteConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);
    assert.equal((await save()).status, 403);
    await f.grant([
      {
        effect: 'Allow',
        actions: [
          'routing:ReadConfiguration',
          'routing:WriteConfiguration',
          'routing:PublishConfiguration',
        ],
        resources: ['routing-configuration:organization'],
      },
    ]);
    const saved = await save();
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { revision: 1, generation: 1 });
    const current = await f.request('/management/v1/routing-configurations/read', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { view: 'settings' },
    });
    assert.equal(current.status, 200);
    const text = await current.text();
    assert.match(text, /candidate-1/u);
    assert.doesNotMatch(text, /credentialRef|secret:synthetic/u);
    assert.equal((await save()).status, 409);
  } finally {
    await f.db.close();
  }
});

test('Models uses the selected runtime catalog and filters route IDs without exposing private fallback configuration', async () => {
  let calls = 0;
  const models = ['configured-fast', 'configured-private'].map((alias) => ({
    alias,
    created: 1,
    enabled: true,
    routes: [
      {
        kind: 'managed' as const,
        candidates: [
          {
            id: 'private-slot',
            kind: 'managed' as const,
            providerId: 'openai',
            upstreamModelId: 'private-upstream',
          },
        ],
      },
    ],
  }));
  const f = await fixture({
    runtimeModelCatalog: {
      listPublishedModels: async () => {
        calls++;
        return models;
      },
      findPublishedModel: async (alias) => models.find((model) => model.alias === alias),
    },
  });
  try {
    const session = await f.login();
    const initial = await f.request('/management/v1/models', { cookie: session.cookie });
    assert.equal(initial.status, 200);
    assert.ok(calls > 0);
    await f.grant([
      { effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['model:configured-fast'] },
      { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:openai'] },
    ]);
    const visible = await f.request('/management/v1/models', { cookie: session.cookie });
    const data = (await visible.json()) as { data: { id: string }[] };
    assert.deepEqual(
      data.data.map((model) => model.id),
      ['configured-fast'],
    );
    assert.doesNotMatch(
      JSON.stringify(data),
      /private-slot|private-upstream|fallback|strategy|credential/,
    );
    assert.equal(
      (await f.request('/management/v1/models/configured-private', { cookie: session.cookie }))
        .status,
      404,
    );
    assert.equal(
      (await f.request('/management/v1/models/configured-fast', { cookie: session.cookie })).status,
      200,
    );
    assert.equal(
      (
        await f.request('/management/v1/routing-configurations/read', {
          method: 'POST',
          cookie: session.cookie,
          csrf: session.csrf,
          body: { view: 'settings' },
        })
      ).status,
      403,
    );
  } finally {
    await f.db.close();
  }
});

test('write routes are absent without writer ports and routing read is absent without a connection', async () => {
  const f = await fixture({ connection: false });
  try {
    const session = await f.login();
    assert.equal((await f.request('/management/v1/usage', { cookie: session.cookie })).status, 404);
    for (const path of [
      '/management/v1/proxy-tokens',
      '/management/v1/proxy-tokens/revoke',
      '/management/v1/routing-configurations/create',
      '/management/v1/routing-configurations/publish',
      '/management/v1/routing-configurations/read',
      '/management/v1/account/password',
    ])
      assert.equal(
        (
          await f.request(path, {
            method: 'POST',
            cookie: session.cookie,
            csrf: session.csrf,
            body: {},
          })
        ).status,
        404,
        path,
      );
    const state = (await (
      await f.request('/management/auth/session', { cookie: session.cookie })
    ).json()) as {
      capabilities: Record<string, boolean>;
    };
    assert.deepEqual(state.capabilities, {
      usage: false,
      audit: false,
      routingConfiguration: false,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
      providerAccounts: false,
      iam: false,
      iamWrites: false,
      overview: false,
      accountSessions: true,
      passwordChange: false,
      routingDryRun: false,
      routingState: false,
      routingTraces: false,
      jevChoice: false,
      jevConfigWrites: false,
    });
  } finally {
    await f.db.close();
  }
});

test('opt-in proxy token issue and revoke require CSRF and iam:Manage and audit decisions', async () => {
  const f = await fixture({ tokenWrites: true });
  try {
    const session = await f.login();
    const issue = (body: unknown, csrf: string | null = session.csrf) =>
      f.request('/management/v1/proxy-tokens', {
        method: 'POST',
        cookie: session.cookie,
        body,
        ...(csrf === null ? {} : { csrf }),
      });
    const expiresAt = 100000 + 86_400_000;
    assert.equal((await issue({ principalId: 'service-a', expiresAt }, null)).status, 403);
    assert.equal((await issue({ principalId: 'service-a', expiresAt })).status, 403);
    await f.grant([
      { effect: 'Allow', actions: ['iam:Manage'], resources: ['principal:service-a'] },
    ]);
    assert.equal((await issue({ principalId: 'service-a' })).status, 400);
    const issued = await issue({ principalId: 'service-a', expiresAt });
    assert.equal(issued.status, 201);
    const body = (await issued.json()) as { credentialId: string; token: string };
    assert.ok(body.credentialId && body.token);
    const revoked = await f.request('/management/v1/proxy-tokens/revoke', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { credentialId: body.credentialId },
    });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await revoked.json(), { revoked: true });
    const decisions = await f.db.query<{ operation: string; outcome: string }>(
      'SELECT operation, outcome FROM token_management_decisions ORDER BY event_id',
    );
    assert.deepEqual(
      decisions.rows.map((row) => `${row.operation}:${row.outcome}`),
      ['issue:denied', 'issue:allowed', 'revoke:allowed'],
    );
    const state = (await (
      await f.request('/management/auth/session', { cookie: session.cookie })
    ).json()) as {
      capabilities: Record<string, boolean>;
    };
    assert.equal(state.capabilities.tokenWrites, true);
    assert.equal(state.capabilities.routingWrites, false);
    const audit = await f.db.query('SELECT * FROM management_auth_audit');
    assert.doesNotMatch(JSON.stringify(audit.rows), new RegExp(body.token, 'u'));
  } finally {
    await f.db.close();
  }
});

test('duplicate login fields retain the last value and normal authentication denial', async () => {
  const f = await fixture();
  try {
    const boot = await f.request('/management/auth/bootstrap');
    const { csrf } = (await boot.json()) as { csrf: string };
    const response = await f.request('/management/auth/login', {
      method: 'POST',
      cookie: boot.headers.get('set-cookie')?.split(';')[0] ?? '',
      rawBody: `{"csrf":${JSON.stringify(csrf)},"account":"synthetic.user","password":${JSON.stringify(password)},"password":null}`,
    });
    assert.equal(response.status, 401);
  } finally {
    await f.db.close();
  }
});

test('built-in issue route rejects duplicate decoded JSON keys before decision or mutation', async () => {
  const f = await fixture({ tokenWrites: true });
  try {
    const session = await f.login();
    await f.grant([
      { effect: 'Allow', actions: ['iam:Manage'], resources: ['principal:service-a'] },
    ]);
    const cases = [
      '{"principalId":"service-a","expiresAt":100000,"expiresAt":"never"}',
      '{"principalId":"service-a","expiresAt":"never","expiresAt":100000}',
      '{"principalId":"service-a","principalId":"other-human","expiresAt":100000}',
      '{"principalId":"service-a","expiresAt":100000,"\\u0070rincipalId":"other-human"}',
      '{"principalId":"service-a","expiresAt":100000,"\\u0065xpiresAt":"never"}',
    ];
    for (const rawBody of cases) {
      const response = await f.request('/management/v1/proxy-tokens', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        rawBody,
      });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(
      (await f.db.query('SELECT COUNT(*)::int AS count FROM proxy_credentials')).rows[0],
      { count: 0 },
    );
    assert.deepEqual(
      (await f.db.query('SELECT COUNT(*)::int AS count FROM token_management_decisions')).rows[0],
      { count: 0 },
    );
  } finally {
    await f.db.close();
  }
});

test('proxy token issue maps missing target to 400 and target-state faults remain 503', async () => {
  let ownerLookups = 0;
  let ownerRows: readonly unknown[] | undefined;
  let ownerFailure: Error | undefined;
  const f = await fixture({
    tokenWrites: true,
    interceptOwnerQuery: async (sql, _params, fallback) => {
      if (!sql.startsWith('SELECT principal_id, kind FROM iam_principals')) return fallback();
      ownerLookups++;
      if (ownerFailure) throw ownerFailure;
      return ownerRows === undefined ? fallback() : { rows: ownerRows };
    },
  });
  try {
    const session = await f.login();
    const expiresAt = 100000 + 86_400_000;
    const issue = (principalId: string) =>
      f.request('/management/v1/proxy-tokens', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        body: { principalId, expiresAt },
      });
    const counts = async () => ({
      credentials: (
        await f.db.query<{ count: number }>('SELECT COUNT(*)::int AS count FROM proxy_credentials')
      ).rows[0]?.count,
      events: (
        await f.db.query<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM proxy_credential_events',
        )
      ).rows[0]?.count,
    });
    const decisions = async () =>
      (
        await f.db.query<{ outcome: string }>(
          'SELECT outcome FROM token_management_decisions ORDER BY event_id',
        )
      ).rows;

    assert.equal((await issue('missing-principal')).status, 403);
    assert.equal(ownerLookups, 0);
    assert.deepEqual(await decisions(), [{ outcome: 'denied' }]);
    assert.deepEqual(await counts(), { credentials: 0, events: 0 });

    await f.grant([
      { effect: 'Allow', actions: ['iam:Manage'], resources: ['principal:*'] },
      { effect: 'Deny', actions: ['iam:Manage'], resources: ['principal:missing-principal'] },
    ]);
    assert.equal((await issue('missing-principal')).status, 403);
    assert.equal(ownerLookups, 0);
    assert.deepEqual(await decisions(), [{ outcome: 'denied' }, { outcome: 'denied' }]);
    assert.deepEqual(await counts(), { credentials: 0, events: 0 });

    await f.grant([{ effect: 'Allow', actions: ['iam:Manage'], resources: ['principal:*'] }]);
    const missing = await issue('missing-principal');
    assert.equal(missing.status, 400);
    assert.deepEqual(await missing.json(), { error: 'invalid_request' });
    assert.equal(ownerLookups, 1);
    assert.deepEqual(await counts(), { credentials: 0, events: 0 });
    assert.deepEqual(await decisions(), [
      { outcome: 'denied' },
      { outcome: 'denied' },
      { outcome: 'allowed' },
    ]);

    const valid = await issue('service-a');
    assert.equal(valid.status, 201);
    assert.equal(ownerLookups, 2);
    assert.deepEqual(await counts(), { credentials: 1, events: 1 });

    const targetFaults: readonly {
      readonly label: string;
      readonly rows?: readonly unknown[];
      readonly failure?: Error;
    }[] = [
      {
        label: 'duplicate rows',
        rows: [
          { principal_id: 'service-a', kind: 'human' },
          { principal_id: 'service-a', kind: 'service' },
        ],
      },
      {
        label: 'malformed row',
        rows: [{ principal_id: 'service-a' }],
      },
      {
        label: 'wrong principal row',
        rows: [{ principal_id: 'other-human', kind: 'service' }],
      },
      {
        label: 'unknown kind',
        rows: [{ principal_id: 'service-a', kind: 'private-driver-value' }],
      },
      {
        label: 'query fault',
        failure: Error('private-database-secret'),
      },
    ];
    for (const fault of targetFaults) {
      ownerRows = fault.rows;
      ownerFailure = fault.failure;
      const response = await issue('service-a');
      assert.equal(response.status, 503, fault.label);
      assert.equal((await response.text()).includes('private-database-secret'), false);
      assert.deepEqual(await counts(), { credentials: 1, events: 1 }, fault.label);
    }
  } finally {
    await f.db.close();
  }
});

test('dedicated audit append fails closed under asynchronous commit without releasing data', async () => {
  const f = await fixture();
  try {
    const session = await f.login();
    await f.grant([
      { effect: 'Allow', actions: ['usage:ReadSelf'], resources: [`principal:${human}`] },
    ]);
    await f.db.exec('SET synchronous_commit=off');
    const response = await f.request('/management/v1/usage', { cookie: session.cookie });
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /attempt-/u);
  } finally {
    await f.db.close();
  }
});

test('socket bridge admits only bounded query strings and canonical single-segment model detail', async () => {
  const seen: string[] = [];
  const server = createBuiltinManagementServer(
    origin,
    async (request) => {
      seen.push(new URL(request.url).pathname + new URL(request.url).search);
      return Response.json({ ok: true });
    },
    () => true,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const send = (path: string, method = 'GET', body?: string) =>
    new Promise<number>((resolve, reject) => {
      const req = nodeRequest(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path,
          method,
          headers: {
            host: new URL(origin).host,
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  try {
    assert.equal(await send('/management/v1/usage?limit=1&format=csv'), 200);
    assert.equal(await send('/management/v1/audit'), 200);
    assert.equal(await send('/management/v1/models/openai%2Fgpt-4o'), 200);
    assert.equal(await send('/management/v1/me?x=1'), 403);
    assert.equal(await send('/management/v1/models?x=1'), 403);
    assert.equal(await send('/management/v1/models/a/b'), 403);
    assert.equal(await send('/management/v1/models/'), 403);
    assert.equal(await send('/management/v1/models/..'), 403);
    assert.equal(await send('/management/v1/models/a?x=1'), 403);
    assert.equal(await send(`/management/v1/usage?${'a'.repeat(2049)}`), 403);
    assert.equal(await send('/management/v1/usage', 'POST', '{}'), 403);
    assert.equal(await send('/management/v1/routing-configurations/read', 'POST', '{}'), 200);
    assert.equal(await send('/management/v1/routing-configurations/read?x=1', 'POST', '{}'), 403);
    const large = JSON.stringify({ configuration: 'x'.repeat(200_000) });
    assert.equal(await send('/management/v1/routing-configurations/create', 'POST', large), 200);
    assert.equal(await send('/management/v1/proxy-tokens', 'POST', large), 403);
    assert.equal(await send('/management/v1/proxy-tokens/revoke', 'POST', '{}'), 200);
    assert.equal(await send('/management/v1/routing-configurations/publish', 'POST', '{}'), 200);
    assert.equal(await send('/management/v1/routing-configurations/import', 'POST', '{}'), 403);
    assert.deepEqual(seen.slice(0, 3), [
      '/management/v1/usage?limit=1&format=csv',
      '/management/v1/audit',
      '/management/v1/models/openai%2Fgpt-4o',
    ]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});

for (const mode of ['usage', 'audit'] as const) {
  test(`the served browser script exports ${mode} CSV through the real session handler`, async () => {
    const f = await fixture();
    try {
      const session = await f.login();
      await f.grant([
        {
          effect: 'Allow',
          actions: ['usage:ReadSelf', 'audit:Read'],
          resources: [`principal:${human}`],
        },
      ]);
      const asset = managementBrowserResponse(
        new Request(`${origin}/management.js`, {
          headers: {
            host: new URL(origin).host,
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'no-cors',
            'sec-fetch-dest': 'script',
          },
        }),
        origin,
      );
      assert.equal(asset?.status, 200);
      const elements = new Map<string, FakeNode>();
      const blobs: Blob[] = [];
      const exports: number[] = [];
      const root = new FakeNode('div');
      elements.set('dashboard-root', root);
      runInNewContext(await asset.text(), {
        document: {
          body: new FakeNode('body'),
          createElement: (tag: string) => new FakeNode(tag),
          createElementNS: (namespace: string, tag: string) => new FakeNode(tag, namespace),
          createTextNode: (value: string) => value,
          getElementById: (id: string) => {
            const node = elements.get(id) ?? new FakeNode('div');
            elements.set(id, node);
            return node;
          },
        },
        window: { addEventListener() {} },
        navigator: {},
        TextEncoder,
        Blob,
        setTimeout,
        URL: {
          createObjectURL: (blob: Blob) => {
            blobs.push(blob);
            return 'blob:synthetic';
          },
          revokeObjectURL() {},
        },
        // Adds only what a browser adds itself; every script-chosen header passes unchanged.
        fetch: async (path: string, init: RequestInit) => {
          const headers = new Headers(init.headers);
          headers.set('host', new URL(origin).host);
          headers.set('cookie', session.cookie);
          headers.set('sec-fetch-site', 'same-origin');
          headers.set('sec-fetch-mode', String(init.mode));
          headers.set('sec-fetch-dest', 'empty');
          if (init.method === 'POST') headers.set('origin', origin);
          const response = await f.handle(
            new Request(`${origin}${path}`, {
              method: init.method ?? 'GET',
              headers,
              ...(init.body ? { body: init.body } : {}),
            }),
          );
          if (path.includes('format=csv')) exports.push(response.status);
          return response;
        },
      });
      const find = async (accept: (node: FakeNode) => boolean) => {
        const deadline = Date.now() + 5000;
        for (;;) {
          const node = all(root).find(accept);
          if (node) return node;
          assert.ok(Date.now() < deadline, 'dashboard control did not appear');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      (await find((node) => node.attributes['data-view'] === 'history')).fire('click');
      if (mode === 'audit') (await find((node) => node.textContent === 'Audit')).fire('click');
      (await find((node) => node.textContent === 'Export current page CSV')).fire('click');
      const deadline = Date.now() + 5000;
      while (exports.length === 0 && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(exports, [200]);
      assert.equal(blobs.length, 1);
      assert.match(
        (await blobs[0]?.text()) ?? '',
        mode === 'usage' ? /attempt-a/u : /gateway-first/u,
      );
    } finally {
      await f.db.close();
    }
  });
}
