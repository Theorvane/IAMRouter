/**
 * Transaction-scoped gateway guardrail egress admission adapter.
 *
 * Composes Lane A scoped policy/ZDR retention gates with Lane B budget
 * reservation and alert handoff inside a caller-owned transaction. It never
 * admits an unverified candidate under strict ZDR, never writes prompt or
 * secret payloads to results/alerts, and only emits alert handoffs after the
 * caller commits.
 */

import {
  type CandidateGuardrailReasonCode,
  evaluateGuardrailPolicy,
  GUARDRAIL_SCOPE_KINDS,
  type GuardrailContext,
  type GuardrailDestination,
  type GuardrailPolicyResult,
  GuardrailPolicyValidationError,
  type GuardrailReasonCode,
  type GuardrailScope,
  type GuardrailScopeKind,
  utcCalendarDayWindow,
  utcCalendarMonthWindow,
  validateGuardrailScopes,
} from '../policy/guardrail-policy.ts';
import {
  evaluateRetentionEligibility,
  isJevAllowedUnderZdr,
  isStoredCacheOperationAllowedUnderZdr,
  JEV_AUXILIARY_KINDS,
  type JevAuxiliaryKind,
  type RetentionAttestation,
  type RetentionEligibility,
  type RetentionReasonCode,
  type RetentionTarget,
  type StoredCacheDecision,
  type StoredCacheOperationRequest,
  type StoredCacheReasonCode,
} from '../policy/retention-evidence.ts';
import {
  GUARDRAIL_BUDGET_METRICS,
  GUARDRAIL_BUDGET_WINDOW_KINDS,
  type GuardrailBudgetAlertEvent,
  type GuardrailBudgetExactInteger,
  type GuardrailBudgetMetric,
  type GuardrailBudgetWindowKind,
  validateBudgetAlertEvent,
} from '../usage/guardrail-alerts.ts';
import {
  compareBudgetKeys,
  expandBudgetRequirements,
  type GuardrailBudgetAllocation,
  type GuardrailBudgetBlockingScope,
  type GuardrailBudgetLedger,
  type GuardrailBudgetRequestAmounts,
  type GuardrailBudgetScope,
  GuardrailBudgetValidationError,
  type GuardrailReservationStatus,
  type ReservationTransitionResult,
  type ReserveBudgetsResult,
} from '../usage/guardrail-budgets.ts';

export interface GuardrailEgressProviderCandidate {
  readonly kind: 'provider';
  readonly destination: GuardrailDestination;
  readonly retentionTarget: RetentionTarget;
}

export interface GuardrailEgressJevCandidate {
  readonly kind: 'jev';
  readonly auxiliaryKind: JevAuxiliaryKind;
  readonly sharePrompt?: boolean;
  readonly destination: GuardrailDestination;
  readonly retentionTarget: RetentionTarget;
}

export type GuardrailEgressCandidate =
  | GuardrailEgressProviderCandidate
  | GuardrailEgressJevCandidate;

export interface GuardrailEgressPolicyStore {
  loadScopes(context: GuardrailContext): Promise<readonly GuardrailScope[]>;
}

export interface GuardrailEgressRetentionEvidenceStore {
  loadAttestations(
    target: RetentionTarget,
  ): Promise<readonly RetentionAttestation[] | null | undefined>;
}

export interface GuardrailEgressTransaction {
  readonly ledger: GuardrailBudgetLedger;
  /**
   * Optional SQL executor bound to the same open caller transaction. When
   * supplied, reservation and alert dedup inserts are wrapped in
   * SAVEPOINT guardrail_egress_reserve so a pre-commit hold.rollback() rolls
   * back both together.
   */
  readonly query?: (sql: string) => Promise<unknown>;
  readonly afterCommit?: (work: () => Promise<void> | void) => Promise<void> | void;
  readonly afterRollback?: (work: () => Promise<void> | void) => Promise<void> | void;
}

export interface GuardrailEgressAlertHandoff {
  readonly events: readonly GuardrailBudgetAlertEvent[];
  readonly dedupKeys: readonly string[];
}

export interface GuardrailEgressAlertHandoffHandle {
  readonly state: 'pending' | 'committed' | 'rolled-back';
  readonly events: readonly GuardrailBudgetAlertEvent[];
  readonly dedupKeys: readonly string[];
  commit(): Promise<GuardrailEgressAlertHandoff | null>;
  rollback(): void;
}

export interface GuardrailEgressSettlementInput {
  readonly actualUsdMicros: number | null;
  readonly actualTokens: number | null;
  readonly settledAtMs: number;
}

export interface GuardrailEgressRollbackInput {
  readonly reason?: string;
  readonly releasedAtMs?: number;
}

export interface GuardrailEgressHoldHandle {
  readonly reservationId: string;
  readonly requestId: string;
  readonly status: GuardrailReservationStatus;
  readonly revision: number;
  readonly allocations: readonly GuardrailBudgetAllocation[];
  readonly windowDayKey: string;
  readonly windowMonthKey: string;
  readonly alertHandoff: GuardrailEgressAlertHandoffHandle;
  commit(): Promise<GuardrailEgressAlertHandoff | null>;
  settle(
    input: GuardrailEgressSettlementInput,
    ledger?: GuardrailBudgetLedger,
  ): Promise<ReservationTransitionResult>;
  markUnknown(
    markedAtMs: number,
    ledger?: GuardrailBudgetLedger,
  ): Promise<ReservationTransitionResult>;
  rollback(
    input?: GuardrailEgressRollbackInput,
    ledger?: GuardrailBudgetLedger,
  ): Promise<ReservationTransitionResult>;
}

export type GuardrailEgressExclusionReasonCode =
  | CandidateGuardrailReasonCode
  | RetentionReasonCode
  | StoredCacheReasonCode
  | 'candidate_target_mismatch';

export interface GuardrailEgressCandidateExclusion {
  readonly candidateKind: 'provider' | 'jev';
  readonly providerKind: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly region: string;
  readonly auxiliaryKind?: JevAuxiliaryKind;
  readonly reasonCode: GuardrailEgressExclusionReasonCode;
}

export interface GuardrailEgressSelectedCandidate {
  readonly kind: 'provider' | 'jev';
  readonly destination: GuardrailDestination;
  readonly auxiliaryKind?: JevAuxiliaryKind;
}

export type GuardrailEgressUnavailableReasonCode =
  | 'policy_store_unavailable'
  | 'evidence_store_unavailable'
  | 'budget_ledger_unavailable';

export type GuardrailEgressDenialReasonCode =
  | GuardrailEgressExclusionReasonCode
  | GuardrailReasonCode
  | 'empty_eligible_set'
  | 'invalid_input'
  | 'budget_exceeded'
  | 'reservation_conflict';

