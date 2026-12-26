import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyRoutingFailure } from '../src/routing/failure-disposition.ts';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';
import { invokeOwnedRoute, type OwnedCandidate } from '../src/routing/owned-route.ts';
import { createJevStrategy } from '../src/routing/owned-strategy.ts';
import { planRoute } from '../src/routing/plan-route.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
import { decodeSanhouseResearchDecision } from '../src/routing/sanhouse-choice.ts';
import { createRoutingTargetStateStore } from '../src/routing/target-state.ts';
import { consumeDirectOpenAITextResponse } from '../src/streaming/direct-openai-text-response.ts';
import { consumeOpenRouterTextResponse } from '../src/streaming/openrouter-stream-response.ts';

test('weighted planning scales weight reads linearly at 8192 candidates without narrowing eligibility', () => {
  let reads = 0;
  const candidates = Array.from({ length: 8192 }, (_, n) => ({
    id: `weighted-${String(n).padStart(5, '0')}`,
    stage: 0,
    transportProviderId: 'provider',
    providerId: 'provider',
    upstreamModelId: 'chat',
    get weight() {
      reads++;
      return 1;
    },
  }));
  const planned = planRoute({
    candidates,
    authorizedIds: new Set(candidates.map((row) => row.id)),
    strategy: 'weighted',
    maxAttempts: 1,
    random: () => 0.999999,
    now: 1000,
  });
  assert.equal(planned.attempts[0]?.id, candidates.at(-1)?.id);
  assert.equal(planned.stages[0]?.candidates.length, candidates.length);
  assert.equal(
    planned.excluded.filter((row) => row.reason === 'attempt-limit').length,
    candidates.length - 1,
  );
  assert.ok(reads <= candidates.length * 2, `weight reads: ${reads}`);
});

test('scalable weighted ordering preserves exact sequential draws and legacy numeric behavior', () => {
  const order = (weights: number[], draws: number[]) => {
    const candidates = weights.map((weight, n) => ({
      id: ['a', 'b', 'c'][n] ?? '',
      stage: 0,
      transportProviderId: 'provider',
      providerId: 'provider',
      upstreamModelId: 'chat',
      weight,
    }));
    let index = 0;
    return planRoute({
      candidates,
      authorizedIds: new Set(candidates.map((row) => row.id)),
      strategy: 'weighted',
      random: () => draws[index++] ?? 0,
      now: 1000,
    }).attempts.map((row) => row.id);
  };
  assert.deepEqual(order([1, 2, 3], [0.8, 0.1, 0.5]), ['c', 'a', 'b']);
  assert.deepEqual(order([1, 2, 3], [NaN, NaN, NaN]), ['c', 'b', 'a']);
  assert.deepEqual(order([9007199254740988, 1, 1], [NaN, NaN, NaN]), ['c', 'b', 'a']);
  assert.deepEqual(order([0.5, 1.5, 2], [0.1, 0.9, 0.5]), ['a', 'c', 'b']);
});

