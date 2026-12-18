import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { executeRoutingDryRun } from '../src/routing/dry-run.ts';
import { planRoute } from '../src/routing/plan-route.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
import { createRoutingTargetStateStore } from '../src/routing/target-state.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';

test('executeRoutingDryRun matches live planRoute exactly and simulates multi-stage failover without upstream calls', () => {
  const targetStates = createRoutingTargetStateStore({ failureThreshold: 2 });
  targetStates.recordFailure('cand-1', { cause: 'rate-limit', retryAfterSeconds: 30 }, 10_000);

  const route = {
    id: 'auto-coding',
    alias: 'auto:coding',
    strategy: 'priority' as const,
    policy: { maxAttempts: 3, totalTimeoutMs: 45_000 },
    candidates: [
      {
        id: 'cand-1',
        transportProviderId: 'openai',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
        providerSlug: null,
        priority: 1,
        weight: 2,
      },
      {
        id: 'cand-2',
        transportProviderId: 'anthropic',
        providerId: 'anthropic',
        upstreamModelId: 'claude-sonnet',
        providerSlug: null,
        priority: 1,
        weight: 1,
      },
      {
        id: 'cand-3',
        transportProviderId: 'google',
        providerId: 'google',
        upstreamModelId: 'gemini-flash',
        providerSlug: null,
        priority: 2,
        weight: 1,
      },
    ],
    research: { enabled: false, environment: 'research' as const, sharePrompt: false },
  };
  const statements = [{ effect: 'Allow' as const, actions: ['llm:*'], resources: ['*'] }];

  const livePlan = planRoute({
    candidates: route.candidates.map((c) => ({
      id: c.id,
      stage: c.priority,
      transportProviderId: c.transportProviderId,
      providerId: c.providerId,
      upstreamModelId: c.upstreamModelId,
      weight: c.weight,
    })),
    authorizedIds: new Set(['cand-1', 'cand-2', 'cand-3']),
    strategy: route.strategy,
    targetStates: targetStates.snapshotMap(15_000),
    maxAttempts: route.policy.maxAttempts,
    now: 15_000,
  });

  const dryRun = executeRoutingDryRun({
    requestId: 'dry-1',
    principalId: 'human:admin',
    principalActive: true,
    statements,
    route,
    routeVersion: 'draft',
    targetStates: targetStates.snapshotMap(15_000),
    now: 15_000,
    seed: 7,
    simulatedFailures: {
      'cand-2': '503',
    },
  });

  // Exact parity with live planRoute
  assert.deepEqual(
    dryRun.attemptsPlanned.map((a) => a.candidateId),
    livePlan.attempts.map((a) => a.id),
  );
  assert.ok(dryRun.excluded.some((e) => e.candidateId === 'cand-1' && e.reason === 'cooldown'));
  // Simulated 503 on cand-2 fails over to stage 2 cand-3!
  assert.equal(dryRun.trace.outcome, 'succeeded');
  assert.equal(dryRun.trace.attempts.length, 2);
  assert.equal(dryRun.trace.attempts[0]?.candidateId, 'cand-2');
  assert.equal(dryRun.trace.attempts[0]?.httpStatus, 503);
  assert.equal(dryRun.trace.attempts[0]?.disposition, 'failover');
  assert.equal(dryRun.trace.attempts[1]?.candidateId, 'cand-3');
  assert.equal(dryRun.trace.attempts[1]?.status, 'succeeded');
  assert.equal(dryRun.trace.finalCandidateId, 'cand-3');
});