export interface GuardrailEgressAdmittedResult {
  readonly outcome: 'admitted';
  readonly httpStatus: 200;
  readonly selectedCandidateIndex: number;
  readonly selected: GuardrailEgressSelectedCandidate;
  readonly policy: GuardrailPolicyResult;
  readonly retention: RetentionEligibility;
  readonly exclusions: readonly GuardrailEgressCandidateExclusion[];
  readonly replayed: boolean;
  readonly baseZdrRequired: boolean;
  readonly hold: GuardrailEgressHoldHandle;
  readonly alertHandoff: GuardrailEgressAlertHandoffHandle;
}

export interface GuardrailEgressDeniedResult {
  readonly outcome: 'denied';
  readonly httpStatus: 400 | 403 | 409 | 429;
  readonly reasonCode: GuardrailEgressDenialReasonCode;
  readonly exclusions: readonly GuardrailEgressCandidateExclusion[];
  readonly validationErrors?: readonly string[];
  readonly blocking?: GuardrailBudgetBlockingScope;
  readonly storedCache?: StoredCacheDecision;
  readonly alertHandoff?: GuardrailEgressAlertHandoffHandle;
}

export interface GuardrailEgressUnavailableResult {
  readonly outcome: 'unavailable';
  readonly httpStatus: 503;
  readonly reasonCode: GuardrailEgressUnavailableReasonCode;
}

export type GuardrailEgressAdmissionResult =
  | GuardrailEgressAdmittedResult
  | GuardrailEgressDeniedResult
  | GuardrailEgressUnavailableResult;

export interface GuardrailEgressAdmissionInput {
  readonly context: GuardrailContext;
  readonly policyStore: GuardrailEgressPolicyStore;
  readonly evidenceStore?: GuardrailEgressRetentionEvidenceStore;
  readonly candidates: readonly GuardrailEgressCandidate[];
  readonly requestRequireZdr?: boolean;
  readonly storedCache?: StoredCacheOperationRequest | null;
  readonly nowMs: number;
  readonly reservationId: string;
  readonly requestId: string;
  readonly policyVersion?: number;
  readonly requested: GuardrailBudgetRequestAmounts;
  readonly transaction: GuardrailEgressTransaction;
  readonly onAlertHandoff?: (handoff: GuardrailEgressAlertHandoff) => Promise<void> | void;
}

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;

const screeningKeys = new Set([
  'context',
  'policyStore',
  'evidenceStore',
  'candidates',
  'requestRequireZdr',
  'storedCache',
  'nowMs',
]);
const inputKeys = new Set([
  ...screeningKeys,
  'reservationId',
  'requestId',
  'policyVersion',
  'requested',
  'transaction',
  'onAlertHandoff',
]);
const contextKeys = new Set(['orgId', 'principalId', 'keyId', 'routerId', 'accountId']);
const destinationKeys = new Set(['providerKind', 'accountId', 'modelId', 'region']);
const retentionTargetKeys = new Set([
  'providerKind',
  'origin',
  'path',
  'operation',
  'accountId',
  'credentialRevision',
  'upstreamModelId',
  'modelVersion',
  'region',
  'tierOrPlan',
]);
const providerCandidateKeys = new Set(['kind', 'destination', 'retentionTarget']);
const jevCandidateKeys = new Set([
  'kind',
  'auxiliaryKind',
  'sharePrompt',
  'destination',
  'retentionTarget',
]);
const requestedKeys = new Set(['usdMicros', 'tokens', 'requests']);
const storedCacheKeys = new Set(['cacheKind', 'operation']);
const transactionKeys = new Set(['ledger', 'query', 'afterCommit', 'afterRollback']);
const RESERVE_SAVEPOINT_NAME = 'guardrail_egress_reserve';
const dayWindowKeyPattern = /^utc-day:\d{4}-\d{2}-\d{2}$/;
const monthWindowKeyPattern = /^utc-month:\d{4}-\d{2}$/;
const minuteWindowKeyPattern = /^utc-minute:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const SQL_BIGINT_MAX = 9223372036854775807n;
const requiredLedgerMethods = [
  'reserveBudgets',
  'settleReservation',
  'markReservationUnknown',
  'releaseReservation',
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function collectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
  issues: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(`${label} has an unexpected field`);
  }
}

function isIdentifier(value: unknown, maxLength = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= maxLength &&
    !hasControlChars(value) &&
    identifierPattern.test(value)
  );
}

function isExactString(value: unknown, maxLength = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= maxLength &&
    value === value.trim() &&
    !hasControlChars(value)
  );
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isSafeTimestamp(value: unknown): value is number {
  if (!isNonNegativeSafeInteger(value)) return false;
  return Number.isFinite(new Date(value).getTime());
}

function hasFunctionProperty(value: unknown, key: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)[key] === 'function'
  );
}

function validateCandidate(raw: unknown, index: number, issues: string[]): void {
  const label = `candidate[${index}]`;
  if (!isPlainObject(raw)) {
    issues.push(`${label} must be an object`);
    return;
  }
  const kind = raw.kind;
  if (kind !== 'provider' && kind !== 'jev') issues.push(`${label}.kind is invalid`);
  collectUnknownKeys(raw, kind === 'jev' ? jevCandidateKeys : providerCandidateKeys, label, issues);

  if (!isPlainObject(raw.destination)) {
    issues.push(`${label}.destination must be an object`);
  } else {
    collectUnknownKeys(raw.destination, destinationKeys, `${label}.destination`, issues);
    if (!isExactString(raw.destination.providerKind, 128)) {
      issues.push(`${label}.destination.providerKind is invalid`);
    }
    if (!isExactString(raw.destination.accountId, 256)) {
      issues.push(`${label}.destination.accountId is invalid`);
    }
    if (!isExactString(raw.destination.modelId, 512)) {
      issues.push(`${label}.destination.modelId is invalid`);
    }
    if (!isExactString(raw.destination.region, 128)) {
      issues.push(`${label}.destination.region is invalid`);
    }
  }

  if (!isPlainObject(raw.retentionTarget)) {
    issues.push(`${label}.retentionTarget must be an object`);
  } else {
    const target = raw.retentionTarget;
    collectUnknownKeys(target, retentionTargetKeys, `${label}.retentionTarget`, issues);
    if (!isExactString(target.providerKind, 128)) {
      issues.push(`${label}.retentionTarget.providerKind is invalid`);
    }
    if (!isExactString(target.origin, 512)) {
      issues.push(`${label}.retentionTarget.origin is invalid`);
    }
    if (!isExactString(target.path, 512)) {
      issues.push(`${label}.retentionTarget.path is invalid`);
    }
    if (!isExactString(target.operation, 128)) {
      issues.push(`${label}.retentionTarget.operation is invalid`);
    }
    if (!isExactString(target.accountId, 256)) {
      issues.push(`${label}.retentionTarget.accountId is invalid`);
    }
    const credentialRevision = target.credentialRevision;
    if (!isExactString(credentialRevision, 256) && !isNonNegativeSafeInteger(credentialRevision)) {
      issues.push(`${label}.retentionTarget.credentialRevision is invalid`);
    }
    if (!isExactString(target.upstreamModelId, 512)) {
      issues.push(`${label}.retentionTarget.upstreamModelId is invalid`);
    }
    if (target.modelVersion !== null && !isExactString(target.modelVersion, 256)) {
      issues.push(`${label}.retentionTarget.modelVersion is invalid`);
    }
    if (!isExactString(target.region, 128)) {
      issues.push(`${label}.retentionTarget.region is invalid`);
    }
    if (!isExactString(target.tierOrPlan, 256)) {
      issues.push(`${label}.retentionTarget.tierOrPlan is invalid`);
    }
  }

  if (kind === 'jev') {
    const auxiliaryKind = raw.auxiliaryKind;
    if (
      typeof auxiliaryKind !== 'string' ||
      !JEV_AUXILIARY_KINDS.includes(auxiliaryKind as JevAuxiliaryKind)
    ) {
      issues.push(`${label}.auxiliaryKind is invalid`);
    }
    if (raw.sharePrompt !== undefined && typeof raw.sharePrompt !== 'boolean') {
      issues.push(`${label}.sharePrompt must be boolean`);
    }
  }
}

