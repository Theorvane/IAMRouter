import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CACHE_WARM_IDLE_TTL_MS,
  CACHE_WARM_MAX_ENTRIES,
  type CacheWarmScope,
  cacheWarmPreferred,
  createCacheWarmStore,
} from '../src/routing/cache-affinity.ts';
import { invokeOwnedRoute, type OwnedCandidate } from '../src/routing/owned-route.ts';
import { administratorOrder, type StrategyCandidate } from '../src/routing/owned-strategy.ts';
import { planRoute } from '../src/routing/plan-route.ts';

const secret = Buffer.alloc(32, 9);
const baseScope = (overrides: Partial<CacheWarmScope> = {}): CacheWarmScope => ({
  tenantId: 'tenant-a',
  principalId: 'user:one',
  handle: 'private explicit session handle 思考',
  origin: 'https://api.cerebras.ai',
  accountId: 'account-a',
  modelId: 'upstream-model-a',
  candidateId: 'candidate-a',
  providerKind: 'cerebras',
  credentialRevision: 7,
  ...overrides,
});

test('cache warm store isolates tenant, principal, handle and candidate binding with HMAC scopes', () => {
  for (const isolation of [
    { tenantId: 'tenant-b' },
    { principalId: 'user:two' },
    { handle: 'private explicit session handle 思考' + '!' },
    { candidateId: 'candidate-b' },
  ] satisfies Partial<CacheWarmScope>[]) {
    const store = createCacheWarmStore({ secret, now: () => 1000 });
    store.record(baseScope());
    assert.equal(store.lookup(baseScope()), true);
    assert.equal(store.lookup(baseScope(isolation)), false);
    assert.equal(store.lookup(baseScope()), true, 'isolated miss must not disturb own entry');
  }
  for (const bindingChange of [
    { origin: 'https://api.groq.com' },
    { accountId: 'account-b' },
    { modelId: 'upstream-model-b' },
    { providerKind: 'groq' },
    { credentialRevision: 8 },
    { credentialRevision: '7' },
  ] satisfies Partial<CacheWarmScope>[]) {
    const store = createCacheWarmStore({ secret, now: () => 1000 });
    store.record(baseScope());
    assert.equal(store.lookup(baseScope(bindingChange)), false);
    assert.equal(
      store.lookup(baseScope()),
      false,
      'binding fingerprint mismatch must invalidate the warm entry immediately',
    );
  }
});

test('cache warm store distinguishes session and google-cache handle kinds and preserves unrefreshed hits', () => {
  let now = 1000;
  const store = createCacheWarmStore({ secret, now: () => now });
  const handle = 'shared-explicit-handle';
  const session = baseScope({ handle, handleKind: 'session' });
  const googleCache = baseScope({
    handle,
    handleKind: 'google-cache',
    candidateId: 'candidate-google',
  });
  store.record(googleCache);
  assert.equal(store.lookup(session), false, 'body session never shares Google cache key');
  store.record(session);
  assert.equal(store.lookup(session), true);
  assert.equal(store.lookup(googleCache), true);
  assert.equal(
    store.invalidate({
      tenantId: 'tenant-a',
      principalId: 'user:one',
      handle,
      handleKind: 'google-cache',
    }),
    true,
  );
  assert.equal(store.lookup(googleCache), false);
  assert.equal(store.lookup(session), true, 'other handle kind survives invalidation');

  now = 1000;
  const unrefreshed = createCacheWarmStore({ secret, now: () => now });
  unrefreshed.record(session);
  now += CACHE_WARM_IDLE_TTL_MS - 1;
  assert.equal(unrefreshed.lookup(session, { refresh: false }), true);
  now += 1;
  assert.equal(
    unrefreshed.lookup(session),
    false,
    'suppressed peek must not refresh the sliding TTL',
  );
  assert.equal(unrefreshed.size, 0);
});

test('cache warm store uses independent process-local secrets and allows a test secret', () => {
  const first = createCacheWarmStore({ now: () => 1000 });
  const second = createCacheWarmStore({ now: () => 1000 });
  first.record(baseScope());
  assert.equal(first.lookup(baseScope()), true);
  assert.equal(second.lookup(baseScope()), false, 'default secrets must not be shared');

  const sharedA = createCacheWarmStore({ secret, now: () => 1000 });
  const sharedB = createCacheWarmStore({ secret, now: () => 1000 });
  sharedA.record(baseScope());
  sharedB.record(baseScope());
  assert.deepEqual(
    sharedB.inspect().map((entry) => [entry.key, entry.fingerprint]),
    sharedA.inspect().map((entry) => [entry.key, entry.fingerprint]),
    'injected test secret is deterministic',
  );
});

