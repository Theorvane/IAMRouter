/**
 * Shared UTC calendar guardrail budget ledger for scoped holds and settlements.
 *
 * All monetary values are integer micro-USD and token/request counts are exact
 * integers (bigint counters, safe integer inputs). Requirements are ordered lexicographically by
 * (scopeKind, scopeId, windowKind, windowKey, metric) before transaction-scoped
 * advisory locks, row locks or counter updates, guaranteeing deadlock-free atomic
 * multi-scope reservations. Unknown liabilities stay retained across rollover.
 */

import { createHash } from 'node:crypto';
import {
  GUARDRAIL_SCOPE_KINDS,
  type GuardrailScope,
  type GuardrailScopeKind,
  type GuardrailWindow,
  HARD_LIMIT_PERCENT,
  retainUnsettledHoldsAcrossRollover,
  utcCalendarDayWindow,
  utcCalendarMonthWindow,
} from '../policy/guardrail-policy.ts';
import {
  encodeBudgetAlertDedupKey,
  evaluateAndBuildAlerts,
  GUARDRAIL_BUDGET_METRICS,
  GUARDRAIL_BUDGET_WINDOW_KINDS,
  type GuardrailBudgetAlertEvaluationInput,
  type GuardrailBudgetAlertEvent,
  type GuardrailBudgetExactInteger,
  type GuardrailBudgetMetric,
  type GuardrailBudgetWindowKind,
  recordBudgetAlertIfNew,
  validateBudgetAlertEvent,
} from './guardrail-alerts.ts';

export type {
  BudgetAlertDedupKeyInput,
  GuardrailBudgetAlertEvaluationInput,
  GuardrailBudgetAlertEvent,
  GuardrailBudgetAlertKind,
  GuardrailBudgetExactInteger,
  GuardrailBudgetMetric,
  GuardrailBudgetWindowKind,
} from './guardrail-alerts.ts';
export {
  encodeBudgetAlertDedupKey,
  encodeLengthDelimitedKey,
  evaluateAndBuildAlerts,
  evaluateBudgetAlert,
  GUARDRAIL_BUDGET_METRICS,
  GUARDRAIL_BUDGET_WINDOW_KINDS,
  GuardrailBudgetAlertValidationError,
  recordBudgetAlertIfNew,
  validateBudgetAlertEvent,
} from './guardrail-alerts.ts';

export type GuardrailReservationStatus =
  | 'held'
  | 'settled'
  | 'released'
  | 'unknown_retained'
  | 'denied';

export interface GuardrailBudgetScope
  extends Pick<
    GuardrailScope,
    | 'scopeKind'
    | 'scopeId'
    | 'dailyUsdMicros'
    | 'monthlyUsdMicros'
    | 'dailyTokens'
    | 'monthlyTokens'
    | 'requestsPerMinute'
    | 'requestsPerDay'
    | 'alertThresholdPercent'
  > {
  readonly version?: number;
  readonly generation?: number;
}

export interface GuardrailBudgetRequestAmounts {
  readonly usdMicros: number;
  readonly tokens: number;
  readonly requests: number;
}

export interface GuardrailBudgetKey {
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly metric: GuardrailBudgetMetric;
  readonly windowKind: GuardrailBudgetWindowKind;
  readonly windowKey: string;
}

export interface GuardrailBudgetRequirement extends GuardrailBudgetKey {
  readonly cap: number;
  readonly alertThresholdPercent: number;
}

export interface GuardrailBudgetAllocation extends GuardrailBudgetKey {
  readonly amount: number;
  readonly cap: number;
}

export interface GuardrailBudgetBlockingScope extends GuardrailBudgetKey {
  readonly cap: number;
  readonly settled: GuardrailBudgetExactInteger;
  readonly held: GuardrailBudgetExactInteger;
  readonly unknownRetained: GuardrailBudgetExactInteger;
  readonly used: GuardrailBudgetExactInteger;
  readonly requested: number;
  readonly projected: GuardrailBudgetExactInteger;
  readonly remaining: number;
}

export interface ReserveBudgetsInput {
  readonly reservationId: string;
  readonly requestId: string;
  readonly orgId?: string;
  readonly nowMs: number;
  readonly policyVersion?: number;
  readonly scopes: readonly GuardrailBudgetScope[];
  readonly requested: GuardrailBudgetRequestAmounts;
}

export type ReserveBudgetsResult =
  | {
      readonly outcome: 'reserved';
      readonly reservationId: string;
      readonly requestId: string;
      readonly replayed: boolean;
      readonly status: GuardrailReservationStatus;
      readonly revision: number;
      readonly windowDayKey: string;
      readonly windowMonthKey: string;
      readonly allocations: readonly GuardrailBudgetAllocation[];
      readonly alerts: readonly GuardrailBudgetAlertEvent[];
      readonly insertedAlertKeys: readonly string[];
    }
  | {
      readonly outcome: 'denied';
      readonly reasonCode: 'budget_exceeded' | 'reservation_conflict';
      readonly reservationId: string;
      readonly replayed: boolean;
      readonly blocking?: GuardrailBudgetBlockingScope;
      readonly alerts: readonly GuardrailBudgetAlertEvent[];
      readonly insertedAlertKeys: readonly string[];
    };

export interface ReservationTransitionBase {
  readonly reservationId: string;
  readonly expectedRevision?: number;
}

export interface SettleReservationInput extends ReservationTransitionBase {
  readonly actualUsdMicros: number | null;
  readonly actualTokens: number | null;
  readonly settledAtMs: number;
}

export interface MarkReservationUnknownInput extends ReservationTransitionBase {
  readonly markedAtMs: number;
}

export interface ReleaseReservationInput extends ReservationTransitionBase {
  readonly reason: string;
  readonly releasedAtMs: number;
}

export interface ReconcileUnknownReservationInput extends ReservationTransitionBase {
  readonly authoritativeUsdMicros: number | null;
  readonly authoritativeTokens: number | null;
  readonly reconciledBy: string;
  readonly reconciledAtMs: number;
  readonly reason?: string;
}

export type ReservationTransitionFailureReason =
  | 'reservation_not_found'
  | 'reservation_conflict'
  | 'invalid_state'
  | 'revision_conflict'
  | 'invalid_input';

export type ReservationTransitionResult =
  | {
      readonly ok: true;
      readonly reservationId: string;
      readonly status: GuardrailReservationStatus;
      readonly revision: number;
      readonly replayed: boolean;
      readonly settledUsdMicros: number | null;
      readonly settledTokens: number | null;
      readonly windowDayKey: string;
      readonly windowMonthKey: string;
    }
  | {
      readonly ok: false;
      readonly reservationId: string;
      readonly reasonCode: ReservationTransitionFailureReason;
      readonly currentStatus?: GuardrailReservationStatus;
    };

export interface GuardrailBudgetWindowState extends GuardrailBudgetKey {
  readonly settled: GuardrailBudgetExactInteger;
  readonly held: GuardrailBudgetExactInteger;
  readonly unknownRetained: GuardrailBudgetExactInteger;
  readonly revision: number;
  readonly updatedAtMs: number;
}

export interface GuardrailBudgetReservationRecord {
  readonly reservationId: string;
  readonly requestId: string;
  readonly status: GuardrailReservationStatus;
  readonly orgId: string | null;
  readonly requested: GuardrailBudgetRequestAmounts;
  readonly allocations: readonly GuardrailBudgetAllocation[];
  readonly settledUsdMicros: number | null;
  readonly settledTokens: number | null;
  readonly windowDayKey: string;
  readonly windowMonthKey: string;
  readonly payloadDigest: string;
  readonly revision: number;
  readonly reconciliationReason: string | null;
  readonly reconciledBy: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface GuardrailBudgetOutstandingReservation {
  readonly reservationId: string;
  readonly requestId: string;
  readonly status: 'held' | 'unknown_retained';
  readonly requested: GuardrailBudgetRequestAmounts;
  readonly allocations: readonly GuardrailBudgetAllocation[];
  readonly windowDayKey: string;
  readonly windowMonthKey: string;
  readonly revision: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly carriedAcrossRollover: boolean;
}

export interface OutstandingBudgetSummaryOptions {
  readonly nowMs?: number;
  readonly scopeKind?: GuardrailScopeKind;
  readonly scopeId?: string;
  readonly metric?: GuardrailBudgetMetric;
  readonly includeSettled?: boolean;
}

export interface OutstandingBudgetSummary {
  readonly windows: readonly (GuardrailBudgetWindowState & {
    readonly carriedAcrossRollover: boolean;
  })[];
  readonly reservations: readonly GuardrailBudgetOutstandingReservation[];
  readonly totals: {
    readonly settled: GuardrailBudgetExactInteger;
    readonly held: GuardrailBudgetExactInteger;
    readonly unknownRetained: GuardrailBudgetExactInteger;
    readonly outstanding: GuardrailBudgetExactInteger;
  };
  readonly carriedAcrossRollover: {
    readonly held: GuardrailBudgetExactInteger;
    readonly unknownRetained: GuardrailBudgetExactInteger;
  };
}

export interface GuardrailBudgetQueryable {
  query(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: readonly unknown[]; readonly command?: string }>;
}

export interface GuardrailBudgetSqlClient extends GuardrailBudgetQueryable {
  transaction?<T>(work: (tx: GuardrailBudgetQueryable) => Promise<T>): Promise<T>;
}

export interface GuardrailBudgetLedger {
  reserveBudgets(input: ReserveBudgetsInput): Promise<ReserveBudgetsResult>;
  settleReservation(input: SettleReservationInput): Promise<ReservationTransitionResult>;
  markReservationUnknown(input: MarkReservationUnknownInput): Promise<ReservationTransitionResult>;
  releaseReservation(input: ReleaseReservationInput): Promise<ReservationTransitionResult>;
  reconcileUnknownReservation(
    input: ReconcileUnknownReservationInput,
  ): Promise<ReservationTransitionResult>;
  getReservation(reservationId: string): Promise<GuardrailBudgetReservationRecord | null>;
  getWindowState(key: GuardrailBudgetKey): Promise<GuardrailBudgetWindowState | null>;
  summarizeOutstanding(
    options?: OutstandingBudgetSummaryOptions,
  ): Promise<OutstandingBudgetSummary>;
  recordBudgetAlertIfNew(event: GuardrailBudgetAlertEvent): Promise<{ readonly inserted: boolean }>;
}

export interface GuardrailBudgetStore extends GuardrailBudgetLedger {
  transaction<T>(work: (ledger: GuardrailBudgetLedger) => Promise<T>): Promise<T>;
}

export class GuardrailBudgetValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues[0] ?? 'Invalid guardrail budget input');
    this.name = 'GuardrailBudgetValidationError';
    this.issues = Object.freeze([...issues]);
  }
}