test('classifyRoutingFailure fails over on 429/5xx/timeout before content delivery and stops on 4xx/content-delivered', () => {
  const rateLimit = classifyRoutingFailure({
    category: 'rate-limit',
    httpStatus: 429,
    contentDelivered: false,
    retryAfterSeconds: 12,
  });
  assert.equal(rateLimit.disposition, 'failover');
  assert.equal(rateLimit.cause, 'rate-limit');
  assert.equal(rateLimit.healthSignal, 'cooldown');
  assert.equal(rateLimit.retryAfterSeconds, 12);

  for (const status of [500, 502, 503, 504]) {
    const server = classifyRoutingFailure({
      category: 'server-error',
      httpStatus: status,
      contentDelivered: false,
    });
    assert.equal(server.disposition, 'failover', `HTTP ${status} must fail over`);
    assert.equal(server.cause, 'server-error');
    assert.equal(server.healthSignal, 'circuit-failure');
  }

  const timeout = classifyRoutingFailure({
    category: 'timeout',
    contentDelivered: false,
  });
  assert.equal(timeout.disposition, 'failover');
  assert.equal(timeout.cause, 'timeout');
  assert.equal(timeout.healthSignal, 'circuit-failure');

  const notFound = classifyRoutingFailure({
    category: 'other',
    httpStatus: 404,
    contentDelivered: false,
  });
  assert.equal(notFound.disposition, 'failover', 'HTTP 404 must fail over to next candidate');
  assert.equal(notFound.cause, 'not-found');
  assert.equal(notFound.healthSignal, 'circuit-failure');
  assert.equal(notFound.httpStatus, 404);

  const notFoundAfterContent = classifyRoutingFailure({
    category: 'other',
    httpStatus: 404,
    contentDelivered: true,
  });
  assert.equal(notFoundAfterContent.disposition, 'stop');
  assert.equal(notFoundAfterContent.cause, 'content-delivered');

  const notFoundAborted = classifyRoutingFailure({
    category: 'other',
    httpStatus: 404,
    contentDelivered: false,
    clientAborted: true,
  });
  assert.equal(notFoundAborted.disposition, 'stop');
  assert.equal(notFoundAborted.cause, 'aborted');

  for (const status of [400, 401, 403, 422]) {
    const client = classifyRoutingFailure({
      category: 'other',
      httpStatus: status,
      contentDelivered: false,
    });
    assert.equal(client.disposition, 'stop', `HTTP ${status} must stop immediately`);
    assert.equal(client.cause, 'client-error');
    assert.equal(client.healthSignal, 'none');
  }

  const midStream = classifyRoutingFailure({
    category: 'server-error',
    httpStatus: 502,
    contentDelivered: true,
  });
  assert.equal(midStream.disposition, 'stop');
  assert.equal(midStream.cause, 'content-delivered');
  assert.equal(midStream.healthSignal, 'circuit-failure');

  const aborted = classifyRoutingFailure({
    category: 'timeout',
    contentDelivered: false,
    clientAborted: true,
  });
  assert.equal(aborted.disposition, 'stop');
  assert.equal(aborted.cause, 'aborted');
});

test('target state store honors Retry-After on 429, opens circuit on consecutive 5xx, allows one half-open probe, and recovers', () => {
  let now = 10_000;
  const store = createRoutingTargetStateStore({ failureThreshold: 3, halfOpenSuccessThreshold: 1 });

  // 429 with explicit Retry-After=15s puts target in cooldown immediately
  store.recordFailure('openai:gpt-4o', { cause: 'rate-limit', retryAfterSeconds: 15 }, now);
  const blocked = store.canAttempt('openai:gpt-4o', now + 5_000);
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.reason, 'cooldown');
    assert.equal(blocked.untilMs, 25_000);
  }
  // After Retry-After expires, target enters half-open and allows exactly one probe
  now = 25_000;
  const probe1 = store.acquireProbe('openai:gpt-4o', now);
  assert.equal(probe1.allowed, true);
  const concurrent = store.acquireProbe('openai:gpt-4o', now);
  assert.equal(concurrent.allowed, false);
  // Successful probe closes circuit and updates latency EMA
  store.recordSuccess('openai:gpt-4o', 240, now + 240);
  const afterRecovery = store.getState('openai:gpt-4o', now + 300);
  assert.equal(afterRecovery.circuit, 'closed');
  assert.equal(afterRecovery.samples, 1);
  assert.equal(afterRecovery.latencyEmaMs, 240);

  // Consecutive 5xx failures trip circuit open at threshold=3
  store.recordFailure('anthropic:claude', { cause: 'server-error' }, now);
  assert.equal(store.canAttempt('anthropic:claude', now).allowed, true);
  store.recordFailure('anthropic:claude', { cause: 'timeout' }, now + 100);
  assert.equal(store.canAttempt('anthropic:claude', now + 100).allowed, true);
  store.recordFailure('anthropic:claude', { cause: 'server-error' }, now + 200);
  const tripped = store.canAttempt('anthropic:claude', now + 300);
  assert.equal(tripped.allowed, false);
  if (!tripped.allowed) {
    assert.equal(tripped.reason, 'circuit-open');
  }
  // Admin reset immediately restores target
  store.reset('anthropic:claude', now + 400);
  assert.equal(store.canAttempt('anthropic:claude', now + 400).allowed, true);
});