test('cache warm store stores only opaque digests, timestamps and fingerprints', () => {
  const handle = 'private-session-RAW-VALUE-do-not-retain';
  const store = createCacheWarmStore({ secret, now: () => 12345 });
  store.record(baseScope({ handle }));
  const inspected = store.inspect();
  assert.equal(inspected.length, 1);
  const rendered = JSON.stringify(inspected);
  assert.doesNotMatch(rendered, /private-session-RAW-VALUE|private explicit session handle/);
  for (const entry of inspected) {
    assert.match(entry.key, /^[0-9a-f]{64}$/u);
    assert.match(entry.fingerprint, /^[0-9a-f]{64}$/u);
  }
  assert.throws(
    () => store.record({ ...baseScope({ handle }), principalId: 23 as unknown as string }),
    (error: unknown) =>
      error instanceof Error && !error.message.includes(handle) && !error.message.includes('23'),
  );
  assert.doesNotMatch(JSON.stringify(store.inspect()), new RegExp(handle, 'u'));
});

test('cache warm store expires entries after five idle minutes and refreshes on hit', () => {
  assert.equal(CACHE_WARM_IDLE_TTL_MS, 5 * 60_000);
  let now = 0;
  const store = createCacheWarmStore({ secret, now: () => now });
  store.record(baseScope());
  now = CACHE_WARM_IDLE_TTL_MS - 1;
  assert.equal(store.lookup(baseScope()), true, 'hit refreshes sliding expiry');
  now = CACHE_WARM_IDLE_TTL_MS * 2 - 2;
  assert.equal(store.lookup(baseScope()), true, 'entry still warm before five idle minutes');
  now = CACHE_WARM_IDLE_TTL_MS * 3 - 3;
  assert.equal(store.lookup(baseScope()), true, 'each hit slides the idle expiry again');
  now = CACHE_WARM_IDLE_TTL_MS * 4 - 3;
  assert.equal(store.lookup(baseScope()), false, 'five idle minutes expire the entry');
  assert.equal(store.size, 0);

  const idle = createCacheWarmStore({ secret, now: () => now });
  now = 1000;
  idle.record(baseScope());
  now = 1000 + CACHE_WARM_IDLE_TTL_MS;
  assert.equal(idle.lookup(baseScope()), false, 'expiry boundary is treated as cold');
  assert.equal(idle.size, 0);
});

test('cache warm store evicts true least-recently-accessed entries at 4,096 entries', () => {
  assert.equal(CACHE_WARM_MAX_ENTRIES, 4096);
  const store = createCacheWarmStore({ secret, now: () => 1000 });
  for (let index = 0; index < CACHE_WARM_MAX_ENTRIES; index++)
    store.record(baseScope({ handle: `handle-${index}`, candidateId: `candidate-${index}` }));
  assert.equal(store.size, CACHE_WARM_MAX_ENTRIES);
  assert.equal(store.lookup(baseScope({ handle: 'handle-0', candidateId: 'candidate-0' })), true);
  store.record(baseScope({ handle: 'handle-new', candidateId: 'candidate-new' }));
  assert.equal(store.size, CACHE_WARM_MAX_ENTRIES);
  assert.equal(
    store.lookup(baseScope({ handle: 'handle-1', candidateId: 'candidate-1' })),
    false,
    'second-oldest entry is evicted after touching the oldest',
  );
  assert.equal(
    store.lookup(baseScope({ handle: 'handle-0', candidateId: 'candidate-0' })),
    true,
    'recently accessed entry survives capacity eviction',
  );
  assert.equal(
    store.lookup(baseScope({ handle: 'handle-new', candidateId: 'candidate-new' })),
    true,
  );
});