export class GuardrailBudgetAdapterError extends Error {
  constructor() {
    super('Guardrail budget ledger unavailable or malformed');
    this.name = 'GuardrailBudgetAdapterError';
  }
}

const CAP_SPECS = [
  { field: 'dailyUsdMicros', metric: 'usd_micros', windowKind: 'day', minimum: 0 },
  { field: 'monthlyUsdMicros', metric: 'usd_micros', windowKind: 'month', minimum: 0 },
  { field: 'dailyTokens', metric: 'tokens', windowKind: 'day', minimum: 0 },
  { field: 'monthlyTokens', metric: 'tokens', windowKind: 'month', minimum: 0 },
  { field: 'requestsPerMinute', metric: 'requests_minute', windowKind: 'minute', minimum: 1 },
  { field: 'requestsPerDay', metric: 'requests_day', windowKind: 'day', minimum: 1 },
] as const;

type CapField = (typeof CAP_SPECS)[number]['field'];

const scopeKeys = new Set<string>([
  'scopeKind',
  'scopeId',
  'version',
  'generation',
  'alertThresholdPercent',
  ...CAP_SPECS.map((spec) => spec.field),
]);

const reserveInputKeys = new Set([
  'reservationId',
  'requestId',
  'orgId',
  'nowMs',
  'policyVersion',
  'scopes',
  'requested',
]);

const requestedKeys = new Set(['usdMicros', 'tokens', 'requests']);
const transitionBaseKeys = new Set(['reservationId', 'expectedRevision']);
const settleInputKeys = new Set([
  ...transitionBaseKeys,
  'actualUsdMicros',
  'actualTokens',
  'settledAtMs',
]);
const markUnknownInputKeys = new Set([...transitionBaseKeys, 'markedAtMs']);
const releaseInputKeys = new Set([...transitionBaseKeys, 'reason', 'releasedAtMs']);
const reconcileInputKeys = new Set([
  ...transitionBaseKeys,
  'authoritativeUsdMicros',
  'authoritativeTokens',
  'reconciledBy',
  'reconciledAtMs',
  'reason',
]);
const budgetKeyFields = new Set(['scopeKind', 'scopeId', 'metric', 'windowKind', 'windowKey']);
const summaryOptionKeys = new Set(['nowMs', 'scopeKind', 'scopeId', 'metric', 'includeSettled']);

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;
const minuteWindowKeyPattern = /^utc-minute:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const dayWindowKeyPattern = /^utc-day:\d{4}-\d{2}-\d{2}$/;
const monthWindowKeyPattern = /^utc-month:\d{4}-\d{2}$/;

interface CanonicalBudgetScope {
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly caps: Readonly<Partial<Record<CapField, number>>>;
  readonly alertThresholdPercent: number | null;
}

interface StoredReservationPayload {
  readonly version: 1;
  readonly orgId: string | null;
  readonly requested: GuardrailBudgetRequestAmounts;
  readonly scopes: readonly CanonicalBudgetScope[];
  readonly allocations: readonly GuardrailBudgetAllocation[];
}

interface StoredDenialOutcome {
  readonly reasonCode: 'budget_exceeded';
  readonly blocking: GuardrailBudgetBlockingScope;
  readonly alerts: readonly GuardrailBudgetAlertEvent[];
  readonly insertedAlertKeys: readonly string[];
}

interface TransitionDescriptor {
  readonly kind: 'settle' | 'mark_unknown' | 'release' | 'reconcile';
  readonly payload: Record<string, unknown>;
  readonly digest: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isExactString(
  value: unknown,
  maxLength: number,
  options: { readonly allowLeadingDigit?: boolean } = {},
): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value !== value.trim() ||
    hasControlChars(value)
  ) {
    return false;
  }
  if (options.allowLeadingDigit === false) return identifierPattern.test(value);
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && identifierPattern.test(value);
}

function isScopeKind(value: unknown): value is GuardrailScopeKind {
  return typeof value === 'string' && (GUARDRAIL_SCOPE_KINDS as readonly string[]).includes(value);
}

function isMetric(value: unknown): value is GuardrailBudgetMetric {
  return (
    typeof value === 'string' && (GUARDRAIL_BUDGET_METRICS as readonly string[]).includes(value)
  );
}

function isWindowKind(value: unknown): value is GuardrailBudgetWindowKind {
  return (
    typeof value === 'string' &&
    (GUARDRAIL_BUDGET_WINDOW_KINDS as readonly string[]).includes(value)
  );
}

function isWindowKeyFor(value: unknown, kind: GuardrailBudgetWindowKind): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false;
  if (kind === 'day') return dayWindowKeyPattern.test(value);
  if (kind === 'month') return monthWindowKeyPattern.test(value);
  return minuteWindowKeyPattern.test(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isSafeTimestamp(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return false;
  return Number.isFinite(new Date(value).getTime());
}

function collectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
  issues: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      issues.push(
        `${label} has unexpected field ${/^[A-Za-z0-9_]{1,64}$/.test(key) ? key : '<invalid>'}`,
      );
    }
  }
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

