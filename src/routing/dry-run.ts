import { evaluate, type Statement } from '../policy/evaluate.ts';
import { classifyRoutingFailure } from './failure-disposition.ts';
import type { StrategyCandidate } from './owned-strategy.ts';
import {
  normalizeRoutingStrategy,
  type PlannedCandidate,
  planRoute,
  type RoutingStrategyName,
} from './plan-route.ts';
import {
  type JevDecisionSummary,
  type NormalizedRoutingStrategy,
  type PlannedExclusion,
  type RoutingAttemptTrace,
  type RoutingTraceRecord,
  redactRoutingTraceForSelf,
  type StageFallbackStrategy,
  sanitizeRoutingTrace,
} from './routing-trace.ts';
import type { TargetRuntimeSnapshot } from './target-state.ts';

export type SimulatedFailureKind =
  | 'ok'
  | '429'
  | '500'
  | '502'
  | '503'
  | '504'
  | 'timeout'
  | '400'
  | '401'
  | '403'
  | '404'
  | '422'
  | 'content-cut';

export interface SimulatedJevInput {
  readonly mode: 'ok' | 'low-confidence' | 'timeout' | 'error' | 'disabled';
  readonly choice?: string;
  readonly probabilities?: Readonly<Record<string, number>>;
}

export interface DryRunCandidateInput {
  readonly id: string;
  readonly transportProviderId: string;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly providerSlug?: string | null | undefined;
  readonly priority: number;
  readonly weight?: number | undefined;
  readonly description?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly stateKey?: string | undefined;
}

export interface DryRunRouteInput {
  readonly id: string;
  readonly alias: string;
  readonly sourceAlias?: string | undefined;
  readonly strategy: RoutingStrategyName;
  readonly candidates: readonly DryRunCandidateInput[];
  readonly policy?:
    | {
        readonly maxAttempts?: number | undefined;
        readonly totalTimeoutMs?: number | undefined;
        readonly firstTokenTimeoutMs?: number | undefined;
      }
    | undefined;
  readonly research?:
    | {
        readonly enabled?: boolean | undefined;
        readonly sharePrompt?: boolean | undefined;
        readonly minProbability?: number | undefined;
        readonly minMargin?: number | undefined;
        readonly timeoutMs?: number | undefined;
        readonly question?: string | undefined;
        readonly onUndecided?: StageFallbackStrategy | undefined;
      }
    | undefined;
}

export interface ExecuteRoutingDryRunInput {
  readonly requestId: string;
  readonly principalId: string;
  readonly principalActive: boolean;
  readonly statements: readonly Statement[];
  readonly route: DryRunRouteInput;
  readonly routeVersion: string;
  readonly targetStates?: ReadonlyMap<string, TargetRuntimeSnapshot>;
  readonly now: number;
  readonly seed?: number;
  readonly simulatedFailures?: Readonly<Record<string, SimulatedFailureKind>>;
  readonly simulatedJev?: SimulatedJevInput;
  /** Optional pre-evaluated Jev decision (e.g. from opt-in live Jev decision client). */
  readonly jevDecision?: JevDecisionSummary;
  readonly redactForSelf?: boolean;
}

export interface RoutingDryRunResult {
  readonly requestId: string;
  readonly alias: string;
  readonly routeId: string;
  readonly routeVersion: string;
  readonly strategy: NormalizedRoutingStrategy;
  readonly maxAttempts: number;
  readonly totalTimeoutMs: number;
  readonly routeAllowed: boolean;
  readonly stages: readonly {
    readonly stage: number;
    readonly strategy: NormalizedRoutingStrategy;
    readonly candidates: readonly {
      readonly candidateId: string;
      readonly stage: number;
      readonly providerId: string;
      readonly transportProviderId?: string;
      readonly upstreamModelId: string;
      readonly weight: number;
    }[];
  }[];
  readonly attemptsPlanned: readonly {
    readonly candidateId: string;
    readonly stage: number;
    readonly providerId: string;
    readonly transportProviderId?: string;
    readonly upstreamModelId: string;
    readonly weight: number;
  }[];
  readonly excluded: readonly PlannedExclusion[];
  readonly hiddenDeniedCount?: number;
  readonly jev?: JevDecisionSummary;
  readonly nextAvailableAtMs: number | null;
  readonly trace: RoutingTraceRecord;
}

