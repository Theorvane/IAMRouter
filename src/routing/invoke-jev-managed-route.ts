import type { AuditAttribution } from '../audit/attribution.ts';
import { validRetryAfterSeconds } from '../providers/retry-after.ts';
import { snapshotUpstreamStatus, type UpstreamStatus } from '../providers/upstream-status.ts';
import type {
  AUDIT_ATTEMPT_DIAGNOSTIC_REASONS,
  AUDIT_ATTEMPT_RETRY_BLOCKED_BY,
} from '../shared/audit/event-projection.ts';
import { normalizeTokenUsage } from '../shared/usage/record-usage.ts';
import { captureAttemptUsage, type UsageHandoff } from '../usage/capture-attempt.ts';
import {
  authorizeCandidates,
  type CandidateAuthorizationInput,
  type RouteCandidate,
} from './authorize-candidates.ts';
import {
  type ClassifiedRoutingFailure,
  classifyRoutingFailure,
  type Http404DiagnosticReason,
} from './failure-disposition.ts';
import {
  type JevConfig,
  type JevDecision,
  type JevFetcher,
  selectManagedWithJev,
} from './jev-managed-routing.ts';
import type { JevJudgmentSummary } from './routing-trace.ts';

export type ManagedDecision = JevDecision | { readonly source: 'order' };

interface AuditBase extends AuditAttribution {
  readonly requestId: string;
  readonly routeVersion: string;
  readonly modelAlias: string;
}

export type DirectProviderFailureCategory = 'rate-limit' | 'server-error' | 'timeout' | 'other';
export interface SoftCooldownObservation {
  readonly durationMs: number;
  readonly observedAt: number;
  /** Present only for account-scoped 402 rejection cooldown; absent means pair-scoped. */
  readonly scope?: 'account';
}
export type AttemptAbortCause = 'client-abort' | 'deadline' | 'attempt-timeout';
export type AttemptDiagnosticReason = (typeof AUDIT_ATTEMPT_DIAGNOSTIC_REASONS)[number];
export type AttemptRetryBlockedBy = (typeof AUDIT_ATTEMPT_RETRY_BLOCKED_BY)[number];
export interface ManagedAttemptClassification
  extends Omit<ClassifiedRoutingFailure, 'diagnosticReason'> {
  readonly diagnosticReason?: Http404DiagnosticReason | AttemptDiagnosticReason;
  readonly retryBlockedBy?: AttemptRetryBlockedBy;
}

/** An adapter must classify a failure and report whether an upstream response or content began. */
export class DirectProviderFailure extends Error {
  readonly category: DirectProviderFailureCategory;
  readonly responseStarted: boolean;
  readonly contentDelivered: boolean;
  readonly networkError: boolean;
  readonly possiblyBilled: boolean;
  readonly verifiedNonbillableModelMissing: boolean;
  readonly nonUsageHttp404Fallback: boolean;
  readonly nonAnswer: boolean;
  readonly hardQuotaOrPayment: boolean;
  readonly clientAborted: boolean;
  readonly diagnosticReason?: Http404DiagnosticReason;
  abortCause?: AttemptAbortCause;
  /** True only when the self-service runtime actually dispatched an outbound request. */
  requestStarted?: boolean;
  /** Pending runtime soft-cooldown observation, committed only after usage and attempt audit succeed. */
  softCooldown?: SoftCooldownObservation;
  readonly retryAfterSeconds?: number;
  readonly upstreamStatus?: UpstreamStatus;
  readonly httpStatus?: number;

  get classificationCategory(): DirectProviderFailureCategory {
    return this.category === 'other' &&
      (this.abortCause === 'deadline' || this.abortCause === 'attempt-timeout')
      ? 'timeout'
      : this.category;
  }