function validateInputEnvelope(raw: unknown, screening = false): readonly string[] {
  if (!isPlainObject(raw)) return ['input must be an object'];
  const issues: string[] = [];
  collectUnknownKeys(raw, screening ? screeningKeys : inputKeys, 'input', issues);

  if (!isPlainObject(raw.context)) {
    issues.push('context must be an object');
  } else {
    collectUnknownKeys(raw.context, contextKeys, 'context', issues);
    for (const field of ['orgId', 'principalId', 'keyId', 'routerId'] as const) {
      if (!isIdentifier(raw.context[field])) issues.push(`context.${field} is invalid`);
    }
    if (raw.context.accountId !== undefined && !isIdentifier(raw.context.accountId)) {
      issues.push('context.accountId is invalid');
    }
  }

  if (!hasFunctionProperty(raw.policyStore, 'loadScopes')) {
    issues.push('policyStore.loadScopes must be a function');
  }
  if (
    raw.evidenceStore !== undefined &&
    !hasFunctionProperty(raw.evidenceStore, 'loadAttestations')
  ) {
    issues.push('evidenceStore.loadAttestations must be a function');
  }

  if (!Array.isArray(raw.candidates)) {
    issues.push('candidates must be an array');
  } else {
    for (let index = 0; index < raw.candidates.length; index++) {
      validateCandidate(raw.candidates[index], index, issues);
    }
  }

  if (raw.requestRequireZdr !== undefined && typeof raw.requestRequireZdr !== 'boolean') {
    issues.push('requestRequireZdr must be boolean');
  }

  if (raw.storedCache !== undefined && raw.storedCache !== null) {
    if (!isPlainObject(raw.storedCache)) {
      issues.push('storedCache must be an object or null');
    } else {
      collectUnknownKeys(raw.storedCache, storedCacheKeys, 'storedCache', issues);
      if (typeof raw.storedCache.cacheKind !== 'string') {
        issues.push('storedCache.cacheKind must be a string');
      }
      if (typeof raw.storedCache.operation !== 'string') {
        issues.push('storedCache.operation must be a string');
      }
    }
  }

  if (!isSafeTimestamp(raw.nowMs)) {
    issues.push('nowMs must be a non-negative safe integer timestamp');
  }
  if (screening) return issues;
  if (!isExactString(raw.reservationId, 256)) {
    issues.push('reservationId must be a non-empty trimmed string');
  }
  if (!isExactString(raw.requestId, 256)) {
    issues.push('requestId must be a non-empty trimmed string');
  }
  if (raw.policyVersion !== undefined && !isPositiveSafeInteger(raw.policyVersion)) {
    issues.push('policyVersion must be an integer >= 1');
  }

  if (!isPlainObject(raw.requested)) {
    issues.push('requested must be an object');
  } else {
    collectUnknownKeys(raw.requested, requestedKeys, 'requested', issues);
    for (const field of ['usdMicros', 'tokens', 'requests'] as const) {
      if (!isNonNegativeSafeInteger(raw.requested[field])) {
        issues.push(`requested.${field} must be a non-negative safe integer`);
      }
    }
  }

  if (!isPlainObject(raw.transaction)) {
    issues.push('transaction must be an object');
  } else {
    collectUnknownKeys(raw.transaction, transactionKeys, 'transaction', issues);
    const ledger = raw.transaction.ledger;
    if (typeof ledger !== 'object' || ledger === null) {
      issues.push('transaction.ledger must be an object');
    } else {
      for (const method of requiredLedgerMethods) {
        if (!hasFunctionProperty(ledger, method)) {
          issues.push(`transaction.ledger.${method} must be a function`);
        }
      }
    }
    if (raw.transaction.query !== undefined && typeof raw.transaction.query !== 'function') {
      issues.push('transaction.query must be a function');
    }
    if (raw.transaction.afterCommit !== undefined) {
      if (typeof raw.transaction.afterCommit !== 'function') {
        issues.push('transaction.afterCommit must be a function');
      }
    }
    if (raw.transaction.afterRollback !== undefined) {
      if (typeof raw.transaction.afterRollback !== 'function') {
        issues.push('transaction.afterRollback must be a function');
      }
    }
  }

  if (raw.onAlertHandoff !== undefined && typeof raw.onAlertHandoff !== 'function') {
    issues.push('onAlertHandoff must be a function');
  }
  return issues;
}

function invalidInput(issues: readonly string[]): GuardrailEgressDeniedResult {
  return {
    outcome: 'denied',
    httpStatus: 400,
    reasonCode: 'invalid_input',
    exclusions: [],
    validationErrors: Object.freeze([...issues]),
  };
}

function unavailable(
  reasonCode: GuardrailEgressUnavailableReasonCode,
): GuardrailEgressUnavailableResult {
  return { outcome: 'unavailable', httpStatus: 503, reasonCode };
}

function safeDestinationField(value: unknown, maxLength: number): string {
  return isIdentifier(value, maxLength) ? value : '<invalid>';
}

function exclusionFor(
  candidate: GuardrailEgressCandidate,
  reasonCode: GuardrailEgressExclusionReasonCode,
): GuardrailEgressCandidateExclusion {
  const destination = candidate.destination;
  const base = {
    candidateKind: candidate.kind,
    providerKind: safeDestinationField(destination.providerKind, 128),
    accountId: safeDestinationField(destination.accountId, 256),
    modelId: safeDestinationField(destination.modelId, 512),
    region: safeDestinationField(destination.region, 128),
    reasonCode,
  };
  return candidate.kind === 'jev' ? { ...base, auxiliaryKind: candidate.auxiliaryKind } : base;
}