function seededRng(seed: number): () => number {
  let state = Math.imul(Math.trunc(seed) || 1, 2654435761) >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let r = Math.imul(state ^ (state >>> 15), 1 | state);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function simulatedFailureParams(kind: SimulatedFailureKind) {
  switch (kind) {
    case '429':
      return {
        category: 'rate-limit' as const,
        httpStatus: 429,
        contentDelivered: false,
        retryAfterSeconds: 30,
        latencyMs: 140,
        possiblyBilled: false,
      };
    case '500':
    case '502':
    case '503':
    case '504':
      return {
        category: 'server-error' as const,
        httpStatus: Number(kind),
        contentDelivered: false,
        retryAfterSeconds: kind === '503' ? 15 : undefined,
        latencyMs: 260,
        possiblyBilled: kind !== '503',
      };
    case 'timeout':
      return {
        category: 'timeout' as const,
        httpStatus: 504,
        contentDelivered: false,
        retryAfterSeconds: undefined,
        latencyMs: 5000,
        possiblyBilled: true,
      };
    case '400':
    case '401':
    case '403':
    case '404':
    case '422':
      return {
        category: 'other' as const,
        httpStatus: Number(kind),
        contentDelivered: false,
        retryAfterSeconds: undefined,
        latencyMs: 110,
        possiblyBilled: false,
      };
    case 'content-cut':
      return {
        category: 'server-error' as const,
        httpStatus: 502,
        contentDelivered: true,
        retryAfterSeconds: undefined,
        latencyMs: 680,
        possiblyBilled: true,
      };
    default:
      return null;
  }
}

function buildSimulatedJevDecision(
  route: DryRunRouteInput,
  eligibleIds: readonly string[],
  simulated: SimulatedJevInput | undefined,
): JevDecisionSummary {
  const fallbackStrategy: StageFallbackStrategy = route.research?.onUndecided ?? 'priority';
  const minProbability = route.research?.minProbability ?? 0.7;
  const minMargin = route.research?.minMargin ?? 0.2;
  const thresholds = { minProbability, minMargin };

  if (simulated?.mode === 'disabled' || (!simulated && route.research?.enabled !== true)) {
    return {
      outcome: 'disabled',
      choice: null,
      thresholds,
      fallbackStrategy,
      fallbackReason: 'disabled',
      mode: 'simulated',
    };
  }
  if (eligibleIds.length <= 1) {
    return {
      outcome: 'single-candidate',
      choice: null,
      thresholds,
      fallbackStrategy,
      fallbackReason: 'single-candidate',
      mode: 'simulated',
    };
  }
  if (simulated?.mode === 'timeout') {
    return {
      outcome: 'timeout',
      choice: null,
      thresholds,
      latencyMs: route.research?.timeoutMs ?? 3000,
      fallbackStrategy,
      fallbackReason: 'timeout',
      mode: 'simulated',
    };
  }
  if (simulated?.mode === 'error') {
    return {
      outcome: 'error',
      choice: null,
      thresholds,
      latencyMs: 180,
      fallbackStrategy,
      fallbackReason: 'jev-error',
      mode: 'simulated',
    };
  }
  if (simulated?.mode === 'low-confidence') {
    const share = Number((1 / eligibleIds.length).toFixed(4));
    const options = eligibleIds.map((candidateId, index) => ({
      candidateId,
      probability: index === 0 ? Math.min(0.55, share + 0.05) : share,
    }));
    const top = options[0]?.probability ?? 0;
    const second = options[1]?.probability ?? 0;
    return {
      outcome: 'low-confidence',
      choice: null,
      options,
      margin: Number((top - second).toFixed(4)),
      thresholds,
      latencyMs: 165,
      fallbackStrategy,
      fallbackReason: 'below-threshold',
      probabilities_calibrated: false,
      mode: 'simulated',
    };
  }

  // Simulated 'ok' or default preview when enabled
  const preferred =
    simulated?.choice && eligibleIds.includes(simulated.choice) ? simulated.choice : eligibleIds[0];
  const rawProbs = eligibleIds.map((candidateId) => {
    const explicit = simulated?.probabilities?.[candidateId];
    if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 0) {
      return { candidateId, probability: explicit };
    }
    return {
      candidateId,
      probability:
        candidateId === preferred
          ? Math.max(minProbability + 0.12, 0.82)
          : Math.max(0.02, (1 - Math.max(minProbability + 0.12, 0.82)) / (eligibleIds.length - 1)),
    };
  });
  const total = rawProbs.reduce((sum, item) => sum + item.probability, 0) || 1;
  const options = rawProbs
    .map((item) => ({ candidateId: item.candidateId, probability: item.probability / total }))
    .sort((a, b) => b.probability - a.probability);
  const top = options[0];
  const runnerUp = options[1];
  const margin = top && runnerUp ? top.probability - runnerUp.probability : 1;
  const accepted = Boolean(top && top.probability >= minProbability && margin >= minMargin);
  return {
    outcome: accepted ? 'selected' : 'low-confidence',
    choice: accepted && top ? top.candidateId : null,
    options,
    margin,
    thresholds,
    latencyMs: 150,
    fallbackStrategy,
    ...(accepted ? {} : { fallbackReason: 'below-threshold' }),
    probabilities_calibrated: false,
    mode: 'simulated',
  };
}