test('cache warm invalidation, replacement and clear remove warm entries per handle', () => {
  const store = createCacheWarmStore({ secret, now: () => 1000 });
  store.record(baseScope({ candidateId: 'candidate-a' }));
  store.record(baseScope({ candidateId: 'candidate-b' }));
  assert.equal(store.size, 1, 'same handle keeps only the most recently recorded warm target');
  assert.equal(store.lookup(baseScope({ candidateId: 'candidate-a' })), false);
  assert.equal(store.lookup(baseScope({ candidateId: 'candidate-b' })), true);
  assert.equal(store.invalidate(baseScope()), true);
  assert.equal(store.size, 0);
  assert.equal(store.lookup(baseScope({ candidateId: 'candidate-b' })), false);
  store.record(baseScope());
  store.clear();
  assert.equal(store.size, 0);
  assert.equal(store.lookup(baseScope()), false);
});

test('cacheWarmPreferred suppresses disabled, capability, quota and health failures', () => {
  assert.equal(cacheWarmPreferred({ cacheWarm: true }), true);
  for (const override of [
    { cacheWarm: false },
    { cacheWarm: undefined },
    { cacheWarm: true, disabled: true },
    { cacheWarm: true, capabilityEligible: false },
    { cacheWarm: true, quotaEligible: false },
    { cacheWarm: true, healthy: false },
  ])
    assert.equal(cacheWarmPreferred(override), false);
});

test('planRoute prefers cacheWarm only among equal priority and fallbackTier candidates', () => {
  const base = {
    stage: 0,
    transportProviderId: 'transport',
    providerId: 'provider',
    upstreamModelId: 'upstream',
    fallbackTier: 0,
  };
  const candidates = [
    { ...base, id: 'a', cacheWarm: false },
    { ...base, id: 'b', cacheWarm: true },
    { ...base, id: 'c', cacheWarm: undefined },
  ];
  const plan = planRoute({
    candidates,
    authorizedIds: new Set(['a', 'b', 'c']),
    strategy: 'priority',
    now: 1000,
  });
  assert.deepEqual(
    plan.attempts.map((entry) => entry.id),
    ['b', 'a', 'c'],
  );

  const tierPreserved = planRoute({
    candidates: [
      { ...base, id: 'z-warm-worse-tier', fallbackTier: 2, cacheWarm: true },
      { ...base, id: 'b-better-tier', fallbackTier: 0, cacheWarm: false },
    ],
    authorizedIds: new Set(['z-warm-worse-tier', 'b-better-tier']),
    strategy: 'priority',
    now: 1000,
  });
  assert.deepEqual(
    tierPreserved.attempts.map((entry) => entry.id),
    ['b-better-tier', 'z-warm-worse-tier'],
  );

  const priorityPreserved = planRoute({
    candidates: [
      { ...base, id: 'a-first-priority', stage: 0, cacheWarm: false },
      { ...base, id: 'z-second-priority-warm', stage: 1, cacheWarm: true },
    ],
    authorizedIds: new Set(['a-first-priority', 'z-second-priority-warm']),
    strategy: 'priority',
    now: 1000,
  });
  assert.deepEqual(
    priorityPreserved.attempts.map((entry) => entry.id),
    ['a-first-priority', 'z-second-priority-warm'],
  );

  const latencyTie = planRoute({
    candidates: [
      { ...base, id: 'a', cacheWarm: false },
      { ...base, id: 'b', cacheWarm: true },
    ],
    authorizedIds: new Set(['a', 'b']),
    strategy: 'latency',
    latencyExploreRate: 0,
    now: 1000,
  });
  assert.deepEqual(
    latencyTie.attempts.map((entry) => entry.id),
    ['b', 'a'],
  );
});

