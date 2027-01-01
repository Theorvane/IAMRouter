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

const guardedTenant = JSON.stringify(['org-a', 'router-a']);
const guardedHandle = '0123456789abcdef'.repeat(4);
type GuardedScopeOverrides = {
  readonly [K in keyof CacheWarmScope]?: CacheWarmScope[K] | undefined;
};
const guardedScope = (overrides: GuardedScopeOverrides = {}): CacheWarmScope =>
  ({
    tenantId: guardedTenant,
    principalId: 'user:one',
    handle: guardedHandle,
    handleKind: 'guarded-session',
    origin: 'https://api.cerebras.ai',
    accountId: 'account-a',
    modelId: 'upstream-model-a',
    candidateId: 'candidate-a',
    providerKind: 'cerebras',
    credentialRevision: 7,
    accountRevision: 11,
    pathRevision: 'path-rev-1',
    routeRevision: 'route-rev-1',
    ...overrides,
  }) as unknown as CacheWarmScope;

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

test('guarded-session handle kind validates freshness and rejects incomplete bindings without leaking values', () => {
  const store = createCacheWarmStore({ secret, now: () => 1000 });
  store.record(guardedScope());
  assert.equal(store.lookup(guardedScope()), true);
  store.record(guardedScope({ pathRevision: undefined, routeRevision: undefined }));
  assert.equal(
    store.lookup(guardedScope({ pathRevision: undefined, routeRevision: undefined })),
    true,
    'optional path and route revisions may be omitted',
  );

  const invalidOverrides: GuardedScopeOverrides[] = [
    { tenantId: undefined },
    { tenantId: '' },
    { principalId: '' },
    { handle: '' },
    { candidateId: '' },
    { providerKind: '' },
    { origin: '' },
    { accountId: '' },
    { modelId: '' },
    { credentialRevision: null },
    { credentialRevision: undefined },
    { accountRevision: null },
    { accountRevision: undefined },
    { credentialRevision: '' },
    { accountRevision: '' },
    { pathRevision: '' },
    { routeRevision: '' },
    { pathRevision: Number.NaN },
    { routeRevision: {} as unknown as string },
  ];
  for (const override of invalidOverrides) {
    const fresh = createCacheWarmStore({ secret, now: () => 1000 });
    const scope = guardedScope(override);
    for (const action of [() => fresh.record(scope), () => fresh.lookup(scope)]) {
      assert.throws(action, (error: unknown) => {
        if (!(error instanceof TypeError) || error.message !== 'Invalid cache warm scope')
          return false;
        return true;
      });
    }
    assert.equal(fresh.size, 0);
  }
  assert.throws(
    () =>
      store.invalidate({
        tenantId: undefined,
        principalId: 'user:one',
        handle: guardedHandle,
        handleKind: 'guarded-session',
      } as unknown as Parameters<typeof store.invalidate>[0]),
    (error: unknown) =>
      error instanceof Error &&
      !error.message.includes(guardedHandle) &&
      !error.message.includes(guardedTenant),
  );
  assert.throws(
    () =>
      store.invalidate({
        tenantId: guardedTenant,
        principalId: 'user:one',
        handle: '',
        handleKind: 'guarded-session',
      }),
    (error: unknown) => error instanceof TypeError && error.message === 'Invalid cache warm scope',
  );
});