/**
 * Computes the exact IAM-authorized, non-excluded candidate pool eligible for Jev Choice
 * during dry-run evaluation so live Jev calls never see unauthorized or cooled-down targets.
 */
export function resolveDryRunJevPool(input: {
  readonly principalId: string;
  readonly principalActive: boolean;
  readonly statements: readonly Statement[];
  readonly route: DryRunRouteInput;
  readonly targetStates?: ReadonlyMap<string, TargetRuntimeSnapshot>;
  readonly now: number;
  readonly seed?: number;
}): {
  readonly routeAllowed: boolean;
  readonly normalizedStrategy: NormalizedRoutingStrategy;
  readonly fallbackStrategy: StageFallbackStrategy;
  readonly candidates: readonly StrategyCandidate[];
} {
  const { route, statements, principalActive, principalId, now } = input;
  const normalizedStrategy = normalizeRoutingStrategy(route.strategy);
  const fallbackStrategy: StageFallbackStrategy = route.research?.onUndecided ?? 'priority';
  const random = input.seed !== undefined ? seededRng(input.seed) : seededRng(1);

  const routeAllowed = [route.alias, ...(route.sourceAlias ? [route.sourceAlias] : [])].every(
    (alias) =>
      evaluate({
        principalActive,
        principalId,
        statements,
        action: 'llm:InvokeModel',
        resource: `model:${alias}`,
      }).effect === 'Allow',
  );

  const authorizedIds = new Set<string>();
  if (routeAllowed) {
    for (const candidate of route.candidates) {
      const transportOk =
        evaluate({
          principalActive,
          principalId,
          statements,
          action: 'llm:UseProvider',
          resource: `provider:${candidate.transportProviderId}`,
        }).effect === 'Allow';
      const finalOk =
        evaluate({
          principalActive,
          principalId,
          statements,
          action: 'llm:UseProvider',
          resource: `provider:${candidate.providerId}`,
        }).effect === 'Allow';
      if (transportOk && finalOk) authorizedIds.add(candidate.id);
    }
  }

  const plannedCandidates: PlannedCandidate[] = route.candidates.map((c) => ({
    id: c.id,
    stage: c.priority,
    transportProviderId: c.transportProviderId,
    providerId: c.providerId,
    upstreamModelId: c.upstreamModelId,
    ...(c.providerSlug === undefined ? {} : { providerSlug: c.providerSlug }),
    ...(c.weight === undefined ? {} : { weight: c.weight }),
    ...(c.description === undefined ? {} : { description: c.description }),
    ...(c.disabled === undefined ? {} : { disabled: c.disabled }),
    ...(c.stateKey === undefined ? {} : { stateKey: c.stateKey }),
  }));

  const prePlan = planRoute({
    candidates: plannedCandidates,
    authorizedIds,
    strategy: normalizedStrategy === 'jev' ? fallbackStrategy : route.strategy,
    targetStates: input.targetStates,
    now,
    random,
  });

  const firstStage = prePlan.stages[0]?.candidates ?? [];
  const pool = firstStage.length >= 2 ? firstStage : prePlan.attempts;
  const candidates: StrategyCandidate[] = pool.map((c) => ({
    id: c.id,
    priority: c.stage,
    providerId: c.providerId,
    upstreamModelId: c.upstreamModelId,
    ...(c.description === undefined ? {} : { description: c.description }),
  }));

  return { routeAllowed, normalizedStrategy, fallbackStrategy, candidates };
}

/**
 * Unified dry-run routing planner and failover simulator powered by the exact same
 * `planRoute` and `classifyRoutingFailure` primitives used at live inference time.
 * Never contacts upstream providers or resolves provider secrets.
 */