export function utcMinuteWindow(nowMs: number): GuardrailWindow {
  if (!isSafeTimestamp(nowMs)) {
    throw new RangeError('nowMs must be a non-negative safe integer timestamp');
  }
  const startMs = Math.floor(nowMs / 60_000) * 60_000;
  const endMs = startMs + 60_000;
  const date = new Date(startMs);
  const key = `utc-minute:${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1, 2)}-${pad(
    date.getUTCDate(),
    2,
  )}T${pad(date.getUTCHours(), 2)}:${pad(date.getUTCMinutes(), 2)}`;
  return {
    key,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export function compareBudgetKeys(left: GuardrailBudgetKey, right: GuardrailBudgetKey): number {
  return (
    compareText(left.scopeKind, right.scopeKind) ||
    compareText(left.scopeId, right.scopeId) ||
    compareText(left.windowKind, right.windowKind) ||
    compareText(left.windowKey, right.windowKey) ||
    compareText(left.metric, right.metric)
  );
}

function normalizeBudgetScopes(
  rawScopes: unknown,
  orgId: string | undefined,
): {
  readonly orgId: string | null;
  readonly canonicalScopes: readonly CanonicalBudgetScope[];
} {
  if (!Array.isArray(rawScopes)) {
    throw new GuardrailBudgetValidationError(['scopes must be an array']);
  }
  const issues: string[] = [];
  const seen = new Set<string>();
  const orgScopeIds = new Set<string>();
  const canonicalScopes: CanonicalBudgetScope[] = [];
  for (let index = 0; index < rawScopes.length; index++) {
    const label = `scope[${index}]`;
    const raw = rawScopes[index];
    if (!isPlainObject(raw)) {
      issues.push(`${label} must be an object`);
      continue;
    }
    collectUnknownKeys(raw, scopeKeys, label, issues);
    const scopeKind = raw.scopeKind;
    if (!isScopeKind(scopeKind)) issues.push(`${label}.scopeKind is invalid`);
    const scopeId = raw.scopeId;
    if (!isIdentifier(scopeId)) issues.push(`${label}.scopeId is invalid`);
    if (raw.version !== undefined && !isPositiveSafeInteger(raw.version)) {
      issues.push(`${label}.version must be an integer >= 1`);
    }
    if (raw.generation !== undefined && !isPositiveSafeInteger(raw.generation)) {
      issues.push(`${label}.generation must be an integer >= 1`);
    }
    const caps: Partial<Record<CapField, number>> = {};
    for (const spec of CAP_SPECS) {
      const value = raw[spec.field];
      if (value === undefined || value === null) continue;
      if (!isNonNegativeSafeInteger(value) || value < spec.minimum) {
        issues.push(`${label}.${spec.field} must be null or a safe integer >= ${spec.minimum}`);
        continue;
      }
      caps[spec.field] = value;
    }
    let alertThresholdPercent: number | null = null;
    if (raw.alertThresholdPercent !== undefined) {
      if (
        typeof raw.alertThresholdPercent !== 'number' ||
        !Number.isInteger(raw.alertThresholdPercent) ||
        raw.alertThresholdPercent < 1 ||
        raw.alertThresholdPercent > 99
      ) {
        issues.push(`${label}.alertThresholdPercent must be an integer between 1 and 99`);
      } else {
        alertThresholdPercent = raw.alertThresholdPercent;
      }
    }
    if (!isScopeKind(scopeKind) || !isIdentifier(scopeId)) continue;
    const duplicateKey = `${scopeKind}\u0000${scopeId}`;
    if (seen.has(duplicateKey)) {
      issues.push(`duplicate scope entry for ${scopeKind}`);
      continue;
    }
    seen.add(duplicateKey);
    if (scopeKind === 'org') {
      orgScopeIds.add(scopeId);
      if (orgScopeIds.size > 1) {
        issues.push('multiple distinct org scope IDs are not allowed');
        continue;
      }
      if (orgId !== undefined && orgId !== scopeId) {
        issues.push('org scope scopeId must match orgId context');
        continue;
      }
    }
    canonicalScopes.push({
      scopeKind,
      scopeId,
      caps,
      alertThresholdPercent,
    });
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);
  canonicalScopes.sort(
    (left, right) =>
      compareText(left.scopeKind, right.scopeKind) || compareText(left.scopeId, right.scopeId),
  );
  const resolvedOrgId = orgId ?? (orgScopeIds.size === 1 ? [...orgScopeIds][0] : null) ?? null;
  return { orgId: resolvedOrgId, canonicalScopes };
}

function buildRequirements(
  canonicalScopes: readonly CanonicalBudgetScope[],
  nowMs: number,
): readonly GuardrailBudgetRequirement[] {
  const dayKey = utcCalendarDayWindow(nowMs).key;
  const monthKey = utcCalendarMonthWindow(nowMs).key;
  const minuteKey = utcMinuteWindow(nowMs).key;
  const requirements: GuardrailBudgetRequirement[] = [];
  for (const scope of canonicalScopes) {
    for (const spec of CAP_SPECS) {
      const cap = scope.caps[spec.field];
      if (cap === undefined) continue;
      const windowKey =
        spec.windowKind === 'day' ? dayKey : spec.windowKind === 'month' ? monthKey : minuteKey;
      requirements.push({
        scopeKind: scope.scopeKind,
        scopeId: scope.scopeId,
        metric: spec.metric,
        windowKind: spec.windowKind,
        windowKey,
        cap,
        alertThresholdPercent: scope.alertThresholdPercent ?? 80,
      });
    }
  }
  requirements.sort(compareBudgetKeys);
  return requirements;
}

export function expandBudgetRequirements(
  scopes: readonly GuardrailBudgetScope[],
  nowMs: number,
): readonly GuardrailBudgetRequirement[] {
  if (!isSafeTimestamp(nowMs)) {
    throw new GuardrailBudgetValidationError(['nowMs must be a non-negative safe timestamp']);
  }
  const normalized = normalizeBudgetScopes(scopes, undefined);
  return buildRequirements(normalized.canonicalScopes, nowMs);
}

function validateRequestedAmounts(raw: unknown): GuardrailBudgetRequestAmounts {
  if (!isPlainObject(raw)) {
    throw new GuardrailBudgetValidationError(['requested must be an object']);
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, requestedKeys, 'requested', issues);
  for (const field of ['usdMicros', 'tokens', 'requests'] as const) {
    if (!isNonNegativeSafeInteger(raw[field])) {
      issues.push(`requested.${field} must be a non-negative safe integer`);
    }
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);
  return {
    usdMicros: raw.usdMicros as number,
    tokens: raw.tokens as number,
    requests: raw.requests as number,
  };
}

function requestedForMetric(
  metric: GuardrailBudgetMetric,
  requested: GuardrailBudgetRequestAmounts,
): number {
  if (metric === 'usd_micros') return requested.usdMicros;
  if (metric === 'tokens') return requested.tokens;
  return requested.requests;
}

interface ValidatedReserveInput {
  readonly reservationId: string;
  readonly requestId: string;
  readonly orgId: string | null;
  readonly nowMs: number;
  readonly policyVersion: number;
  readonly canonicalScopes: readonly CanonicalBudgetScope[];
  readonly requested: GuardrailBudgetRequestAmounts;
  readonly requirements: readonly GuardrailBudgetRequirement[];
  readonly allocations: readonly GuardrailBudgetAllocation[];
  readonly digest: string;
}

function validateReserveInput(raw: unknown): ValidatedReserveInput {
  if (!isPlainObject(raw)) {
    throw new GuardrailBudgetValidationError(['reserve input must be an object']);
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, reserveInputKeys, 'reserve input', issues);
  if (!isExactString(raw.reservationId, 256)) {
    issues.push('reservationId must be a non-empty trimmed string');
  }
  if (!isExactString(raw.requestId, 256)) {
    issues.push('requestId must be a non-empty trimmed string');
  }
  if (raw.orgId !== undefined && !isIdentifier(raw.orgId)) {
    issues.push('orgId is invalid');
  }
  if (!isSafeTimestamp(raw.nowMs)) {
    issues.push('nowMs must be a non-negative safe timestamp');
  }
  if (raw.policyVersion !== undefined && !isPositiveSafeInteger(raw.policyVersion)) {
    issues.push('policyVersion must be an integer >= 1');
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);

  const reservationId = raw.reservationId as string;
  const requestId = raw.requestId as string;
  const orgIdInput = raw.orgId as string | undefined;
  const nowMs = raw.nowMs as number;
  const policyVersion = (raw.policyVersion as number | undefined) ?? 1;
  const requested = validateRequestedAmounts(raw.requested);
  const normalized = normalizeBudgetScopes(raw.scopes, orgIdInput);
  const requirements = buildRequirements(normalized.canonicalScopes, nowMs);
  const allocations: GuardrailBudgetAllocation[] = requirements.map((requirement) => ({
    scopeKind: requirement.scopeKind,
    scopeId: requirement.scopeId,
    metric: requirement.metric,
    windowKind: requirement.windowKind,
    windowKey: requirement.windowKey,
    amount: requestedForMetric(requirement.metric, requested),
    cap: requirement.cap,
  }));
  const digestInput = {
    requestId,
    orgId: normalized.orgId,
    requested: {
      usdMicros: requested.usdMicros,
      tokens: requested.tokens,
      requests: requested.requests,
    },
    scopes: normalized.canonicalScopes.map((scope) => ({
      scopeKind: scope.scopeKind,
      scopeId: scope.scopeId,
      caps: CAP_SPECS.flatMap((spec) => {
        const value = scope.caps[spec.field];
        return value === undefined ? [] : [[spec.field, value]];
      }),
      alertThresholdPercent: scope.alertThresholdPercent,
    })),
  };
  const digest = createHash('sha256').update(JSON.stringify(digestInput)).digest('hex');
  return {
    reservationId,
    requestId,
    orgId: normalized.orgId,
    nowMs,
    policyVersion,
    canonicalScopes: normalized.canonicalScopes,
    requested,
    requirements,
    allocations,
    digest,
  };
}

function validateBudgetKey(raw: unknown): GuardrailBudgetKey {
  if (!isPlainObject(raw)) {
    throw new GuardrailBudgetValidationError(['budget key must be an object']);
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, budgetKeyFields, 'budget key', issues);
  if (!isScopeKind(raw.scopeKind)) issues.push('scopeKind is invalid');
  if (!isIdentifier(raw.scopeId)) issues.push('scopeId is invalid');
  if (!isMetric(raw.metric)) issues.push('metric is invalid');
  if (!isWindowKind(raw.windowKind)) issues.push('windowKind is invalid');
  if (!isWindowKind(raw.windowKind) || !isWindowKeyFor(raw.windowKey, raw.windowKind)) {
    issues.push('windowKey is invalid for windowKind');
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);
  return {
    scopeKind: raw.scopeKind as GuardrailScopeKind,
    scopeId: raw.scopeId as string,
    metric: raw.metric as GuardrailBudgetMetric,
    windowKind: raw.windowKind as GuardrailBudgetWindowKind,
    windowKey: raw.windowKey as string,
  };
}

function validateTransitionBase(
  raw: unknown,
  allowed: ReadonlySet<string>,
  label: string,
): {
  readonly record: Record<string, unknown>;
  readonly reservationId: string;
  readonly expectedRevision?: number;
} {
  if (!isPlainObject(raw)) {
    throw new GuardrailBudgetValidationError([`${label} must be an object`]);
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, allowed, label, issues);
  if (!isExactString(raw.reservationId, 256)) {
    issues.push('reservationId must be a non-empty trimmed string');
  }
  if (raw.expectedRevision !== undefined && !isPositiveSafeInteger(raw.expectedRevision)) {
    issues.push('expectedRevision must be an integer >= 1');
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);
  return {
    record: raw,
    reservationId: raw.reservationId as string,
    ...(raw.expectedRevision === undefined
      ? {}
      : { expectedRevision: raw.expectedRevision as number }),
  };
}

function validateSettleInput(raw: unknown): {
  readonly reservationId: string;
  readonly expectedRevision?: number;
  readonly actualUsdMicros: number | null;
  readonly actualTokens: number | null;
  readonly settledAtMs: number;
} {
  const base = validateTransitionBase(raw, settleInputKeys, 'settle input');
  const issues: string[] = [];
  for (const field of ['actualUsdMicros', 'actualTokens'] as const) {
    const value = base.record[field];
    if (value !== null && !isNonNegativeSafeInteger(value)) {
      issues.push(`${field} must be null or a non-negative safe integer`);
    }
  }
  if (!isSafeTimestamp(base.record.settledAtMs)) {
    issues.push('settledAtMs must be a non-negative safe timestamp');
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);
  return {
    reservationId: base.reservationId,
    ...(base.expectedRevision === undefined ? {} : { expectedRevision: base.expectedRevision }),
    actualUsdMicros: base.record.actualUsdMicros as number | null,
    actualTokens: base.record.actualTokens as number | null,
    settledAtMs: base.record.settledAtMs as number,
  };
}

function validateMarkUnknownInput(raw: unknown): {
  readonly reservationId: string;
  readonly expectedRevision?: number;
  readonly markedAtMs: number;
} {
  const base = validateTransitionBase(raw, markUnknownInputKeys, 'mark unknown input');
  if (!isSafeTimestamp(base.record.markedAtMs)) {
    throw new GuardrailBudgetValidationError(['markedAtMs must be a non-negative safe timestamp']);
  }
  return {
    reservationId: base.reservationId,
    ...(base.expectedRevision === undefined ? {} : { expectedRevision: base.expectedRevision }),
    markedAtMs: base.record.markedAtMs as number,
  };
}

function validateReleaseInput(raw: unknown): {
  readonly reservationId: string;
  readonly expectedRevision?: number;
  readonly reason: string | null;
  readonly releasedAtMs: number;
} {
  const base = validateTransitionBase(raw, releaseInputKeys, 'release input');
  const issues: string[] = [];
  if (typeof base.record.reason !== 'string') issues.push('reason must be a string');
  if (!isSafeTimestamp(base.record.releasedAtMs)) {
    issues.push('releasedAtMs must be a non-negative safe timestamp');
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);
  const reason = base.record.reason as string;
  const validReason = isExactString(reason, 512) ? reason : null;
  return {
    reservationId: base.reservationId,
    ...(base.expectedRevision === undefined ? {} : { expectedRevision: base.expectedRevision }),
    reason: validReason,
    releasedAtMs: base.record.releasedAtMs as number,
  };
}

function validateReconcileInput(raw: unknown): {
  readonly reservationId: string;
  readonly expectedRevision?: number;
  readonly authoritativeUsdMicros: number | null;
  readonly authoritativeTokens: number | null;
  readonly reconciledBy: string;
  readonly reconciledAtMs: number;
  readonly reason: string | null;
  readonly invalidReason: boolean;
  readonly mode: 'settled' | 'released' | 'invalid';
} {
  const base = validateTransitionBase(raw, reconcileInputKeys, 'reconcile input');
  const issues: string[] = [];
  for (const field of ['authoritativeUsdMicros', 'authoritativeTokens'] as const) {
    const value = base.record[field];
    if (value !== null && !isNonNegativeSafeInteger(value)) {
      issues.push(`${field} must be null or a non-negative safe integer`);
    }
  }
  if (!isExactString(base.record.reconciledBy, 256)) {
    issues.push('reconciledBy must be a non-empty trimmed string');
  }
  if (!isSafeTimestamp(base.record.reconciledAtMs)) {
    issues.push('reconciledAtMs must be a non-negative safe timestamp');
  }
  if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);
  const reasonRaw = base.record.reason;
  let reason: string | null = null;
  let invalidReason = false;
  if (reasonRaw !== undefined) {
    if (typeof reasonRaw !== 'string') {
      throw new GuardrailBudgetValidationError(['reason must be a string']);
    }
    if (isExactString(reasonRaw, 512)) reason = reasonRaw;
    else invalidReason = true;
  }
  const usd = base.record.authoritativeUsdMicros as number | null;
  const tokens = base.record.authoritativeTokens as number | null;
  let mode: 'settled' | 'released' | 'invalid';
  if (usd !== null && tokens !== null) mode = 'settled';
  else if (usd === null && tokens === null) mode = 'released';
  else mode = 'invalid';
  return {
    reservationId: base.reservationId,
    ...(base.expectedRevision === undefined ? {} : { expectedRevision: base.expectedRevision }),
    authoritativeUsdMicros: usd,
    authoritativeTokens: tokens,
    reconciledBy: base.record.reconciledBy as string,
    reconciledAtMs: base.record.reconciledAtMs as number,
    reason,
    invalidReason,
    mode,
  };
}

function rowObject(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new GuardrailBudgetAdapterError();
  return value;
}

function rowText(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  if (typeof value !== 'string') throw new GuardrailBudgetAdapterError();
  return value;
}

function rowNullableText(row: Record<string, unknown>, field: string): string | null {
  const value = row[field];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new GuardrailBudgetAdapterError();
  return value;
}

const SQL_BIGINT_MAX = 9223372036854775807n;

function parseWindowCounter(value: unknown): bigint {
  if (isNonNegativeSafeInteger(value)) return BigInt(value);
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(value)) {
    throw new GuardrailBudgetAdapterError();
  }
  const parsed = BigInt(value);
  if (parsed > SQL_BIGINT_MAX) throw new GuardrailBudgetAdapterError();
  return parsed;
}