function candidateBindingsMatch(candidate: GuardrailEgressCandidate): boolean {
  const { destination, retentionTarget } = candidate;
  return (
    destination.providerKind === retentionTarget.providerKind &&
    destination.accountId === retentionTarget.accountId &&
    destination.region === retentionTarget.region &&
    destination.modelId === retentionTarget.upstreamModelId
  );
}

function selectedFor(candidate: GuardrailEgressCandidate): GuardrailEgressSelectedCandidate {
  const base: GuardrailEgressSelectedCandidate = {
    kind: candidate.kind,
    destination: Object.freeze({ ...candidate.destination }),
  };
  return candidate.kind === 'jev' ? { ...base, auxiliaryKind: candidate.auxiliaryKind } : base;
}

function buildAlertHandoffHandle(
  eventsInput: readonly GuardrailBudgetAlertEvent[],
  onAlertHandoff: ((handoff: GuardrailEgressAlertHandoff) => Promise<void> | void) | undefined,
): GuardrailEgressAlertHandoffHandle {
  const events: readonly GuardrailBudgetAlertEvent[] = Object.freeze(
    eventsInput.map((event) => Object.freeze({ ...event })),
  );
  const dedupKeys: readonly string[] = Object.freeze(events.map((event) => event.dedupKey));
  const handoff: GuardrailEgressAlertHandoff = Object.freeze({ events, dedupKeys });
  let state: 'pending' | 'committed' | 'rolled-back' = 'pending';
  let committed: GuardrailEgressAlertHandoff | null = null;
  return {
    get state(): 'pending' | 'committed' | 'rolled-back' {
      return state;
    },
    events,
    dedupKeys,
    async commit(): Promise<GuardrailEgressAlertHandoff | null> {
      if (state === 'rolled-back') return null;
      if (state === 'committed') return committed;
      state = 'committed';
      committed = handoff;
      if (events.length > 0 && onAlertHandoff !== undefined) {
        await onAlertHandoff(handoff);
      }
      return handoff;
    },
    rollback(): void {
      if (state === 'pending') state = 'rolled-back';
    },
  };
}

function createAlertHandoffHandle(
  result: ReserveBudgetsResult,
  onAlertHandoff: ((handoff: GuardrailEgressAlertHandoff) => Promise<void> | void) | undefined,
): GuardrailEgressAlertHandoffHandle | null {
  const { alerts: rawAlerts, insertedAlertKeys: rawInsertedKeys, replayed } = result;
  if (!Array.isArray(rawAlerts) || !Array.isArray(rawInsertedKeys)) return null;
  const inserted = new Set<string>();
  for (const key of rawInsertedKeys) {
    if (typeof key !== 'string') return null;
    inserted.add(key);
  }
  if (replayed && result.outcome === 'denied') return buildAlertHandoffHandle([], onAlertHandoff);
  const events: GuardrailBudgetAlertEvent[] = [];
  const seen = new Set<string>();
  for (const rawEvent of rawAlerts) {
    let event: GuardrailBudgetAlertEvent;
    try {
      event = validateBudgetAlertEvent(rawEvent);
    } catch {
      return null;
    }
    if (replayed || !inserted.has(event.dedupKey) || seen.has(event.dedupKey)) continue;
    seen.add(event.dedupKey);
    events.push(event);
  }
  return buildAlertHandoffHandle(events, onAlertHandoff);
}

async function registerAlertLifecycle(
  transaction: GuardrailEgressTransaction,
  handoff: GuardrailEgressAlertHandoffHandle,
): Promise<void> {
  if (handoff.events.length === 0) return;
  if (transaction.afterCommit !== undefined) {
    await transaction.afterCommit(async () => {
      await handoff.commit();
    });
  }
  if (transaction.afterRollback !== undefined) {
    await transaction.afterRollback(() => {
      handoff.rollback();
    });
  }
}

// Wrappers may be recreated, but the transaction-bound ledger and executor are stable.
const outstandingSavepoints = new WeakSet<object>();

interface ReserveSavepointState {
  readonly ledger: GuardrailBudgetLedger;
  readonly query: (sql: string) => Promise<unknown>;
  active: boolean;
}

interface ProjectedHoldReservation {
  readonly replayed: boolean;
  readonly reservationId: string;
  readonly requestId: string;
  readonly status: 'held';
  readonly revision: number;
  readonly allocations: readonly GuardrailBudgetAllocation[];
  readonly windowDayKey: string;
  readonly windowMonthKey: string;
}

function isExactNonNegativeInteger(value: unknown): value is GuardrailBudgetExactInteger {
  if (typeof value === 'number') return isNonNegativeSafeInteger(value);
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(value)) return false;
  return BigInt(value) <= SQL_BIGINT_MAX;
}

function isWindowKeyForKind(
  value: unknown,
  windowKind: GuardrailBudgetWindowKind,
): value is string {
  if (typeof value !== 'string') return false;
  const pattern =
    windowKind === 'day'
      ? dayWindowKeyPattern
      : windowKind === 'month'
        ? monthWindowKeyPattern
        : minuteWindowKeyPattern;
  if (!pattern.test(value)) return false;
  const key = value.slice(value.indexOf(':') + 1);
  const iso =
    windowKind === 'month'
      ? `${key}-01T00:00:00Z`
      : windowKind === 'day'
        ? `${key}T00:00:00Z`
        : `${key}:00Z`;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(key);
}

function matchesReservation(
  input: GuardrailEgressAdmissionInput,
  scopes: readonly GuardrailBudgetScope[],
  allocations: readonly GuardrailBudgetAllocation[],
  result: Extract<ReserveBudgetsResult, { outcome: 'reserved' }>,
): boolean {
  try {
    let windowMs = input.nowMs;
    if (result.replayed) {
      // Lane B records the original minute only on minute-scoped allocations.
      const minute = allocations.find((allocation) => allocation.windowKind === 'minute');
      windowMs = Date.parse(
        minute
          ? `${minute.windowKey.slice('utc-minute:'.length)}:00Z`
          : `${result.windowDayKey.slice('utc-day:'.length)}T00:00:00Z`,
      );
    }
    if (
      result.windowDayKey !== utcCalendarDayWindow(windowMs).key ||
      result.windowMonthKey !== utcCalendarMonthWindow(windowMs).key
    )
      return false;
    const requirements = expandBudgetRequirements(scopes, windowMs);
    return (
      requirements.length === allocations.length &&
      requirements.every((requirement, index) => {
        const allocation = allocations[index];
        const amount =
          requirement.metric === 'usd_micros'
            ? input.requested.usdMicros
            : requirement.metric === 'tokens'
              ? input.requested.tokens
              : input.requested.requests;
        return (
          allocation !== undefined &&
          compareBudgetKeys(requirement, allocation) === 0 &&
          allocation.cap === requirement.cap &&
          allocation.amount === amount
        );
      })
    );
  } catch {
    return false;
  }
}

