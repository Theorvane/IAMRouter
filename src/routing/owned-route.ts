import type { AuditAttribution } from '../audit/attribution.ts';
import { evaluate, type Statement } from '../policy/evaluate.ts';
import { type OpenRouterChatAttempt, OpenRouterChatFailure } from '../providers/openrouter-chat.ts';
import {
  JEV_FAILURE_STAGES,
  type JevFailureStage,
  OWNED_JEV_FALLBACK_REASONS,
  type OwnedJevFallbackReason,
} from '../shared/audit/event-projection.ts';
import type { UsageRecord } from '../usage/record-usage.ts';
import { authorizeCandidates, type RouteCandidate } from './authorize-candidates.ts';
import {
  DirectProviderFailure,
  invokeManagedRoute,
  type JevManagedRouteResult,
  type ManagedAttemptAdmission,
  type ManagedRouteAuditEvent,
  type SoftCooldownObservation,
} from './invoke-jev-managed-route.ts';
import type { JevBudgetCap } from './jev-limits.ts';
import {
  type JevSelectionOptionsAudit,
  normalizeJevSelectionOptions,
} from './jev-selection-evidence.ts';
import {
  administratorOrder,
  administratorPriorityStrategy,
  type RoutingStrategy,
} from './owned-strategy.ts';
import {
  normalizeRoutingStrategy,
  type PlannedCandidate,
  planRoute,
  type RoutingStrategyName,
} from './plan-route.ts';
import type {
  JevDecisionSummary,
  JevJudgmentSummary,
  JevShortlistSummary,
  RoutingAttemptTrace,
  RoutingTraceStore,
  StageFallbackStrategy,
} from './routing-trace.ts';
import type { RoutingTargetStateStore } from './target-state.ts';

export interface OwnedCandidate {
  readonly id: string;
  readonly registrationId: string;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly priority: number;
  /** Trusted request-specific capability, fresh health, and quota evidence; never caller fields. */
  readonly capabilityEligible: boolean;
  /** Explicit false when an enforced routing-quality gate or quarantine excluded this candidate. */
  readonly qualityEligible?: boolean;
  /** Explicit false when already-fetched local balance cannot cover this request; counterfactual only. */
  readonly localQuotaEligible?: boolean;
  readonly healthy: boolean;
  readonly quotaEligible: boolean;
  /** Verified final-provider slug for this exact OpenRouter model/provider pair. */
  readonly providerSlug?: string;
  /** Optional bounded administrator rubric describing when this candidate is suitable. */
  readonly description?: string;
  /** Optional positive integer weight used by stage-level weighted strategy (default 1). */
  readonly weight?: number;
  /** Optional chat-verification tie-break tier (lower is more verified); never overrides priority. */
  readonly fallbackTier?: number;
  /** Deterministic self-service selection rank within an equal (priority, tier) group. */
  readonly selectionRank?: number;
  /** Optional equal-evidence group rank used only for final-order planning; never exposed as evidence. */
  readonly planningSelectionRank?: number;
  /** Optional request-scoped cache-warm signal; only breaks equal-priority/tier ties. */
  readonly cacheWarm?: boolean | undefined;
  /** Optional cooldown/circuit state key (defaults to candidate id). */
  readonly stateKey?: string;
}

export type OwnedProviderRegistration =
  | { readonly id: string; readonly providerId: string; readonly kind: 'direct' }
  | {
      readonly id: string;
      readonly providerId: string;
      readonly kind: 'openrouter';
      readonly credentialRef: string;
    };

export interface OwnedReservation {
  /** A locked admission may narrow the proposed pool. Empty means a veto without a hold. */
  readonly admittedCandidateIds?: readonly string[];
  /** Reconcile all attempt usage before release; retain funds for uncertain/possibly billed attempts. */
  complete(outcome: { readonly status: string; readonly possiblyBilled: boolean }): Promise<void>;
}

export type OwnedAuditEvent =
  | ManagedRouteAuditEvent
  | (AuditAttribution & {
      readonly requestId: string;
      readonly routeVersion: string;
      readonly modelAlias: string;
      readonly kind: 'owned-selection-started' | 'owned-selection' | 'owned-denied';
      readonly candidateIds?: readonly string[];
      readonly candidateId?: string;
      readonly selection?: 'strategy' | 'deterministic-fallback';
      readonly strategy?: 'administrator-priority' | 'jev-research' | 'custom';
      readonly shortlist?: JevShortlistSummary;
      readonly jevFallbackReason?: OwnedJevFallbackReason;
      readonly jevHttpStatus?: number;
      readonly topProbability?: number;
      readonly selectedProbability?: number;
      readonly margin?: number | null;
      readonly minProbability?: number;
      readonly minMargin?: number;
      readonly latencyMs?: number;
      readonly firstRejectedCount?: number;
      readonly budgetCap?: JevBudgetCap;
      readonly jevCandidateCount?: number;
      readonly shortlistCount?: number;
      readonly jevFailureStage?: JevFailureStage;
      readonly selectionOptions?: JevSelectionOptionsAudit;
      readonly reason?: 'no-candidates' | 'configuration' | 'reservation';
    });