export function executeRoutingDryRun(input: ExecuteRoutingDryRunInput): RoutingDryRunResult {
  const { route, statements, principalActive, principalId, now } = input;
  const normalizedStrategy = normalizeRoutingStrategy(route.strategy);
  const fallbackStrategy: StageFallbackStrategy = route.research?.onUndecided ?? 'priority';
  const maxAttempts =
    route.policy?.maxAttempts ?? Math.max(1, Math.min(4, route.candidates.length));
  const totalTimeoutMs = route.policy?.totalTimeoutMs ?? 45_000;
  const random = input.seed !== undefined ? seededRng(input.seed) : seededRng(1);

  const routeAllowed = [route.alias, ...(route.sourceAlias ? [route.sourceAlias] : [])].every(
    (alias) =>
      evaluate({
        principalActive,
        principalId,
        statements,
        action: 'llm:InvokeModel',
        resource: `model:${alias}`,
      }).effect === 'Allow',
  );

  const authorizedIds = new Set<string>();
  if (routeAllowed) {
    for (const candidate of route.candidates) {
      const transportOk =
        evaluate({
          principalActive,
          principalId,
          statements,
          action: 'llm:UseProvider',
          resource: `provider:${candidate.transportProviderId}`,
        }).effect === 'Allow';
      const finalOk =
        evaluate({
          principalActive,
          principalId,
          statements,
          action: 'llm:UseProvider',
          resource: `provider:${candidate.providerId}`,
        }).effect === 'Allow';
      if (transportOk && finalOk) authorizedIds.add(candidate.id);
    }
  }

  const plannedCandidates: PlannedCandidate[] = route.candidates.map((c) => ({
    id: c.id,
    stage: c.priority,
    transportProviderId: c.transportProviderId,
    providerId: c.providerId,
    upstreamModelId: c.upstreamModelId,
    ...(c.providerSlug === undefined ? {} : { providerSlug: c.providerSlug }),
    ...(c.weight === undefined ? {} : { weight: c.weight }),
    ...(c.description === undefined ? {} : { description: c.description }),
    ...(c.disabled === undefined ? {} : { disabled: c.disabled }),
    ...(c.stateKey === undefined ? {} : { stateKey: c.stateKey }),
  }));

  const prePlan = planRoute({
    candidates: plannedCandidates,
    authorizedIds,
    strategy: normalizedStrategy === 'jev' ? fallbackStrategy : route.strategy,
    targetStates: input.targetStates,
    now,
    random,
  });

  let jevDecision: JevDecisionSummary | undefined = input.jevDecision;
  if (normalizedStrategy === 'jev' && jevDecision === undefined) {
    const firstStageIds = prePlan.stages[0]?.candidates.map((c) => c.id) ?? [];
    const jevPool = firstStageIds.length >= 2 ? firstStageIds : prePlan.attempts.map((c) => c.id);
    jevDecision = buildSimulatedJevDecision(route, jevPool, input.simulatedJev);
  }

  const finalPlan = planRoute({
    candidates: plannedCandidates,
    authorizedIds,
    strategy: route.strategy,
    ...(jevDecision === undefined ? {} : { jevDecision }),
    jevFallbackStrategy: fallbackStrategy,
    targetStates: input.targetStates,
    maxAttempts,
    now,
    random: input.seed !== undefined ? seededRng(input.seed) : seededRng(1),
  });

  const attempts: RoutingAttemptTrace[] = [];
  let elapsedMs = jevDecision?.latencyMs ?? 0;
  let outcome: RoutingTraceRecord['outcome'] =
    finalPlan.attempts.length === 0 ? 'denied' : 'planned';
  let finalCandidateId: string | null = null;
  let finalProviderId: string | null = null;

  if (input.simulatedFailures && finalPlan.attempts.length > 0) {
    outcome = 'failed';
    for (const [idx, cand] of finalPlan.attempts.entries()) {
      const injected = input.simulatedFailures[cand.id] ?? 'ok';
      const simFail = simulatedFailureParams(injected);
      const stateSnap = input.targetStates?.get(cand.stateKey ?? cand.id);
      const stepLatency = simFail
        ? simFail.latencyMs
        : Math.max(120, stateSnap?.latencyEmaMs ?? 480);

      if (elapsedMs + stepLatency > totalTimeoutMs) {
        const remaining = Math.max(0, totalTimeoutMs - elapsedMs);
        elapsedMs = totalTimeoutMs;
        attempts.push({
          attemptNumber: idx + 1,
          stage: cand.stage,
          candidateId: cand.id,
          transportProviderId: input.redactForSelf ? 'hidden' : cand.transportProviderId,
          providerId: cand.providerId,
          upstreamModelId: cand.upstreamModelId,
          status: 'failed',
          httpStatus: 504,
          errorClass: 'timeout',
          disposition: 'stop',
          fallbackReason: 'deadline-exceeded',
          latencyMs: remaining,
          possiblyBilled: true,
          contentDelivered: false,
        });
        break;
      }

      elapsedMs += stepLatency;
      if (!simFail) {
        attempts.push({
          attemptNumber: idx + 1,
          stage: cand.stage,
          candidateId: cand.id,
          transportProviderId: input.redactForSelf ? 'hidden' : cand.transportProviderId,
          providerId: cand.providerId,
          upstreamModelId: cand.upstreamModelId,
          status: 'succeeded',
          httpStatus: 200,
          latencyMs: stepLatency,
          possiblyBilled: true,
          contentDelivered: true,
        });
        outcome = 'succeeded';
        finalCandidateId = cand.id;
        finalProviderId = cand.providerId;
        break;
      }

      const classified = classifyRoutingFailure({
        category: simFail.category,
        httpStatus: simFail.httpStatus,
        contentDelivered: simFail.contentDelivered,
        retryAfterSeconds: simFail.retryAfterSeconds,
      });
      const willContinue =
        classified.disposition === 'failover' && idx < finalPlan.attempts.length - 1;
      attempts.push({
        attemptNumber: idx + 1,
        stage: cand.stage,
        candidateId: cand.id,
        transportProviderId: input.redactForSelf ? 'hidden' : cand.transportProviderId,
        providerId: cand.providerId,
        upstreamModelId: cand.upstreamModelId,
        status: 'failed',
        httpStatus: simFail.httpStatus,
        errorClass: classified.cause,
        disposition: willContinue ? 'failover' : 'stop',
        fallbackReason: classified.cause,
        latencyMs: stepLatency,
        possiblyBilled: simFail.possiblyBilled,
        contentDelivered: simFail.contentDelivered,
      });
      if (!willContinue) break;
    }
  }

  const deniedCount = finalPlan.excluded.filter((e) => e.reason === 'iam-denied').length;
  const visibleExcluded = input.redactForSelf
    ? finalPlan.excluded.filter((e) => e.reason !== 'iam-denied')
    : finalPlan.excluded;

  const rawTrace = sanitizeRoutingTrace({
    requestId: input.requestId,
    occurredAtMs: now,
    principalId,
    modelAlias: route.alias,
    routeVersion: input.routeVersion,
    mode: 'dry-run',
    strategy: normalizedStrategy,
    outcome,
    totalDurationMs: elapsedMs,
    maxAttempts,
    totalTimeoutMs,
    plannedCandidates: finalPlan.attempts.map((c) => ({
      candidateId: c.id,
      stage: c.stage,
      providerId: c.providerId,
      upstreamModelId: c.upstreamModelId,
    })),
    excluded: visibleExcluded,
    ...(jevDecision === undefined ? {} : { jev: jevDecision }),
    attempts,
    finalCandidateId,
    finalProviderId,
  });
  const trace = input.redactForSelf ? redactRoutingTraceForSelf(rawTrace) : rawTrace;

  return {
    requestId: input.requestId,
    alias: route.alias,
    routeId: route.id,
    routeVersion: input.routeVersion,
    strategy: normalizedStrategy,
    maxAttempts,
    totalTimeoutMs,
    routeAllowed,
    stages: finalPlan.stages.map((stage) => ({
      stage: stage.stage,
      strategy: stage.strategy,
      candidates: stage.candidates.map((c) => ({
        candidateId: c.id,
        stage: c.stage,
        providerId: c.providerId,
        ...(input.redactForSelf ? {} : { transportProviderId: c.transportProviderId }),
        upstreamModelId: c.upstreamModelId,
        weight: c.weight ?? 1,
      })),
    })),
    attemptsPlanned: finalPlan.attempts.map((c) => ({
      candidateId: c.id,
      stage: c.stage,
      providerId: c.providerId,
      ...(input.redactForSelf ? {} : { transportProviderId: c.transportProviderId }),
      upstreamModelId: c.upstreamModelId,
      weight: c.weight ?? 1,
    })),
    excluded: visibleExcluded,
    ...(input.redactForSelf && deniedCount > 0 ? { hiddenDeniedCount: deniedCount } : {}),
    ...(trace.jev === undefined ? {} : { jev: trace.jev }),
    nextAvailableAtMs: finalPlan.nextAvailableAtMs,
    trace,
  };
}