function projectBudgetKey(raw: Record<string, unknown>): {
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly metric: GuardrailBudgetMetric;
  readonly windowKind: GuardrailBudgetWindowKind;
  readonly windowKey: string;
} | null {
  const scopeKind = raw.scopeKind;
  if (
    typeof scopeKind !== 'string' ||
    !GUARDRAIL_SCOPE_KINDS.includes(scopeKind as GuardrailScopeKind)
  ) {
    return null;
  }
  const scopeId = raw.scopeId;
  if (!isIdentifier(scopeId)) return null;
  const metric = raw.metric;
  if (
    typeof metric !== 'string' ||
    !GUARDRAIL_BUDGET_METRICS.includes(metric as GuardrailBudgetMetric)
  ) {
    return null;
  }
  const windowKind = raw.windowKind;
  if (
    typeof windowKind !== 'string' ||
    !GUARDRAIL_BUDGET_WINDOW_KINDS.includes(windowKind as GuardrailBudgetWindowKind)
  ) {
    return null;
  }
  const windowKey = raw.windowKey;
  if (!isWindowKeyForKind(windowKey, windowKind as GuardrailBudgetWindowKind)) return null;
  return {
    scopeKind: scopeKind as GuardrailScopeKind,
    scopeId,
    metric: metric as GuardrailBudgetMetric,
    windowKind: windowKind as GuardrailBudgetWindowKind,
    windowKey,
  };
}

function projectAllocation(raw: unknown): GuardrailBudgetAllocation | null {
  if (!isPlainObject(raw)) return null;
  const key = projectBudgetKey(raw);
  if (key === null) return null;
  const amount = raw.amount;
  const cap = raw.cap;
  if (!isNonNegativeSafeInteger(amount) || !isNonNegativeSafeInteger(cap)) return null;
  return Object.freeze({
    scopeKind: key.scopeKind,
    scopeId: key.scopeId,
    metric: key.metric,
    windowKind: key.windowKind,
    windowKey: key.windowKey,
    amount,
    cap,
  });
}

function projectAllocations(raw: unknown): readonly GuardrailBudgetAllocation[] | null {
  if (!Array.isArray(raw)) return null;
  const allocations: GuardrailBudgetAllocation[] = [];
  for (const entry of raw) {
    const allocation = projectAllocation(entry);
    if (allocation === null) return null;
    allocations.push(allocation);
  }
  return Object.freeze(allocations);
}

function projectBlocking(raw: unknown): GuardrailBudgetBlockingScope | null {
  if (!isPlainObject(raw)) return null;
  const key = projectBudgetKey(raw);
  if (key === null) return null;
  if (
    !isNonNegativeSafeInteger(raw.cap) ||
    !isNonNegativeSafeInteger(raw.requested) ||
    !isNonNegativeSafeInteger(raw.remaining) ||
    !isExactNonNegativeInteger(raw.settled) ||
    !isExactNonNegativeInteger(raw.held) ||
    !isExactNonNegativeInteger(raw.unknownRetained) ||
    !isExactNonNegativeInteger(raw.used) ||
    !isExactNonNegativeInteger(raw.projected)
  ) {
    return null;
  }
  return Object.freeze({
    scopeKind: key.scopeKind,
    scopeId: key.scopeId,
    metric: key.metric,
    windowKind: key.windowKind,
    windowKey: key.windowKey,
    cap: raw.cap,
    settled: raw.settled,
    held: raw.held,
    unknownRetained: raw.unknownRetained,
    used: raw.used,
    requested: raw.requested,
    projected: raw.projected,
    remaining: raw.remaining,
  });
}

async function openReserveSavepoint(
  transaction: GuardrailEgressTransaction,
): Promise<ReserveSavepointState | null | 'failed'> {
  const { ledger, query } = transaction;
  if (outstandingSavepoints.has(ledger) || (query && outstandingSavepoints.has(query)))
    return 'failed';
  if (query === undefined) return null;
  // Claim both identities before the first await so concurrent calls cannot overlap.
  outstandingSavepoints.add(ledger);
  outstandingSavepoints.add(query);
  const savepoint = { ledger, query, active: true };
  try {
    await query(`SAVEPOINT ${RESERVE_SAVEPOINT_NAME}`);
    return savepoint;
  } catch {
    closeReserveSavepoint(savepoint);
    return 'failed';
  }
}

function closeReserveSavepoint(savepoint: ReserveSavepointState): void {
  savepoint.active = false;
  outstandingSavepoints.delete(savepoint.ledger);
  outstandingSavepoints.delete(savepoint.query);
}

async function rollbackReserveSavepoint(
  savepoint: ReserveSavepointState | null | undefined,
): Promise<boolean> {
  if (savepoint === null || savepoint === undefined || !savepoint.active) return true;
  try {
    await savepoint.query(`ROLLBACK TO SAVEPOINT ${RESERVE_SAVEPOINT_NAME}`);
    await savepoint.query(`RELEASE SAVEPOINT ${RESERVE_SAVEPOINT_NAME}`);
    closeReserveSavepoint(savepoint);
    return true;
  } catch {
    return false;
  }
}

async function releaseReserveSavepoint(
  savepoint: ReserveSavepointState | null | undefined,
): Promise<boolean> {
  if (savepoint === null || savepoint === undefined || !savepoint.active) return true;
  try {
    await savepoint.query(`RELEASE SAVEPOINT ${RESERVE_SAVEPOINT_NAME}`);
    closeReserveSavepoint(savepoint);
    return true;
  } catch {
    return false;
  }
}