export interface OwnedRouteInput<T> extends AuditAttribution {
  /** Lane E input only. Never expose it to strategies, audit or traces. */
  readonly sessionDigest?: string;
  /** Final-order only tie-break hint from a runtime lookup; never attached to candidate rows. */
  readonly preferredCandidateId?: string;
  readonly skipUnverifiedJev?: boolean;
  readonly requestId: string;
  readonly routeVersion: string;
  readonly modelAlias: string;
  readonly principalActive: boolean;
  readonly statements: readonly Statement[];
  readonly candidates: readonly OwnedCandidate[];
  readonly registrations: readonly OwnedProviderRegistration[];
  readonly strategy?: RoutingStrategy;
  readonly routeStrategy?: RoutingStrategyName;
  /** Self-service priority/Jev routes interleave accounts within each fallback tier. */
  readonly accountDiversity?: boolean;
  /** Opt-in only for callers that enforce accountId exclusion; default keeps 402 terminal. */
  readonly allowPaymentFailover?: boolean;
  readonly jevFallbackStrategy?: StageFallbackStrategy;
  readonly maxAttempts?: number;
  readonly totalTimeoutMs?: number;
  /** Caller abort signal propagated to managed failover classification. */
  readonly clientSignal?: AbortSignal;
  readonly random?: () => number;
  readonly targetStateStore?: RoutingTargetStateStore;
  readonly traceStore?: RoutingTraceStore;
  readonly traceDeadlineSignal?: AbortSignal;
  readonly ports: {
    /** Optional atomic local admission before an attempt receives an accounting identity. */
    readonly beforeAttempt?: (
      candidate: RouteCandidate,
      remainingCandidateIds: ReadonlySet<string>,
    ) => Promise<ManagedAttemptAdmission>;
    /** Atomic all-attempt budget admission, not a boolean check. Undefined denies admission. */
    readonly reserve: (request: {
      readonly requestId: string;
      readonly principalId: string;
      readonly candidates: readonly OwnedCandidate[];
      readonly maximumAttempts: number;
    }) => Promise<OwnedReservation | undefined>;
    readonly writeUsage: (record: UsageRecord) => Promise<void>;
    readonly writeAudit: (event: OwnedAuditEvent) => Promise<void>;
    readonly invokeDirect: (candidate: RouteCandidate) => Promise<T>;
    /** Optional bounded attempt-level Jev reply judgment telemetry. */
    readonly attemptJudgment?: (candidate: RouteCandidate) => JevJudgmentSummary | undefined;
    /** Optional commit after usage handoff and attempt audit succeed for runtime soft cooldown. */
    readonly commitSoftCooldown?: (
      candidate: RouteCandidate,
      observation: SoftCooldownObservation,
    ) => void;
    /** True only while runtime durably records health outcomes; false falls back to local breaker. */
    readonly durableHealth?: () => boolean;
    readonly invokeOpenRouter?: (
      credentialRef: string,
      attempt: OpenRouterChatAttempt,
      /** Selected immutable slot; new durable compositions require this identity. */
      candidateId?: string,
    ) => Promise<T>;
    readonly now?: () => number;
  };
}

export type OwnedRouteResult<T> =
  | JevManagedRouteResult<T>
  | { readonly status: 'denied'; readonly reason: 'configuration' | 'reservation' }
  | {
      readonly status: 'failed';
      readonly reason: 'reservation-reconciliation';
      readonly possiblyBilled: boolean;
    };

function sameOwnedEvidence(left: OwnedCandidate, right: OwnedCandidate): boolean {
  return (
    left.priority === right.priority &&
    (left.fallbackTier ?? 2) === (right.fallbackTier ?? 2) &&
    (left.planningSelectionRank ?? left.selectionRank) ===
      (right.planningSelectionRank ?? right.selectionRank) &&
    (left.cacheWarm === true) === (right.cacheWarm === true)
  );
}