function bigintTextToNumber(value: string): number {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) throw new GuardrailBudgetAdapterError();
  const parsed = BigInt(value);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw new GuardrailBudgetAdapterError();
  return Number(parsed);
}

function rowBigintNumber(row: Record<string, unknown>, field: string): number {
  return bigintTextToNumber(rowText(row, field));
}

function rowNullableBigintNumber(row: Record<string, unknown>, field: string): number | null {
  const value = rowNullableText(row, field);
  return value === null ? null : bigintTextToNumber(value);
}

function parseTimestampMs(value: unknown): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isFinite(ms)) return ms;
  } else if (typeof value === 'string') {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  throw new GuardrailBudgetAdapterError();
}

function parseStoredPayload(value: unknown): StoredReservationPayload {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new GuardrailBudgetAdapterError();
    }
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.allocations)) {
    throw new GuardrailBudgetAdapterError();
  }
  const orgId =
    parsed.orgId === null || parsed.orgId === undefined
      ? null
      : typeof parsed.orgId === 'string' && isIdentifier(parsed.orgId)
        ? parsed.orgId
        : (() => {
            throw new GuardrailBudgetAdapterError();
          })();
  const orgScopeIds = new Set<string>();
  const recordOrgScope = (scopeKind: unknown, scopeId: unknown): void => {
    if (scopeKind !== 'org') return;
    if (!isIdentifier(scopeId)) throw new GuardrailBudgetAdapterError();
    orgScopeIds.add(scopeId);
  };
  const scopes: CanonicalBudgetScope[] = [];
  if (parsed.scopes !== undefined) {
    if (!Array.isArray(parsed.scopes)) throw new GuardrailBudgetAdapterError();
    for (const entry of parsed.scopes) {
      if (!isPlainObject(entry) || !isScopeKind(entry.scopeKind) || !isIdentifier(entry.scopeId)) {
        throw new GuardrailBudgetAdapterError();
      }
      recordOrgScope(entry.scopeKind, entry.scopeId);
      const caps: Partial<Record<CapField, number>> = {};
      if (entry.caps !== undefined) {
        if (!isPlainObject(entry.caps)) throw new GuardrailBudgetAdapterError();
        for (const spec of CAP_SPECS) {
          const cap = entry.caps[spec.field];
          if (cap === undefined) continue;
          if (!isNonNegativeSafeInteger(cap) || cap < spec.minimum) {
            throw new GuardrailBudgetAdapterError();
          }
          caps[spec.field] = cap;
        }
      }
      let alertThresholdPercent: number | null = null;
      if (entry.alertThresholdPercent !== undefined && entry.alertThresholdPercent !== null) {
        if (
          typeof entry.alertThresholdPercent !== 'number' ||
          !Number.isInteger(entry.alertThresholdPercent) ||
          entry.alertThresholdPercent < 1 ||
          entry.alertThresholdPercent > 99
        ) {
          throw new GuardrailBudgetAdapterError();
        }
        alertThresholdPercent = entry.alertThresholdPercent;
      }
      scopes.push({
        scopeKind: entry.scopeKind,
        scopeId: entry.scopeId,
        caps,
        alertThresholdPercent,
      });
    }
  }
  const allocations: GuardrailBudgetAllocation[] = [];
  for (const entry of parsed.allocations) {
    if (!isPlainObject(entry)) throw new GuardrailBudgetAdapterError();
    const key = validateBudgetKey({
      scopeKind: entry.scopeKind,
      scopeId: entry.scopeId,
      metric: entry.metric,
      windowKind: entry.windowKind,
      windowKey: entry.windowKey,
    });
    recordOrgScope(key.scopeKind, key.scopeId);
    if (!isNonNegativeSafeInteger(entry.amount) || !isNonNegativeSafeInteger(entry.cap)) {
      throw new GuardrailBudgetAdapterError();
    }
    allocations.push({ ...key, amount: entry.amount, cap: entry.cap });
  }
  if (orgScopeIds.size > 1) throw new GuardrailBudgetAdapterError();
  if (orgScopeIds.size === 1) {
    const [orgScopeId] = [...orgScopeIds];
    if (orgId !== orgScopeId) throw new GuardrailBudgetAdapterError();
  }
  allocations.sort(compareBudgetKeys);
  scopes.sort(
    (left, right) =>
      compareText(left.scopeKind, right.scopeKind) || compareText(left.scopeId, right.scopeId),
  );
  const requested = isPlainObject(parsed.requested) ? parsed.requested : {};
  return {
    version: 1,
    orgId,
    requested: {
      usdMicros: isNonNegativeSafeInteger(requested.usdMicros) ? requested.usdMicros : 0,
      tokens: isNonNegativeSafeInteger(requested.tokens) ? requested.tokens : 0,
      requests: isNonNegativeSafeInteger(requested.requests) ? requested.requests : 0,
    },
    scopes,
    allocations,
  };
}

function serializeExactInteger(value: bigint): GuardrailBudgetExactInteger {
  if (value < 0n) throw new GuardrailBudgetAdapterError();
  if (value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  return value.toString();
}

function parseExactInteger(value: unknown): GuardrailBudgetExactInteger {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new GuardrailBudgetAdapterError();
    return value;
  }
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]{0,38})$/.test(value)) return value;
  throw new GuardrailBudgetAdapterError();
}

function parseNullableJsonObject(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new GuardrailBudgetAdapterError();
    }
  }
  if (!isPlainObject(parsed)) throw new GuardrailBudgetAdapterError();
  return parsed;
}

function parseStoredBlocking(raw: unknown): GuardrailBudgetBlockingScope {
  if (!isPlainObject(raw)) throw new GuardrailBudgetAdapterError();
  const key = validateBudgetKey({
    scopeKind: raw.scopeKind,
    scopeId: raw.scopeId,
    metric: raw.metric,
    windowKind: raw.windowKind,
    windowKey: raw.windowKey,
  });
  for (const field of ['cap', 'requested', 'remaining'] as const) {
    if (!isNonNegativeSafeInteger(raw[field])) throw new GuardrailBudgetAdapterError();
  }
  return {
    ...key,
    cap: raw.cap as number,
    settled: serializeExactInteger(parseWindowCounter(raw.settled)),
    held: serializeExactInteger(parseWindowCounter(raw.held)),
    unknownRetained: serializeExactInteger(parseWindowCounter(raw.unknownRetained)),
    used: parseExactInteger(raw.used),
    requested: raw.requested as number,
    projected: parseExactInteger(raw.projected),
    remaining: raw.remaining as number,
  };
}

function parseStoredDenialOutcome(value: unknown): StoredDenialOutcome | null {
  const parsed = parseNullableJsonObject(value);
  if (parsed === null) return null;
  if (parsed.reasonCode !== 'budget_exceeded' || !Array.isArray(parsed.alerts)) {
    throw new GuardrailBudgetAdapterError();
  }
  if (
    !Array.isArray(parsed.insertedAlertKeys) ||
    parsed.insertedAlertKeys.some((entry) => typeof entry !== 'string')
  ) {
    throw new GuardrailBudgetAdapterError();
  }
  let alerts: GuardrailBudgetAlertEvent[];
  try {
    alerts = parsed.alerts.map((entry) => validateBudgetAlertEvent(entry));
  } catch {
    throw new GuardrailBudgetAdapterError();
  }
  return {
    reasonCode: 'budget_exceeded',
    blocking: parseStoredBlocking(parsed.blocking),
    alerts,
    insertedAlertKeys: parsed.insertedAlertKeys as string[],
  };
}

