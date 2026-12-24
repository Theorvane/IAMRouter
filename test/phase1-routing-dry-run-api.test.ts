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

    const largeDraft = {
      id: 'large-draft',
      alias: 'auto',
      strategy: 'priority',
      policy: { maxAttempts: 2 },
      candidates: Array.from({ length: 1024 }, (_, i) => ({
        id: `large-${i}`.padEnd(256, 'x'),
        transportProviderId: 'p'.repeat(256),
        providerId: 'p'.repeat(256),
        upstreamModelId: `large-model-${i}`.padEnd(256, 'x'),
        providerSlug: null,
        priority: i,
      })),
    };
    assert.ok(Buffer.byteLength(JSON.stringify({ draftRoute: largeDraft })) > 65536);
    const largePreview = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      draftRoute: largeDraft,
    });
    assert.equal(largePreview.status, 200);
    const largePlan = (await largePreview.json()) as { attemptsPlanned: unknown[] };
    assert.equal(largePlan.attemptsPlanned.length, 2);
    assert.ok(Buffer.byteLength(JSON.stringify(largePlan)) > 1048576);
    assert.equal(
      (await mgmt(viewer, '/management/v1/routing/dry-run', 'POST', { draftRoute: largeDraft }))
        .status,
      403,
    );
    assert.equal(
      (
        await rawRequest(
          '/management/v1/routing/dry-run',
          'POST',
          {
            cookie: admin.cookie,
            origin,
            'x-csrf-token': admin.csrf,
            'content-type': 'application/json',
            'content-length': '4194305',
          },
          '{}',
        )
      ).status,
      403,
    );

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