/** Opt-in core only: existing persisted route kinds and gateway wiring are unchanged. */
export async function invokeOwnedRoute<T>(input: OwnedRouteInput<T>): Promise<OwnedRouteResult<T>> {
  const base = {
    principalId: input.principalId,
    credentialId: input.credentialId,
    policyVersions: input.policyVersions.map((version) => ({ ...version })),
    requestId: input.requestId,
    routeVersion: input.routeVersion,
    modelAlias: input.modelAlias,
  };
  const ports = { ...input.ports };
  const nowFn = ports.now ?? Date.now;
  const startedAtMs = nowFn();
  const principalActive = input.principalActive;
  const statements = input.statements.map((statement) => ({
    ...statement,
    actions: [...statement.actions],
    resources: [...statement.resources],
  }));
  const strategy = input.strategy ?? administratorPriorityStrategy;
  const effectiveRouteStrategy: RoutingStrategyName =
    input.routeStrategy ??
    (strategy.id === 'jev-research' ? 'jev-research' : 'administrator-priority');
  const normalizedStrategy = normalizeRoutingStrategy(effectiveRouteStrategy);
  const strategyKind =
    strategy.id === 'administrator-priority' || strategy.id === 'jev-research'
      ? strategy.id
      : 'custom';
  const skipJev = normalizedStrategy === 'jev' && input.skipUnverifiedJev === true;
  const jevFallbackStrategy: StageFallbackStrategy = skipJev
    ? 'priority'
    : (input.jevFallbackStrategy ?? 'priority');
  const totalTimeoutMs =
    input.totalTimeoutMs !== undefined &&
    Number.isSafeInteger(input.totalTimeoutMs) &&
    input.totalTimeoutMs > 0
      ? input.totalTimeoutMs
      : undefined;
  const deadlineAtMs = totalTimeoutMs !== undefined ? startedAtMs + totalTimeoutMs : undefined;

  async function deny(reason: 'no-candidates' | 'configuration' | 'reservation') {
    try {
      await ports.writeAudit({ ...base, kind: 'owned-denied', reason });
    } catch {
      return { status: 'failed', reason: 'audit-unavailable' } as const;
    }
    return { status: 'denied', reason } as const;
  }
  if (
    typeof ports.reserve !== 'function' ||
    typeof ports.writeUsage !== 'function' ||
    typeof ports.invokeDirect !== 'function'
  )
    return deny('configuration');
  const registrations = new Map(
    input.registrations.map((registration) => [
      registration.id,
      Object.freeze({ ...registration }),
    ]),
  );
  const candidates = input.candidates.map((candidate) => Object.freeze({ ...candidate }));
  if (
    registrations.size !== input.registrations.length ||
    new Set(candidates.map((candidate) => candidate.id)).size !== candidates.length ||
    candidates.some(
      (candidate) =>
        !candidate.id ||
        !Number.isSafeInteger(candidate.priority) ||
        !registrations.has(candidate.registrationId),
    )
  )
    return deny('configuration');

  const allowed = authorizeCandidates({
    principalActive,
    modelAlias: base.modelAlias,
    statements,
    routeKind: 'managed',
    candidates: candidates.map((candidate) => ({ ...candidate, kind: 'managed' })),
  }).candidates;
  const modelAndFinalIds = new Set(allowed.map((candidate) => candidate.id));
  const authorizedIds = new Set<string>();
  const plannedInputs: (PlannedCandidate & { readonly owned: OwnedCandidate })[] = [];

  for (const candidate of candidates) {
    const registration = registrations.get(candidate.registrationId);
    const transportPermitted =
      registration !== undefined &&
      evaluate({
        principalActive,
        action: 'llm:UseProvider',
        resource: `provider:${registration.providerId}`,
        statements,
      }).effect === 'Allow';
    const validRegistrationBinding =
      registration?.kind === 'direct' && registration.providerId === candidate.providerId;
    if (modelAndFinalIds.has(candidate.id) && transportPermitted && validRegistrationBinding) {
      authorizedIds.add(candidate.id);
    }
    const planningSelectionRank = candidate.planningSelectionRank ?? candidate.selectionRank;
    plannedInputs.push({
      id: candidate.id,
      stage: candidate.priority,
      transportProviderId: candidate.registrationId,
      providerId: candidate.providerId,
      upstreamModelId: candidate.upstreamModelId,
      ...(candidate.providerSlug === undefined ? {} : { providerSlug: candidate.providerSlug }),
      ...(candidate.weight === undefined ? {} : { weight: candidate.weight }),
      ...(candidate.fallbackTier === undefined ? {} : { fallbackTier: candidate.fallbackTier }),
      ...(planningSelectionRank === undefined ? {} : { selectionRank: planningSelectionRank }),
      ...(candidate.description === undefined ? {} : { description: candidate.description }),
      capabilityEligible: candidate.capabilityEligible === true,
      healthy: candidate.healthy === true,
      quotaEligible: candidate.quotaEligible === true,
      ...(candidate.cacheWarm === undefined ? {} : { cacheWarm: candidate.cacheWarm }),
      ...(candidate.stateKey === undefined ? {} : { stateKey: candidate.stateKey }),
      owned: candidate,
    });
  }

  const targetStateSnapshot = input.targetStateStore?.snapshotMap(startedAtMs);
  const prePlan = planRoute({
    candidates: plannedInputs,
    authorizedIds,
    strategy: normalizedStrategy === 'jev' ? jevFallbackStrategy : effectiveRouteStrategy,
    ...(input.accountDiversity === true ? { accountDiversity: true } : {}),
    targetStates: targetStateSnapshot,
    now: startedAtMs,
    ...(input.random ? { random: input.random } : {}),
  });
  const proposed = Object.freeze(administratorOrder(prePlan.attempts.map((entry) => entry.owned)));
  if (proposed.length === 0) {
    input.traceStore?.record({
      requestId: base.requestId,
      occurredAtMs: startedAtMs,
      principalId: base.principalId,
      modelAlias: base.modelAlias,
      routeVersion: base.routeVersion,
      mode: 'live',
      strategy: normalizedStrategy,
      outcome: 'denied',
      totalDurationMs: Math.max(0, nowFn() - startedAtMs),
      maxAttempts: input.maxAttempts ?? 1,
      ...(totalTimeoutMs === undefined ? {} : { totalTimeoutMs }),
      plannedCandidates: [],
      excluded: prePlan.excluded,
      attempts: [],
      finalCandidateId: null,
      finalProviderId: null,
    });
    const runtimeEligible = (entry: (typeof plannedInputs)[number]): boolean => {
      const state = targetStateSnapshot?.get(entry.stateKey ?? entry.id);
      if (!state) return true;
      if (
        state.circuit === 'open' &&
        state.blockedUntilMs !== null &&
        startedAtMs < state.blockedUntilMs
      )
        return false;
      if (state.circuit === 'half-open' && state.probeInFlight) return false;
      return true;
    };
    const qualityOnlyExhausted = plannedInputs.some(
      (entry) =>
        entry.owned.qualityEligible === false &&
        authorizedIds.has(entry.id) &&
        entry.quotaEligible !== false &&
        entry.owned.localQuotaEligible !== false &&
        entry.healthy !== false &&
        runtimeEligible(entry),
    );
    const denied = await deny('no-candidates');
    if (qualityOnlyExhausted && denied.status === 'denied' && denied.reason === 'no-candidates')
      return { status: 'denied', reason: 'no-eligible-model' };
    return denied;
  }

  const requestedAttempts =
    input.maxAttempts !== undefined &&
    Number.isSafeInteger(input.maxAttempts) &&
    input.maxAttempts > 0
      ? Math.min(input.maxAttempts, proposed.length)
      : proposed.length;

  let reservation: OwnedReservation | undefined;
  try {
    reservation = await ports.reserve({
      requestId: base.requestId,
      principalId: base.principalId,
      candidates: proposed,
      maximumAttempts: requestedAttempts,
    });
  } catch {
    return deny('reservation');
  }
  if (!reservation) return deny('reservation');
  const admitted = reservation.admittedCandidateIds && new Set(reservation.admittedCandidateIds);
  const eligible = admitted ? proposed.filter((entry) => admitted.has(entry.id)) : proposed;
  if (!eligible.length) {
    const denied = await deny('no-candidates');
    return denied.status === 'denied' ? { status: 'denied', reason: 'no-eligible-model' } : denied;
  }
  const maxAttempts = Math.min(requestedAttempts, eligible.length);

  let attempted = false;
  let result: OwnedRouteResult<T>;
  let jevDecision: JevDecisionSummary | undefined;
  let jevCandidateCount: number | undefined;
  let finalPlan = admitted
    ? {
        ...prePlan,
        attempts: prePlan.attempts.filter((entry) => admitted.has(entry.id)),
        stages: prePlan.stages
          .map((stage) => ({
            ...stage,
            candidates: stage.candidates.filter((entry) => admitted.has(entry.id)),
          }))
          .filter((stage) => stage.candidates.length),
      }
    : prePlan;
  const attemptTraces: RoutingAttemptTrace[] = [];
  function recordTrace(outcome?: OwnedRouteResult<T>) {
    input.traceStore?.record({
      requestId: base.requestId,
      occurredAtMs: startedAtMs,
      principalId: base.principalId,
      modelAlias: base.modelAlias,
      routeVersion: base.routeVersion,
      mode: 'live',
      strategy: normalizedStrategy,
      outcome:
        outcome?.status === 'invoked'
          ? 'succeeded'
          : outcome?.status === 'denied'
            ? 'denied'
            : 'failed',
      totalDurationMs: Math.max(0, nowFn() - startedAtMs),
      maxAttempts,
      ...(totalTimeoutMs === undefined ? {} : { totalTimeoutMs }),
      plannedCandidates: finalPlan.attempts.map((c) => ({
        candidateId: c.id,
        stage: c.stage,
        providerId: c.providerId,
        upstreamModelId: c.upstreamModelId,
      })),
      excluded: finalPlan.excluded,
      ...(jevDecision === undefined ? {} : { jev: jevDecision }),
      attempts: attemptTraces,
      finalCandidateId: outcome?.status === 'invoked' ? outcome.candidate.id : null,
      finalProviderId: outcome?.status === 'invoked' ? outcome.candidate.providerId : null,
    });
  }
  // Capture only completed attempts. Final reconciliation replaces this snapshot by request ID.
  const recordPartialTrace = () => recordTrace();
  input.traceDeadlineSignal?.addEventListener('abort', recordPartialTrace, { once: true });

  try {
    await ports.writeAudit({
      ...base,
      kind: 'owned-selection-started',
      candidateIds: eligible.map((candidate) => candidate.id),
    });

    // Project only strategy metadata: no credential references, routing slug, or request bodies.
    const firstStage = finalPlan.stages[0]?.candidates.map((item) => item.owned) ?? eligible;
    let strategyCandidates: readonly OwnedCandidate[];
    if (normalizedStrategy === 'jev' && input.accountDiversity === true) {
      const minPriority = Math.min(...eligible.map((candidate) => candidate.priority));
      const lowestPriority = eligible.filter((candidate) => candidate.priority === minPriority);
      const minTier = Math.min(...lowestPriority.map((candidate) => candidate.fallbackTier ?? 2));
      strategyCandidates = lowestPriority.filter(
        (candidate) => (candidate.fallbackTier ?? 2) === minTier,
      );
    } else if (
      normalizedStrategy === 'jev' &&
      input.accountDiversity !== true &&
      firstStage.length >= 2
    ) {
      strategyCandidates = firstStage;
    } else {
      strategyCandidates = eligible;
    }
    const metadata = Object.freeze(
      strategyCandidates.map(
        ({
          id,
          priority,
          providerId,
          upstreamModelId,
          description,
          fallbackTier,
          selectionRank,
          cacheWarm,
        }) =>
          Object.freeze({
            id,
            priority,
            providerId,
            upstreamModelId,
            ...(description === undefined ? {} : { description }),
            ...(fallbackTier === undefined ? {} : { fallbackTier }),
            ...(selectionRank === undefined ? {} : { selectionRank }),
            ...(cacheWarm === true ? { cacheWarm: true } : {}),
          }),
      ),
    );

    const candidateCount = metadata.length;
    if (normalizedStrategy === 'jev') jevCandidateCount = candidateCount;

    let chosen: string | undefined;
    if (skipJev) {
      jevDecision = {
        outcome: 'disabled',
        choice: null,
        fallbackStrategy: 'priority',
        fallbackReason: 'disabled',
      };
    } else if (normalizedStrategy === 'jev' || input.strategy !== undefined) {
      try {
        if (typeof strategy.selectDetailed === 'function') {
          const detailed = await strategy.selectDetailed(metadata);
          chosen = detailed.candidateId;
          jevDecision = detailed.jevDecision;
        } else {
          chosen = (await strategy.select(metadata))?.candidateId;
          if (normalizedStrategy === 'jev') {
            jevDecision = {
              outcome: chosen ? 'selected' : 'low-confidence',
              choice: chosen ?? null,
              fallbackStrategy: jevFallbackStrategy,
            };
          }
        }
      } catch {
        if (normalizedStrategy === 'jev') {
          jevDecision = {
            outcome: 'error',
            choice: null,
            fallbackStrategy: jevFallbackStrategy,
            fallbackReason: 'jev-error',
            jevFailureStage: 'unknown',
          };
        }
      }
    }
    if (normalizedStrategy === 'jev' && jevDecision !== undefined)
      jevDecision = { ...jevDecision, jevCandidateCount: candidateCount };

    if (
      input.accountDiversity === true &&
      normalizedStrategy === 'jev' &&
      jevDecision?.outcome === 'selected' &&
      (chosen === undefined || !strategyCandidates.some((candidate) => candidate.id === chosen))
    ) {
      chosen = undefined;
      jevDecision = {
        ...jevDecision,
        outcome: 'error',
        choice: null,
        fallbackReason: 'invalid-response',
        ...(jevDecision.selectionOptions
          ? {
              selectionOptions: Object.freeze({
                ...jevDecision.selectionOptions,
                selectedIndex: null,
              }),
            }
          : {}),
      };
    }

    const explicitStrategy =
      input.strategy !== undefined &&
      input.strategy.id !== 'administrator-priority' &&
      input.strategy.id !== 'jev-research';
    const jevChoice =
      normalizedStrategy === 'jev' &&
      jevDecision?.outcome === 'selected' &&
      jevDecision.choice !== null &&
      jevDecision.choice !== undefined
        ? jevDecision.choice
        : undefined;
    const validJevWinner =
      jevChoice !== undefined && eligible.some((candidate) => candidate.id === jevChoice);
    const preferredStrategyEligible =
      !explicitStrategy &&
      chosen === undefined &&
      !validJevWinner &&
      (normalizedStrategy === 'priority' ||
        (normalizedStrategy === 'jev' && jevFallbackStrategy === 'priority'));
    const preferredCandidateId =
      preferredStrategyEligible &&
      input.preferredCandidateId !== undefined &&
      eligible.some((candidate) => candidate.id === input.preferredCandidateId)
        ? input.preferredCandidateId
        : undefined;
    if (normalizedStrategy === 'jev' || input.routeStrategy !== undefined) {
      finalPlan = planRoute({
        candidates: admitted
          ? plannedInputs.filter((entry) => admitted.has(entry.id))
          : plannedInputs,
        authorizedIds,
        strategy: effectiveRouteStrategy,
        ...(jevDecision === undefined ? {} : { jevDecision }),
        jevFallbackStrategy,
        ...(input.accountDiversity === true ? { accountDiversity: true } : {}),
        targetStates: targetStateSnapshot,
        ...(preferredCandidateId === undefined ? {} : { preferredCandidateId }),
        maxAttempts,
        now: nowFn(),
        ...(input.random ? { random: input.random } : {}),
      });
    } else {
      const leader = eligible[0];
      let selected =
        chosen !== undefined
          ? (eligible.find((candidate) => candidate.id === chosen) ?? leader)
          : leader;
      if (chosen === undefined && preferredCandidateId !== undefined && leader !== undefined) {
        const preferredIndex = eligible.findIndex(
          (candidate) => candidate.id === preferredCandidateId,
        );
        if (
          preferredIndex >= 0 &&
          eligible
            .slice(0, preferredIndex + 1)
            .every((candidate) => sameOwnedEvidence(candidate, leader))
        )
          selected = eligible[preferredIndex];
      }
      if (!selected) throw new Error('Empty admitted candidate set');
      const orderedOwned = [selected, ...eligible.filter((c) => c.id !== selected.id)].slice(
        0,
        maxAttempts,
      );
      finalPlan = {
        ...finalPlan,
        attempts: orderedOwned
          .map((owned) => plannedInputs.find((p) => p.id === owned.id))
          .filter((entry): entry is PlannedCandidate & { readonly owned: OwnedCandidate } =>
            Boolean(entry),
          ),
      };
    }

    const ordered = finalPlan.attempts.map((entry) => entry.owned);
    // Account deferral can reorder the plan. Consume each unique slot before any
    // probe or local admission can skip it. Locked quota checks still govern sends.
    const remaining = new Set(ordered.map((candidate) => candidate.id));
    const primary = ordered[0];
    if (!primary) throw new Error('Empty admitted candidate set');
    const jevFallbackReason =
      jevDecision?.fallbackReason !== undefined &&
      (OWNED_JEV_FALLBACK_REASONS as readonly string[]).includes(jevDecision.fallbackReason)
        ? (jevDecision.fallbackReason as OwnedJevFallbackReason)
        : undefined;
    const jevHttpStatus =
      jevDecision?.httpStatus !== undefined &&
      Number.isSafeInteger(jevDecision.httpStatus) &&
      jevDecision.httpStatus >= 100 &&
      jevDecision.httpStatus <= 599
        ? jevDecision.httpStatus
        : undefined;
    const finiteUnit = (value: number | undefined): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
        ? value
        : undefined;
    const finiteMargin = (value: number | null | undefined): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= -1 && value <= 1
        ? value
        : undefined;
    const topProbability = finiteUnit(jevDecision?.topProbability);
    const selectedProbability = finiteUnit(jevDecision?.selectedProbability);
    const margin = finiteMargin(jevDecision?.margin);
    const minProbability = finiteUnit(
      jevDecision?.minProbability ?? jevDecision?.thresholds?.minProbability,
    );
    const minMargin = finiteUnit(jevDecision?.minMargin ?? jevDecision?.thresholds?.minMargin);
    const latencyMs =
      jevDecision?.latencyMs !== undefined &&
      Number.isFinite(jevDecision.latencyMs) &&
      jevDecision.latencyMs >= 0
        ? Math.round(jevDecision.latencyMs)
        : undefined;
    const firstRejectedCount =
      jevDecision?.firstRejectedCount !== undefined &&
      Number.isSafeInteger(jevDecision.firstRejectedCount) &&
      jevDecision.firstRejectedCount >= 0
        ? jevDecision.firstRejectedCount
        : undefined;
    const budgetCap =
      jevDecision?.budgetCap === 'state-chars' ||
      jevDecision?.budgetCap === 'head' ||
      jevDecision?.budgetCap === 'rendered' ||
      jevDecision?.budgetCap === 'options'
        ? jevDecision.budgetCap
        : undefined;
    const jevCandidateCountValue =
      jevCandidateCount !== undefined &&
      Number.isSafeInteger(jevCandidateCount) &&
      jevCandidateCount >= 0
        ? jevCandidateCount
        : undefined;
    const shortlistCount =
      jevDecision?.shortlistCount !== undefined &&
      Number.isSafeInteger(jevDecision.shortlistCount) &&
      jevDecision.shortlistCount >= 0 &&
      jevDecision.shortlistCount <= 8
        ? jevDecision.shortlistCount
        : undefined;
    const jevFailureStage =
      jevDecision !== undefined &&
      (jevDecision.outcome === 'error' || jevDecision.outcome === 'timeout') &&
      jevDecision.jevFailureStage !== undefined &&
      (JEV_FAILURE_STAGES as readonly string[]).includes(jevDecision.jevFailureStage)
        ? jevDecision.jevFailureStage
        : undefined;
    const selectionOptions =
      jevDecision?.selectionOptions === undefined
        ? undefined
        : normalizeJevSelectionOptions(jevDecision.selectionOptions);
    const skipSelectionOptions =
      jevFallbackReason === 'single-candidate' ||
      jevFallbackReason === 'tool-continuation' ||
      jevFallbackReason === 'disabled' ||
      jevFallbackReason === 'circuit-open';
    await ports.writeAudit({
      ...base,
      kind: 'owned-selection',
      candidateId: primary.id,
      selection:
        chosen === primary.id || (input.routeStrategy !== undefined && normalizedStrategy !== 'jev')
          ? 'strategy'
          : 'deterministic-fallback',
      strategy: strategyKind,
      ...(jevDecision?.shortlist ? { shortlist: jevDecision.shortlist } : {}),
      ...(jevFallbackReason !== undefined ? { jevFallbackReason } : {}),
      ...(jevHttpStatus !== undefined ? { jevHttpStatus } : {}),
      ...(topProbability !== undefined ? { topProbability } : {}),
      ...(selectedProbability !== undefined ? { selectedProbability } : {}),
      ...(margin !== undefined ? { margin } : {}),
      ...(minProbability !== undefined ? { minProbability } : {}),
      ...(minMargin !== undefined ? { minMargin } : {}),
      ...(latencyMs !== undefined ? { latencyMs } : {}),
      ...(firstRejectedCount !== undefined ? { firstRejectedCount } : {}),
      ...(budgetCap !== undefined ? { budgetCap } : {}),
      ...(jevCandidateCountValue !== undefined
        ? { jevCandidateCount: jevCandidateCountValue }
        : {}),
      ...(shortlistCount !== undefined ? { shortlistCount } : {}),
      ...(jevFailureStage !== undefined ? { jevFailureStage } : {}),
      ...(selectionOptions !== undefined && !skipSelectionOptions ? { selectionOptions } : {}),
    });

    const ownedById = new Map(ordered.map((c) => [c.id, c]));
    let activeProbeStateKey: string | undefined;

    try {
      result = await invokeManagedRoute({
        ...base,
        principalActive,
        statements,
        captureUnbilledFailures: true,
        ...(deadlineAtMs === undefined ? {} : { deadlineAtMs }),
        ...(input.allowPaymentFailover === true ? { allowPaymentFailover: true } : {}),
        ...(input.clientSignal === undefined ? {} : { clientSignal: input.clientSignal }),
        candidates: ordered.map((candidate) => ({
          id: candidate.id,
          kind: 'managed',
          upstreamModelId: candidate.upstreamModelId,
          providerId: candidate.providerId,
        })),
        ports: {
          checkLimit: async () => true, // Already admitted by the mandatory atomic reservation above.
          resolveSecret: async () => undefined,
          writeAudit: ports.writeAudit,
          writeUsage: ports.writeUsage,
          ...(ports.attemptJudgment ? { attemptJudgment: ports.attemptJudgment } : {}),
          ...(ports.commitSoftCooldown ? { commitSoftCooldown: ports.commitSoftCooldown } : {}),
          ...(ports.now ? { now: ports.now } : {}),
          ...(input.accountDiversity === true
            ? {
                candidateGroup: (candidateId: string) => {
                  const owned = ownedById.get(candidateId);
                  return owned === undefined ? undefined : String(owned.fallbackTier ?? 2);
                },
              }
            : {}),
          ...(input.targetStateStore || ports.beforeAttempt
            ? {
                beforeAttempt: async (candidate) => {
                  remaining.delete(candidate.id);
                  const owned = ownedById.get(candidate.id);
                  const stateKey = owned?.stateKey ?? candidate.id;
                  const admission = input.targetStateStore?.acquireProbe(stateKey, nowFn());
                  if (!admission || admission.allowed) {
                    if (admission?.allowed && admission.halfOpenProbe) {
                      activeProbeStateKey = stateKey;
                    }
                    const local = ports.beforeAttempt
                      ? await ports.beforeAttempt(candidate, remaining)
                      : { allowed: true as const };
                    if (!local.allowed && admission?.allowed && admission.halfOpenProbe) {
                      input.targetStateStore?.releaseProbe(stateKey, nowFn());
                      activeProbeStateKey = undefined;
                    }
                    return local;
                  }
                  return {
                    allowed: false,
                    reason: admission.reason ?? 'circuit-open',
                    ...(admission.untilMs === undefined ? {} : { untilMs: admission.untilMs }),
                  };
                },
              }
            : {}),
          onAttemptOutcome: (outcome) => {
            const owned = ownedById.get(outcome.candidate.id);
            const stateKey = owned?.stateKey ?? outcome.candidate.id;
            const stamp = nowFn();
            if (outcome.status === 'skipped') {
              // Preserve any concurrent probeInFlight lock and circuit state on pre-attempt skip.
              attemptTraces.push({
                attemptNumber: 0,
                stage: owned?.priority ?? 0,
                candidateId: outcome.candidate.id,
                transportProviderId: owned?.registrationId ?? outcome.candidate.providerId,
                providerId: outcome.candidate.providerId,
                upstreamModelId: outcome.candidate.upstreamModelId,
                status: 'skipped',
                ...(outcome.fallbackReason === undefined
                  ? {}
                  : { fallbackReason: outcome.fallbackReason }),
                latencyMs: 0,
                possiblyBilled: false,
                contentDelivered: false,
              });
              return;
            }
            if (activeProbeStateKey === stateKey) {
              activeProbeStateKey = undefined;
            }
            const durable = input.ports.durableHealth?.() === true;
            if (outcome.status === 'succeeded') {
              if (durable) input.targetStateStore?.reset(stateKey, stamp);
              input.targetStateStore?.recordSuccess(stateKey, outcome.latencyMs, stamp);
            } else if (outcome.classification) {
              const { cause, healthSignal, retryAfterSeconds } = outcome.classification;
              if (durable) {
                input.targetStateStore?.releaseProbe(stateKey, stamp);
              } else if (healthSignal === 'cooldown' || healthSignal === 'circuit-failure') {
                const blockCause =
                  cause === 'rate-limit' ||
                  cause === 'server-error' ||
                  cause === 'timeout' ||
                  cause === 'network'
                    ? cause
                    : 'server-error';
                input.targetStateStore?.recordFailure(
                  stateKey,
                  {
                    cause: blockCause,
                    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
                  },
                  stamp,
                );
              } else {
                input.targetStateStore?.releaseProbe(stateKey, stamp);
              }
            } else {
              input.targetStateStore?.releaseProbe(stateKey, stamp);
            }
            attemptTraces.push({
              attemptNumber: outcome.attemptNumber,
              stage: owned?.priority ?? 0,
              candidateId: outcome.candidate.id,
              transportProviderId: owned?.registrationId ?? outcome.candidate.providerId,
              providerId: outcome.candidate.providerId,
              upstreamModelId: outcome.candidate.upstreamModelId,
              status: outcome.status,
              ...(outcome.classification?.httpStatus === undefined
                ? {}
                : { httpStatus: outcome.classification.httpStatus }),
              ...(outcome.classification?.cause === undefined
                ? {}
                : { errorClass: outcome.classification.cause }),
              ...(outcome.classification?.disposition === undefined
                ? {}
                : { disposition: outcome.classification.disposition }),
              ...(outcome.fallbackReason === undefined
                ? {}
                : { fallbackReason: outcome.fallbackReason }),
              latencyMs: outcome.latencyMs,
              possiblyBilled: outcome.possiblyBilled,
              ...(outcome.classification?.billingGuarantee === undefined
                ? {}
                : { billingGuarantee: outcome.classification.billingGuarantee }),
              ...(outcome.classification?.diagnosticReason === undefined
                ? {}
                : { diagnosticReason: outcome.classification.diagnosticReason }),
              ...(outcome.classification?.retryBlockedBy === undefined
                ? {}
                : { retryBlockedBy: outcome.classification.retryBlockedBy }),
              ...(outcome.cacheReadTokens === undefined
                ? {}
                : { cacheReadTokens: outcome.cacheReadTokens }),
              ...(outcome.cacheWriteTokens === undefined
                ? {}
                : { cacheWriteTokens: outcome.cacheWriteTokens }),
              ...(outcome.jevJudgment === undefined ? {} : { jevJudgment: outcome.jevJudgment }),
              contentDelivered: outcome.contentDelivered,
            });
          },
          invokeDirect: async (candidate) => {
            const owned = eligible.find((entry) => entry.id === candidate.id);
            const registration = owned && registrations.get(owned.registrationId);
            if (!owned || !registration) throw new DirectProviderFailure('other', false, false);
            attempted = true;
            try {
              if (registration.kind !== 'direct')
                throw new DirectProviderFailure('other', false, false);
              return await ports.invokeDirect(candidate);
            } catch (error) {
              if (error instanceof DirectProviderFailure) throw error;
              if (error instanceof OpenRouterChatFailure)
                throw new DirectProviderFailure(
                  error.category === 'rate-limit' ||
                    error.category === 'server-error' ||
                    error.category === 'timeout'
                    ? error.category
                    : 'other',
                  error.responseStarted,
                  error.possiblyBilled,
                  error.retryAfterSeconds,
                  error.httpStatus ?? error.upstreamStatus,
                  error.contentDelivered,
                  error.networkError,
                );
              // Unknown adapter errors cannot establish safe replay or absence of billing.
              throw new DirectProviderFailure('other', true, true, undefined, undefined, true);
            }
          },
        },
      });
    } finally {
      if (activeProbeStateKey !== undefined) {
        input.targetStateStore?.releaseProbe(activeProbeStateKey, nowFn());
        activeProbeStateKey = undefined;
      }
    }
  } catch {
    result = {
      status: 'failed',
      reason: 'audit-unavailable',
      ...(attempted ? { possiblyBilled: true } : {}),
    };
  }

  input.traceDeadlineSignal?.removeEventListener('abort', recordPartialTrace);
  recordTrace(result);

  try {
    await reservation.complete({ status: result.status, possiblyBilled: attempted });
  } catch {
    return { status: 'failed', reason: 'reservation-reconciliation', possiblyBilled: attempted };
  }
  return result;
}
