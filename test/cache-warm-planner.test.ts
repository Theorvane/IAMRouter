import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CacheWarmScope, createCacheWarmStore } from '../src/routing/cache-affinity.ts';
import {
  type PlannedCandidate,
  type PlanRouteInput,
  planRoute,
  type RoutePlanResult,
} from '../src/routing/plan-route.ts';
import type { TargetRuntimeSnapshot } from '../src/routing/target-state.ts';

const baseCandidate = {
  stage: 0,
  transportProviderId: 'transport-provider',
  providerId: 'provider-account',
  upstreamModelId: 'upstream-model',
  fallbackTier: 0,
} as const;

function candidate(id: string, overrides: Partial<PlannedCandidate> = {}): PlannedCandidate {
  return { ...baseCandidate, id, ...overrides };
}

function attemptIds(plan: RoutePlanResult): string[] {
  return plan.attempts.map((entry) => entry.id);
}

function stageIds(plan: RoutePlanResult): string[] {
  return (plan.stages[0]?.candidates ?? []).map((entry) => entry.id);
}

function runtimeState(overrides: Partial<TargetRuntimeSnapshot> = {}): TargetRuntimeSnapshot {
  return {
    targetKey: 'target',
    circuit: 'closed',
    blockedUntilMs: null,
    reason: null,
    strikes: 0,
    consecutiveFailures: 0,
    halfOpenSuccesses: 0,
    probeInFlight: false,
    latencyEmaMs: null,
    samples: 0,
    updatedAtMs: 1000,
    ...overrides,
  };
}

test('planRoute promotes a matching equal-best preferred peer in ordinary priority ordering before maxAttempts trimming', () => {
  const candidates = [candidate('a-peer'), candidate('m-peer'), candidate('z-session')];
  const authorizedIds = new Set(candidates.map((entry) => entry.id));
  const baselineInput: PlanRouteInput = {
    candidates,
    authorizedIds,
    strategy: 'priority',
    maxAttempts: 2,
    now: 1000,
  };
  const baseline = planRoute(baselineInput);
  assert.deepEqual(attemptIds(baseline), ['a-peer', 'm-peer']);

  const preferred = planRoute({ ...baselineInput, preferredCandidateId: 'z-session' });
  assert.deepEqual(
    attemptIds(preferred),
    ['z-session', 'a-peer'],
    'the matching equal-best peer leads before maxAttempts trims later candidates',
  );
  assert.deepEqual(stageIds(preferred), ['z-session', 'a-peer', 'm-peer']);
  assert.ok(
    preferred.excluded.some(
      (entry) => entry.candidateId === 'm-peer' && entry.reason === 'attempt-limit',
    ),
  );

  assert.deepEqual(
    planRoute({ ...baselineInput, preferredCandidateId: 'not-a-candidate' }),
    baseline,
    'a non-matching preferred ID is byte-equivalent to omitting it',
  );
  assert.deepEqual(
    planRoute({ ...baselineInput, preferredCandidateId: 'a-peer' }),
    baseline,
    'an already-leading preferred ID preserves baseline ordering',
  );

  const grouped = planRoute({
    candidates: [
      candidate('a-leader', { selectionRank: 0 }),
      candidate('b-lower-peer', { selectionRank: 1 }),
      candidate('z-lower-preferred', { selectionRank: 1 }),
    ],
    authorizedIds: new Set(['a-leader', 'b-lower-peer', 'z-lower-preferred']),
    strategy: 'priority',
    preferredCandidateId: 'z-lower-preferred',
    now: 1000,
  });
  assert.deepEqual(
    stageIds(grouped),
    ['a-leader', 'z-lower-preferred', 'b-lower-peer'],
    'a tied group is promoted only within its own equal-rank group',
  );
});

test('planRoute seeds account-diversity round-robin with the preferred equal-best peer and consumed account count', () => {
  const candidates = [
    candidate('a-1', { providerId: 'account-a' }),
    candidate('a-2', { providerId: 'account-a' }),
    candidate('b-1', { providerId: 'account-b' }),
  ];
  const authorizedIds = new Set(candidates.map((entry) => entry.id));
  const baselineInput: PlanRouteInput = {
    candidates,
    authorizedIds,
    strategy: 'priority',
    accountDiversity: true,
    now: 1000,
  };
  const baseline = planRoute(baselineInput);
  assert.deepEqual(attemptIds(baseline), ['a-1', 'b-1', 'a-2']);

  const preferred = planRoute({ ...baselineInput, preferredCandidateId: 'a-2' });
  assert.deepEqual(
    attemptIds(preferred),
    ['a-2', 'b-1', 'a-1'],
    'the preferred account is consumed at round 0 so its sibling follows the other account',
  );
  assert.deepEqual(
    attemptIds(planRoute({ ...baselineInput, preferredCandidateId: 'a-2', maxAttempts: 1 })),
    ['a-2'],
  );
  assert.deepEqual(
    planRoute({ ...baselineInput, preferredCandidateId: 'missing' }),
    baseline,
    'a non-matching preferred ID preserves account-diversity baseline ordering',
  );
});