test('review regressions (P1 #1, P1 #3, P2 #6, P3 #8): dry-run IAM/revision gates, denial & reset auditing, trace redaction, and Jev credentialRef hydration', async () => {
  const db = await openMigrationTestDatabase();
  const client = {
    transaction: db.transaction,
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, params)),
  };
  let now = 30_000;
  await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);

  const pw = await hashManagementPassword('StrongPassphrase!2026');
  await db.exec(`
    INSERT INTO iam_principals VALUES ('human:admin','human',true);
    INSERT INTO iam_principals VALUES ('human:route-reader','human',true);
    INSERT INTO iam_principals VALUES ('human:invoke-only','human',true);
    INSERT INTO iam_principals VALUES ('human:target-user','human',true);

    INSERT INTO iam_policies VALUES ('admin-all','v1','[
      {"effect":"Allow","actions":["*"],"resources":["*"]}
    ]');
    INSERT INTO iam_policies VALUES ('route-reader-no-iam','v1','[
      {"effect":"Allow","actions":["routing:ReadConfiguration"],"resources":["*"]},
      {"effect":"Deny","actions":["iam:*"],"resources":["*"]}
    ]');
    INSERT INTO iam_policies VALUES ('invoke-and-self-usage','v1','[
      {"effect":"Allow","actions":["llm:InvokeModel","llm:UseProvider","usage:ReadSelf"],"resources":["*"]},
      {"effect":"Deny","actions":["routing:ReadConfiguration"],"resources":["*"]}
    ]');
    INSERT INTO iam_policies VALUES ('target-policy','v1','[
      {"effect":"Allow","actions":["llm:InvokeModel","llm:UseProvider"],"resources":["model:auto","provider:openai"]}
    ]');

    INSERT INTO iam_principal_policies VALUES ('human:admin','admin-all');
    INSERT INTO iam_principal_policies VALUES ('human:route-reader','route-reader-no-iam');
    INSERT INTO iam_principal_policies VALUES ('human:invoke-only','invoke-and-self-usage');
    INSERT INTO iam_principal_policies VALUES ('human:target-user','target-policy');
  `);
  for (const [acct, pid] of [
    ['admin', 'human:admin'],
    ['route-reader', 'human:route-reader'],
    ['invoke-only', 'human:invoke-only'],
  ] as const) {
    await client.query(
      'INSERT INTO management_credentials(account_name,principal_id,password_record,enabled,revision) VALUES($1,$2,$3,true,$4)',
      [acct, pid, pw, `rev-${acct}`],
    );
  }

  const providers = [
    {
      id: 'openai',
      kind: 'openai' as const,
      origin: 'https://api.openai.com',
      credentialRef: 'secret:oa',
    },
    {
      id: 'anthropic',
      kind: 'anthropic' as const,
      origin: 'https://api.anthropic.com',
      credentialRef: 'secret:an',
    },
  ];
  const rev1Config = {
    schemaVersion: 1,
    providers,
    routes: [
      {
        id: 'route-auto',
        alias: 'auto',
        strategy: 'jev',
        policy: { maxAttempts: 2, totalTimeoutMs: 25_000 },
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
            upstreamModelId: 'claude-3-5-sonnet',
            providerSlug: null,
            priority: 2,
          },
        ],
        research: {
          enabled: true,
          environment: 'research',
          credentialRef: 'secret:jev-1',
          sharePrompt: false,
          minProbability: 0.7,
          minMargin: 0.15,
          onUndecided: 'priority',
        },
      },
    ],
  };
  const rev2UnpublishedConfig = {
    schemaVersion: 1,
    providers,
    routes: [
      {
        id: 'route-auto',
        alias: 'auto',
        strategy: 'weighted',
        policy: { maxAttempts: 2, totalTimeoutMs: 25_000 },
        candidates: [
          {
            id: 'secret-preview-cand',
            transportProviderId: 'openai',
            providerId: 'openai',
            upstreamModelId: 'gpt-5-preview-internal',
            providerSlug: null,
            priority: 1,
            weight: 3,
          },
        ],
        research: { enabled: false, environment: 'research', sharePrompt: false },
      },
    ],
  };

  await client.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
     VALUES(1,$1::jsonb,'reg-v1',30000,'human:admin','[]')`,
    [JSON.stringify(rev1Config)],
  );
  await client.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
     VALUES(1,$1::jsonb,'reg-v1',30001,'human:admin','[]')`,
    [JSON.stringify(rev2UnpublishedConfig)],
  );
  await db.exec(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
  );

  const approvedRegistry = {
    version: 'reg-v1',
    providers,
    jev: { origin: 'https://jev.sanhouse.kr', credentialRefs: ['secret:jev-1', 'secret:jev-2'] },
    mappings: [
      {
        alias: 'auto',
        transportProviderId: 'openai',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
        providerSlug: null,
        verified: true,
      },
      {
        alias: 'auto',
        transportProviderId: 'anthropic',
        providerId: 'anthropic',
        upstreamModelId: 'claude-3-5-sonnet',
        providerSlug: null,
        verified: true,
      },
    ],
  };

  const targetStateStore = createRoutingTargetStateStore({ failureThreshold: 2 });
  targetStateStore.recordFailure('oa-primary', { cause: 'rate-limit', retryAfterSeconds: 45 }, now);
  const traceStore = createRoutingTraceStore();
  traceStore.record({
    requestId: 'trace-self-1',
    occurredAtMs: now - 500,
    principalId: 'human:invoke-only',
    modelAlias: 'auto',
    routeVersion: 'owned/v1/1',
    mode: 'live',
    strategy: 'priority',
    outcome: 'succeeded',
    totalDurationMs: 120,
    maxAttempts: 2,
    plannedCandidates: [
      {
        candidateId: 'oa-primary',
        stage: 1,
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
      },
    ],
    excluded: [
      {
        candidateId: 'secret-denied-cand',
        stage: 1,
        providerId: 'anthropic',
        upstreamModelId: 'claude-secret-internal',
        reason: 'iam-denied',
      },
      {
        candidateId: 'oa-cooled',
        stage: 2,
        providerId: 'openai',
        upstreamModelId: 'gpt-4o-mini',
        reason: 'cooldown',
        untilMs: now + 30_000,
      },
    ],
    attempts: [
      {
        attemptNumber: 1,
        stage: 1,
        candidateId: 'oa-primary',
        transportProviderId: 'internal-transport-oa',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
        status: 'succeeded',
        latencyMs: 120,
        possiblyBilled: true,
        contentDelivered: true,
      },
    ],
    finalCandidateId: 'oa-primary',
    finalProviderId: 'openai',
  });

  const origin = 'https://mgmt.internal.test';
  const handler = createBuiltinManagementHandler({
    client,
    connection: client,
    routingWrites: {
      connection: client,
      loadRegistry: async () => approvedRegistry,
    },
    targetStateStore,
    traceStore,
    origin,
    now: () => (now += 10),
  });

  const server = createBuiltinManagementServer(origin, handler, handler.canCommit);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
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
          host: '127.0.0.1',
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
          res.on('data', (c: Buffer) => chunks.push(c));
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
    return { status: res.status, json: async () => JSON.parse(res.text) as unknown };
  }

  try {
    const admin = await login('admin');
    const routeReader = await login('route-reader');
    const invokeOnly = await login('invoke-only');

    // P1 #1 (a): route-reader with explicit Deny on iam:* cannot dry-run another principal or probe existence
    const crossProbeExisting = await mgmt(routeReader, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      principalId: 'human:target-user',
    });
    assert.equal(crossProbeExisting.status, 403);
    const crossProbeMissing = await mgmt(routeReader, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      principalId: 'human:does-not-exist',
    });
    assert.equal(crossProbeMissing.status, 403);

    // P1 #1 (b): invoke-only caller cannot inspect unpublished draft revision 2 via req.revision
    const revLeakAttempt = await mgmt(invokeOnly, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      revision: 2,
    });
    assert.equal(revLeakAttempt.status, 403);

    // P1 #3: denied state read, state reset, and traces are audited as denied (never allowed!)
    const deniedState = await mgmt(invokeOnly, '/management/v1/routing/state', 'GET');
    assert.equal(deniedState.status, 403);
    const deniedReset = await mgmt(invokeOnly, '/management/v1/routing/state/reset', 'POST', {
      targetKey: 'oa-primary',
    });
    assert.equal(deniedReset.status, 403);

    const authAuditInvokeOnly = await client.query(
      "SELECT outcome FROM management_auth_audit WHERE principal_id = 'human:invoke-only' AND operation = 'session' ORDER BY event_id DESC LIMIT 3",
      [],
    );
    assert.deepEqual(
      (authAuditInvokeOnly.rows as { outcome: string }[]).map((r) => r.outcome),
      ['denied', 'denied', 'denied'],
    );

    const domainDenials = await client.query(
      "SELECT operation, outcome FROM iam_management_audit WHERE actor_id IN ('human:route-reader','human:invoke-only') ORDER BY event_id ASC",
      [],
    );
    const ops = (domainDenials.rows as { operation: string; outcome: string }[]).map(
      (r) => `${r.operation}:${r.outcome}`,
    );
    assert.ok(ops.includes('routing:dry-run:denied'));
    assert.ok(ops.includes('routing:state:read:denied'));
    assert.ok(ops.includes('routing:state:reset:denied'));

    // P1 #3: authorized state reset & authorized cross-principal dry-run emit durable domain audit
    const okReset = await mgmt(admin, '/management/v1/routing/state/reset', 'POST', {
      targetKey: 'oa-primary',
    });
    assert.equal(okReset.status, 200);
    const okCrossDryRun = await mgmt(admin, '/management/v1/routing/dry-run', 'POST', {
      alias: 'auto',
      principalId: 'human:target-user',
    });
    assert.equal(okCrossDryRun.status, 200);

    const adminDomainAudit = await client.query(
      "SELECT operation, target_id, outcome, summary FROM iam_management_audit WHERE actor_id = 'human:admin' ORDER BY event_id ASC",
      [],
    );
    const adminRows = adminDomainAudit.rows as {
      operation: string;
      target_id: string;
      outcome: string;
    }[];
    assert.ok(
      adminRows.some(
        (r) =>
          r.operation === 'routing:state:reset' &&
          r.target_id === 'oa-primary' &&
          r.outcome === 'allowed',
      ),
    );
    assert.ok(
      adminRows.some(
        (r) =>
          r.operation === 'routing:dry-run' &&
          r.target_id === 'human:target-user' &&
          r.outcome === 'allowed',
      ),
    );

    // P2 #6: GET /management/v1/routing/traces redacts iam-denied exclusions and transportProviderId for non-routing-reader callers
    const selfTracesRes = await mgmt(invokeOnly, '/management/v1/routing/traces', 'GET');
    assert.equal(selfTracesRes.status, 200);
    const selfTracesBody = (await selfTracesRes.json()) as {
      scope: string;
      data: {
        requestId: string;
        excluded: { candidateId: string; reason: string }[];
        attempts: { candidateId: string; transportProviderId?: string }[];
      }[];
    };
    assert.equal(selfTracesBody.scope, 'self');
    const selfTrace = selfTracesBody.data.find((t) => t.requestId === 'trace-self-1');
    assert.ok(selfTrace);
    assert.equal(
      selfTrace.excluded.some(
        (e) => e.reason === 'iam-denied' || e.candidateId === 'secret-denied-cand',
      ),
      false,
      'iam-denied exclusions must be stripped for non-routing-reader callers',
    );
    assert.equal(
      selfTrace.excluded.some((e) => e.reason === 'cooldown'),
      true,
      'non-IAM exclusions like cooldown remain visible',
    );
    assert.equal(
      'transportProviderId' in (selfTrace.attempts[0] ?? {}),
      false,
      'transportProviderId must be omitted for non-routing-reader callers',
    );
    assert.equal(JSON.stringify(selfTracesBody).includes('internal-transport-oa'), false);
    assert.equal(JSON.stringify(selfTracesBody).includes('claude-secret-internal'), false);

    // Admin with routing:ReadConfiguration still sees full trace details
    const adminTracesRes = await mgmt(admin, '/management/v1/routing/traces', 'GET');
    assert.equal(adminTracesRes.status, 200);
    const adminTracesBody = (await adminTracesRes.json()) as {
      scope: string;
      data: {
        requestId: string;
        excluded: { reason: string }[];
        attempts: { transportProviderId?: string }[];
      }[];
    };
    const adminTrace = adminTracesBody.data.find((t) => t.requestId === 'trace-self-1');
    assert.ok(adminTrace?.excluded.some((e) => e.reason === 'iam-denied'));
    assert.equal(adminTrace?.attempts[0]?.transportProviderId, 'internal-transport-oa');

    // P3 #8: Read redacted configuration (without credentialRef) and save an edited draft of a jevEnabled: true route
    const readRes = await mgmt(admin, '/management/v1/routing-configurations/read', 'POST', {
      revision: 1,
    });
    assert.equal(readRes.status, 200);
    const readBody = (await readRes.json()) as {
      configuration: {
        schemaVersion: number;
        providers: Record<string, unknown>[];
        routes: { research?: Record<string, unknown> }[];
      };
    };
    assert.equal(JSON.stringify(readBody.configuration).includes('secret:'), false);
    // Edit minProbability while keeping jevEnabled: true and omitted credentialRef
    const edited = structuredClone(readBody.configuration);
    if (edited.routes[0]?.research) {
      edited.routes[0].research.minProbability = 0.75;
    }
    const createRes = await mgmt(admin, '/management/v1/routing-configurations/create', 'POST', {
      configuration: edited,
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as { revision: number };
    const storedRow = await client.query(
      'SELECT configuration FROM owned_configuration_revisions WHERE revision_id = $1',
      [createdBody.revision],
    );
    const storedConfig = (
      storedRow.rows[0] as {
        configuration: {
          routes: { research: { credentialRef?: string; minProbability?: number } }[];
        };
      }
    ).configuration;
    assert.equal(storedConfig.routes[0]?.research.credentialRef, 'secret:jev-1');
    assert.equal(storedConfig.routes[0]?.research.minProbability, 0.75);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
  }
});