test('planRoute and administratorOrder preserve explicit Jev winner and excluded candidates', () => {
  const base = {
    stage: 0,
    transportProviderId: 'transport',
    providerId: 'provider',
    upstreamModelId: 'upstream',
    fallbackTier: 0,
  };
  const selected = planRoute({
    candidates: [
      { ...base, id: 'a-nonwarm', cacheWarm: false },
      { ...base, id: 'b-warm', cacheWarm: true },
    ],
    authorizedIds: new Set(['a-nonwarm', 'b-warm']),
    strategy: 'jev',
    jevDecision: {
      outcome: 'selected',
      choice: 'a-nonwarm',
      fallbackStrategy: 'priority',
    },
    now: 1000,
  });
  assert.deepEqual(
    selected.attempts.map((entry) => entry.id),
    ['a-nonwarm', 'b-warm'],
    'a valid Jev winner leads even when another equal-tier candidate is warm',
  );

  for (const flag of ['disabled', 'capabilityEligible', 'quotaEligible', 'healthy'] as const) {
    const excluded = planRoute({
      candidates: [
        {
          ...base,
          id: 'z-warm-ineligible',
          cacheWarm: true,
          [flag]:
            flag === 'healthy'
              ? false
              : flag === 'capabilityEligible'
                ? false
                : flag === 'quotaEligible'
                  ? false
                  : undefined,
          ...(flag === 'disabled' ? { disabled: true } : {}),
        },
        { ...base, id: 'a-eligible', cacheWarm: false },
      ],
      authorizedIds: new Set(['z-warm-ineligible', 'a-eligible']),
      strategy: 'priority',
      now: 1000,
    });
    assert.deepEqual(
      excluded.attempts.map((entry) => entry.id),
      ['a-eligible'],
      `${flag} suppresses the warm candidate`,
    );
  }

  const ordered = administratorOrder<StrategyCandidate>([
    { id: 'a', priority: 0, fallbackTier: 0, providerId: 'p', upstreamModelId: 'm' },
    {
      id: 'b',
      priority: 0,
      fallbackTier: 0,
      providerId: 'p',
      upstreamModelId: 'm',
      cacheWarm: true,
    },
  ]);
  assert.deepEqual(
    ordered.map((entry) => entry.id),
    ['b', 'a'],
  );
  const tiePreserved = administratorOrder<StrategyCandidate>([
    { id: 'a', priority: 0, fallbackTier: 1, providerId: 'p', upstreamModelId: 'm' },
    {
      id: 'b',
      priority: 1,
      fallbackTier: 0,
      providerId: 'p',
      upstreamModelId: 'm',
      cacheWarm: true,
    },
  ]);
  assert.deepEqual(
    tiePreserved.map((entry) => entry.id),
    ['a', 'b'],
    'router priority is never overridden by cacheWarm or fallbackTier',
  );
  const suppressedOrder = administratorOrder<StrategyCandidate>([
    {
      id: 'z',
      priority: 0,
      fallbackTier: 0,
      providerId: 'p',
      upstreamModelId: 'm',
      cacheWarm: true,
      healthy: false,
    },
    { id: 'a', priority: 0, fallbackTier: 0, providerId: 'p', upstreamModelId: 'm' },
  ]);
  assert.deepEqual(
    suppressedOrder.map((entry) => entry.id),
    ['a', 'z'],
  );
});

test('owned route exposes cacheWarm on strategy metadata and still honors explicit pin', async () => {
  const metadata: StrategyCandidate[] = [];
  const calls: string[] = [];
  const base: OwnedCandidate = {
    id: 'a',
    registrationId: 'direct',
    providerId: 'provider',
    upstreamModelId: 'model-a',
    priority: 0,
    fallbackTier: 0,
    capabilityEligible: true,
    healthy: true,
    quotaEligible: true,
  };
  const result = await invokeOwnedRoute<string>({
    principalId: 'user:one',
    credentialId: 'credential',
    policyVersions: [],
    requestId: 'req',
    routeVersion: 'v1',
    modelAlias: 'chat',
    principalActive: true,
    statements: [
      { effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['model:chat'] },
      { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:provider'] },
    ],
    candidates: [base, { ...base, id: 'b', upstreamModelId: 'model-b', cacheWarm: true }],
    registrations: [{ id: 'direct', providerId: 'provider', kind: 'direct' }],
    strategy: {
      id: 'custom',
      async select() {
        return undefined;
      },
      async selectDetailed(candidates) {
        metadata.push(...candidates);
        return { candidateId: 'a' };
      },
    },
    ports: {
      now: () => 1000,
      reserve: async () => ({ complete: async () => {} }),
      writeUsage: async () => {},
      writeAudit: async () => {},
      invokeDirect: async (candidate) => {
        calls.push(candidate.id);
        return 'ok';
      },
    },
  });
  assert.equal(result.status, 'invoked');
  assert.deepEqual(calls, ['a'], 'explicit strategy pin leads even when another candidate is warm');
  const warmMetadata = metadata.find((entry) => entry.id === 'b');
  const coldMetadata = metadata.find((entry) => entry.id === 'a');
  assert.equal(warmMetadata?.cacheWarm, true);
  assert.equal(coldMetadata?.cacheWarm, undefined);
});