test('preferredCandidateId never overrides stronger evidence, tier, stage, weighted or latency ordering', () => {
  const rankCandidates = [
    candidate('a-leader', { selectionRank: 0 }),
    candidate('z-preferred', { selectionRank: 1 }),
  ];
  const rankBaseline = planRoute({
    candidates: rankCandidates,
    authorizedIds: new Set(rankCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    now: 1000,
  });
  assert.deepEqual(
    planRoute({
      candidates: rankCandidates,
      authorizedIds: new Set(rankCandidates.map((entry) => entry.id)),
      strategy: 'priority',
      preferredCandidateId: 'z-preferred',
      now: 1000,
    }),
    rankBaseline,
    'selectionRank evidence wins over the preferred tie-break',
  );

  const warmCandidates = [
    candidate('a-warm', { cacheWarm: true }),
    candidate('z-preferred', { cacheWarm: false }),
  ];
  const warmBaseline = planRoute({
    candidates: warmCandidates,
    authorizedIds: new Set(warmCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    now: 1000,
  });
  assert.deepEqual(
    planRoute({
      candidates: warmCandidates,
      authorizedIds: new Set(warmCandidates.map((entry) => entry.id)),
      strategy: 'priority',
      preferredCandidateId: 'z-preferred',
      now: 1000,
    }),
    warmBaseline,
    'existing cacheWarm evidence wins over the preferred tie-break',
  );

  const tierCandidates = [
    candidate('a-tier-zero'),
    candidate('z-preferred-worse-tier', { fallbackTier: 2 }),
  ];
  const tierBaseline = planRoute({
    candidates: tierCandidates,
    authorizedIds: new Set(tierCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    now: 1000,
  });
  assert.deepEqual(
    planRoute({
      candidates: tierCandidates,
      authorizedIds: new Set(tierCandidates.map((entry) => entry.id)),
      strategy: 'priority',
      preferredCandidateId: 'z-preferred-worse-tier',
      now: 1000,
    }),
    tierBaseline,
    'fallbackTier wins over the preferred tie-break',
  );

  const stageCandidates = [
    candidate('a-first-priority', { stage: 0 }),
    candidate('z-preferred-later-stage', { stage: 1 }),
  ];
  const stageBaseline = planRoute({
    candidates: stageCandidates,
    authorizedIds: new Set(stageCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    maxAttempts: 1,
    now: 1000,
  });
  assert.deepEqual(attemptIds(stageBaseline), ['a-first-priority']);
  assert.deepEqual(
    attemptIds(
      planRoute({
        candidates: stageCandidates,
        authorizedIds: new Set(stageCandidates.map((entry) => entry.id)),
        strategy: 'priority',
        maxAttempts: 1,
        preferredCandidateId: 'z-preferred-later-stage',
        now: 1000,
      }),
    ),
    ['a-first-priority'],
    'a lower stage/priority candidate is never promoted above an earlier stage',
  );

  const weightedCandidates = [
    candidate('a-weight', { weight: 1 }),
    candidate('z-preferred-weight', { weight: 1 }),
  ];
  const weightedInput: PlanRouteInput = {
    candidates: weightedCandidates,
    authorizedIds: new Set(weightedCandidates.map((entry) => entry.id)),
    strategy: 'weighted',
    random: () => 0,
    now: 1000,
  };
  const weightedBaseline = planRoute(weightedInput);
  assert.deepEqual(attemptIds(weightedBaseline), ['a-weight', 'z-preferred-weight']);
  assert.deepEqual(
    planRoute({ ...weightedInput, preferredCandidateId: 'z-preferred-weight' }),
    weightedBaseline,
    'weighted ordering ignores the preferred tie-break',
  );

  const latencyCandidates = [candidate('a-low-latency'), candidate('z-preferred-slow')];
  const latencyStates = new Map<string, TargetRuntimeSnapshot>([
    ['a-low-latency', runtimeState({ targetKey: 'a-low-latency', latencyEmaMs: 100, samples: 10 })],
    [
      'z-preferred-slow',
      runtimeState({ targetKey: 'z-preferred-slow', latencyEmaMs: 900, samples: 10 }),
    ],
  ]);
  const latencyInput: PlanRouteInput = {
    candidates: latencyCandidates,
    authorizedIds: new Set(latencyCandidates.map((entry) => entry.id)),
    strategy: 'latency',
    targetStates: latencyStates,
    latencyExploreRate: 0,
    now: 1000,
  };
  const latencyBaseline = planRoute(latencyInput);
  assert.deepEqual(attemptIds(latencyBaseline), ['a-low-latency', 'z-preferred-slow']);
  assert.deepEqual(
    planRoute({ ...latencyInput, preferredCandidateId: 'z-preferred-slow' }),
    latencyBaseline,
    'latency ordering ignores the preferred tie-break',
  );
});

test('preferredCandidateId cannot jump over unranked peers when selectionRank is partially present', () => {
  const candidates = [
    candidate('a-unranked', { providerId: 'account-a' }),
    candidate('b-rank-zero', { providerId: 'account-b', selectionRank: 0 }),
    candidate('z-ranked-preferred', { providerId: 'account-c', selectionRank: 1 }),
  ];
  const baseInput = {
    candidates,
    authorizedIds: new Set(candidates.map((entry) => entry.id)),
    maxAttempts: 2,
    now: 1000,
  };
  const priorityInput: PlanRouteInput = { ...baseInput, strategy: 'priority' };
  const jevFallbackInput: PlanRouteInput = {
    ...baseInput,
    strategy: 'jev',
    jevDecision: {
      outcome: 'low-confidence',
      choice: null,
      fallbackStrategy: 'priority',
    },
  };
  const inputs: Array<{ readonly label: string; readonly input: PlanRouteInput }> = [
    { label: 'priority without diversity', input: priorityInput },
    {
      label: 'priority with diversity',
      input: { ...priorityInput, accountDiversity: true },
    },
    { label: 'Jev priority fallback without diversity', input: jevFallbackInput },
    {
      label: 'Jev priority fallback with diversity',
      input: { ...jevFallbackInput, accountDiversity: true },
    },
  ];
  for (const { label, input } of inputs) {
    const baseline = planRoute(input);
    assert.deepEqual(
      attemptIds(baseline),
      ['a-unranked', 'b-rank-zero'],
      `${label}: baseline keeps the rank-0 peer ahead`,
    );
    assert.ok(
      baseline.excluded.some(
        (entry) => entry.candidateId === 'z-ranked-preferred' && entry.reason === 'attempt-limit',
      ),
      `${label}: baseline trims the preferred third row`,
    );
    const hinted = planRoute({ ...input, preferredCandidateId: 'z-ranked-preferred' });
    assert.deepEqual(
      attemptIds(hinted),
      ['a-unranked', 'b-rank-zero'],
      `${label}: preferred row cannot jump over the unranked peer or displace rank 0`,
    );
    assert.equal(
      hinted.excluded.some(
        (entry) => entry.candidateId === 'b-rank-zero' && entry.reason === 'attempt-limit',
      ),
      false,
      `${label}: rank-0 peer is not dropped by attempt trimming`,
    );
    assert.deepEqual(hinted, baseline, `${label}: partial selectionRank is not an equal peer`);
  }
});

test('preferredCandidateId never promotes blocked, disabled, denied or otherwise ineligible candidates', () => {
  const eligible = candidate('a-eligible');
  const authorizedIds = new Set(['a-eligible', 'z-preferred']);
  const exclusionCases: Array<{
    readonly name: string;
    readonly preferred: PlannedCandidate;
    readonly targetStates?: ReadonlyMap<string, TargetRuntimeSnapshot>;
    readonly authorized?: ReadonlySet<string>;
    readonly reason: string;
  }> = [
    {
      name: 'disabled',
      preferred: candidate('z-preferred', { disabled: true }),
      reason: 'disabled',
    },
    {
      name: 'capability',
      preferred: candidate('z-preferred', { capabilityEligible: false }),
      reason: 'capability',
    },
    {
      name: 'quota',
      preferred: candidate('z-preferred', { quotaEligible: false }),
      reason: 'quota',
    },
    {
      name: 'unhealthy',
      preferred: candidate('z-preferred', { healthy: false }),
      reason: 'unhealthy',
    },
    {
      name: 'unauthorized',
      preferred: candidate('z-preferred'),
      authorized: new Set(['a-eligible']),
      reason: 'iam-denied',
    },
    {
      name: 'cooldown',
      preferred: candidate('z-preferred'),
      targetStates: new Map([
        [
          'z-preferred',
          runtimeState({
            targetKey: 'z-preferred',
            circuit: 'open',
            blockedUntilMs: 2000,
            reason: 'rate-limit',
          }),
        ],
      ]),
      reason: 'cooldown',
    },
  ];
  for (const exclusion of exclusionCases) {
    const plan = planRoute({
      candidates: [eligible, exclusion.preferred],
      authorizedIds: exclusion.authorized ?? authorizedIds,
      strategy: 'priority',
      preferredCandidateId: 'z-preferred',
      ...(exclusion.targetStates === undefined ? {} : { targetStates: exclusion.targetStates }),
      now: 1000,
    });
    assert.deepEqual(attemptIds(plan), ['a-eligible'], exclusion.name);
    assert.ok(
      plan.excluded.some(
        (entry) => entry.candidateId === 'z-preferred' && entry.reason === exclusion.reason,
      ),
      `${exclusion.name} records the exclusion`,
    );
  }
});

test('preferredCandidateId only applies to Jev priority fallback without a valid Jev winner', () => {
  const candidates = [candidate('a-leader'), candidate('z-preferred-session')];
  const authorizedIds = new Set(candidates.map((entry) => entry.id));
  const selected = planRoute({
    candidates,
    authorizedIds,
    strategy: 'jev',
    jevDecision: {
      outcome: 'selected',
      choice: 'a-leader',
      fallbackStrategy: 'priority',
    },
    preferredCandidateId: 'z-preferred-session',
    now: 1000,
  });
  assert.deepEqual(
    attemptIds(selected),
    ['a-leader', 'z-preferred-session'],
    'a valid Jev winner leads even when another peer is preferred',
  );

  const fallback = planRoute({
    candidates,
    authorizedIds,
    strategy: 'jev',
    jevDecision: {
      outcome: 'low-confidence',
      choice: null,
      fallbackStrategy: 'priority',
    },
    preferredCandidateId: 'z-preferred-session',
    now: 1000,
  });
  assert.deepEqual(
    attemptIds(fallback),
    ['z-preferred-session', 'a-leader'],
    'Jev priority fallback honors the preferred equal-best peer',
  );

  const weightedFallbackInput: PlanRouteInput = {
    candidates,
    authorizedIds,
    strategy: 'jev',
    jevDecision: {
      outcome: 'low-confidence',
      choice: null,
      fallbackStrategy: 'weighted',
    },
    jevFallbackStrategy: 'weighted',
    random: () => 0,
    now: 1000,
  };
  const weightedFallbackBaseline = planRoute(weightedFallbackInput);
  assert.deepEqual(
    planRoute({ ...weightedFallbackInput, preferredCandidateId: 'z-preferred-session' }),
    weightedFallbackBaseline,
    'Jev weighted fallback ignores the preferred tie-break',
  );
});

test('account-diversity preferred tie-break preserves stage, tier and stronger evidence boundaries', () => {
  const stageCandidates = [
    candidate('a-stage-zero', { providerId: 'account-a', stage: 0 }),
    candidate('z-preferred-stage-one', { providerId: 'account-b', stage: 1 }),
  ];
  const stageBaseline = planRoute({
    candidates: stageCandidates,
    authorizedIds: new Set(stageCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    accountDiversity: true,
    now: 1000,
  });
  assert.deepEqual(
    planRoute({
      candidates: stageCandidates,
      authorizedIds: new Set(stageCandidates.map((entry) => entry.id)),
      strategy: 'priority',
      accountDiversity: true,
      preferredCandidateId: 'z-preferred-stage-one',
      now: 1000,
    }),
    stageBaseline,
    'account diversity does not promote a later-stage preferred candidate above an earlier stage',
  );

  const tierCandidates = [
    candidate('a-tier-zero', { providerId: 'account-a', fallbackTier: 0 }),
    candidate('z-preferred-tier-two', { providerId: 'account-b', fallbackTier: 2 }),
  ];
  const tierBaseline = planRoute({
    candidates: tierCandidates,
    authorizedIds: new Set(tierCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    accountDiversity: true,
    now: 1000,
  });
  assert.deepEqual(
    planRoute({
      candidates: tierCandidates,
      authorizedIds: new Set(tierCandidates.map((entry) => entry.id)),
      strategy: 'priority',
      accountDiversity: true,
      preferredCandidateId: 'z-preferred-tier-two',
      now: 1000,
    }),
    tierBaseline,
    'account diversity does not promote a worse fallbackTier preferred candidate',
  );

  const lowerTierCandidates = [
    candidate('a-tier-zero', { providerId: 'account-a', fallbackTier: 0 }),
    candidate('b-tier-two-peer', { providerId: 'account-b', fallbackTier: 2 }),
    candidate('z-tier-two-preferred', { providerId: 'account-c', fallbackTier: 2 }),
  ];
  const lowerTierBaseline = planRoute({
    candidates: lowerTierCandidates,
    authorizedIds: new Set(lowerTierCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    accountDiversity: true,
    now: 1000,
  });
  assert.deepEqual(attemptIds(lowerTierBaseline), [
    'a-tier-zero',
    'b-tier-two-peer',
    'z-tier-two-preferred',
  ]);
  assert.deepEqual(
    attemptIds(
      planRoute({
        candidates: lowerTierCandidates,
        authorizedIds: new Set(lowerTierCandidates.map((entry) => entry.id)),
        strategy: 'priority',
        accountDiversity: true,
        preferredCandidateId: 'z-tier-two-preferred',
        now: 1000,
      }),
    ),
    ['a-tier-zero', 'z-tier-two-preferred', 'b-tier-two-peer'],
    'account diversity seeds the preferred equal-best peer within its own tier group',
  );

  const evidenceCandidates = [
    candidate('a-evidence', { providerId: 'account-a', selectionRank: 0 }),
    candidate('z-preferred-evidence', { providerId: 'account-b', selectionRank: 1 }),
  ];
  const evidenceBaseline = planRoute({
    candidates: evidenceCandidates,
    authorizedIds: new Set(evidenceCandidates.map((entry) => entry.id)),
    strategy: 'priority',
    accountDiversity: true,
    now: 1000,
  });
  assert.deepEqual(
    planRoute({
      candidates: evidenceCandidates,
      authorizedIds: new Set(evidenceCandidates.map((entry) => entry.id)),
      strategy: 'priority',
      accountDiversity: true,
      preferredCandidateId: 'z-preferred-evidence',
      now: 1000,
    }),
    evidenceBaseline,
    'account diversity does not override stronger selectionRank evidence',
  );
});

test('preferredCandidateId never attaches session digests to candidates or leaks them into plan results', () => {
  const secret = Buffer.alloc(32, 7);
  const store = createCacheWarmStore({ secret, now: () => 1000 });
  const rawHandle = 'raw-guarded-session-digest-do-not-leak';
  const scope: CacheWarmScope = {
    tenantId: JSON.stringify(['org-a', 'router-a']),
    principalId: 'user:one',
    handle: rawHandle,
    handleKind: 'guarded-session',
    origin: 'https://api.cerebras.ai',
    accountId: 'provider-account',
    modelId: 'upstream-model',
    candidateId: 'z-session',
    providerKind: 'cerebras',
    credentialRevision: 1,
    accountRevision: 2,
  };
  store.record(scope);
  const digestKey = store.inspect()[0]?.key;
  assert.ok(digestKey);

  const leader = candidate('a-peer');
  const preferred = candidate('z-session');
  const originalKeys = Object.keys(preferred);
  const plan = planRoute({
    candidates: [leader, preferred],
    authorizedIds: new Set(['a-peer', 'z-session']),
    strategy: 'priority',
    preferredCandidateId: 'z-session',
    maxAttempts: 1,
    now: 1000,
  });
  assert.deepEqual(attemptIds(plan), ['z-session']);
  assert.deepEqual(Object.keys(preferred), originalKeys);
  assert.equal(Object.hasOwn(preferred, 'preferredCandidateId'), false);
  assert.equal(Object.hasOwn(plan, 'preferredCandidateId'), false);
  const rendered = JSON.stringify(plan);
  assert.equal(rendered.includes(rawHandle), false);
  assert.equal(rendered.includes(digestKey), false);
  assert.equal(rendered.includes('["org-a","router-a"]'), false);
});