interface ReservationRow {
  readonly reservationId: string;
  readonly requestId: string;
  readonly status: GuardrailReservationStatus;
  readonly payload: StoredReservationPayload;
  readonly requestedUsdMicros: number;
  readonly requestedTokens: number;
  readonly settledUsdMicros: number | null;
  readonly settledTokens: number | null;
  readonly windowDayKey: string;
  readonly windowMonthKey: string;
  readonly payloadDigest: string;
  readonly revision: number;
  readonly reconciliationReason: string | null;
  readonly reconciledBy: string | null;
  readonly denialOutcome: StoredDenialOutcome | null;
  readonly transitionKind: string | null;
  readonly transitionDigest: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

const reservationSelectColumns = `reservation_id, request_id, status, scopes_json,
  requested_usd_micros::text AS requested_usd_micros,
  requested_tokens::text AS requested_tokens,
  settled_usd_micros::text AS settled_usd_micros,
  settled_tokens::text AS settled_tokens,
  window_day_key, window_month_key, payload_digest, revision::text AS revision,
  reconciliation_reason, reconciled_by, denial_outcome,
  transition_kind, transition_digest, created_at, updated_at`;

function parseReservationRow(raw: unknown): ReservationRow {
  const row = rowObject(raw);
  const status = rowText(row, 'status');
  if (
    status !== 'held' &&
    status !== 'settled' &&
    status !== 'released' &&
    status !== 'unknown_retained' &&
    status !== 'denied'
  ) {
    throw new GuardrailBudgetAdapterError();
  }
  const payload = parseStoredPayload(row.scopes_json);
  const denialOutcome = parseStoredDenialOutcome(row.denial_outcome);
  if ((status === 'denied') !== (denialOutcome !== null)) {
    throw new GuardrailBudgetAdapterError();
  }
  const transitionKind = rowNullableText(row, 'transition_kind');
  if (
    transitionKind !== null &&
    transitionKind !== 'settle' &&
    transitionKind !== 'mark_unknown' &&
    transitionKind !== 'release' &&
    transitionKind !== 'reconcile'
  ) {
    throw new GuardrailBudgetAdapterError();
  }
  return {
    reservationId: rowText(row, 'reservation_id'),
    requestId: rowText(row, 'request_id'),
    status,
    payload,
    requestedUsdMicros: rowNullableBigintNumber(row, 'requested_usd_micros') ?? 0,
    requestedTokens: rowNullableBigintNumber(row, 'requested_tokens') ?? 0,
    settledUsdMicros: rowNullableBigintNumber(row, 'settled_usd_micros'),
    settledTokens: rowNullableBigintNumber(row, 'settled_tokens'),
    windowDayKey: rowText(row, 'window_day_key'),
    windowMonthKey: rowText(row, 'window_month_key'),
    payloadDigest: rowText(row, 'payload_digest'),
    revision: rowBigintNumber(row, 'revision'),
    reconciliationReason: rowNullableText(row, 'reconciliation_reason'),
    reconciledBy: rowNullableText(row, 'reconciled_by'),
    denialOutcome,
    transitionKind,
    transitionDigest: rowNullableText(row, 'transition_digest'),
    createdAtMs: parseTimestampMs(row.created_at),
    updatedAtMs: parseTimestampMs(row.updated_at),
  };
}

interface WindowRowState {
  readonly key: GuardrailBudgetKey;
  readonly settled: bigint;
  readonly held: bigint;
  readonly unknownRetained: bigint;
  readonly revision: number;
  readonly updatedAtMs: number;
}

function parseWindowRow(raw: unknown): WindowRowState {
  const row = rowObject(raw);
  const windowKind = rowText(row, 'window_kind');
  if (!isWindowKind(windowKind)) throw new GuardrailBudgetAdapterError();
  const metric = rowText(row, 'metric');
  if (!isMetric(metric)) throw new GuardrailBudgetAdapterError();
  const scopeKind = rowText(row, 'scope_kind');
  if (!isScopeKind(scopeKind)) throw new GuardrailBudgetAdapterError();
  return {
    key: {
      scopeKind,
      scopeId: rowText(row, 'scope_id'),
      metric,
      windowKind,
      windowKey: rowText(row, 'window_key'),
    },
    settled: parseWindowCounter(row.settled),
    held: parseWindowCounter(row.held),
    unknownRetained: parseWindowCounter(row.unknown_retained),
    revision: rowBigintNumber(row, 'revision'),
    updatedAtMs: parseTimestampMs(row.updated_at),
  };
}

function windowStateToPublic(row: WindowRowState): GuardrailBudgetWindowState {
  return {
    ...row.key,
    settled: serializeExactInteger(row.settled),
    held: serializeExactInteger(row.held),
    unknownRetained: serializeExactInteger(row.unknownRetained),
    revision: row.revision,
    updatedAtMs: row.updatedAtMs,
  };
}

interface WindowDelta {
  readonly settled: number;
  readonly held: number;
  readonly unknownRetained: number;
}

function deltaForSettle(
  allocation: GuardrailBudgetAllocation,
  actualUsdMicros: number,
  actualTokens: number,
): WindowDelta {
  if (allocation.metric === 'usd_micros') {
    return {
      settled: actualUsdMicros,
      held: -allocation.amount,
      unknownRetained: 0,
    };
  }
  if (allocation.metric === 'tokens') {
    return {
      settled: actualTokens,
      held: -allocation.amount,
      unknownRetained: 0,
    };
  }
  return { settled: allocation.amount, held: -allocation.amount, unknownRetained: 0 };
}

function deltaForMarkUnknown(allocation: GuardrailBudgetAllocation): WindowDelta {
  return { settled: 0, held: -allocation.amount, unknownRetained: allocation.amount };
}

function deltaForReleaseHeld(allocation: GuardrailBudgetAllocation): WindowDelta {
  return { settled: 0, held: -allocation.amount, unknownRetained: 0 };
}

function deltaForReconcileSettled(
  allocation: GuardrailBudgetAllocation,
  authoritativeUsdMicros: number,
  authoritativeTokens: number,
): WindowDelta {
  if (allocation.metric === 'usd_micros') {
    return {
      settled: authoritativeUsdMicros,
      held: 0,
      unknownRetained: -allocation.amount,
    };
  }
  if (allocation.metric === 'tokens') {
    return {
      settled: authoritativeTokens,
      held: 0,
      unknownRetained: -allocation.amount,
    };
  }
  return { settled: allocation.amount, held: 0, unknownRetained: -allocation.amount };
}

function deltaForReconcileReleased(allocation: GuardrailBudgetAllocation): WindowDelta {
  return { settled: 0, held: 0, unknownRetained: -allocation.amount };
}

function isZeroDelta(delta: WindowDelta): boolean {
  return delta.settled === 0 && delta.held === 0 && delta.unknownRetained === 0;
}

function reservationLockName(reservationId: string): string {
  return `reservation:${reservationId}`;
}

function windowLockName(key: GuardrailBudgetKey): string {
  return `window:${JSON.stringify([
    key.scopeKind,
    key.scopeId,
    key.metric,
    key.windowKind,
    key.windowKey,
  ])}`;
}

function buildTransition(
  kind: TransitionDescriptor['kind'],
  fields: Record<string, unknown>,
): TransitionDescriptor {
  const payload = { kind, ...fields };
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { kind, payload, digest };
}

function transitionMatches(row: ReservationRow, transition: TransitionDescriptor): boolean {
  return row.transitionDigest === transition.digest && row.transitionKind === transition.kind;
}

function replayTransitionResult(row: ReservationRow): ReservationTransitionResult {
  return {
    ok: true,
    reservationId: row.reservationId,
    status: row.status,
    revision: row.revision,
    replayed: true,
    settledUsdMicros: row.settledUsdMicros,
    settledTokens: row.settledTokens,
    windowDayKey: row.windowDayKey,
    windowMonthKey: row.windowMonthKey,
  };
}

function conflictTransitionResult(row: ReservationRow): ReservationTransitionResult {
  return {
    ok: false,
    reservationId: row.reservationId,
    reasonCode: 'reservation_conflict',
    currentStatus: row.status,
  };
}

function invalidStateResult(row: ReservationRow): ReservationTransitionResult {
  return {
    ok: false,
    reservationId: row.reservationId,
    reasonCode: 'invalid_state',
    currentStatus: row.status,
  };
}

function denialAlerts(
  blocking: GuardrailBudgetBlockingScope,
  alertThresholdPercent: number,
  policyVersion: number,
  occurredAt: number,
): GuardrailBudgetAlertEvent[] {
  // A denial exceeds both thresholds. Keep the exact denial even if its
  // projection cannot fit in the alert table's bigint column.
  if (BigInt(blocking.projected) > SQL_BIGINT_MAX) return [];
  const {
    scopeKind,
    scopeId,
    metric,
    windowKind,
    windowKey,
    cap,
    settled,
    held,
    unknownRetained,
    projected,
  } = blocking;
  const key = { scopeKind, scopeId, metric, windowKind, windowKey, policyVersion };
  return [alertThresholdPercent, HARD_LIMIT_PERCENT].map((thresholdPercent) => ({
    ...key,
    kind: thresholdPercent === HARD_LIMIT_PERCENT ? 'hard_stop' : 'threshold_alert',
    dedupKey: encodeBudgetAlertDedupKey({ ...key, thresholdPercent }),
    thresholdPercent,
    cap,
    settled,
    held,
    unknownRetained,
    projected,
    occurredAt,
  }));
}

function createLedgerOperations(queryable: GuardrailBudgetQueryable): GuardrailBudgetLedger {
  async function advisoryLock(name: string): Promise<void> {
    await queryable.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [name]);
  }

  async function lockWindowKeys(keys: readonly GuardrailBudgetKey[]): Promise<void> {
    const ordered = [...keys].sort(compareBudgetKeys);
    for (const key of ordered) {
      await advisoryLock(windowLockName(key));
    }
  }

  async function loadWindowRow(
    key: GuardrailBudgetKey,
    forUpdate: boolean,
  ): Promise<WindowRowState | null> {
    const result = await queryable.query(
      `SELECT scope_kind, scope_id, metric, window_kind, window_key,
         settled::text AS settled, held::text AS held,
         unknown_retained::text AS unknown_retained, revision::text AS revision, updated_at
       FROM guardrail_budget_window
       WHERE scope_kind = $1 AND scope_id = $2 AND metric = $3
         AND window_kind = $4 AND window_key = $5${forUpdate ? ' FOR UPDATE' : ''}`,
      [key.scopeKind, key.scopeId, key.metric, key.windowKind, key.windowKey],
    );
    return result.rows.length === 0 ? null : parseWindowRow(result.rows[0]);
  }