test('planRoute enforces IAM, skips cooldown/circuit targets, supports priority/weighted/latency/jev stages, and caps maxAttempts', () => {
  const candidates = [
    {
      id: 'stage1-b',
      stage: 1,
      transportProviderId: 'openai',
      providerId: 'openai',
      upstreamModelId: 'gpt-4o',
      weight: 3,
    },
    {
      id: 'stage1-a',
      stage: 1,
      transportProviderId: 'anthropic',
      providerId: 'anthropic',
      upstreamModelId: 'claude-sonnet',
      weight: 1,
    },
    {
      id: 'stage1-denied',
      stage: 1,
      transportProviderId: 'openrouter',
      providerId: 'denied-provider',
      upstreamModelId: 'secret/model',
      weight: 5,
    },
    {
      id: 'stage2-backup',
      stage: 2,
      transportProviderId: 'google',
      providerId: 'google',
      upstreamModelId: 'gemini-flash',
      weight: 1,
    },
  ];
  const authorizedIds = new Set(['stage1-a', 'stage1-b', 'stage2-backup']);

  // Priority strategy orders by stage ascending, then candidate id ascending
  const pri = planRoute({
    candidates,
    authorizedIds,
    strategy: 'priority',
    maxAttempts: 2,
    now: 1_000,
  });
  assert.deepEqual(
    pri.attempts.map((c) => c.id),
    ['stage1-a', 'stage1-b'],
  );
  assert.ok(
    pri.excluded.some((e) => e.candidateId === 'stage1-denied' && e.reason === 'iam-denied'),
  );
  assert.ok(
    pri.excluded.some((e) => e.candidateId === 'stage2-backup' && e.reason === 'attempt-limit'),
  );

  // Weighted strategy uses injectable RNG
  const weightedFirst = planRoute({
    candidates,
    authorizedIds,
    strategy: 'weighted',
    now: 1_000,
    random: () => 0.1, // stage1-a has weight 1/4 = 0.25 -> picks stage1-a first
  });
  assert.equal(weightedFirst.attempts[0]?.id, 'stage1-a');
  const weightedSecond = planRoute({
    candidates,
    authorizedIds,
    strategy: 'weighted',
    now: 1_000,
    random: () => 0.5, // > 0.25 -> picks stage1-b first
  });
  assert.equal(weightedSecond.attempts[0]?.id, 'stage1-b');

  // Latency strategy prefers lower measured EMA latency
  const states = new Map([
    [
      'stage1-a',
      {
        targetKey: 'stage1-a',
        circuit: 'closed' as const,
        blockedUntilMs: null,
        reason: null,
        strikes: 0,
        consecutiveFailures: 0,
        halfOpenSuccesses: 0,
        probeInFlight: false,
        latencyEmaMs: 900,
        samples: 10,
        updatedAtMs: 900,
      },
    ],
    [
      'stage1-b',
      {
        targetKey: 'stage1-b',
        circuit: 'closed' as const,
        blockedUntilMs: null,
        reason: null,
        strikes: 0,
        consecutiveFailures: 0,
        halfOpenSuccesses: 0,
        probeInFlight: false,
        latencyEmaMs: 250,
        samples: 10,
        updatedAtMs: 900,
      },
    ],
  ]);
  const latencyPlan = planRoute({
    candidates,
    authorizedIds,
    strategy: 'latency',
    targetStates: states,
    now: 1_000,
    random: () => 0.99, // skip exploration
  });
  assert.deepEqual(
    latencyPlan.attempts.map((c) => c.id),
    ['stage1-b', 'stage1-a', 'stage2-backup'],
  );

  // Jev Choice promotes chosen candidate to head of stage 1, and falls back when low-confidence
  const jevSelected = planRoute({
    candidates,
    authorizedIds,
    strategy: 'jev',
    jevDecision: {
      outcome: 'selected',
      choice: 'stage1-b',
      options: [
        { candidateId: 'stage1-b', probability: 0.85 },
        { candidateId: 'stage1-a', probability: 0.15 },
      ],
      margin: 0.7,
      thresholds: { minProbability: 0.7, minMargin: 0.2 },
      latencyMs: 42,
      fallbackStrategy: 'priority',
    },
    now: 1_000,
  });
  assert.deepEqual(
    jevSelected.attempts.map((c) => c.id),
    ['stage1-b', 'stage1-a', 'stage2-backup'],
  );

  const jevFallback = planRoute({
    candidates,
    authorizedIds,
    strategy: 'jev',
    jevDecision: {
      outcome: 'low-confidence',
      choice: null,
      fallbackStrategy: 'priority',
    },
    now: 1_000,
  });
  assert.deepEqual(
    jevFallback.attempts.map((c) => c.id),
    ['stage1-a', 'stage1-b', 'stage2-backup'],
  );
});