  constructor(
    category: DirectProviderFailureCategory,
    responseStarted: boolean,
    possiblyBilled: boolean,
    retryAfterSeconds?: number,
    upstreamStatus?: number,
    contentDelivered?: boolean,
    networkError = false,
    verifiedNonbillableModelMissing = false,
    nonUsageHttp404Fallback = false,
    diagnosticReason?: Http404DiagnosticReason,
    nonAnswer = false,
    hardQuotaOrPayment = false,
    clientAborted = false,
  ) {
    super('Direct provider attempt failed');
    this.name = 'DirectProviderFailure';
    this.category = category;
    this.responseStarted = responseStarted;
    this.possiblyBilled = possiblyBilled;
    this.networkError = Boolean(networkError);
    const rawHttpStatus =
      typeof upstreamStatus === 'number' &&
      Number.isSafeInteger(upstreamStatus) &&
      upstreamStatus >= 100 &&
      upstreamStatus <= 599
        ? upstreamStatus
        : undefined;
    if (rawHttpStatus !== undefined) this.httpStatus = rawHttpStatus;
    this.contentDelivered =
      contentDelivered !== undefined
        ? Boolean(contentDelivered)
        : responseStarted &&
          (rawHttpStatus === undefined || (rawHttpStatus >= 200 && rawHttpStatus < 300));
    this.verifiedNonbillableModelMissing =
      verifiedNonbillableModelMissing === true &&
      rawHttpStatus === 404 &&
      possiblyBilled === false &&
      !this.contentDelivered;
    this.nonUsageHttp404Fallback =
      nonUsageHttp404Fallback === true &&
      rawHttpStatus === 404 &&
      !this.contentDelivered &&
      !this.verifiedNonbillableModelMissing;
    this.nonAnswer =
      nonAnswer === true &&
      rawHttpStatus !== undefined &&
      rawHttpStatus >= 200 &&
      rawHttpStatus < 300 &&
      !this.contentDelivered &&
      !this.verifiedNonbillableModelMissing;
    this.hardQuotaOrPayment = hardQuotaOrPayment === true && rawHttpStatus === 429;
    this.clientAborted = clientAborted === true;
    if (diagnosticReason !== undefined) this.diagnosticReason = diagnosticReason;
    const capturedStatus = snapshotUpstreamStatus(category, upstreamStatus);
    if (
      capturedStatus !== 408 &&
      capturedStatus !== 504 &&
      (category === 'rate-limit' || category === 'server-error') &&
      validRetryAfterSeconds(retryAfterSeconds)
    )
      this.retryAfterSeconds = retryAfterSeconds;
    if (responseStarted === true && capturedStatus !== undefined)
      this.upstreamStatus = capturedStatus;
  }
}

export type ManagedRouteAuditEvent =
  | (AuditBase & {
      readonly kind: 'denied';
      readonly reason: 'no-candidates' | 'limit' | 'secret-unavailable';
    })
  | (AuditBase & {
      readonly kind: 'selection-started';
      readonly eligibleCandidateIds: readonly string[];
    })
  | (AuditBase & {
      readonly kind: 'decision';
      readonly candidateId: string;
      readonly decision: ManagedDecision;
    })
  | (AuditBase & {
      readonly kind: 'attempt';
      readonly candidateId: string;
      readonly outcome: 'succeeded' | 'failed';
      readonly failureCategory?: DirectProviderFailureCategory;
      readonly possiblyBilled?: boolean;
      readonly diagnosticReason?: AttemptDiagnosticReason;
      readonly retryBlockedBy?: AttemptRetryBlockedBy;
      readonly jevJudgment?: JevJudgmentSummary;
    })
  | (AuditBase & {
      readonly kind: 'usage-handoff-failed';
      readonly attemptId: string;
      readonly candidateId: string;
      readonly outcome: 'succeeded' | 'failed';
      readonly possiblyBilled: boolean;
    });

export interface ManagedAttemptOutcome {
  readonly attemptNumber: number;
  readonly candidate: RouteCandidate;
  readonly status: 'succeeded' | 'failed' | 'skipped';
  readonly latencyMs: number;
  readonly possiblyBilled: boolean;
  readonly contentDelivered: boolean;
  readonly classification?: ManagedAttemptClassification;
  readonly fallbackReason?: string;
  readonly cacheReadTokens?: number | null;
  readonly cacheWriteTokens?: number | null;
  readonly jevJudgment?: JevJudgmentSummary;
}

export type ManagedAttemptAdmission =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: 'cooldown' | 'circuit-open' | 'quota' | 'capability' | 'veto' | 'deadline';
      readonly untilMs?: number;
    };