  async function loadReservation(
    reservationId: string,
    forUpdate: boolean,
  ): Promise<ReservationRow | null> {
    const result = await queryable.query(
      `SELECT ${reservationSelectColumns}
       FROM guardrail_budget_reservation WHERE reservation_id = $1${
         forUpdate ? ' FOR UPDATE' : ''
       }`,
      [reservationId],
    );
    return result.rows.length === 0 ? null : parseReservationRow(result.rows[0]);
  }

  async function applyWindowDelta(
    allocation: GuardrailBudgetAllocation,
    delta: WindowDelta,
    updatedAtMs: number,
  ): Promise<void> {
    if (isZeroDelta(delta)) return;
    const timestamp = new Date(updatedAtMs).toISOString();
    if (delta.settled < 0 || delta.held < 0 || delta.unknownRetained < 0) {
      const updated = await queryable.query(
        `UPDATE guardrail_budget_window
         SET settled = settled + $6,
             held = held + $7,
             unknown_retained = unknown_retained + $8,
             revision = revision + 1,
             updated_at = $9::timestamptz
         WHERE scope_kind = $1 AND scope_id = $2 AND metric = $3
           AND window_kind = $4 AND window_key = $5
         RETURNING revision`,
        [
          allocation.scopeKind,
          allocation.scopeId,
          allocation.metric,
          allocation.windowKind,
          allocation.windowKey,
          delta.settled,
          delta.held,
          delta.unknownRetained,
          timestamp,
        ],
      );
      if (updated.rows.length === 0) throw new GuardrailBudgetAdapterError();
      return;
    }
    await queryable.query(
      `INSERT INTO guardrail_budget_window (
         scope_kind, scope_id, metric, window_kind, window_key,
         settled, held, unknown_retained, revision, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9::timestamptz)
       ON CONFLICT (scope_kind, scope_id, metric, window_kind, window_key)
       DO UPDATE SET
         settled = guardrail_budget_window.settled + EXCLUDED.settled,
         held = guardrail_budget_window.held + EXCLUDED.held,
         unknown_retained = guardrail_budget_window.unknown_retained + EXCLUDED.unknown_retained,
         revision = guardrail_budget_window.revision + 1,
         updated_at = EXCLUDED.updated_at`,
      [
        allocation.scopeKind,
        allocation.scopeId,
        allocation.metric,
        allocation.windowKind,
        allocation.windowKey,
        delta.settled,
        delta.held,
        delta.unknownRetained,
        timestamp,
      ],
    );
  }

  async function recordEvents(
    events: readonly GuardrailBudgetAlertEvent[],
  ): Promise<{ readonly insertedKeys: string[] }> {
    const insertedKeys: string[] = [];
    for (const event of events) {
      const recorded = await recordBudgetAlertIfNew(queryable, event);
      if (recorded.inserted) insertedKeys.push(event.dedupKey);
    }
    return { insertedKeys };
  }

  async function transitionFromHeld(
    row: ReservationRow,
    expectedRevision: number | undefined,
    newStatus: 'settled' | 'released' | 'unknown_retained',
    newSettledUsd: number | null,
    newSettledTokens: number | null,
    reason: string | null,
    reconciledBy: string | null,
    updatedAtMs: number,
    deltas: readonly {
      readonly allocation: GuardrailBudgetAllocation;
      readonly delta: WindowDelta;
    }[],
    transition: TransitionDescriptor,
  ): Promise<ReservationTransitionResult> {
    if (expectedRevision !== undefined && expectedRevision !== row.revision) {
      return {
        ok: false,
        reservationId: row.reservationId,
        reasonCode: 'revision_conflict',
        currentStatus: row.status,
      };
    }
    await lockWindowKeys(row.payload.allocations);
    for (const entry of deltas) {
      await applyWindowDelta(entry.allocation, entry.delta, updatedAtMs);
    }
    await queryable.query(
      `UPDATE guardrail_budget_reservation
       SET status = $2,
           settled_usd_micros = $3,
           settled_tokens = $4,
           reconciliation_reason = $5,
           reconciled_by = $6,
           transition_kind = $7,
           transition_payload = $8::jsonb,
           transition_digest = $9,
           revision = revision + 1,
           updated_at = $10::timestamptz
       WHERE reservation_id = $1`,
      [
        row.reservationId,
        newStatus,
        newSettledUsd,
        newSettledTokens,
        reason,
        reconciledBy,
        transition.kind,
        JSON.stringify(transition.payload),
        transition.digest,
        new Date(updatedAtMs).toISOString(),
      ],
    );
    return {
      ok: true,
      reservationId: row.reservationId,
      status: newStatus,
      revision: row.revision + 1,
      replayed: false,
      settledUsdMicros: newSettledUsd,
      settledTokens: newSettledTokens,
      windowDayKey: row.windowDayKey,
      windowMonthKey: row.windowMonthKey,
    };
  }