test('decodeSanhouseResearchDecision returns structured probabilities and distinguishes low-confidence from invalid response', () => {
  const lowConf = decodeSanhouseResearchDecision(
    {
      license: 'CC-BY-NC-4.0',
      commercial_use_authorized: false,
      action_authorization: false,
      probabilities_calibrated: false,
      truncated: false,
      index: 0,
      choice: 'cand-a',
      probabilities: [0.55, 0.45],
    },
    ['cand-a', 'cand-b'],
    { minProbability: 0.7, minMargin: 0.2 },
  );
  assert.equal(lowConf.outcome, 'low-confidence');
  assert.equal(lowConf.choice, null);
  assert.equal(lowConf.options?.length, 2);

  const selected = decodeSanhouseResearchDecision(
    {
      license: 'CC-BY-NC-4.0',
      commercial_use_authorized: false,
      action_authorization: false,
      probabilities_calibrated: false,
      truncated: false,
      index: 1,
      choice: 'cand-b',
      probabilities: [0.1, 0.9],
    },
    ['cand-a', 'cand-b'],
    { minProbability: 0.7, minMargin: 0.2 },
  );
  assert.equal(selected.outcome, 'selected');
  assert.equal(selected.choice, 'cand-b');
});

test('invokeOwnedRoute fails over across stages on 429 and 503, stops immediately on 400, respects maxAttempts, and records non-secret trace', async () => {
  const traceStore = createRoutingTraceStore();
  const stateStore = createRoutingTargetStateStore({ failureThreshold: 2 });
  let clock = 10_000;
  const candidates: OwnedCandidate[] = [
    {
      id: 'stage1-openai',
      registrationId: 'openai',
      providerId: 'openai',
      upstreamModelId: 'gpt-4o',
      priority: 1,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    },
    {
      id: 'stage2-anthropic',
      registrationId: 'anthropic',
      providerId: 'anthropic',
      upstreamModelId: 'claude-sonnet',
      priority: 2,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    },
    {
      id: 'stage3-google',
      registrationId: 'google',
      providerId: 'google',
      upstreamModelId: 'gemini-flash',
      priority: 3,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    },
  ];
  const called: string[] = [];
  const result = await invokeOwnedRoute<string>({
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-failover-1',
    routeVersion: 'owned/v1/1/1/hash',
    modelAlias: 'auto:coding',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations: [
      { id: 'openai', providerId: 'openai', kind: 'direct' },
      { id: 'anthropic', providerId: 'anthropic', kind: 'direct' },
      { id: 'google', providerId: 'google', kind: 'direct' },
    ],
    candidates,
    routeStrategy: 'priority',
    maxAttempts: 3,
    totalTimeoutMs: 30_000,
    targetStateStore: stateStore,
    traceStore,
    ports: {
      now: () => (clock += 50),
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async () => {},
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        called.push(candidate.id);
        if (candidate.id === 'stage1-openai') {
          throw new DirectProviderFailure('rate-limit', true, false, 30, 429, false);
        }
        if (candidate.id === 'stage2-anthropic') {
          throw new DirectProviderFailure('server-error', true, true, undefined, 503, false);
        }
        return 'ok-from-stage3';
      },
    },
  });
  assert.equal(result.status, 'invoked');
  if (result.status === 'invoked') {
    assert.equal(result.candidate.id, 'stage3-google');
    assert.equal(result.response, 'ok-from-stage3');
  }
  assert.deepEqual(called, ['stage1-openai', 'stage2-anthropic', 'stage3-google']);
  const trace = traceStore.get('req-failover-1');
  assert.ok(trace);
  assert.equal(trace.attempts.length, 3);
  assert.equal(trace.attempts[0]?.httpStatus, 429);
  assert.equal(trace.attempts[0]?.disposition, 'failover');
  assert.equal(trace.attempts[1]?.httpStatus, 503);
  assert.equal(trace.attempts[2]?.status, 'succeeded');
  // Stage 1 should now be in cooldown and skipped on the next request!
  const calledNext: string[] = [];
  const second = await invokeOwnedRoute<string>({
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-failover-2',
    routeVersion: 'owned/v1/1/1/hash',
    modelAlias: 'auto:coding',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations: [
      { id: 'openai', providerId: 'openai', kind: 'direct' },
      { id: 'anthropic', providerId: 'anthropic', kind: 'direct' },
      { id: 'google', providerId: 'google', kind: 'direct' },
    ],
    candidates,
    routeStrategy: 'priority',
    targetStateStore: stateStore,
    traceStore,
    ports: {
      now: () => (clock += 50),
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async () => {},
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        calledNext.push(candidate.id);
        return 'ok-stage2';
      },
    },
  });
  assert.equal(second.status, 'invoked');
  assert.deepEqual(calledNext, ['stage2-anthropic']);
  const trace2 = traceStore.get('req-failover-2');
  assert.ok(
    trace2?.excluded.some((e) => e.candidateId === 'stage1-openai' && e.reason === 'cooldown'),
  );

  // Non-retryable 400 stops immediately without trying stage 2
  const called400: string[] = [];
  const res400 = await invokeOwnedRoute<string>({
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-400',
    routeVersion: 'owned/v1/1/1/hash',
    modelAlias: 'auto:coding',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations: [
      { id: 'openai', providerId: 'openai', kind: 'direct' },
      { id: 'anthropic', providerId: 'anthropic', kind: 'direct' },
    ],
    candidates: candidates.slice(0, 2),
    routeStrategy: 'priority',
    ports: {
      now: () => (clock += 50),
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async () => {},
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        called400.push(candidate.id);
        throw new DirectProviderFailure('other', true, false, undefined, 400, false);
      },
    },
  });
  assert.equal(res400.status, 'failed');
  assert.deepEqual(called400, ['stage1-openai']);
});