test('guarded-session namespaces isolate org/router tuples, principals, handles, origins, models, revisions and handle kinds', () => {
  for (const isolation of [
    { tenantId: JSON.stringify(['org-b', 'router-a']) },
    { tenantId: JSON.stringify(['org-a', 'router-b']) },
    { tenantId: JSON.stringify(['ab', 'c']) },
    { tenantId: JSON.stringify(['a', 'bc']) },
    { principalId: 'user:two' },
    { handle: 'fedcba9876543210'.repeat(4) },
    { candidateId: 'candidate-b' },
  ] satisfies Partial<CacheWarmScope>[]) {
    const store = createCacheWarmStore({ secret, now: () => 1000 });
    store.record(guardedScope());
    assert.equal(store.lookup(guardedScope()), true);
    assert.equal(store.lookup(guardedScope(isolation)), false);
    assert.equal(store.lookup(guardedScope()), true, 'isolated miss must not disturb own entry');
  }
  for (const bindingChange of [
    { origin: 'https://api.groq.com' },
    { accountId: 'account-b' },
    { modelId: 'upstream-model-b' },
    { providerKind: 'groq' },
    { credentialRevision: 8 },
    { credentialRevision: '7' },
    { accountRevision: 12 },
    { accountRevision: '11' },
    { pathRevision: 'path-rev-2' },
    { routeRevision: 'route-rev-2' },
  ] satisfies Partial<CacheWarmScope>[]) {
    const store = createCacheWarmStore({ secret, now: () => 1000 });
    store.record(guardedScope());
    assert.equal(store.lookup(guardedScope(bindingChange)), false);
    assert.equal(
      store.lookup(guardedScope()),
      false,
      'guarded binding fingerprint mismatch invalidates the warm entry immediately',
    );
  }

  const kindStore = createCacheWarmStore({ secret, now: () => 1000 });
  kindStore.record(guardedScope());
  assert.equal(kindStore.lookup(guardedScope({ handleKind: 'session' })), false);
  assert.equal(kindStore.lookup(guardedScope({ handleKind: 'google-cache' })), false);
  assert.equal(kindStore.lookup(guardedScope()), true);
  kindStore.record(guardedScope({ handleKind: 'session' }));
  assert.equal(kindStore.lookup(guardedScope()), true, 'other handle kinds never replace guarded');
  assert.equal(kindStore.lookup(guardedScope({ handleKind: 'session' })), true);
  assert.equal(kindStore.size, 2);
});

test('guarded-session peeks never refresh idle TTL and confirmed-success recording slides expiry at exact boundaries', () => {
  let now = 1000;
  const store = createCacheWarmStore({ secret, now: () => now });
  store.record(guardedScope());
  assert.equal(store.inspect()[0]?.expiresAtMs, 1000 + CACHE_WARM_IDLE_TTL_MS);
  assert.equal(store.inspect()[0]?.lastAccessedAtMs, 1000);
  now = 1000 + 299_999;
  assert.equal(store.lookup(guardedScope(), { refresh: false }), true, '299,999 ms idle is warm');
  assert.equal(store.inspect()[0]?.expiresAtMs, 1000 + CACHE_WARM_IDLE_TTL_MS);
  assert.equal(store.inspect()[0]?.lastAccessedAtMs, 1000);
  assert.equal(store.lookup(guardedScope()), true, 'guarded lookup is a non-refreshing peek');
  assert.equal(store.lookup(guardedScope(), { refresh: true }), true);
  assert.equal(store.inspect()[0]?.expiresAtMs, 1000 + CACHE_WARM_IDLE_TTL_MS);
  assert.equal(
    store.inspect()[0]?.lastAccessedAtMs,
    1000,
    'lookup never refreshes LRU recency for guarded sessions',
  );
  now = 1000 + CACHE_WARM_IDLE_TTL_MS;
  assert.equal(store.lookup(guardedScope()), false, 'exactly 300,000 ms idle is cold');
  assert.equal(store.size, 0);

  now = 0;
  const confirmed = createCacheWarmStore({ secret, now: () => now });
  confirmed.record(guardedScope());
  now = 200_000;
  assert.equal(confirmed.lookup(guardedScope(), { refresh: false }), true);
  confirmed.record(guardedScope());
  assert.equal(confirmed.inspect()[0]?.expiresAtMs, 200_000 + CACHE_WARM_IDLE_TTL_MS);
  assert.equal(confirmed.inspect()[0]?.lastAccessedAtMs, 200_000);
  now = 200_000 + 299_999;
  assert.equal(confirmed.lookup(guardedScope()), true, 'confirmed success slides the idle window');
  now = 200_000 + CACHE_WARM_IDLE_TTL_MS;
  assert.equal(confirmed.lookup(guardedScope()), false);
});