test('management HTTP exposes dry-run, state, state/reset, and traces with IAM, CSRF, and zero secret exposure', async () => {
  const db = await openMigrationTestDatabase();
  const client = {
    transaction: db.transaction,
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, params)),
  };
  let now = 20_000;
  await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);

  const passwordHash = await hashManagementPassword('StrongPassphrase!2026');
  await db.exec(`
    INSERT INTO iam_principals VALUES ('admin', 'human', true), ('viewer', 'human', true);
    INSERT INTO iam_policies VALUES
      ('admin-pol', 'v1', '[{"effect":"Allow","actions":["*"],"resources":["*"]}]'),
      ('viewer-pol', 'v1', '[{"effect":"Allow","actions":["llm:InvokeModel","llm:UseProvider","usage:ReadSelf"],"resources":["*"]}]');
    INSERT INTO iam_principal_policies VALUES ('admin', 'admin-pol'), ('viewer', 'viewer-pol');
  `);
  await client.query(
    'INSERT INTO management_credentials (account_name, principal_id, password_record, revision, enabled) VALUES ($1,$2,$3,$4,true),($5,$6,$7,$8,true)',
    ['admin', 'admin', passwordHash, 'rev-1', 'viewer', 'viewer', passwordHash, 'rev-1'],
  );

  const config = {
    schemaVersion: 1,
    providers: [
      {
        id: 'openai',
        kind: 'openai',
        origin: 'https://api.openai.com',
        credentialRef: 'secret:oa',
      },
      {
        id: 'anthropic',
        kind: 'anthropic',
        origin: 'https://api.anthropic.com',
        credentialRef: 'secret:an',
      },
    ],
    routes: [
      {
        id: 'route-auto',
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
          credentialRef: 'secret:jev',
          minProbability: 0.7,
          minMargin: 0.2,
          onUndecided: 'priority',
        },
      },
    ],
  };
  await client.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
     VALUES(1,$1::jsonb,'reg-v1',$2,'admin','[]')`,
    [JSON.stringify(config), now],
  );
  await db.exec(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
  );

  const targetStateStore = createRoutingTargetStateStore({ failureThreshold: 2 });
  targetStateStore.recordFailure('oa-primary', { cause: 'rate-limit', retryAfterSeconds: 60 }, now);
  const traceStore = createRoutingTraceStore();
  traceStore.record({
    requestId: 'live-req-1',
    occurredAtMs: now - 100,
    principalId: 'admin',
    modelAlias: 'auto',
    routeVersion: 'owned/v1/1/1/abc',
    mode: 'live',
    strategy: 'jev',
    outcome: 'succeeded',
    totalDurationMs: 320,
    maxAttempts: 4,
    plannedCandidates: [
      { candidateId: 'oa-primary', stage: 1, providerId: 'openai', upstreamModelId: 'gpt-4o' },
    ],
    excluded: [],
    attempts: [
      {
        attemptNumber: 1,
        stage: 1,
        candidateId: 'oa-primary',
        transportProviderId: 'openai',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
        status: 'succeeded',
        latencyMs: 310,
        possiblyBilled: true,
        contentDelivered: true,
      },
    ],
    finalCandidateId: 'oa-primary',
    finalProviderId: 'openai',
  });

  const origin = 'https://mgmt.internal.test';
  const handle = createBuiltinManagementHandler({
    client,
    connection: client,
    origin,
    now: () => (now += 10),
    targetStateStore,
    traceStore,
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
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method,
          headers: {
            host: new URL(origin).host,
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'same-origin',
            'sec-fetch-dest': 'empty',
            'x-iamrouter-management': '1',
            accept: 'application/json',
            ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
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
    assert.equal(boot.status, 200);
    const bootCookies = boot.headers['set-cookie'];
    const bootCookie =
      (Array.isArray(bootCookies) ? bootCookies[0] : bootCookies)?.split(';')[0] ?? '';
    const bootBody = JSON.parse(boot.text) as { csrf: string };
    const res = await rawRequest(
      '/management/auth/login',
      'POST',
      {
        origin,
        'content-type': 'application/json',
        cookie: bootCookie,
        'x-csrf-token': bootBody.csrf,
      },
      JSON.stringify({ account, password: 'StrongPassphrase!2026', csrf: bootBody.csrf }),
    );
    assert.equal(res.status, 200);
    const cookies = res.headers['set-cookie'];
    const cookie = (Array.isArray(cookies) ? cookies[0] : cookies)?.split(';')[0] ?? '';
    const body = JSON.parse(res.text) as { csrf: string };
    return { cookie, csrf: body.csrf };
  }

  async function mgmt(
    session: { cookie: string; csrf: string },
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
  ) {
    const headers: Record<string, string> = { cookie: session.cookie };
    let serialized: string | undefined;
    if (method === 'POST') {
      headers.origin = origin;
      headers['x-csrf-token'] = session.csrf;
      headers['content-type'] = 'application/json';
      serialized = JSON.stringify(body ?? {});
    }
    const res = await rawRequest(path, method, headers, serialized);
    return {
      status: res.status,
      json: async () => JSON.parse(res.text) as unknown,
    };
  }

  try {
    const admin = await login('admin');
    const viewer = await login('viewer');

    // 1. Admin runs dry-run on published route: sees oa-primary in cooldown and an-secondary planned
    const dryRes = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      simulatedJev: { mode: 'low-confidence' },
    });
    assert.equal(dryRes.status, 200);
    const dryBody = (await dryRes.json()) as {
      excluded: { candidateId: string; reason: string }[];
      attemptsPlanned: { candidateId: string }[];
      jev?: { outcome: string };
    };
    assert.equal(JSON.stringify(dryBody).includes('secret:'), false);
    assert.ok(
      dryBody.excluded.some((e) => e.candidateId === 'oa-primary' && e.reason === 'cooldown'),
    );
    assert.deepEqual(
      dryBody.attemptsPlanned.map((a) => a.candidateId),
      ['an-secondary'],
    );
    // Only 1 eligible candidate remains while oa-primary is in cooldown -> short-circuits Jev cleanly!
    assert.equal(dryBody.jev?.outcome, 'single-candidate');

    // 2. Admin checks state & resets oa-primary cooldown
    const stateRes = await mgmt(admin, '/management/v1/routing/state', 'GET');
    assert.equal(stateRes.status, 200);
    const stateBody = (await stateRes.json()) as {
      targets: { targetKey: string; circuit: string }[];
    };
    assert.ok(stateBody.targets.some((t) => t.targetKey === 'oa-primary' && t.circuit === 'open'));

    // Viewer cannot reset state (403)
    const viewerReset = await mgmt(viewer, '/management/v1/routing/state/reset', 'POST', {
      targetKey: 'oa-primary',
    });
    assert.equal(viewerReset.status, 403);

    // Admin resets oa-primary -> now dry-run includes both oa-primary and an-secondary!
    const resetRes = await mgmt(admin, '/management/v1/routing/state/reset', 'POST', {
      targetKey: 'oa-primary',
    });
    assert.equal(resetRes.status, 200);

    const dryLowConf = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      simulatedJev: { mode: 'low-confidence' },
    });
    assert.equal(dryLowConf.status, 200);
    const dryLowConfBody = (await dryLowConf.json()) as {
      jev?: { outcome: string; fallbackStrategy: string };
      attemptsPlanned: { candidateId: string }[];
    };
    assert.equal(dryLowConfBody.jev?.outcome, 'low-confidence');
    assert.equal(dryLowConfBody.jev?.fallbackStrategy, 'priority');
    assert.deepEqual(
      dryLowConfBody.attemptsPlanned.map((a) => a.candidateId),
      ['an-secondary', 'oa-primary'],
    );

    const dryAfterReset = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      simulatedJev: { mode: 'ok', choice: 'an-secondary' },
      simulatedFailures: { 'an-secondary': '429' },
    });
    assert.equal(dryAfterReset.status, 200);
    const dryAfterBody = (await dryAfterReset.json()) as {
      trace: { attempts: { candidateId: string; status: string }[]; finalCandidateId: string };
    };
    assert.equal(dryAfterBody.trace.attempts.length, 2);
    assert.equal(dryAfterBody.trace.attempts[0]?.candidateId, 'an-secondary');
    assert.equal(dryAfterBody.trace.attempts[1]?.candidateId, 'oa-primary');
    assert.equal(dryAfterBody.trace.finalCandidateId, 'oa-primary');

    // 3. Traces endpoint returns admin traces to admin and excludes admin traces from viewer
    const adminTraces = await mgmt(admin, '/management/v1/routing/traces', 'GET');
    assert.equal(adminTraces.status, 200);
    const adminTracesBody = (await adminTraces.json()) as { data: { requestId: string }[] };
    assert.ok(adminTracesBody.data.some((t) => t.requestId === 'live-req-1'));

    const viewerTraces = await mgmt(viewer, '/management/v1/routing/traces', 'GET');
    assert.equal(viewerTraces.status, 200);
    const viewerTracesBody = (await viewerTraces.json()) as { data: { requestId: string }[] };
    assert.equal(
      viewerTracesBody.data.some((t) => t.requestId === 'live-req-1'),
      false,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
  }
});
