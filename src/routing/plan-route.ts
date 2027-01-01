import { roundRobinByAccount } from './account-diversity.ts';
import { cacheWarmPreferred } from './cache-affinity.ts';
import type {
  ExcludeReason,
  JevDecisionSummary,
  NormalizedRoutingStrategy,
  PlannedExclusion,
  StageFallbackStrategy,
} from './routing-trace.ts';
import type { TargetRuntimeSnapshot } from './target-state.ts';

export type RoutingStrategyName =
  | 'administrator-priority'
  | 'priority'
  | 'weighted'
  | 'latency'
  | 'jev-research'
  | 'jev';

export interface PlannedCandidate {
  readonly id: string;
  readonly stage: number;
  readonly transportProviderId: string;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly providerSlug?: string | null;
  readonly weight?: number;
  /** Optional chat-verification tie-break tier (lower is more verified); never overrides stage. */
  readonly fallbackTier?: number;
  /** Deterministic self-service evidence rank within an equal (priority, tier) group. */
  readonly selectionRank?: number;
  readonly description?: string;
  /** Request-scoped same-tier tie-break hint; never overrides priority, tier or gates. */
  readonly cacheWarm?: boolean | undefined;
  readonly disabled?: boolean;
  readonly capabilityEligible?: boolean;
  readonly quotaEligible?: boolean;
  readonly healthy?: boolean;
  readonly stateKey?: string;
}

export interface PlannedStage {
  readonly stage: number;
  readonly strategy: NormalizedRoutingStrategy;
  readonly candidates: readonly PlannedCandidate[];
}

export interface PlanRouteInput<T extends PlannedCandidate = PlannedCandidate> {
  readonly candidates: readonly T[];
  readonly authorizedIds: ReadonlySet<string>;
  readonly strategy: RoutingStrategyName;
  /** Self-service priority/Jev routes interleave accounts within each fallback tier. */
  readonly accountDiversity?: boolean | undefined;
  readonly jevDecision?: JevDecisionSummary | undefined;
  readonly jevFallbackStrategy?: StageFallbackStrategy | undefined;
  readonly targetStates?: ReadonlyMap<string, TargetRuntimeSnapshot> | undefined;
  readonly maxAttempts?: number | undefined;
  /** Final-order tie-break hint for an eligible equal-best priority candidate; never stored on rows. */
  readonly preferredCandidateId?: string | undefined;
  readonly now: number;
  readonly random?: (() => number) | undefined;
  readonly latencyMinSamples?: number | undefined;
  readonly latencyExploreRate?: number | undefined;
}

export interface RoutePlanResult<T extends PlannedCandidate = PlannedCandidate> {
  readonly normalizedStrategy: NormalizedRoutingStrategy;
  readonly stages: readonly {
    readonly stage: number;
    readonly strategy: NormalizedRoutingStrategy;
    readonly candidates: readonly T[];
  }[];
  readonly attempts: readonly T[];
  readonly excluded: readonly PlannedExclusion[];
  readonly jev?: JevDecisionSummary;
  readonly nextAvailableAtMs: number | null;
}