test('guarded-session invalidates on failure, rotation, replacement, capacity eviction and clear', () => {
  const store = createCacheWarmStore({ secret, now: () => 1000 });
  store.record(guardedScope());
  assert.equal(
    store.invalidate({
      tenantId: guardedTenant,
      principalId: 'user:one',
      handle: guardedHandle,
      handleKind: 'guarded-session',
    }),
    true,
  );
  assert.equal(store.lookup(guardedScope()), false);
  assert.equal(store.size, 0);
  assert.equal(
    store.invalidate({
      tenantId: guardedTenant,
      principalId: 'user:one',
      handle: guardedHandle,
      handleKind: 'guarded-session',
    }),
    false,
  );

  store.record(guardedScope());
  assert.equal(
    store.invalidate({
      tenantId: guardedTenant,
      principalId: 'user:one',
      handle: guardedHandle,
      handleKind: 'session',
    }),
    false,
    'wrong handle kind does not clear the guarded entry',
  );
  assert.equal(
    store.invalidate({
      tenantId: guardedTenant,
      principalId: 'user:two',
      handle: guardedHandle,
      handleKind: 'guarded-session',
    }),
    false,
  );
  assert.equal(store.lookup(guardedScope()), true);

  store.record(guardedScope({ candidateId: 'candidate-b' }));
  assert.equal(store.size, 1, 'same guarded handle keeps only the latest confirmed target');
  assert.equal(store.lookup(guardedScope()), false);
  assert.equal(store.lookup(guardedScope({ candidateId: 'candidate-b' })), true);

  store.record(guardedScope({ credentialRevision: 8 }));
  assert.equal(store.lookup(guardedScope({ credentialRevision: 8 })), true);
  assert.equal(store.lookup(guardedScope({ credentialRevision: 7 })), false);
  assert.equal(store.size, 0, 'rotation clears the stale binding');

  store.record(guardedScope());
  store.clear();
  assert.equal(store.size, 0);
  assert.equal(store.lookup(guardedScope()), false);

  const capped = createCacheWarmStore({ secret, now: () => 1000 });
  for (let index = 0; index < CACHE_WARM_MAX_ENTRIES; index++)
    capped.record(
      guardedScope({
        handle: String(index).padStart(64, '0'),
        candidateId: `candidate-${index}`,
      }),
    );
  assert.equal(capped.size, CACHE_WARM_MAX_ENTRIES);
  capped.record(
    guardedScope({
      handle: 'new'.padEnd(64, '0'),
      candidateId: 'candidate-new',
    }),
  );
  assert.equal(capped.size, CACHE_WARM_MAX_ENTRIES);
  assert.equal(
    capped.lookup(
      guardedScope({ handle: String(0).padStart(64, '0'), candidateId: 'candidate-0' }),
    ),
    false,
    'oldest guarded entry is evicted at the 4,096 cap',
  );
  assert.equal(
    capped.lookup(
      guardedScope({
        handle: String(CACHE_WARM_MAX_ENTRIES - 1).padStart(64, '0'),
        candidateId: `candidate-${CACHE_WARM_MAX_ENTRIES - 1}`,
      }),
    ),
    true,
  );
  assert.equal(
    capped.lookup(guardedScope({ handle: 'new'.padEnd(64, '0'), candidateId: 'candidate-new' })),
    true,
  );
});

test('guarded-session store exposes only opaque HMAC digests, timestamps and fixed validation errors', () => {
  const handleCanary = 'handle-canary-RAW';
  const orgCanary = 'org-canary';
  const routerCanary = 'router-canary';
  const principalCanary = 'principal-canary';
  const originCanary = 'origin-canary';
  const accountCanary = 'account-canary';
  const modelCanary = 'model-canary';
  const providerCanary = 'provider-canary';
  const credentialCanary = 'credential-canary';
  const pathCanary = 'path-canary';
  const routeCanary = 'route-canary';
  const canaries = [
    handleCanary,
    orgCanary,
    routerCanary,
    principalCanary,
    originCanary,
    accountCanary,
    modelCanary,
    providerCanary,
    credentialCanary,
    pathCanary,
    routeCanary,
  ];
  const store = createCacheWarmStore({ secret, now: () => 12345 });
  store.record(
    guardedScope({
      tenantId: JSON.stringify([orgCanary, routerCanary]),
      principalId: principalCanary,
      handle: handleCanary,
      origin: `https://${originCanary}.example`,
      accountId: accountCanary,
      modelId: modelCanary,
      providerKind: providerCanary,
      credentialRevision: credentialCanary,
      accountRevision: 'account-rev',
      pathRevision: pathCanary,
      routeRevision: routeCanary,
    }),
  );
  const inspected = store.inspect();
  assert.equal(inspected.length, 1);
  for (const entry of inspected) {
    assert.match(entry.key, /^[0-9a-f]{64}$/u);
    assert.match(entry.fingerprint, /^[0-9a-f]{64}$/u);
  }
  const rendered = JSON.stringify(inspected);
  for (const canary of canaries) assert.equal(rendered.includes(canary), false);
  assert.throws(
    () =>
      store.record(
        guardedScope({
          handle: handleCanary,
          principalId: 23 as unknown as string,
        }),
      ),
    (error: unknown) =>
      error instanceof Error &&
      error.message === 'Invalid cache warm scope' &&
      !error.message.includes(handleCanary),
  );
  assert.equal(JSON.stringify(store.inspect()).includes(handleCanary), false);
});