export interface JevManagedRoutePorts<T> extends UsageHandoff {
  readonly checkLimit: () => Promise<boolean>;
  readonly resolveSecret: (credentialRef: string) => Promise<string | undefined>;
  readonly writeAudit: (event: ManagedRouteAuditEvent) => Promise<void>;
  readonly invokeDirect: (candidate: RouteCandidate) => Promise<T>;
  readonly fetchJev?: JevFetcher;
  readonly beforeAttempt?: (
    candidate: RouteCandidate,
  ) => ManagedAttemptAdmission | Promise<ManagedAttemptAdmission>;
  /** Optional flex-tier group lookup by candidate id; enables bounded in-request account deferral. */
  readonly candidateGroup?: (candidateId: string) => string | number | undefined;
  /** Commits a pending soft-cooldown observation only after usage handoff and attempt audit succeed. */
  readonly commitSoftCooldown?: (
    candidate: RouteCandidate,
    observation: SoftCooldownObservation,
  ) => void;
  readonly onAttemptOutcome?: (outcome: ManagedAttemptOutcome) => void;
  readonly attemptJudgment?: (candidate: RouteCandidate) => JevJudgmentSummary | undefined;
}

export interface JevManagedRouteInput<T>
  extends Omit<CandidateAuthorizationInput, 'routeKind'>,
    AuditAttribution {
  /** Supplied by the trusted route store, after capability and health filtering. */
  readonly routeVersion: string;
  readonly requestId: string;
  readonly jev?: Omit<JevConfig, 'apiKey'> & { readonly credentialRef: string };
  readonly promptText?: string;
  /** Opt-in owned routing retains an accounting record for every admitted attempt. */
  readonly captureUnbilledFailures?: boolean;
  /** Optional wall-clock deadline (epoch ms) beyond which no further fallback attempts start. */
  readonly deadlineAtMs?: number;
  /** Opt-in only for callers that enforce accountId exclusion; default keeps 402 terminal. */
  readonly allowPaymentFailover?: boolean;
  /** Caller cancellation propagated into managed failover classification. */
  readonly clientSignal?: AbortSignal;
  readonly ports: JevManagedRoutePorts<T>;
}

export type JevManagedRouteResult<T> =
  | {
      readonly status: 'denied';
      readonly reason: 'no-candidates' | 'limit' | 'secret-unavailable' | 'no-eligible-model';
    }
  | {
      readonly status: 'failed';
      readonly reason: 'audit-unavailable' | 'usage-unavailable';
      readonly possiblyBilled?: boolean;
      /** Owner-scoped cleanup handle for an explicitly created billable resource. */
      readonly google_cache_handle?: string;
    }
  | {
      readonly status: 'failed';
      readonly reason: 'provider-failed';
      readonly possiblyBilled?: boolean;
      readonly retryAfterSeconds?: number;
      readonly upstreamStatus?: UpstreamStatus;
      /** Owner-scoped cleanup handle for an explicitly created billable resource. */
      readonly google_cache_handle?: string;
    }
  | {
      readonly status: 'failed';
      readonly reason: 'outcome-audit-unavailable';
      readonly possiblyBilled: true;
      /** Owner-scoped cleanup handle for an explicitly created billable resource. */
      readonly google_cache_handle?: string;
    }
  | {
      readonly status: 'invoked';
      readonly candidate: RouteCandidate;
      readonly decision: ManagedDecision;
      readonly response: T;
      readonly possiblyBilled?: boolean;
      /** Owner-scoped cleanup handle for an explicitly created billable resource. */
      readonly google_cache_handle?: string;
    };