function createHoldHandle(
  result: ProjectedHoldReservation,
  admissionLedger: GuardrailBudgetLedger,
  alertHandoff: GuardrailEgressAlertHandoffHandle,
  fallbackNowMs: number,
  savepoint: ReserveSavepointState | undefined,
): GuardrailEgressHoldHandle {
  const reservationId = result.reservationId;
  const allocations = result.allocations;
  const windowDayKey = result.windowDayKey;
  const windowMonthKey = result.windowMonthKey;
  let currentStatus: GuardrailReservationStatus = result.status;
  let currentRevision = result.revision;
  let savepointRolledBack: ReservationTransitionResult | null = null;

  return {
    reservationId,
    requestId: result.requestId,
    get status(): GuardrailReservationStatus {
      return currentStatus;
    },
    get revision(): number {
      return currentRevision;
    },
    allocations,
    windowDayKey,
    windowMonthKey,
    alertHandoff,
    commit: () => alertHandoff.commit(),
    async settle(input, ledger) {
      const activeLedger = ledger ?? admissionLedger;
      try {
        const transition =
          input.actualUsdMicros === null || input.actualTokens === null
            ? await activeLedger.markReservationUnknown({
                reservationId,
                expectedRevision: currentRevision,
                markedAtMs: input.settledAtMs,
              })
            : await activeLedger.settleReservation({
                reservationId,
                expectedRevision: currentRevision,
                actualUsdMicros: input.actualUsdMicros,
                actualTokens: input.actualTokens,
                settledAtMs: input.settledAtMs,
              });
        if (transition.ok) {
          currentStatus = transition.status;
          currentRevision = transition.revision;
        }
        return transition;
      } catch (error) {
        if (error instanceof GuardrailBudgetValidationError) {
          return { ok: false, reservationId, reasonCode: 'invalid_input' };
        }
        throw error;
      }
    },
    async markUnknown(markedAtMs, ledger) {
      const activeLedger = ledger ?? admissionLedger;
      try {
        const transition = await activeLedger.markReservationUnknown({
          reservationId,
          expectedRevision: currentRevision,
          markedAtMs,
        });
        if (transition.ok) {
          currentStatus = transition.status;
          currentRevision = transition.revision;
        }
        return transition;
      } catch (error) {
        if (error instanceof GuardrailBudgetValidationError) {
          return { ok: false, reservationId, reasonCode: 'invalid_input' };
        }
        throw error;
      }
    },
    async rollback(input = {}, ledger) {
      const usingAdmissionLedger = ledger === undefined || ledger === admissionLedger;
      if (usingAdmissionLedger) {
        if (savepointRolledBack !== null) return savepointRolledBack;
        if (currentStatus === 'held') {
          if (
            result.replayed ||
            savepoint === undefined ||
            !savepoint.active ||
            alertHandoff.state !== 'pending'
          ) {
            return { ok: false, reservationId, reasonCode: 'invalid_state' };
          }
          const rolled = await rollbackReserveSavepoint(savepoint);
          if (!rolled) {
            return { ok: false, reservationId, reasonCode: 'invalid_state' };
          }
          alertHandoff.rollback();
          currentStatus = 'released';
          const resultValue: ReservationTransitionResult = {
            ok: true,
            reservationId,
            status: 'released',
            revision: currentRevision,
            replayed: false,
            settledUsdMicros: null,
            settledTokens: null,
            windowDayKey,
            windowMonthKey,
          };
          savepointRolledBack = resultValue;
          return resultValue;
        }
      }
      const activeLedger = ledger ?? admissionLedger;
      const reason = input.reason ?? 'guardrail_egress_rollback';
      const releasedAtMs = input.releasedAtMs ?? fallbackNowMs;
      try {
        const transition = await activeLedger.releaseReservation({
          reservationId,
          expectedRevision: currentRevision,
          reason,
          releasedAtMs,
        });
        if (transition.ok) {
          alertHandoff.rollback();
          currentStatus = transition.status;
          currentRevision = transition.revision;
        }
        return transition;
      } catch (error) {
        if (error instanceof GuardrailBudgetValidationError) {
          return { ok: false, reservationId, reasonCode: 'invalid_input' };
        }
        throw error;
      }
    },
  };
}

async function bestEffortRelease(
  ledger: GuardrailBudgetLedger,
  reservationId: string,
  nowMs: number,
): Promise<void> {
  try {
    await ledger.releaseReservation({
      reservationId,
      reason: 'guardrail_egress_adapter_failure',
      releasedAtMs: nowMs,
    });
  } catch {
    // The caller will roll back the transaction; preserve the fail-closed result.
  }
}