  return {
    async reserveBudgets(input) {
      const validated = validateReserveInput(input);
      const payload: StoredReservationPayload = {
        version: 1,
        orgId: validated.orgId,
        requested: validated.requested,
        scopes: validated.canonicalScopes,
        allocations: validated.allocations,
      };
      const dayKey = utcCalendarDayWindow(validated.nowMs).key;
      const monthKey = utcCalendarMonthWindow(validated.nowMs).key;
      const timestamp = new Date(validated.nowMs).toISOString();
      await advisoryLock(reservationLockName(validated.reservationId));
      const existing = await loadReservation(validated.reservationId, true);
      if (existing !== null) {
        if (existing.payloadDigest !== validated.digest) {
          return {
            outcome: 'denied',
            reasonCode: 'reservation_conflict',
            reservationId: validated.reservationId,
            replayed: false,
            alerts: [],
            insertedAlertKeys: [],
          };
        }
        if (existing.status === 'denied') {
          if (existing.denialOutcome === null) throw new GuardrailBudgetAdapterError();
          return {
            outcome: 'denied',
            reasonCode: 'budget_exceeded',
            reservationId: existing.reservationId,
            replayed: true,
            blocking: existing.denialOutcome.blocking,
            alerts: existing.denialOutcome.alerts,
            insertedAlertKeys: existing.denialOutcome.insertedAlertKeys,
          };
        }
        return {
          outcome: 'reserved',
          reservationId: existing.reservationId,
          requestId: existing.requestId,
          replayed: true,
          status: existing.status,
          revision: existing.revision,
          windowDayKey: existing.windowDayKey,
          windowMonthKey: existing.windowMonthKey,
          allocations: existing.payload.allocations,
          alerts: [],
          insertedAlertKeys: [],
        };
      }
      await lockWindowKeys(validated.requirements);
      const windowStates = new Map<string, WindowRowState | null>();
      for (const requirement of validated.requirements) {
        const state = await loadWindowRow(requirement, true);
        windowStates.set(windowLockName(requirement), state);
      }
      let blocking: GuardrailBudgetBlockingScope | undefined;
      let blockingRequirement: GuardrailBudgetRequirement | undefined;
      for (const requirement of validated.requirements) {
        const state = windowStates.get(windowLockName(requirement));
        const settled = state?.settled ?? 0n;
        const held = state?.held ?? 0n;
        const unknownRetained = state?.unknownRetained ?? 0n;
        const requested = requestedForMetric(requirement.metric, validated.requested);
        const usedBig = settled + held + unknownRetained;
        const projectedBig = usedBig + BigInt(requested);
        if (projectedBig > BigInt(requirement.cap)) {
          blocking = {
            scopeKind: requirement.scopeKind,
            scopeId: requirement.scopeId,
            metric: requirement.metric,
            windowKind: requirement.windowKind,
            windowKey: requirement.windowKey,
            cap: requirement.cap,
            settled: serializeExactInteger(settled),
            held: serializeExactInteger(held),
            unknownRetained: serializeExactInteger(unknownRetained),
            used: serializeExactInteger(usedBig),
            requested,
            projected: serializeExactInteger(projectedBig),
            remaining: 0,
          };
          blockingRequirement = requirement;
          break;
        }
      }
      if (blocking !== undefined && blockingRequirement !== undefined) {
        const events = denialAlerts(
          blocking,
          blockingRequirement.alertThresholdPercent,
          validated.policyVersion,
          validated.nowMs,
        );
        const { insertedKeys } = await recordEvents(events);
        const denialOutcome: StoredDenialOutcome = {
          reasonCode: 'budget_exceeded',
          blocking,
          alerts: events,
          insertedAlertKeys: insertedKeys,
        };
        await queryable.query(
          `INSERT INTO guardrail_budget_reservation (
             reservation_id, request_id, status, scopes_json,
             requested_usd_micros, requested_tokens, settled_usd_micros, settled_tokens,
             window_day_key, window_month_key, payload_digest, revision,
             reconciliation_reason, reconciled_by, denial_outcome,
             transition_kind, transition_payload, transition_digest,
             created_at, updated_at
           ) VALUES (
             $1, $2, 'denied', $3::jsonb, $4, $5, NULL, NULL,
             $6, $7, $8, 1, NULL, NULL, $9::jsonb,
             NULL, NULL, NULL, $10::timestamptz, $10::timestamptz
           )`,
          [
            validated.reservationId,
            validated.requestId,
            JSON.stringify(payload),
            validated.requested.usdMicros,
            validated.requested.tokens,
            dayKey,
            monthKey,
            validated.digest,
            JSON.stringify(denialOutcome),
            timestamp,
          ],
        );
        return {
          outcome: 'denied',
          reasonCode: 'budget_exceeded',
          reservationId: validated.reservationId,
          replayed: false,
          blocking,
          alerts: events,
          insertedAlertKeys: insertedKeys,
        };
      }

      await queryable.query(
        `INSERT INTO guardrail_budget_reservation (
           reservation_id, request_id, status, scopes_json,
           requested_usd_micros, requested_tokens, settled_usd_micros, settled_tokens,
           window_day_key, window_month_key, payload_digest, revision,
           reconciliation_reason, reconciled_by, denial_outcome,
           transition_kind, transition_payload, transition_digest,
           created_at, updated_at
         ) VALUES (
           $1, $2, 'held', $3::jsonb, $4, $5, NULL, NULL,
           $6, $7, $8, 1, NULL, NULL, NULL,
           NULL, NULL, NULL, $9::timestamptz, $9::timestamptz
         )`,
        [
          validated.reservationId,
          validated.requestId,
          JSON.stringify(payload),
          validated.requested.usdMicros,
          validated.requested.tokens,
          dayKey,
          monthKey,
          validated.digest,
          timestamp,
        ],
      );
      for (const allocation of validated.allocations) {
        await applyWindowDelta(
          allocation,
          { settled: 0, held: allocation.amount, unknownRetained: 0 },
          validated.nowMs,
        );
      }

      const evaluationInputs: GuardrailBudgetAlertEvaluationInput[] = [];
      for (const requirement of validated.requirements) {
        const state = await loadWindowRow(requirement, false);
        // An admitted sum cannot exceed its safe-integer cap.
        if (state && state.settled + state.held + state.unknownRetained > BigInt(requirement.cap)) {
          throw new GuardrailBudgetAdapterError();
        }
        evaluationInputs.push({
          scopeKind: requirement.scopeKind,
          scopeId: requirement.scopeId,
          metric: requirement.metric,
          windowKind: requirement.windowKind,
          windowKey: requirement.windowKey,
          cap: requirement.cap,
          settled: Number(state?.settled ?? 0n),
          held: Number(state?.held ?? 0n),
          unknownRetained: Number(state?.unknownRetained ?? 0n),
          policyVersion: validated.policyVersion,
          occurredAtMs: validated.nowMs,
          alertThresholdPercent: requirement.alertThresholdPercent,
        });
      }
      const events = evaluateAndBuildAlerts(evaluationInputs);
      const { insertedKeys } = await recordEvents(events);
      return {
        outcome: 'reserved',
        reservationId: validated.reservationId,
        requestId: validated.requestId,
        replayed: false,
        status: 'held',
        revision: 1,
        windowDayKey: dayKey,
        windowMonthKey: monthKey,
        allocations: validated.allocations,
        alerts: events,
        insertedAlertKeys: insertedKeys,
      };
    },

    async settleReservation(rawInput) {
      const input = validateSettleInput(rawInput);
      const transition = buildTransition('settle', {
        actualUsdMicros: input.actualUsdMicros,
        actualTokens: input.actualTokens,
      });
      await advisoryLock(reservationLockName(input.reservationId));
      const row = await loadReservation(input.reservationId, true);
      if (row === null) {
        return {
          ok: false,
          reservationId: input.reservationId,
          reasonCode: 'reservation_not_found',
        };
      }
      if (transitionMatches(row, transition)) return replayTransitionResult(row);
      if (row.status === 'denied' || row.status === 'released') return invalidStateResult(row);
      if (row.status === 'unknown_retained') return conflictTransitionResult(row);
      if (row.status === 'settled') {
        return row.transitionKind === 'settle'
          ? conflictTransitionResult(row)
          : invalidStateResult(row);
      }
      const bothNumbers = input.actualUsdMicros !== null && input.actualTokens !== null;
      if (!bothNumbers) {
        const deltas = row.payload.allocations.map((allocation) => ({
          allocation,
          delta: deltaForMarkUnknown(allocation),
        }));
        return transitionFromHeld(
          row,
          input.expectedRevision,
          'unknown_retained',
          null,
          null,
          null,
          null,
          input.settledAtMs,
          deltas,
          transition,
        );
      }
      const actualUsd = input.actualUsdMicros as number;
      const actualTokens = input.actualTokens as number;
      const deltas = row.payload.allocations.map((allocation) => ({
        allocation,
        delta: deltaForSettle(allocation, actualUsd, actualTokens),
      }));
      return transitionFromHeld(
        row,
        input.expectedRevision,
        'settled',
        actualUsd,
        actualTokens,
        null,
        null,
        input.settledAtMs,
        deltas,
        transition,
      );
    },

    async markReservationUnknown(rawInput) {
      const input = validateMarkUnknownInput(rawInput);
      const transition = buildTransition('mark_unknown', {});
      await advisoryLock(reservationLockName(input.reservationId));
      const row = await loadReservation(input.reservationId, true);
      if (row === null) {
        return {
          ok: false,
          reservationId: input.reservationId,
          reasonCode: 'reservation_not_found',
        };
      }
      if (transitionMatches(row, transition)) return replayTransitionResult(row);
      if (row.status === 'denied' || row.status === 'released' || row.status === 'settled') {
        return invalidStateResult(row);
      }
      if (row.status === 'unknown_retained') return conflictTransitionResult(row);
      const deltas = row.payload.allocations.map((allocation) => ({
        allocation,
        delta: deltaForMarkUnknown(allocation),
      }));
      return transitionFromHeld(
        row,
        input.expectedRevision,
        'unknown_retained',
        null,
        null,
        null,
        null,
        input.markedAtMs,
        deltas,
        transition,
      );
    },

    async releaseReservation(rawInput) {
      const input = validateReleaseInput(rawInput);
      if (input.reason === null) {
        return {
          ok: false,
          reservationId: input.reservationId,
          reasonCode: 'invalid_input',
        };
      }
      const transition = buildTransition('release', { reason: input.reason });
      await advisoryLock(reservationLockName(input.reservationId));
      const row = await loadReservation(input.reservationId, true);
      if (row === null) {
        return {
          ok: false,
          reservationId: input.reservationId,
          reasonCode: 'reservation_not_found',
        };
      }
      if (transitionMatches(row, transition)) return replayTransitionResult(row);
      if (row.status === 'denied' || row.status === 'unknown_retained') {
        return invalidStateResult(row);
      }
      if (row.status === 'released') return conflictTransitionResult(row);
      if (row.status === 'settled') return invalidStateResult(row);
      const deltas = row.payload.allocations.map((allocation) => ({
        allocation,
        delta: deltaForReleaseHeld(allocation),
      }));
      return transitionFromHeld(
        row,
        input.expectedRevision,
        'released',
        null,
        null,
        input.reason,
        null,
        input.releasedAtMs,
        deltas,
        transition,
      );
    },

    async reconcileUnknownReservation(rawInput) {
      const input = validateReconcileInput(rawInput);
      if (
        input.mode === 'invalid' ||
        input.invalidReason ||
        (input.mode === 'released' && input.reason === null)
      ) {
        return {
          ok: false,
          reservationId: input.reservationId,
          reasonCode: 'invalid_input',
        };
      }
      const transition = buildTransition('reconcile', {
        authoritativeUsdMicros: input.authoritativeUsdMicros,
        authoritativeTokens: input.authoritativeTokens,
        reconciledBy: input.reconciledBy,
        reconciliationReason: input.reason ?? null,
      });
      await advisoryLock(reservationLockName(input.reservationId));
      const row = await loadReservation(input.reservationId, true);
      if (row === null) {
        return {
          ok: false,
          reservationId: input.reservationId,
          reasonCode: 'reservation_not_found',
        };
      }
      if (transitionMatches(row, transition)) return replayTransitionResult(row);
      if (row.status === 'denied' || row.status === 'held') return invalidStateResult(row);
      if (row.status === 'unknown_retained') {
        if (input.expectedRevision !== undefined && input.expectedRevision !== row.revision) {
          return {
            ok: false,
            reservationId: row.reservationId,
            reasonCode: 'revision_conflict',
            currentStatus: row.status,
          };
        }
        if (row.transitionKind === 'reconcile') return conflictTransitionResult(row);
        const settledMode = input.mode === 'settled';
        const authoritativeUsd = input.authoritativeUsdMicros as number | null;
        const authoritativeTokens = input.authoritativeTokens as number | null;
        const deltas = row.payload.allocations.map((allocation) => ({
          allocation,
          delta: settledMode
            ? deltaForReconcileSettled(
                allocation,
                authoritativeUsd as number,
                authoritativeTokens as number,
              )
            : deltaForReconcileReleased(allocation),
        }));
        return transitionFromHeld(
          row,
          input.expectedRevision,
          settledMode ? 'settled' : 'released',
          settledMode ? authoritativeUsd : null,
          settledMode ? authoritativeTokens : null,
          settledMode ? (input.reason ?? null) : input.reason,
          input.reconciledBy,
          input.reconciledAtMs,
          deltas,
          transition,
        );
      }
      if (row.transitionKind === 'reconcile') return conflictTransitionResult(row);
      return invalidStateResult(row);
    },

    async getReservation(reservationId) {
      if (!isExactString(reservationId, 256)) {
        throw new GuardrailBudgetValidationError([
          'reservationId must be a non-empty trimmed string',
        ]);
      }
      const row = await loadReservation(reservationId, false);
      if (row === null) return null;
      return {
        reservationId: row.reservationId,
        requestId: row.requestId,
        status: row.status,
        orgId: row.payload.orgId,
        requested: {
          usdMicros: row.requestedUsdMicros,
          tokens: row.requestedTokens,
          requests: row.payload.requested.requests,
        },
        allocations: row.payload.allocations,
        settledUsdMicros: row.settledUsdMicros,
        settledTokens: row.settledTokens,
        windowDayKey: row.windowDayKey,
        windowMonthKey: row.windowMonthKey,
        payloadDigest: row.payloadDigest,
        revision: row.revision,
        reconciliationReason: row.reconciliationReason,
        reconciledBy: row.reconciledBy,
        createdAtMs: row.createdAtMs,
        updatedAtMs: row.updatedAtMs,
      };
    },

    async getWindowState(rawKey) {
      const key = validateBudgetKey(rawKey);
      const state = await loadWindowRow(key, false);
      return state === null ? null : windowStateToPublic(state);
    },

    async summarizeOutstanding(rawOptions) {
      if (rawOptions !== undefined && !isPlainObject(rawOptions)) {
        throw new GuardrailBudgetValidationError(['summary options must be an object']);
      }
      const options = rawOptions ?? {};
      const issues: string[] = [];
      collectUnknownKeys(options, summaryOptionKeys, 'summary options', issues);
      if (options.nowMs !== undefined && !isSafeTimestamp(options.nowMs)) {
        issues.push('nowMs must be a non-negative safe timestamp');
      }
      if (options.scopeKind !== undefined && !isScopeKind(options.scopeKind)) {
        issues.push('scopeKind is invalid');
      }
      if (options.scopeId !== undefined && !isIdentifier(options.scopeId)) {
        issues.push('scopeId is invalid');
      }
      if (options.metric !== undefined && !isMetric(options.metric)) {
        issues.push('metric is invalid');
      }
      if (options.includeSettled !== undefined && typeof options.includeSettled !== 'boolean') {
        issues.push('includeSettled must be boolean');
      }
      if (issues.length > 0) throw new GuardrailBudgetValidationError(issues);

      const filters: string[] = [];
      const params: unknown[] = [];
      if (options.scopeKind !== undefined) {
        params.push(options.scopeKind);
        filters.push(`scope_kind = $${params.length}`);
      }
      if (options.scopeId !== undefined) {
        params.push(options.scopeId);
        filters.push(`scope_id = $${params.length}`);
      }
      if (options.metric !== undefined) {
        params.push(options.metric);
        filters.push(`metric = $${params.length}`);
      }
      if (options.includeSettled === false) {
        filters.push('(held > 0 OR unknown_retained > 0)');
      }
      const windowRows = await queryable.query(
        `SELECT scope_kind, scope_id, metric, window_kind, window_key,
           settled::text AS settled, held::text AS held,
           unknown_retained::text AS unknown_retained, revision::text AS revision, updated_at
         FROM guardrail_budget_window${
           filters.length === 0 ? '' : ` WHERE ${filters.join(' AND ')}`
         }
         ORDER BY scope_kind, scope_id, window_kind, window_key, metric`,
        params,
      );
      const parsedWindows = windowRows.rows.map(parseWindowRow);
      const nowMs = options.nowMs as number | undefined;
      const currentDayKey = nowMs === undefined ? null : utcCalendarDayWindow(nowMs).key;
      const currentMonthKey = nowMs === undefined ? null : utcCalendarMonthWindow(nowMs).key;
      const currentMinuteKey = nowMs === undefined ? null : utcMinuteWindow(nowMs).key;
      const windows = parsedWindows.map((state) => {
        let carried = false;
        if (nowMs !== undefined) {
          const currentKey =
            state.key.windowKind === 'day'
              ? currentDayKey
              : state.key.windowKind === 'month'
                ? currentMonthKey
                : currentMinuteKey;
          carried = state.key.windowKey !== currentKey;
        }
        return { ...windowStateToPublic(state), carriedAcrossRollover: carried };
      });
      let totalsSettled = 0n;
      let totalsHeld = 0n;
      let totalsUnknown = 0n;
      let carriedHeld = 0n;
      let carriedUnknown = 0n;
      for (const window of windows) {
        totalsSettled += BigInt(window.settled);
        totalsHeld += BigInt(window.held);
        totalsUnknown += BigInt(window.unknownRetained);
        if (window.carriedAcrossRollover) {
          carriedHeld += BigInt(window.held);
          carriedUnknown += BigInt(window.unknownRetained);
        }
      }

      const reservationRows = await queryable.query(
        `SELECT ${reservationSelectColumns}
         FROM guardrail_budget_reservation
         WHERE status IN ('held', 'unknown_retained')
         ORDER BY created_at, reservation_id`,
      );
      const parsedReservations = reservationRows.rows.map(parseReservationRow);
      const filterActive =
        options.scopeKind !== undefined ||
        options.scopeId !== undefined ||
        options.metric !== undefined;
      const allocationMatches = (allocation: GuardrailBudgetAllocation): boolean =>
        (options.scopeKind === undefined || allocation.scopeKind === options.scopeKind) &&
        (options.scopeId === undefined || allocation.scopeId === options.scopeId) &&
        (options.metric === undefined || allocation.metric === options.metric);
      const filteredReservations = parsedReservations.flatMap((row) => {
        const matchingAllocations = filterActive
          ? row.payload.allocations.filter(allocationMatches)
          : [...row.payload.allocations];
        if (filterActive && matchingAllocations.length === 0) return [];
        return [{ row, allocations: matchingAllocations }];
      });
      let reservations: GuardrailBudgetOutstandingReservation[];
      if (nowMs === undefined) {
        reservations = filteredReservations.map(({ row, allocations }) => ({
          reservationId: row.reservationId,
          requestId: row.requestId,
          status: row.status as 'held' | 'unknown_retained',
          requested: row.payload.requested,
          allocations,
          windowDayKey: row.windowDayKey,
          windowMonthKey: row.windowMonthKey,
          revision: row.revision,
          createdAtMs: row.createdAtMs,
          updatedAtMs: row.updatedAtMs,
          carriedAcrossRollover: false,
        }));
      } else {
        const retained = retainUnsettledHoldsAcrossRollover(
          filteredReservations.map(({ row, allocations }) => ({
            reservationId: row.reservationId,
            requestId: row.requestId,
            status: row.status as 'held' | 'unknown_retained',
            requested: row.payload.requested,
            allocations,
            windowDayKey: row.windowDayKey,
            windowMonthKey: row.windowMonthKey,
            revision: row.revision,
            createdAtMs: row.createdAtMs,
            updatedAtMs: row.updatedAtMs,
            windowKey: row.windowDayKey,
          })),
          utcCalendarDayWindow(nowMs),
        );
        reservations = retained.retained.map(({ windowKey: _windowKey, ...entry }) => entry);
      }
      return {
        windows,
        reservations,
        totals: {
          settled: serializeExactInteger(totalsSettled),
          held: serializeExactInteger(totalsHeld),
          unknownRetained: serializeExactInteger(totalsUnknown),
          outstanding: serializeExactInteger(totalsHeld + totalsUnknown),
        },
        carriedAcrossRollover: {
          held: serializeExactInteger(carriedHeld),
          unknownRetained: serializeExactInteger(carriedUnknown),
        },
      };
    },

    async recordBudgetAlertIfNew(event) {
      return recordBudgetAlertIfNew(queryable, event);
    },
  };
}