export function normalizeRoutingStrategy(strategy: RoutingStrategyName): NormalizedRoutingStrategy {
  if (strategy === 'administrator-priority' || strategy === 'priority') return 'priority';
  if (strategy === 'jev-research' || strategy === 'jev') return 'jev';
  return strategy;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function positiveWeight(weight: number | undefined): number {
  return typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : 1;
}

function orderWeighted<T extends PlannedCandidate>(
  candidates: readonly T[],
  random: () => number,
): T[] {
  const pool = [...candidates].sort((a, b) => compareId(a.id, b.id));
  const weights = pool.map((item) => positiveWeight(item.weight));
  let total = weights.reduce((sum, weight) => sum + weight, 0);
  // Registered weights are bounded positive integers. A prefix-sum tree preserves the exact
  // sequential weighted draw while avoiding a quadratic scan of the entire remaining pool.
  if (Number.isSafeInteger(total) && weights.every(Number.isSafeInteger)) {
    const tree = new Float64Array(pool.length + 1);
    const add = (position: number, amount: number) => {
      for (let index = position + 1; index < tree.length; index += index & -index)
        tree[index] = (tree[index] ?? 0) + amount;
    };
    weights.forEach((weight, index) => {
      add(index, weight);
    });
    let highestBit = 1;
    while (highestBit * 2 <= pool.length) highestBit *= 2;
    const ordered: T[] = [];
    for (let remaining = pool.length; remaining > 0; remaining--) {
      let draw = Math.min(0.999999999999, Math.max(0, random())) * total;
      // The previous scan selects its final remaining item for a nonnumeric RNG result.
      if (Number.isNaN(draw)) draw = total - 1;
      let position = 0;
      let prefix = 0;
      for (let step = highestBit; step >= 1; step /= 2) {
        const next = position + step;
        const weight = tree[next] ?? 0;
        if (next < tree.length && prefix + weight <= draw) {
          position = next;
          prefix += weight;
        }
      }
      const picked = pool[position];
      if (picked) ordered.push(picked);
      const weight = weights[position] ?? 0;
      add(position, -weight);
      total -= weight;
    }
    return ordered;
  }
  // Preserve historical floating-point/overflow behavior for callers outside the normal
  // integer-weight contract, where regrouping additions could change an exact boundary draw.
  const out: T[] = [];
  while (pool.length > 0) {
    const total = pool.reduce((sum, item) => sum + positiveWeight(item.weight), 0);
    const draw = Math.min(0.999999999999, Math.max(0, random())) * total;
    let cursor = 0;
    let pickedIdx = pool.length - 1;
    for (let index = 0; index < pool.length; index++) {
      cursor += positiveWeight(pool[index]?.weight);
      if (draw < cursor) {
        pickedIdx = index;
        break;
      }
    }
    const [picked] = pool.splice(pickedIdx, 1);
    if (picked) out.push(picked);
  }
  return out;
}

function stageStateKey(candidate: PlannedCandidate): string {
  return candidate.stateKey ?? candidate.id;
}

function orderLatency<T extends PlannedCandidate>(
  candidates: readonly T[],
  targetStates: ReadonlyMap<string, TargetRuntimeSnapshot> | undefined,
  minSamples: number,
  exploreRate: number,
  random: () => number,
): T[] {
  const base = [...candidates].sort(compareCandidate);
  if (base.length <= 1) return base;

  const measured: number[] = [];
  for (const cand of base) {
    const state = targetStates?.get(stageStateKey(cand));
    if (state && state.samples >= minSamples && state.latencyEmaMs !== null) {
      measured.push(state.latencyEmaMs);
    }
  }
  measured.sort((a, b) => a - b);
  const median = measured.length > 0 ? (measured[Math.floor(measured.length / 2)] ?? 1000) : 1000;

  const scored = base.map((cand) => {
    const state = targetStates?.get(stageStateKey(cand));
    const hasEnough = Boolean(state && state.samples >= minSamples && state.latencyEmaMs !== null);
    const score =
      hasEnough && state?.latencyEmaMs !== null ? (state?.latencyEmaMs ?? median) : median;
    return { cand, score, underSampled: !hasEnough };
  });
  scored.sort((a, b) => a.score - b.score || compareCandidate(a.cand, b.cand));
  const ordered = scored.map((entry) => entry.cand);

  // Bounded exploration so cold-start or recovering candidates still gather latency samples.
  if (exploreRate > 0 && ordered.length > 1 && random() < exploreRate) {
    const underSampledIdx = scored.findIndex((entry, idx) => idx > 0 && entry.underSampled);
    const promoteIdx =
      underSampledIdx > 0
        ? underSampledIdx
        : 1 + Math.floor(Math.min(0.999999, Math.max(0, random())) * (ordered.length - 1));
    const [promoted] = ordered.splice(promoteIdx, 1);
    if (promoted) ordered.unshift(promoted);
  }
  return ordered;
}

function compareCandidateRank(a: PlannedCandidate, b: PlannedCandidate): number {
  return (
    (a.fallbackTier ?? 2) - (b.fallbackTier ?? 2) ||
    (typeof a.selectionRank === 'number' &&
    typeof b.selectionRank === 'number' &&
    a.selectionRank !== b.selectionRank
      ? a.selectionRank - b.selectionRank
      : 0) ||
    Number(cacheWarmPreferred(b)) - Number(cacheWarmPreferred(a))
  );
}

function compareCandidate(a: PlannedCandidate, b: PlannedCandidate): number {
  return compareCandidateRank(a, b) || compareId(a.id, b.id);
}

function sameCandidateEvidence(a: PlannedCandidate, b: PlannedCandidate): boolean {
  return (
    a.stage === b.stage &&
    (a.fallbackTier ?? 2) === (b.fallbackTier ?? 2) &&
    a.selectionRank === b.selectionRank &&
    cacheWarmPreferred(a) === cacheWarmPreferred(b)
  );
}

function promotePreferredPeer<T extends PlannedCandidate>(
  ordered: readonly T[],
  preferredId: string | undefined,
): T[] {
  if (preferredId === undefined || ordered.length < 2) return [...ordered];
  const preferredIndex = ordered.findIndex((candidate) => candidate.id === preferredId);
  if (preferredIndex < 0) return [...ordered];
  const preferred = ordered[preferredIndex];
  if (!preferred) return [...ordered];
  let groupStart = preferredIndex;
  while (groupStart > 0) {
    const previous = ordered[groupStart - 1];
    if (!previous || !sameCandidateEvidence(previous, preferred)) break;
    groupStart--;
  }
  if (groupStart === preferredIndex) return [...ordered];
  return [
    ...ordered.slice(0, groupStart),
    preferred,
    ...ordered.slice(groupStart, preferredIndex),
    ...ordered.slice(preferredIndex + 1),
  ];
}

function orderStageFallback<T extends PlannedCandidate>(
  candidates: readonly T[],
  strategy: StageFallbackStrategy,
  targetStates: ReadonlyMap<string, TargetRuntimeSnapshot> | undefined,
  minSamples: number,
  exploreRate: number,
  random: () => number,
): T[] {
  if (strategy === 'weighted') return orderWeighted(candidates, random);
  if (strategy === 'latency')
    return orderLatency(candidates, targetStates, minSamples, exploreRate, random);
  return [...candidates].sort(compareCandidate);
}

function diversifyExecutionOrder<T extends PlannedCandidate>(
  candidates: readonly T[],
  winner?: T,
  seed?: T,
): T[] {
  const groups = new Map<number, T[]>();
  for (const candidate of candidates) {
    if (winner && candidate.id === winner.id) continue;
    const tier = candidate.fallbackTier ?? 2;
    const group = groups.get(tier);
    if (group) group.push(candidate);
    else groups.set(tier, [candidate]);
  }
  const ordered: T[] = winner ? [winner] : [];
  const winnerTier = winner ? (winner.fallbackTier ?? 2) : undefined;
  const seedTier = seed ? (seed.fallbackTier ?? 2) : undefined;
  for (const tier of [...groups.keys()].sort((a, b) => a - b)) {
    const group = groups.get(tier) ?? [];
    if (winner && winnerTier === tier) {
      ordered.push(...roundRobinByAccount(group, new Map([[winner.providerId, 1]])));
    } else if (seed && seedTier === tier) {
      const remaining = group.filter((candidate) => candidate !== seed);
      ordered.push(seed, ...roundRobinByAccount(remaining, new Map([[seed.providerId, 1]])));
    } else {
      ordered.push(...roundRobinByAccount(group));
    }
  }
  return ordered;
}

function checkTargetRuntime(
  state: TargetRuntimeSnapshot | undefined,
  now: number,
): { readonly reason: ExcludeReason; readonly untilMs?: number } | undefined {
  if (!state) return undefined;
  if (state.circuit === 'open' && state.blockedUntilMs !== null && now < state.blockedUntilMs) {
    return {
      reason: state.reason === 'rate-limit' ? 'cooldown' : 'circuit-open',
      untilMs: state.blockedUntilMs,
    };
  }
  if (state.circuit === 'half-open' && state.probeInFlight) {
    return {
      reason: 'circuit-open',
      ...(state.blockedUntilMs !== null ? { untilMs: state.blockedUntilMs } : {}),
    };
  }
  return undefined;
}

/**
 * Pure deterministic multi-stage routing planner shared between live owned inference
 * and management dry-run preview. Performs zero network, database, or clock side effects.
 */
export function planRoute<T extends PlannedCandidate>(
  input: PlanRouteInput<T>,
): RoutePlanResult<T> {
  const normalizedStrategy = normalizeRoutingStrategy(input.strategy);
  const fallbackStrategy: StageFallbackStrategy = input.jevFallbackStrategy ?? 'priority';
  const random = input.random ?? Math.random;
  const minSamples = Math.max(1, Math.floor(input.latencyMinSamples ?? 5));
  const exploreRate =
    input.latencyExploreRate !== undefined &&
    Number.isFinite(input.latencyExploreRate) &&
    input.latencyExploreRate >= 0 &&
    input.latencyExploreRate <= 1
      ? input.latencyExploreRate
      : 0.1;

  const sortedInput = [...input.candidates].sort(
    (a, b) => a.stage - b.stage || compareCandidate(a, b),
  );

  const excluded: PlannedExclusion[] = [];
  const stageBuckets = new Map<number, T[]>();
  const accepted: T[] = [];
  let earliestBlockedUntil: number | null = null;

  for (const cand of sortedInput) {
    let reason: ExcludeReason | undefined;
    let untilMs: number | undefined;

    if (!input.authorizedIds.has(cand.id)) {
      reason = 'iam-denied';
    } else if (cand.disabled === true) {
      reason = 'disabled';
    } else if (cand.capabilityEligible === false) {
      reason = 'capability';
    } else if (cand.quotaEligible === false) {
      reason = 'quota';
    } else if (cand.healthy === false) {
      reason = 'unhealthy';
    } else {
      const runtimeBlock = checkTargetRuntime(
        input.targetStates?.get(stageStateKey(cand)),
        input.now,
      );
      if (runtimeBlock) {
        reason = runtimeBlock.reason;
        untilMs = runtimeBlock.untilMs;
        if (
          untilMs !== undefined &&
          (earliestBlockedUntil === null || untilMs < earliestBlockedUntil)
        ) {
          earliestBlockedUntil = untilMs;
        }
      }
    }

    if (reason) {
      excluded.push({
        candidateId: cand.id,
        stage: cand.stage,
        providerId: cand.providerId,
        upstreamModelId: cand.upstreamModelId,
        reason,
        ...(untilMs === undefined ? {} : { untilMs }),
      });
      continue;
    }

    let bucket = stageBuckets.get(cand.stage);
    if (!bucket) {
      bucket = [];
      stageBuckets.set(cand.stage, bucket);
    }
    bucket.push(cand);
    accepted.push(cand);
  }

  const jevWinner =
    normalizedStrategy === 'jev' &&
    input.jevDecision?.outcome === 'selected' &&
    input.jevDecision.choice
      ? accepted.find((candidate) => candidate.id === input.jevDecision?.choice)
      : undefined;
  const preferredTieBreakAllowed =
    input.preferredCandidateId !== undefined &&
    jevWinner === undefined &&
    (normalizedStrategy === 'priority' ||
      (normalizedStrategy === 'jev' && fallbackStrategy === 'priority'));

  const stageNumbers = [...stageBuckets.keys()].sort((a, b) => a - b);
  const stages: {
    readonly stage: number;
    readonly strategy: NormalizedRoutingStrategy;
    readonly candidates: readonly T[];
  }[] = [];
  const allOrdered: T[] = [];

  for (const [stageIdx, stageNumber] of stageNumbers.entries()) {
    const eligible = stageBuckets.get(stageNumber) ?? [];
    let ordered: T[];
    let stageStrategy: NormalizedRoutingStrategy = normalizedStrategy;

    if (normalizedStrategy === 'jev') {
      if (stageIdx === 0 && input.jevDecision?.outcome === 'selected' && input.jevDecision.choice) {
        const chosen = eligible.find((c) => c.id === input.jevDecision?.choice);
        if (chosen) {
          const rest = orderStageFallback(
            eligible.filter((c) => c.id !== chosen.id),
            fallbackStrategy,
            input.targetStates,
            minSamples,
            exploreRate,
            random,
          );
          ordered = [chosen, ...rest];
        } else {
          stageStrategy = fallbackStrategy;
          ordered = orderStageFallback(
            eligible,
            fallbackStrategy,
            input.targetStates,
            minSamples,
            exploreRate,
            random,
          );
        }
      } else {
        stageStrategy = fallbackStrategy;
        ordered = orderStageFallback(
          eligible,
          fallbackStrategy,
          input.targetStates,
          minSamples,
          exploreRate,
          random,
        );
      }
    } else {
      ordered = orderStageFallback(
        eligible,
        normalizedStrategy,
        input.targetStates,
        minSamples,
        exploreRate,
        random,
      );
    }

    if (preferredTieBreakAllowed)
      ordered = promotePreferredPeer(ordered, input.preferredCandidateId);

    stages.push({ stage: stageNumber, strategy: stageStrategy, candidates: ordered });
    allOrdered.push(...ordered);
  }

  const diverse =
    input.accountDiversity === true &&
    (normalizedStrategy === 'priority' ||
      (normalizedStrategy === 'jev' && fallbackStrategy === 'priority'));
  let finalOrdered = allOrdered;
  if (diverse) {
    if (jevWinner) {
      finalOrdered = diversifyExecutionOrder(accepted, jevWinner);
    } else {
      const preferred =
        preferredTieBreakAllowed && input.preferredCandidateId !== undefined
          ? accepted.find((candidate) => candidate.id === input.preferredCandidateId)
          : undefined;
      let seed: T | undefined;
      if (preferred !== undefined) {
        const tier = preferred.fallbackTier ?? 2;
        const tierGroup = accepted.filter((candidate) => (candidate.fallbackTier ?? 2) === tier);
        const tierLeader = tierGroup[0];
        const preferredTierIndex = tierGroup.indexOf(preferred);
        if (
          tierLeader !== undefined &&
          preferredTierIndex >= 0 &&
          tierGroup
            .slice(0, preferredTierIndex + 1)
            .every((candidate) => sameCandidateEvidence(candidate, tierLeader))
        )
          seed = preferred;
      }
      finalOrdered = diversifyExecutionOrder(accepted, undefined, seed);
    }
  } else if (
    normalizedStrategy === 'jev' &&
    input.jevDecision?.outcome === 'selected' &&
    input.jevDecision.choice
  ) {
    const firstStageNumber = stageNumbers[0];
    const firstBucket =
      firstStageNumber !== undefined ? (stageBuckets.get(firstStageNumber) ?? []) : [];
    const chosenId = input.jevDecision.choice;
    // If stage 1 has only a single candidate (legacy priority-numbered Jev routes),
    // allow Jev's selected candidate from any eligible stage to lead the attempt plan.
    if (
      firstBucket.length <= 1 &&
      !firstBucket.some((c) => c.id === chosenId) &&
      allOrdered.some((c) => c.id === chosenId)
    ) {
      const idx = allOrdered.findIndex((c) => c.id === chosenId);
      if (idx > 0) {
        const [promoted] = allOrdered.splice(idx, 1);
        if (promoted) allOrdered.unshift(promoted);
      }
    }
  }

  const maxAttempts =
    input.maxAttempts !== undefined &&
    Number.isSafeInteger(input.maxAttempts) &&
    input.maxAttempts > 0
      ? input.maxAttempts
      : finalOrdered.length;
  const attempts = finalOrdered.slice(0, maxAttempts);
  const trimmed = finalOrdered.slice(maxAttempts);
  for (const cand of trimmed) {
    excluded.push({
      candidateId: cand.id,
      stage: cand.stage,
      providerId: cand.providerId,
      upstreamModelId: cand.upstreamModelId,
      reason: 'attempt-limit',
    });
  }

  return {
    normalizedStrategy,
    stages,
    attempts,
    excluded,
    ...(input.jevDecision === undefined ? {} : { jev: input.jevDecision }),
    nextAvailableAtMs: attempts.length === 0 ? earliestBlockedUntil : null,
  };
}