/** Coordinate an already authenticated managed request with narrow infrastructure ports. */
export async function invokeManagedRoute<T>(
  input: JevManagedRouteInput<T>,
): Promise<JevManagedRouteResult<T>> {
  const base: AuditBase = {
    principalId: input.principalId,
    credentialId: input.credentialId,
    policyVersions: input.policyVersions,
    requestId: input.requestId,
    routeVersion: input.routeVersion,
    modelAlias: input.modelAlias,
  };
  const eligible = authorizeCandidates({ ...input, routeKind: 'managed' }).candidates;

  async function deny(reason: 'no-candidates' | 'limit' | 'secret-unavailable') {
    try {
      await input.ports.writeAudit({ ...base, kind: 'denied', reason });
    } catch {
      return { status: 'failed', reason: 'audit-unavailable' } as const;
    }
    return { status: 'denied', reason } as const;
  }

  if (eligible.length === 0) return deny('no-candidates');

  try {
    if (!(await input.ports.checkLimit())) return deny('limit');
  } catch {
    return deny('limit');
  }

  let apiKey: string | undefined;
  if (input.jev) {
    try {
      apiKey = await input.ports.resolveSecret(input.jev.credentialRef);
    } catch {
      return deny('secret-unavailable');
    }
    if (!apiKey) return deny('secret-unavailable');
  }

  try {
    await input.ports.writeAudit({
      ...base,
      kind: 'selection-started',
      eligibleCandidateIds: eligible.map((candidate) => candidate.id),
    });
  } catch {
    return { status: 'failed', reason: 'audit-unavailable' };
  }

  let selection: {
    readonly status: 'selected';
    readonly candidate: RouteCandidate;
    readonly decision: ManagedDecision;
  };
  if (input.jev) {
    if (!apiKey) return deny('secret-unavailable');
    const result = await selectManagedWithJev({
      principalActive: input.principalActive,
      modelAlias: input.modelAlias,
      candidates: eligible,
      statements: input.statements,
      jev: {
        apiKey,
        minimumConfidence: input.jev.minimumConfidence,
        sendPrompt: input.jev.sendPrompt,
      },
      ...(input.promptText !== undefined ? { promptText: input.promptText } : {}),
      ...(input.ports.fetchJev ? { fetcher: input.ports.fetchJev } : {}),
    });
    if (result.status === 'no-candidates') return deny('no-candidates');
    selection = result;
  } else {
    const first = eligible[0];
    if (!first) return deny('no-candidates');
    selection = { status: 'selected', candidate: first, decision: { source: 'order' } };
  }

  try {
    await input.ports.writeAudit({
      ...base,
      kind: 'decision',
      candidateId: selection.candidate.id,
      decision: selection.decision,
    });
  } catch {
    return { status: 'failed', reason: 'audit-unavailable' };
  }

  const attempts = [
    selection.candidate,
    ...eligible.filter((candidate) => candidate.id !== selection.candidate.id),
  ];
  const pending = [...attempts];
  const sentAccounts = new Set<string>();
  const deferredAccounts = new Set<string>();
  const consecutiveNonUsage404 = new Map<string, number>();
  const deferAccount = (accountId: string, groupKey: string | number) => {
    deferredAccounts.add(accountId);
    const groupOf = input.ports.candidateGroup;
    if (!groupOf) return;
    const grouped: { readonly position: number; readonly rank: number }[] = [];
    for (let position = 0; position < pending.length; position++) {
      const entry = pending[position];
      if (!entry || groupOf(entry.id) !== groupKey) continue;
      const rank = deferredAccounts.has(entry.providerId)
        ? 2
        : sentAccounts.has(entry.providerId)
          ? 1
          : 0;
      grouped.push({ position, rank });
    }
    const rearranged = [...grouped]
      .sort((a, b) => a.rank - b.rank || a.position - b.position)
      .map((entry) => pending[entry.position]);
    grouped.forEach((entry, index) => {
      const next = rearranged[index];
      if (next) pending[entry.position] = next;
    });
  };
  let earlierAttemptPossiblyBilled = false;
  let executedAttemptNumber = 0;
  let vetoSkips = 0;
  let lastSkipReason: 'cooldown' | 'circuit-open' | 'quota' | 'capability' | undefined;
  const nowMs = () => input.ports.now?.() ?? Date.now();
  for (let index = 0; index < attempts.length; index++) {
    const candidate = pending.shift();
    if (!candidate) break;
    // The initial attempt is governed by admission. The route budget vetoes retries.
    if (
      index > 0 &&
      (input.clientSignal?.aborted ||
        (input.deadlineAtMs !== undefined && nowMs() >= input.deadlineAtMs))
    )
      break;
    const admission = await input.ports.beforeAttempt?.(candidate);
    if (admission && !admission.allowed) {
      if (admission.reason === 'deadline') break;
      if (admission.reason === 'veto') vetoSkips++;
      else lastSkipReason = admission.reason;
      input.ports.onAttemptOutcome?.({
        attemptNumber: 0,
        candidate,
        status: 'skipped',
        latencyMs: 0,
        possiblyBilled: false,
        contentDelivered: false,
        fallbackReason: admission.reason,
      });
      continue;
    }
    const attemptNumber = ++executedAttemptNumber;
    const candidateId = candidate.id;
    const startedAt = nowMs();
    async function usageUnavailable(outcome: 'succeeded' | 'failed', possiblyBilled: boolean) {
      try {
        await input.ports.writeAudit({
          ...base,
          kind: 'usage-handoff-failed',
          attemptId: `${input.requestId}/managed/${attemptNumber}`,
          candidateId,
          outcome,
          possiblyBilled,
        });
      } catch {
        // The response still fails closed; the ledger adapter owns durable recovery.
      }
      return { status: 'failed', reason: 'usage-unavailable', possiblyBilled: true } as const;
    }
    let response: T;
    try {
      response = await input.ports.invokeDirect(candidate);
    } catch (error) {
      const failure = error instanceof DirectProviderFailure ? error : undefined;
      const possiblyBilled = failure?.possiblyBilled ?? false;
      const clientAborted =
        failure?.abortCause !== undefined
          ? failure.abortCause === 'client-abort'
          : failure?.clientAborted === true || input.clientSignal?.aborted === true;
      const hardQuotaOrPayment = failure?.hardQuotaOrPayment === true;
      if (input.captureUnbilledFailures || !failure || failure.responseStarted || possiblyBilled) {
        try {
          await captureAttemptUsage(
            {
              ...base,
              attemptNumber,
              routeKind: 'managed',
              upstreamModelId: candidate.upstreamModelId,
              selectedCandidateId: candidate.id,
              actualInferenceProviderId: candidate.providerId,
              startedAt,
              outcome: 'failed',
              possiblyBilled,
              possibleDuplicate: earlierAttemptPossiblyBilled,
            },
            input.ports,
          );
        } catch {
          return usageUnavailable('failed', possiblyBilled);
        }
      }
      earlierAttemptPossiblyBilled ||= possiblyBilled;
      const finishedAt = nowMs();
      const latencyMs = Math.max(0, finishedAt - startedAt);
      const abortCause = failure?.abortCause;
      const baseClassification: ManagedAttemptClassification = failure
        ? classifyRoutingFailure({
            category: failure.classificationCategory,
            httpStatus: failure.httpStatus ?? failure.upstreamStatus,
            contentDelivered: failure.contentDelivered,
            retryAfterSeconds: failure.retryAfterSeconds,
            networkError: failure.networkError,
            possiblyBilled: failure.possiblyBilled,
            clientAborted,
            verifiedNonbillableModelMissing: failure.verifiedNonbillableModelMissing,
            nonUsageHttp404Fallback: failure.nonUsageHttp404Fallback,
            nonAnswer: failure.nonAnswer === true,
            hardQuotaOrPayment,
            allowPaymentFailover: input.allowPaymentFailover === true,
            ...(failure.diagnosticReason === undefined
              ? {}
              : { diagnosticReason: failure.diagnosticReason }),
          })
        : { disposition: 'stop', cause: 'other', healthSignal: 'none' };
      const budgetExceeded = input.deadlineAtMs !== undefined && finishedAt >= input.deadlineAtMs;
      const deadlineExceeded = budgetExceeded || abortCause === 'deadline';
      const retryable =
        failure !== undefined &&
        baseClassification.disposition === 'failover' &&
        !deadlineExceeded &&
        !clientAborted &&
        !input.clientSignal?.aborted &&
        !hardQuotaOrPayment &&
        index < attempts.length - 1;
      let diagnosticReason: AttemptDiagnosticReason | undefined;
      let retryBlockedBy: AttemptRetryBlockedBy | undefined;
      if (
        failure !== undefined &&
        failure.diagnosticReason === undefined &&
        (failure.httpStatus ?? failure.upstreamStatus) !== 404
      ) {
        if (clientAborted) {
          diagnosticReason = 'aborted';
          retryBlockedBy = 'client-abort';
        } else if (
          abortCause === 'deadline' ||
          abortCause === 'attempt-timeout' ||
          baseClassification.cause === 'timeout'
        ) {
          diagnosticReason = 'timeout';
          retryBlockedBy = deadlineExceeded
            ? 'deadline'
            : index === attempts.length - 1 && baseClassification.disposition === 'failover'
              ? 'attempt-limit'
              : 'none';
        }
      }
      const classification: ManagedAttemptClassification = {
        ...baseClassification,
        ...(diagnosticReason === undefined ? {} : { diagnosticReason }),
        ...(retryBlockedBy === undefined ? {} : { retryBlockedBy }),
      };
      const fallbackReason = retryable
        ? classification.cause
        : deadlineExceeded && classification.disposition === 'failover'
          ? 'deadline-exceeded'
          : classification.cause;
      try {
        await input.ports.writeAudit({
          ...base,
          kind: 'attempt',
          candidateId: candidate.id,
          outcome: 'failed',
          ...(failure ? { failureCategory: failure.category } : {}),
          possiblyBilled,
          ...(diagnosticReason === undefined ? {} : { diagnosticReason }),
          ...(retryBlockedBy === undefined ? {} : { retryBlockedBy }),
        });
      } catch {
        return { status: 'failed', reason: 'outcome-audit-unavailable', possiblyBilled: true };
      }
      if (
        failure?.softCooldown &&
        !deadlineExceeded &&
        !clientAborted &&
        !input.clientSignal?.aborted &&
        !hardQuotaOrPayment &&
        failure.contentDelivered !== true &&
        failure.abortCause !== 'deadline' &&
        failure.abortCause !== 'client-abort' &&
        (input.deadlineAtMs === undefined || nowMs() < input.deadlineAtMs)
      ) {
        input.ports.commitSoftCooldown?.(candidate, failure.softCooldown);
      }
      input.ports.onAttemptOutcome?.({
        attemptNumber,
        candidate,
        status: 'failed',
        latencyMs,
        possiblyBilled,
        contentDelivered: failure?.contentDelivered ?? false,
        classification:
          (deadlineExceeded || input.clientSignal?.aborted) &&
          classification.disposition === 'failover'
            ? { ...classification, disposition: 'stop' }
            : classification,
        fallbackReason,
        ...(input.ports.attemptJudgment
          ? (() => {
              const jevJudgment = input.ports.attemptJudgment?.(candidate);
              return jevJudgment === undefined ? {} : { jevJudgment };
            })()
          : {}),
      });
      if (!retryable) {
        const upstreamStatus =
          failure?.responseStarted === true
            ? snapshotUpstreamStatus(failure.category, failure.upstreamStatus)
            : undefined;
        return {
          status: 'failed',
          reason: 'provider-failed',
          ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
          ...(failure &&
          upstreamStatus !== 408 &&
          upstreamStatus !== 504 &&
          (failure.category === 'rate-limit' || failure.category === 'server-error') &&
          validRetryAfterSeconds(failure.retryAfterSeconds)
            ? { retryAfterSeconds: failure.retryAfterSeconds }
            : {}),
          ...(earlierAttemptPossiblyBilled ? { possiblyBilled: true } : {}),
        };
      }
      if (failure) {
        const started =
          failure.requestStarted === true ||
          (failure.requestStarted === undefined && failure.responseStarted === true);
        if (started) sentAccounts.add(candidate.providerId);
        if (started) {
          const accountId = candidate.providerId;
          const groupKey = input.ports.candidateGroup?.(candidate.id);
          if (
            failure.nonUsageHttp404Fallback === true ||
            failure.verifiedNonbillableModelMissing === true
          ) {
            const next = (consecutiveNonUsage404.get(accountId) ?? 0) + 1;
            consecutiveNonUsage404.set(accountId, next);
            if (next >= 2 && groupKey !== undefined) deferAccount(accountId, groupKey);
          } else {
            consecutiveNonUsage404.set(accountId, 0);
            const attemptTimeout =
              failure.abortCause === 'attempt-timeout' ||
              failure.classificationCategory === 'timeout';
            if (attemptTimeout && groupKey !== undefined) deferAccount(accountId, groupKey);
          }
        }
      }
      continue;
    }

    const finishedAt = input.ports.now?.() ?? Date.now();
    const successJudgment = input.ports.attemptJudgment?.(candidate);
    let responseUsage: unknown;
    let cacheCounters: {
      readonly cacheReadTokens?: number | null;
      readonly cacheWriteTokens?: number | null;
    } = {};
    try {
      const responseRecord =
        typeof response === 'object' && response !== null && !Array.isArray(response)
          ? (response as Record<string, unknown>)
          : undefined;
      const rawUsage = responseRecord?.usage;
      if (typeof rawUsage === 'object' && rawUsage !== null && !Array.isArray(rawUsage)) {
        const source = rawUsage as Record<string, unknown>;
        const snapshot: Record<string, unknown> = {};
        for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const) {
          if (Object.hasOwn(source, key)) snapshot[key] = source[key];
        }
        const rawDetails = Object.hasOwn(source, 'prompt_tokens_details')
          ? source.prompt_tokens_details
          : undefined;
        if (typeof rawDetails === 'object' && rawDetails !== null && !Array.isArray(rawDetails)) {
          const detailsSource = rawDetails as Record<string, unknown>;
          const details: Record<string, unknown> = {};
          for (const key of ['cached_tokens', 'cache_write_tokens'] as const) {
            if (Object.hasOwn(detailsSource, key)) details[key] = detailsSource[key];
          }
          snapshot.prompt_tokens_details = details;
        }
        responseUsage = snapshot;
        if (snapshot.prompt_tokens_details !== undefined) {
          const normalized = normalizeTokenUsage(snapshot);
          cacheCounters = {
            cacheReadTokens: normalized.cacheReadTokens ?? null,
            cacheWriteTokens: normalized.cacheWriteTokens ?? null,
          };
        }
      } else {
        responseUsage = rawUsage;
      }
    } catch {
      return usageUnavailable('succeeded', true);
    }
    input.ports.onAttemptOutcome?.({
      attemptNumber,
      candidate,
      status: 'succeeded',
      latencyMs: Math.max(0, finishedAt - startedAt),
      possiblyBilled: true,
      contentDelivered: true,
      ...cacheCounters,
      ...(successJudgment === undefined ? {} : { jevJudgment: successJudgment }),
    });
    try {
      await captureAttemptUsage(
        {
          ...base,
          attemptNumber,
          routeKind: 'managed',
          upstreamModelId: candidate.upstreamModelId,
          selectedCandidateId: candidate.id,
          actualInferenceProviderId: candidate.providerId,
          startedAt,
          outcome: 'succeeded',
          possiblyBilled: true,
          possibleDuplicate: earlierAttemptPossiblyBilled,
          responseUsage,
        },
        input.ports,
      );
    } catch {
      return usageUnavailable('succeeded', true);
    }
    try {
      await input.ports.writeAudit({
        ...base,
        kind: 'attempt',
        candidateId: candidate.id,
        outcome: 'succeeded',
      });
    } catch {
      return { status: 'failed', reason: 'outcome-audit-unavailable', possiblyBilled: true };
    }
    return {
      status: 'invoked',
      candidate,
      decision: selection.decision,
      response,
      ...(earlierAttemptPossiblyBilled ? { possiblyBilled: true } : {}),
    };
  }
  if (vetoSkips === attempts.length) {
    const denied = await deny('no-candidates');
    return denied.status === 'denied' ? { status: 'denied', reason: 'no-eligible-model' } : denied;
  }
  const skippedStatus =
    lastSkipReason === 'cooldown' || lastSkipReason === 'quota'
      ? 429
      : lastSkipReason === 'circuit-open'
        ? 503
        : undefined;
  return {
    status: 'failed',
    reason: 'provider-failed',
    ...(skippedStatus === undefined ? {} : { upstreamStatus: skippedStatus }),
    ...(earlierAttemptPossiblyBilled ? { possiblyBilled: true } : {}),
  };
}

/** Preserve the Jev-specific entry point for existing callers. */
export const invokeJevManagedRoute = invokeManagedRoute;