async function abandonReservation(
  transaction: GuardrailEgressTransaction,
  reservationId: string,
  nowMs: number,
  savepoint: ReserveSavepointState | null,
  replayed = false,
): Promise<void> {
  if (savepoint?.active) {
    const rolled = await rollbackReserveSavepoint(savepoint);
    if (rolled) return;
  }
  if (!replayed) await bestEffortRelease(transaction.ledger, reservationId, nowMs);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function buildBudgetScopes(
  scopes: readonly GuardrailScope[],
  policy: GuardrailPolicyResult,
): GuardrailBudgetScope[] {
  const matchedKeys = new Set(
    policy.matchedScopes.map((entry) => `${entry.scopeKind}\u0000${entry.scopeId}`),
  );
  const threshold = policy.effectiveCaps?.alertThresholdPercent ?? null;
  const budgetScopes: GuardrailBudgetScope[] = [];
  for (const scope of scopes) {
    if (!matchedKeys.has(`${scope.scopeKind}\u0000${scope.scopeId}`)) continue;
    const hasCap =
      scope.dailyUsdMicros != null ||
      scope.monthlyUsdMicros != null ||
      scope.dailyTokens != null ||
      scope.monthlyTokens != null ||
      scope.requestsPerMinute != null ||
      scope.requestsPerDay != null;
    if (!hasCap) continue;
    budgetScopes.push({
      scopeKind: scope.scopeKind,
      scopeId: scope.scopeId,
      ...(scope.dailyUsdMicros == null ? {} : { dailyUsdMicros: scope.dailyUsdMicros }),
      ...(scope.monthlyUsdMicros == null ? {} : { monthlyUsdMicros: scope.monthlyUsdMicros }),
      ...(scope.dailyTokens == null ? {} : { dailyTokens: scope.dailyTokens }),
      ...(scope.monthlyTokens == null ? {} : { monthlyTokens: scope.monthlyTokens }),
      ...(scope.requestsPerMinute == null ? {} : { requestsPerMinute: scope.requestsPerMinute }),
      ...(scope.requestsPerDay == null ? {} : { requestsPerDay: scope.requestsPerDay }),
      ...(threshold === null ? {} : { alertThresholdPercent: threshold }),
    });
  }
  budgetScopes.sort(
    (left, right) =>
      compareText(left.scopeKind, right.scopeKind) || compareText(left.scopeId, right.scopeId),
  );
  return budgetScopes;
}

type EvidenceLoadResult =
  | {
      readonly kind: 'ok';
      readonly attestations: readonly RetentionAttestation[] | null | undefined;
    }
  | { readonly kind: 'unavailable' };

async function loadRetentionEvidence(
  store: GuardrailEgressRetentionEvidenceStore | undefined,
  target: RetentionTarget,
): Promise<EvidenceLoadResult> {
  if (store === undefined) return { kind: 'unavailable' };
  try {
    const attestations = await store.loadAttestations(target);
    return { kind: 'ok', attestations };
  } catch {
    return { kind: 'unavailable' };
  }
}

function emptyEligibleReason(
  exclusions: readonly GuardrailEgressCandidateExclusion[],
): GuardrailEgressDenialReasonCode {
  const first = exclusions[0];
  if (first === undefined) return 'empty_eligible_set';
  return exclusions.every((entry) => entry.reasonCode === first.reasonCode)
    ? first.reasonCode
    : 'empty_eligible_set';
}

export type GuardrailScreenInput = Pick<
  GuardrailEgressAdmissionInput,
  | 'context'
  | 'policyStore'
  | 'evidenceStore'
  | 'requestRequireZdr'
  | 'storedCache'
  | 'nowMs'
  | 'candidates'
>;
interface EligibleCandidate {
  readonly selectedCandidateIndex: number;
  readonly selected: GuardrailEgressSelectedCandidate;
  readonly policy: GuardrailPolicyResult;
  readonly retention: RetentionEligibility;
}
type ScreeningResult =
  | GuardrailEgressDeniedResult
  | GuardrailEgressUnavailableResult
  | {
      readonly outcome: 'eligible';
      readonly candidates: readonly EligibleCandidate[];
      readonly exclusions: readonly GuardrailEgressCandidateExclusion[];
      readonly scopes: readonly GuardrailScope[];
      readonly basePolicy: GuardrailPolicyResult;
    };

/** Read-only shortlist pass. Admission repeats this check at the transaction boundary. */
export async function screenGuardrailEgress(input: GuardrailScreenInput): Promise<ScreeningResult> {
  return evaluateEgress(input, true);
}

async function evaluateEgress(
  input: GuardrailScreenInput,
  screening: boolean,
): Promise<ScreeningResult> {
  const validationIssues = validateInputEnvelope(input, screening);
  if (validationIssues.length > 0) return invalidInput(validationIssues);

  let rawScopes: unknown;
  try {
    rawScopes = await input.policyStore.loadScopes(input.context);
  } catch {
    return unavailable('policy_store_unavailable');
  }
  if (!Array.isArray(rawScopes)) return unavailable('policy_store_unavailable');

  let scopes: readonly GuardrailScope[];
  try {
    scopes = validateGuardrailScopes(rawScopes);
  } catch (error) {
    if (error instanceof GuardrailPolicyValidationError) {
      return {
        outcome: 'denied',
        httpStatus: 403,
        reasonCode: 'invalid_policy',
        exclusions: [],
        validationErrors: Object.freeze(['Stored guardrail policy is invalid.']),
      };
    }
    return unavailable('policy_store_unavailable');
  }

  const requestRequireZdr = input.requestRequireZdr === true;
  const basePolicy = evaluateGuardrailPolicy({
    scopes,
    context: input.context,
    requestRequireZdr,
    nowMs: input.nowMs,
  });
  if (basePolicy.decision === 'deny') {
    return {
      outcome: 'denied',
      httpStatus: 403,
      reasonCode: basePolicy.reasonCode,
      exclusions: [],
      validationErrors: Object.freeze([...basePolicy.validationErrors]),
    };
  }

  let storedCacheDecision: StoredCacheDecision | undefined;
  if (input.storedCache !== undefined && input.storedCache !== null) {
    storedCacheDecision = isStoredCacheOperationAllowedUnderZdr(input.storedCache);
    if (storedCacheDecision.reasonCode === 'invalid_cache_operation') {
      return {
        outcome: 'denied',
        httpStatus: 403,
        reasonCode: storedCacheDecision.reasonCode,
        exclusions: [],
        storedCache: Object.freeze({ ...storedCacheDecision }),
      };
    }
    if (basePolicy.effectiveZdrRequired) {
      return {
        outcome: 'denied',
        httpStatus: 403,
        reasonCode: storedCacheDecision.reasonCode,
        exclusions: [],
        storedCache: Object.freeze({ ...storedCacheDecision }),
      };
    }
  }

  if (input.candidates.length === 0) {
    return {
      outcome: 'denied',
      httpStatus: 403,
      reasonCode: 'empty_eligible_set',
      exclusions: [],
    };
  }

  const exclusions: GuardrailEgressCandidateExclusion[] = [];
  const eligible: EligibleCandidate[] = [];

  let candidateIndex = 0;
  for (const candidate of input.candidates) {
    const currentCandidateIndex = candidateIndex;
    candidateIndex += 1;
    const policy = evaluateGuardrailPolicy({
      scopes,
      context: input.context,
      destination: candidate.destination,
      requestRequireZdr,
      nowMs: input.nowMs,
    });
    if (policy.decision === 'deny') {
      if (
        policy.reasonCode === 'invalid_policy' ||
        policy.reasonCode === 'invalid_context' ||
        policy.reasonCode === 'invalid_input'
      ) {
        return {
          outcome: 'denied',
          httpStatus: 403,
          reasonCode: policy.reasonCode,
          exclusions: Object.freeze([...exclusions]),
          validationErrors: Object.freeze([...policy.validationErrors]),
        };
      }
      exclusions.push(exclusionFor(candidate, policy.reasonCode));
      continue;
    }

    if (!candidateBindingsMatch(candidate)) {
      exclusions.push(exclusionFor(candidate, 'candidate_target_mismatch'));
      continue;
    }

    if (storedCacheDecision !== undefined && policy.effectiveZdrRequired) {
      exclusions.push(exclusionFor(candidate, storedCacheDecision.reasonCode));
      continue;
    }

    let retention: RetentionEligibility;
    if (policy.effectiveZdrRequired) {
      const loaded = await loadRetentionEvidence(input.evidenceStore, candidate.retentionTarget);
      if (loaded.kind === 'unavailable') return unavailable('evidence_store_unavailable');
      const attestations = loaded.attestations;
      if (candidate.kind === 'jev') {
        const allowed = isJevAllowedUnderZdr(candidate.retentionTarget, attestations, {
          nowMs: input.nowMs,
          sharePrompt: candidate.sharePrompt === true,
          auxiliaryKind: candidate.auxiliaryKind,
        });
        const eligibility = evaluateRetentionEligibility(candidate.retentionTarget, attestations, {
          nowMs: input.nowMs,
          requireZdr: true,
          auxiliaryKind: candidate.auxiliaryKind,
        });
        if (
          !allowed ||
          !eligibility.allowed ||
          eligibility.reasonCode !== 'zdr_verified' ||
          !eligibility.zdrVerified
        ) {
          exclusions.push(exclusionFor(candidate, eligibility.reasonCode));
          continue;
        }
        retention = eligibility;
      } else {
        const eligibility = evaluateRetentionEligibility(candidate.retentionTarget, attestations, {
          nowMs: input.nowMs,
          requireZdr: true,
        });
        if (
          !eligibility.allowed ||
          eligibility.reasonCode !== 'zdr_verified' ||
          !eligibility.zdrVerified
        ) {
          exclusions.push(exclusionFor(candidate, eligibility.reasonCode));
          continue;
        }
        retention = eligibility;
      }
    } else {
      const eligibility = evaluateRetentionEligibility(candidate.retentionTarget, undefined, {
        nowMs: input.nowMs,
        requireZdr: false,
      });
      if (!eligibility.allowed) {
        exclusions.push(exclusionFor(candidate, eligibility.reasonCode));
        continue;
      }
      retention = eligibility;
    }

    eligible.push({
      selectedCandidateIndex: currentCandidateIndex,
      selected: selectedFor(candidate),
      policy,
      retention,
    });
    if (!screening) break;
  }

  if (eligible.length === 0) {
    return {
      outcome: 'denied',
      httpStatus: 403,
      reasonCode: emptyEligibleReason(exclusions),
      exclusions: Object.freeze([...exclusions]),
    };
  }

  return { outcome: 'eligible', candidates: eligible, exclusions, scopes, basePolicy };
}

export async function admitGuardrailEgress(
  input: GuardrailEgressAdmissionInput,
): Promise<GuardrailEgressAdmissionResult> {
  const screened = await evaluateEgress(input, false);
  if (screened.outcome !== 'eligible') return screened;
  const { scopes, exclusions } = screened;
  const eligible = screened.candidates[0];
  if (!eligible) return invalidInput(['Missing candidate']);
  const budgetScopes = buildBudgetScopes(scopes, eligible.policy);
  const policyVersion = input.policyVersion ?? 1;
  const openedSavepoint = await openReserveSavepoint(input.transaction);
  if (openedSavepoint === 'failed') return unavailable('budget_ledger_unavailable');
  const savepoint = openedSavepoint;
  let reserveResult: ReserveBudgetsResult;
  try {
    reserveResult = await input.transaction.ledger.reserveBudgets({
      reservationId: input.reservationId,
      requestId: input.requestId,
      orgId: input.context.orgId,
      nowMs: input.nowMs,
      policyVersion,
      scopes: budgetScopes,
      requested: {
        usdMicros: input.requested.usdMicros,
        tokens: input.requested.tokens,
        requests: input.requested.requests,
      },
    });
  } catch (error) {
    if (savepoint !== null) {
      const rolled = await rollbackReserveSavepoint(savepoint);
      if (!rolled) return unavailable('budget_ledger_unavailable');
    }
    if (error instanceof GuardrailBudgetValidationError) return invalidInput(error.issues);
    return unavailable('budget_ledger_unavailable');
  }

  if (!isPlainObject(reserveResult)) {
    await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
    return unavailable('budget_ledger_unavailable');
  }

  if (reserveResult.outcome === 'reserved') {
    const replayed = reserveResult.replayed;
    const status = reserveResult.status;
    const validStatus =
      status === 'held' ||
      (replayed === true &&
        (status === 'settled' || status === 'released' || status === 'unknown_retained'));
    const malformed =
      typeof replayed !== 'boolean' ||
      !validStatus ||
      reserveResult.reservationId !== input.reservationId ||
      reserveResult.requestId !== input.requestId ||
      !isPositiveSafeInteger(reserveResult.revision) ||
      !isWindowKeyForKind(reserveResult.windowDayKey, 'day') ||
      !isWindowKeyForKind(reserveResult.windowMonthKey, 'month');
    const allocations = projectAllocations(reserveResult.allocations);
    if (
      malformed ||
      allocations === null ||
      !matchesReservation(input, budgetScopes, allocations, reserveResult)
    ) {
      await abandonReservation(
        input.transaction,
        input.reservationId,
        input.nowMs,
        savepoint,
        replayed,
      );
      return unavailable('budget_ledger_unavailable');
    }
    const alertHandoff = createAlertHandoffHandle(reserveResult, input.onAlertHandoff);
    if (alertHandoff === null) {
      await abandonReservation(
        input.transaction,
        input.reservationId,
        input.nowMs,
        savepoint,
        replayed,
      );
      return unavailable('budget_ledger_unavailable');
    }
    if (replayed) {
      if (!(await releaseReserveSavepoint(savepoint))) {
        await rollbackReserveSavepoint(savepoint);
        return unavailable('budget_ledger_unavailable');
      }
      if (status !== 'held') {
        return {
          outcome: 'denied',
          httpStatus: 409,
          reasonCode: 'reservation_conflict',
          exclusions: Object.freeze([...exclusions]),
        };
      }
    }
    const hold = createHoldHandle(
      {
        replayed,
        reservationId: reserveResult.reservationId,
        requestId: reserveResult.requestId,
        status: 'held',
        revision: reserveResult.revision,
        allocations,
        windowDayKey: reserveResult.windowDayKey,
        windowMonthKey: reserveResult.windowMonthKey,
      },
      input.transaction.ledger,
      alertHandoff,
      input.nowMs,
      savepoint === null ? undefined : savepoint,
    );
    try {
      await registerAlertLifecycle(input.transaction, alertHandoff);
    } catch {
      alertHandoff.rollback();
      await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
      return unavailable('budget_ledger_unavailable');
    }
    return {
      outcome: 'admitted',
      replayed,
      baseZdrRequired: screened.basePolicy.effectiveZdrRequired,
      httpStatus: 200,
      selectedCandidateIndex: eligible.selectedCandidateIndex,
      selected: eligible.selected,
      policy: eligible.policy,
      retention: eligible.retention,
      exclusions: Object.freeze([...exclusions]),
      hold,
      alertHandoff,
    };
  }

  if (reserveResult.outcome === 'denied') {
    const budgetReasonCode = reserveResult.reasonCode;
    if (budgetReasonCode !== 'budget_exceeded' && budgetReasonCode !== 'reservation_conflict') {
      await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
      return unavailable('budget_ledger_unavailable');
    }
    const malformed =
      reserveResult.reservationId !== input.reservationId ||
      typeof reserveResult.replayed !== 'boolean' ||
      !Array.isArray(reserveResult.alerts) ||
      !Array.isArray(reserveResult.insertedAlertKeys);
    if (malformed) {
      await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
      return unavailable('budget_ledger_unavailable');
    }
    let projectedBlocking: GuardrailBudgetBlockingScope | undefined;
    if (budgetReasonCode === 'budget_exceeded') {
      const projected = projectBlocking(reserveResult.blocking);
      if (projected === null) {
        await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
        return unavailable('budget_ledger_unavailable');
      }
      projectedBlocking = projected;
    }
    const alertHandoff = createAlertHandoffHandle(reserveResult, input.onAlertHandoff);
    if (alertHandoff === null) {
      await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
      return unavailable('budget_ledger_unavailable');
    }
    try {
      await registerAlertLifecycle(input.transaction, alertHandoff);
    } catch {
      alertHandoff.rollback();
      await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
      return unavailable('budget_ledger_unavailable');
    }
    const released = await releaseReserveSavepoint(savepoint);
    if (!released) {
      alertHandoff.rollback();
      await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
      return unavailable('budget_ledger_unavailable');
    }
    return {
      outcome: 'denied',
      httpStatus: budgetReasonCode === 'budget_exceeded' ? 429 : 409,
      reasonCode: budgetReasonCode,
      exclusions: Object.freeze([...exclusions]),
      ...(projectedBlocking === undefined ? {} : { blocking: projectedBlocking }),
      alertHandoff,
    };
  }

  await abandonReservation(input.transaction, input.reservationId, input.nowMs, savepoint);
  return unavailable('budget_ledger_unavailable');
}