test('review regressions (P1 #2a, P3 #9): concurrent half-open probe contention skips without corrupting circuit, and mid-stream SSE failures mark contentDelivered: true', async () => {
  // P1 #2a: Concurrent half-open contention in invokeOwnedRoute
  let clock = 10_000;
  const stateStore = createRoutingTargetStateStore({
    failureThreshold: 1,
    backoffScheduleMs: [5_000, 30_000],
  });
  const traceStore = createRoutingTraceStore();
  // Trip cand-a to open, then advance past cooldown so it enters half-open
  stateStore.recordFailure('cand-a', { cause: 'server-error' }, clock);
  clock += 6_000;
  const snapBefore = stateStore.getState('cand-a', clock);
  assert.equal(snapBefore?.circuit, 'half-open');
  assert.equal(snapBefore?.probeInFlight, false);
  assert.equal(snapBefore?.strikes, 1);

  let releaseProbe1!: () => void;
  let markProbe1Started!: () => void;
  const waitProbe1Started = new Promise<void>((resolve) => {
    markProbe1Started = resolve;
  });
  const probe1Gate = new Promise<void>((resolve) => {
    releaseProbe1 = resolve;
  });

  const candidates = [
    {
      id: 'cand-a',
      registrationId: 'openai',
      providerId: 'openai',
      upstreamModelId: 'gpt-4o',
      priority: 1,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    },
    {
      id: 'cand-b',
      registrationId: 'anthropic',
      providerId: 'anthropic',
      upstreamModelId: 'claude-sonnet',
      priority: 2,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    },
  ];
  const registrations = [
    { id: 'openai', providerId: 'openai', kind: 'direct' as const },
    { id: 'anthropic', providerId: 'anthropic', kind: 'direct' as const },
  ];

  // Start request 1 (acquires the single half-open probe on cand-a)
  const req1Promise = invokeOwnedRoute<string>({
    principalId: 'u1',
    credentialId: 'c1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-probe-1',
    routeVersion: 'owned/v1/1',
    modelAlias: 'auto',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations,
    candidates,
    routeStrategy: 'priority',
    targetStateStore: stateStore,
    traceStore,
    ports: {
      now: () => clock,
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async () => {},
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        if (candidate.id === 'cand-a') {
          markProbe1Started();
          await probe1Gate;
          return 'probe1-ok';
        }
        return 'fallback-ok';
      },
    },
  });

  await waitProbe1Started;
  // While probe 1 is in flight, fire request 2 whose pre-attempt probe admission for cand-a is rejected
  const req2AttemptNumbers: number[] = [];
  const req2 = await invokeOwnedRoute<string>({
    principalId: 'u1',
    credentialId: 'c1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-probe-2',
    routeVersion: 'owned/v1/1',
    modelAlias: 'auto',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations,
    candidates,
    routeStrategy: 'priority',
    targetStateStore: stateStore,
    traceStore,
    ports: {
      now: () => clock,
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async (u) => {
        const suffix = Number(u.attemptId.split('/').pop());
        req2AttemptNumbers.push(suffix);
      },
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        assert.equal(candidate.id, 'cand-b', 'cand-a must be skipped without invoking upstream');
        return 'stage2-ok';
      },
    },
  });

  assert.equal(req2.status, 'invoked');
  if (req2.status === 'invoked') {
    assert.equal(req2.candidate.id, 'cand-b');
    assert.equal(req2.response, 'stage2-ok');
  }
  // Usage attempt numbering stayed 1-based for the actually executed candidate
  assert.deepEqual(req2AttemptNumbers, [1]);
  // Probe 1's half-open lock and strike count MUST remain intact while probe 1 is still in flight
  const snapMid = stateStore.getState('cand-a', clock);
  assert.equal(snapMid?.circuit, 'half-open');
  assert.equal(snapMid?.probeInFlight, true);
  assert.equal(snapMid?.strikes, 1);

  // Now complete probe 1 -> cand-a closes cleanly
  releaseProbe1();
  const req1 = await req1Promise;
  assert.equal(req1.status, 'invoked');
  assert.equal(stateStore.getState('cand-a', clock)?.circuit, 'closed');

  // P3 #9: Mid-stream HTTP 200 SSE failures report contentDelivered: true
  const encoder = new TextEncoder();
  const makeTruncatedStream = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-1',
              object: 'chat.completion.chunk',
              created: 100,
              model: 'gpt-4o',
              choices: [
                { index: 0, delta: { role: 'assistant', content: 'Hel' }, finish_reason: null },
              ],
            })}\n\n`,
          ),
        );
        // Truncate without finish_reason / [DONE]
        controller.close();
      },
    });

  const directResp = new Response(makeTruncatedStream(), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
  let directErr: unknown;
  try {
    await consumeDirectOpenAITextResponse(
      directResp,
      { upstreamModelId: 'gpt-4o', clientModelAlias: 'auto' },
      () => {},
    );
  } catch (err) {
    directErr = err;
  }
  assert.ok(directErr instanceof DirectProviderFailure);
  assert.equal(directErr.httpStatus, 200);
  assert.equal(directErr.contentDelivered, true);

  const orResp = new Response(makeTruncatedStream(), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
  let orErr: unknown;
  try {
    await consumeOpenRouterTextResponse(
      orResp,
      { upstreamModelId: 'gpt-4o', clientModelAlias: 'auto' },
      () => {},
    );
  } catch (err) {
    orErr = err;
  }
  assert.ok(orErr && typeof orErr === 'object' && 'contentDelivered' in orErr);
  assert.equal((orErr as { contentDelivered: boolean; httpStatus?: number }).httpStatus, 200);
  assert.equal((orErr as { contentDelivered: boolean }).contentDelivered, true);
});

test('THE-255: HTTP 404 fails over across multi-candidate router (2,218 candidates, maxAttempts=32) while preserving possibleDuplicate and stopping on single-candidate or 400', async () => {
  const traceStore = createRoutingTraceStore();
  const stateStore = createRoutingTargetStateStore({ failureThreshold: 3 });
  let clock = 50_000;
  const accounts = Array.from({ length: 20 }, (_, idx) =>
    idx === 0
      ? 'freellmapi-10-nvidia'
      : idx === 1
        ? 'freellmapi-14-routeway'
        : `freellmapi-${String(idx + 20).padStart(2, '0')}-acct`,
  );
  const candidates: OwnedCandidate[] = Array.from({ length: 2218 }, (_, i) => {
    const accountId =
      i < 27
        ? (accounts[0] ?? 'freellmapi-10-nvidia')
        : i < 193
          ? (accounts[1] ?? 'freellmapi-14-routeway')
          : (accounts[2 + ((i - 193) % (accounts.length - 2))] ?? 'freellmapi-22-acct');
    const upstreamModelId =
      i === 0 ? 'bigcode/starcoder2-15b' : `org/model-${String(i).padStart(4, '0')}`;
    return {
      id: `model/${accountId}/${upstreamModelId}`,
      registrationId: accountId,
      providerId: accountId,
      upstreamModelId,
      priority: i,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    };
  });
  const firstCandidate = candidates[0];
  const secondCandidate = candidates[1];
  const firstRegistration = accounts[0];
  assert.ok(firstCandidate && secondCandidate && firstRegistration);
  const registrations = accounts.map((id) => ({ id, providerId: id, kind: 'direct' as const }));

  const called: string[] = [];
  const usageRecords: {
    candidateId?: string | null;
    possibleDuplicate: boolean;
    possiblyBilled: boolean;
  }[] = [];
  const res = await invokeOwnedRoute<string>({
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-the-255-404-failover',
    routeVersion: 'self-service/v1',
    modelAlias: 'router/custom-1',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations,
    candidates,
    routeStrategy: 'jev',
    maxAttempts: 32,
    totalTimeoutMs: 60_000,
    targetStateStore: stateStore,
    traceStore,
    ports: {
      now: () => (clock += 50),
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async (record) => {
        usageRecords.push({
          candidateId: record.selectedCandidateId,
          possibleDuplicate: record.possibleDuplicate,
          possiblyBilled: record.possiblyBilled,
        });
      },
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        called.push(candidate.id);
        if (candidate.id === firstCandidate.id) {
          throw new DirectProviderFailure('other', true, true, undefined, 404, false);
        }
        return 'ok-from-candidate-1';
      },
    },
  });

  assert.equal(res.status, 'invoked');
  if (res.status === 'invoked') {
    assert.equal(res.candidate.id, secondCandidate.id);
    assert.equal(res.response, 'ok-from-candidate-1');
    assert.equal(res.possiblyBilled, true);
  }
  assert.deepEqual(called, [firstCandidate.id, secondCandidate.id]);
  assert.equal(usageRecords.length, 2);
  assert.equal(usageRecords[0]?.possiblyBilled, true);
  assert.equal(usageRecords[0]?.possibleDuplicate, false);
  assert.equal(usageRecords[1]?.possibleDuplicate, true);

  const trace = traceStore.get('req-the-255-404-failover');
  assert.ok(trace);
  assert.equal(trace.maxAttempts, 32);
  assert.equal(trace.attempts.length, 2);
  assert.equal(trace.attempts[0]?.httpStatus, 404);
  assert.equal(trace.attempts[0]?.errorClass, 'not-found');
  assert.equal(trace.attempts[0]?.disposition, 'failover');
  assert.equal(trace.attempts[1]?.status, 'succeeded');
  assert.ok(trace.excluded.length > 0);
  assert.ok(trace.excluded.every((row) => row.reason === 'attempt-limit'));

  // Single-candidate HTTP 404 stops cleanly after 1 attempt
  const singleCalled: string[] = [];
  const singleRes = await invokeOwnedRoute<string>({
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-the-255-single-404',
    routeVersion: 'self-service/v1',
    modelAlias: 'single/model',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations: [{ id: firstRegistration, providerId: firstRegistration, kind: 'direct' }],
    candidates: [firstCandidate],
    routeStrategy: 'priority',
    maxAttempts: 1,
    ports: {
      now: () => (clock += 50),
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async () => {},
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        singleCalled.push(candidate.id);
        throw new DirectProviderFailure('other', true, true, undefined, 404, false);
      },
    },
  });
  assert.equal(singleRes.status, 'failed');
  assert.deepEqual(singleCalled, [firstCandidate.id]);

  // Jev shortlist selects a candidate from a later account in a 2,218-candidate router;
  // if that Jev pick returns 404, failover proceeds cleanly into the original fallback order (#0 -> #1)
  const jevPromotedCalls: string[] = [];
  let shortlistedCount = 0;
  let pickedByJev = '';
  const jevStrategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    decode: (_body, options) => {
      shortlistedCount = options.length;
      pickedByJev = options.at(-1) ?? '';
      return pickedByJev;
    },
    fetchDecision: async () => ({}),
  });
  const jevRes = await invokeOwnedRoute<string>({
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-the-255-jev-shortlist-404',
    routeVersion: 'self-service/v1',
    modelAlias: 'router/custom-1',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations,
    candidates,
    strategy: jevStrategy,
    routeStrategy: 'jev',
    maxAttempts: 32,
    totalTimeoutMs: 60_000,
    traceStore,
    ports: {
      now: () => (clock += 50),
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async () => {},
      writeUsage: async () => {},
      invokeOpenRouter: async () => {
        throw new Error('unused');
      },
      invokeDirect: async (candidate) => {
        jevPromotedCalls.push(candidate.id);
        if (candidate.id === pickedByJev || candidate.id === firstCandidate.id) {
          throw new DirectProviderFailure('other', true, true, undefined, 404, false);
        }
        return 'ok-after-jev-and-404';
      },
    },
  });
  assert.equal(jevRes.status, 'invoked');
  assert.ok(shortlistedCount >= 2 && shortlistedCount <= 255);
  assert.notEqual(pickedByJev, firstCandidate.id);
  assert.deepEqual(jevPromotedCalls, [pickedByJev, firstCandidate.id, secondCandidate.id]);
});