type ExclusiveRunner = <T>(work: () => Promise<T>) => Promise<T>;

function createExclusiveRunner(): ExclusiveRunner {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work, work);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

// Advisory locks are re-entrant within a transaction. Queue whole operations,
// including reads, so no caller observes an intermediate set of counters.
function createLedgerScope(queryable: GuardrailBudgetQueryable) {
  const operations = createLedgerOperations(queryable);
  const enqueue = createExclusiveRunner();
  let closed = false;
  const run: ExclusiveRunner = (work) =>
    closed
      ? Promise.reject(new Error('Guardrail budget transaction ledger is closed'))
      : enqueue(work);
  const ledger: GuardrailBudgetLedger = {
    reserveBudgets: (input) => run(() => operations.reserveBudgets(input)),
    settleReservation: (input) => run(() => operations.settleReservation(input)),
    markReservationUnknown: (input) => run(() => operations.markReservationUnknown(input)),
    releaseReservation: (input) => run(() => operations.releaseReservation(input)),
    reconcileUnknownReservation: (input) =>
      run(() => operations.reconcileUnknownReservation(input)),
    getReservation: (id) => run(() => operations.getReservation(id)),
    getWindowState: (key) => run(() => operations.getWindowState(key)),
    summarizeOutstanding: (options) => run(() => operations.summarizeOutstanding(options)),
    recordBudgetAlertIfNew: (event) => run(() => operations.recordBudgetAlertIfNew(event)),
  };
  return {
    ledger,
    close() {
      closed = true;
      // Promise.all may reject while other operations are still queued.
      return enqueue(async () => undefined);
    },
  };
}

export function createGuardrailBudgetLedger(
  queryable: GuardrailBudgetQueryable,
): GuardrailBudgetLedger {
  return createLedgerScope(queryable).ledger;
}

async function withLedger<T>(
  tx: GuardrailBudgetQueryable,
  work: (ledger: GuardrailBudgetLedger) => Promise<T>,
): Promise<T> {
  // PostgreSQL aborts the transaction on a statement error even if work
  // catches the rejection. Preserve the first error through queue draining.
  let failure: { error: unknown } | undefined;
  const scope = createLedgerScope({
    async query(sql, params) {
      if (failure) throw failure.error;
      try {
        return await tx.query(sql, params);
      } catch (error) {
        failure = { error };
        throw error;
      }
    },
  });
  let result: T;
  try {
    result = await work(scope.ledger);
  } catch (error) {
    throw failure ? failure.error : error;
  } finally {
    await scope.close();
  }
  if (failure) throw failure.error;
  return result;
}

const clientExclusiveRunners = new WeakMap<object, ExclusiveRunner>();

function runnerForClient(client: GuardrailBudgetSqlClient): ExclusiveRunner {
  const key = client as unknown as object;
  let runner = clientExclusiveRunners.get(key);
  if (runner === undefined) {
    runner = createExclusiveRunner();
    clientExclusiveRunners.set(key, runner);
  }
  return runner;
}

async function withTransaction<T>(
  client: GuardrailBudgetSqlClient,
  work: (ledger: GuardrailBudgetLedger) => Promise<T>,
): Promise<T> {
  return runnerForClient(client)(async () => {
    if (typeof client.transaction === 'function') {
      return client.transaction((tx) => withLedger(tx, work));
    }
    await client.query('BEGIN');
    try {
      const result = await withLedger(client, work);
      const commit = await client.query('COMMIT');
      if (commit.command === 'ROLLBACK') {
        throw new Error('Guardrail budget transaction aborted at commit');
      }
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the original failure when rollback itself fails.
      }
      throw error;
    }
  });
}

export function createGuardrailBudgetStore(client: GuardrailBudgetSqlClient): GuardrailBudgetStore {
  const runClientQuery = <T>(work: () => Promise<T>): Promise<T> => runnerForClient(client)(work);
  return {
    reserveBudgets: (input) => withTransaction(client, (ledger) => ledger.reserveBudgets(input)),
    settleReservation: (input) =>
      withTransaction(client, (ledger) => ledger.settleReservation(input)),
    markReservationUnknown: (input) =>
      withTransaction(client, (ledger) => ledger.markReservationUnknown(input)),
    releaseReservation: (input) =>
      withTransaction(client, (ledger) => ledger.releaseReservation(input)),
    reconcileUnknownReservation: (input) =>
      withTransaction(client, (ledger) => ledger.reconcileUnknownReservation(input)),
    getReservation: (reservationId) =>
      runClientQuery(() => createGuardrailBudgetLedger(client).getReservation(reservationId)),
    getWindowState: (key) =>
      runClientQuery(() => createGuardrailBudgetLedger(client).getWindowState(key)),
    summarizeOutstanding: (options) =>
      runClientQuery(() => createGuardrailBudgetLedger(client).summarizeOutstanding(options)),
    recordBudgetAlertIfNew: (event) => runClientQuery(() => recordBudgetAlertIfNew(client, event)),
    transaction: (work) => withTransaction(client, work),
  };
}
