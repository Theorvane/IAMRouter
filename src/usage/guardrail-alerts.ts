/**
 * Pure integer-only guardrail budget alert evaluation and durable dedup recording.
 *
 * Events contain only validated identifiers, window keys and integer counters:
 * no prompt text, response bodies, API keys or secrets. Threshold arithmetic uses
 * exact BigInt cross-multiplication with no floating-point percentages.
 */

import {
  DEFAULT_ALERT_THRESHOLD_PERCENT,
  GUARDRAIL_SCOPE_KINDS,
  type GuardrailScopeKind,
  HARD_LIMIT_PERCENT,
} from '../policy/guardrail-policy.ts';

export const GUARDRAIL_BUDGET_METRICS = [
  'usd_micros',
  'tokens',
  'requests_day',
  'requests_minute',
] as const;
export type GuardrailBudgetMetric = (typeof GUARDRAIL_BUDGET_METRICS)[number];

export const GUARDRAIL_BUDGET_WINDOW_KINDS = ['day', 'month', 'minute'] as const;
export type GuardrailBudgetWindowKind = (typeof GUARDRAIL_BUDGET_WINDOW_KINDS)[number];

export type GuardrailBudgetAlertKind = 'threshold_alert' | 'hard_stop';

/** Safe integers stay numbers; exact sums beyond Number.MAX_SAFE_INTEGER serialize as decimal strings. */
export type GuardrailBudgetExactInteger = number | string;

export interface GuardrailBudgetAlertEvent {
  readonly kind: GuardrailBudgetAlertKind;
  readonly dedupKey: string;
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly metric: GuardrailBudgetMetric;
  readonly windowKind: GuardrailBudgetWindowKind;
  readonly windowKey: string;
  readonly policyVersion: number;
  readonly thresholdPercent: number;
  readonly cap: GuardrailBudgetExactInteger;
  readonly settled: GuardrailBudgetExactInteger;
  readonly held: GuardrailBudgetExactInteger;
  readonly unknownRetained: GuardrailBudgetExactInteger;
  readonly projected: GuardrailBudgetExactInteger;
  readonly occurredAt: number;
}

export interface GuardrailBudgetAlertEvaluationInput {
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly metric: GuardrailBudgetMetric;
  readonly windowKind: GuardrailBudgetWindowKind;
  readonly windowKey: string;
  readonly cap: number;
  readonly settled: number;
  readonly held: number;
  readonly unknownRetained: number;
  readonly requestedAmount?: number;
  readonly policyVersion: number;
  readonly occurredAtMs: number;
  readonly alertThresholdPercent?: number | null;
}

export interface BudgetAlertDedupKeyInput {
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly metric: GuardrailBudgetMetric;
  readonly windowKind: GuardrailBudgetWindowKind;
  readonly windowKey: string;
  readonly thresholdPercent: number;
  readonly policyVersion: number;
}

export interface GuardrailBudgetAlertSqlClient {
  query(sql: string, params?: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

export class GuardrailBudgetAlertValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues[0] ?? 'Invalid guardrail budget alert input');
    this.name = 'GuardrailBudgetAlertValidationError';
    this.issues = Object.freeze([...issues]);
  }
}

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;
const windowKeyPattern =
  /^utc-(?:day:\d{4}-\d{2}-\d{2}|month:\d{4}-\d{2}|minute:\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/;

const evaluationKeys = new Set([
  'scopeKind',
  'scopeId',
  'metric',
  'windowKind',
  'windowKey',
  'cap',
  'settled',
  'held',
  'unknownRetained',
  'requestedAmount',
  'policyVersion',
  'occurredAtMs',
  'alertThresholdPercent',
]);

const eventKeys = new Set([
  'kind',
  'dedupKey',
  'scopeKind',
  'scopeId',
  'metric',
  'windowKind',
  'windowKey',
  'policyVersion',
  'thresholdPercent',
  'cap',
  'settled',
  'held',
  'unknownRetained',
  'projected',
  'occurredAt',
]);

const dedupKeyInputKeys = new Set([
  'scopeKind',
  'scopeId',
  'metric',
  'windowKind',
  'windowKey',
  'thresholdPercent',
  'policyVersion',
]);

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

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 256 &&
    !hasControlChars(value) &&
    identifierPattern.test(value)
  );
}

function isWindowKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    !hasControlChars(value) &&
    windowKeyPattern.test(value)
  );
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isSafeTimestamp(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime());
}

function collectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  issues: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key))
      issues.push(`unexpected field ${/^[A-Za-z0-9_]{1,64}$/.test(key) ? key : '<invalid>'}`);
  }
}

function serializeExactInteger(value: bigint): GuardrailBudgetExactInteger {
  if (value < 0n) {
    throw new GuardrailBudgetAlertValidationError(['exact integer must be non-negative']);
  }
  if (value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  return value.toString();
}

function isExactNonNegativeInteger(value: unknown): value is GuardrailBudgetExactInteger {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0;
  return (
    typeof value === 'string' &&
    /^(?:0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}

/** Collision-free tuple encoding: every part is length-prefixed before joining. */
export function encodeLengthDelimitedKey(parts: readonly string[]): string {
  if (!Array.isArray(parts) || parts.some((part) => typeof part !== 'string')) {
    throw new GuardrailBudgetAlertValidationError(['key parts must be an array of strings']);
  }
  return parts.map((part) => `${part.length}:${part}`).join('|');
}

function validateDedupKeyInput(raw: unknown): BudgetAlertDedupKeyInput {
  if (!isPlainObject(raw)) {
    throw new GuardrailBudgetAlertValidationError(['dedup key input must be an object']);
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, dedupKeyInputKeys, issues);
  if (!isScopeKind(raw.scopeKind)) issues.push('scopeKind is invalid');
  if (!isIdentifier(raw.scopeId)) issues.push('scopeId is invalid');
  if (!isMetric(raw.metric)) issues.push('metric is invalid');
  if (!isWindowKind(raw.windowKind)) issues.push('windowKind is invalid');
  if (!isWindowKey(raw.windowKey)) issues.push('windowKey is invalid');
  if (
    typeof raw.thresholdPercent !== 'number' ||
    !Number.isInteger(raw.thresholdPercent) ||
    raw.thresholdPercent < 1 ||
    raw.thresholdPercent > HARD_LIMIT_PERCENT
  ) {
    issues.push(`thresholdPercent must be an integer between 1 and ${HARD_LIMIT_PERCENT}`);
  }
  if (!isPositiveSafeInteger(raw.policyVersion)) {
    issues.push('policyVersion must be an integer >= 1');
  }
  if (issues.length > 0) throw new GuardrailBudgetAlertValidationError(issues);
  return {
    scopeKind: raw.scopeKind as GuardrailScopeKind,
    scopeId: raw.scopeId as string,
    metric: raw.metric as GuardrailBudgetMetric,
    windowKind: raw.windowKind as GuardrailBudgetWindowKind,
    windowKey: raw.windowKey as string,
    thresholdPercent: raw.thresholdPercent as number,
    policyVersion: raw.policyVersion as number,
  };
}

export function encodeBudgetAlertDedupKey(raw: BudgetAlertDedupKeyInput): string {
  const input = validateDedupKeyInput(raw);
  return encodeLengthDelimitedKey([
    'guardrail-budget-alert-v1',
    input.scopeKind,
    input.scopeId,
    input.metric,
    input.windowKind,
    input.windowKey,
    String(input.thresholdPercent),
    String(input.policyVersion),
  ]);
}

function validateEvaluationInput(raw: unknown): {
  readonly input: GuardrailBudgetAlertEvaluationInput;
  readonly thresholdPercent: number;
} {
  if (!isPlainObject(raw)) {
    throw new GuardrailBudgetAlertValidationError(['alert evaluation input must be an object']);
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, evaluationKeys, issues);
  if (!isScopeKind(raw.scopeKind)) issues.push('scopeKind is invalid');
  if (!isIdentifier(raw.scopeId)) issues.push('scopeId is invalid');
  if (!isMetric(raw.metric)) issues.push('metric is invalid');
  if (!isWindowKind(raw.windowKind)) issues.push('windowKind is invalid');
  if (!isWindowKey(raw.windowKey)) issues.push('windowKey is invalid');
  if (!isNonNegativeSafeInteger(raw.cap)) issues.push('cap must be a non-negative safe integer');
  for (const field of ['settled', 'held', 'unknownRetained'] as const) {
    if (!isNonNegativeSafeInteger(raw[field])) {
      issues.push(`${field} must be a non-negative safe integer`);
    }
  }
  if (raw.requestedAmount !== undefined && !isNonNegativeSafeInteger(raw.requestedAmount)) {
    issues.push('requestedAmount must be a non-negative safe integer');
  }
  if (!isPositiveSafeInteger(raw.policyVersion)) {
    issues.push('policyVersion must be an integer >= 1');
  }
  if (!isSafeTimestamp(raw.occurredAtMs)) {
    issues.push('occurredAtMs must be a non-negative safe timestamp');
  }
  let thresholdPercent = DEFAULT_ALERT_THRESHOLD_PERCENT;
  if (raw.alertThresholdPercent !== undefined && raw.alertThresholdPercent !== null) {
    if (
      typeof raw.alertThresholdPercent !== 'number' ||
      !Number.isInteger(raw.alertThresholdPercent) ||
      raw.alertThresholdPercent < 1 ||
      raw.alertThresholdPercent > 99
    ) {
      issues.push('alertThresholdPercent must be an integer between 1 and 99');
    } else {
      thresholdPercent = raw.alertThresholdPercent;
    }
  }
  if (issues.length > 0) throw new GuardrailBudgetAlertValidationError(issues);
  return {
    input: {
      scopeKind: raw.scopeKind as GuardrailScopeKind,
      scopeId: raw.scopeId as string,
      metric: raw.metric as GuardrailBudgetMetric,
      windowKind: raw.windowKind as GuardrailBudgetWindowKind,
      windowKey: raw.windowKey as string,
      cap: raw.cap as number,
      settled: raw.settled as number,
      held: raw.held as number,
      unknownRetained: raw.unknownRetained as number,
      ...(raw.requestedAmount === undefined
        ? {}
        : { requestedAmount: raw.requestedAmount as number }),
      policyVersion: raw.policyVersion as number,
      occurredAtMs: raw.occurredAtMs as number,
    },
    thresholdPercent,
  };
}

export function evaluateBudgetAlert(
  rawInput: GuardrailBudgetAlertEvaluationInput,
): readonly GuardrailBudgetAlertEvent[] {
  const { input, thresholdPercent } = validateEvaluationInput(rawInput);
  const cap = BigInt(input.cap);
  const requested = BigInt(input.requestedAmount ?? 0);
  const projectedBig =
    BigInt(input.settled) + BigInt(input.held) + BigInt(input.unknownRetained) + requested;
  const projected = serializeExactInteger(projectedBig);
  const base = {
    scopeKind: input.scopeKind,
    scopeId: input.scopeId,
    metric: input.metric,
    windowKind: input.windowKind,
    windowKey: input.windowKey,
    policyVersion: input.policyVersion,
    cap: input.cap,
    settled: input.settled,
    held: input.held,
    unknownRetained: input.unknownRetained,
    projected,
    occurredAt: input.occurredAtMs,
  };
  const events: GuardrailBudgetAlertEvent[] = [];
  const dedupKeyFor = (threshold: number) =>
    encodeBudgetAlertDedupKey({
      scopeKind: input.scopeKind,
      scopeId: input.scopeId,
      metric: input.metric,
      windowKind: input.windowKind,
      windowKey: input.windowKey,
      thresholdPercent: threshold,
      policyVersion: input.policyVersion,
    });
  const thresholdHit = projectedBig > 0n && projectedBig * 100n >= cap * BigInt(thresholdPercent);
  if (thresholdHit) {
    events.push({
      kind: 'threshold_alert',
      dedupKey: dedupKeyFor(thresholdPercent),
      ...base,
      thresholdPercent,
    });
  }
  const hardStopHit = projectedBig > 0n && projectedBig * 100n >= cap * BigInt(HARD_LIMIT_PERCENT);
  if (hardStopHit) {
    events.push({
      kind: 'hard_stop',
      dedupKey: dedupKeyFor(HARD_LIMIT_PERCENT),
      ...base,
      thresholdPercent: HARD_LIMIT_PERCENT,
    });
  }
  return events;
}

export function evaluateAndBuildAlerts(
  inputs: readonly GuardrailBudgetAlertEvaluationInput[],
): readonly GuardrailBudgetAlertEvent[] {
  if (!Array.isArray(inputs)) {
    throw new GuardrailBudgetAlertValidationError(['alert inputs must be an array']);
  }
  const events: GuardrailBudgetAlertEvent[] = [];
  for (const input of inputs) {
    events.push(...evaluateBudgetAlert(input));
  }
  return events;
}

export function validateBudgetAlertEvent(raw: unknown): GuardrailBudgetAlertEvent {
  if (!isPlainObject(raw)) {
    throw new GuardrailBudgetAlertValidationError(['alert event must be an object']);
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, eventKeys, issues);
  if (!isScopeKind(raw.scopeKind)) issues.push('scopeKind is invalid');
  if (!isIdentifier(raw.scopeId)) issues.push('scopeId is invalid');
  if (!isMetric(raw.metric)) issues.push('metric is invalid');
  if (!isWindowKind(raw.windowKind)) issues.push('windowKind is invalid');
  if (!isWindowKey(raw.windowKey)) issues.push('windowKey is invalid');
  if (!isPositiveSafeInteger(raw.policyVersion)) {
    issues.push('policyVersion must be an integer >= 1');
  }
  if (
    typeof raw.thresholdPercent !== 'number' ||
    !Number.isInteger(raw.thresholdPercent) ||
    raw.thresholdPercent < 1 ||
    raw.thresholdPercent > HARD_LIMIT_PERCENT
  ) {
    issues.push('thresholdPercent is invalid');
  }
  if (raw.kind !== 'threshold_alert' && raw.kind !== 'hard_stop') {
    issues.push('kind is invalid');
  }
  const kindMatchesThreshold =
    (raw.kind === 'hard_stop' && raw.thresholdPercent === HARD_LIMIT_PERCENT) ||
    (raw.kind === 'threshold_alert' &&
      typeof raw.thresholdPercent === 'number' &&
      raw.thresholdPercent >= 1 &&
      raw.thresholdPercent <= 99);
  if (!kindMatchesThreshold) issues.push('kind does not match thresholdPercent');
  for (const field of ['cap', 'settled', 'held', 'unknownRetained', 'projected'] as const) {
    if (!isExactNonNegativeInteger(raw[field])) {
      issues.push(`${field} must be an exact integer between 0 and 9223372036854775807`);
    }
  }
  if (!isSafeTimestamp(raw.occurredAt)) issues.push('occurredAt must be a safe timestamp');
  if (typeof raw.dedupKey !== 'string' || raw.dedupKey.length === 0 || raw.dedupKey.length > 1024) {
    issues.push('dedupKey is invalid');
  }
  if (issues.length > 0) throw new GuardrailBudgetAlertValidationError(issues);
  const event: GuardrailBudgetAlertEvent = {
    kind: raw.kind as GuardrailBudgetAlertKind,
    dedupKey: raw.dedupKey as string,
    scopeKind: raw.scopeKind as GuardrailScopeKind,
    scopeId: raw.scopeId as string,
    metric: raw.metric as GuardrailBudgetMetric,
    windowKind: raw.windowKind as GuardrailBudgetWindowKind,
    windowKey: raw.windowKey as string,
    policyVersion: raw.policyVersion as number,
    thresholdPercent: raw.thresholdPercent as number,
    cap: raw.cap as GuardrailBudgetExactInteger,
    settled: raw.settled as GuardrailBudgetExactInteger,
    held: raw.held as GuardrailBudgetExactInteger,
    unknownRetained: raw.unknownRetained as GuardrailBudgetExactInteger,
    projected: raw.projected as GuardrailBudgetExactInteger,
    occurredAt: raw.occurredAt as number,
  };
  const expectedDedupKey = encodeBudgetAlertDedupKey({
    scopeKind: event.scopeKind,
    scopeId: event.scopeId,
    metric: event.metric,
    windowKind: event.windowKind,
    windowKey: event.windowKey,
    thresholdPercent: event.thresholdPercent,
    policyVersion: event.policyVersion,
  });
  if (event.dedupKey !== expectedDedupKey) {
    throw new GuardrailBudgetAlertValidationError([
      'dedupKey does not match event scope, window, threshold and policyVersion',
    ]);
  }
  return event;
}

export async function recordBudgetAlertIfNew(
  client: GuardrailBudgetAlertSqlClient,
  rawEvent: GuardrailBudgetAlertEvent,
): Promise<{ readonly inserted: boolean }> {
  const event = validateBudgetAlertEvent(rawEvent);
  const result = await client.query(
    `INSERT INTO guardrail_budget_alert (
      dedup_key, scope_kind, scope_id, metric, window_kind, window_key,
      threshold_percent, policy_version, kind, cap, settled, held,
      unknown_retained, projected, occurred_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::bigint, $15::timestamptz)
    ON CONFLICT (dedup_key) DO NOTHING
    RETURNING dedup_key`,
    [
      event.dedupKey,
      event.scopeKind,
      event.scopeId,
      event.metric,
      event.windowKind,
      event.windowKey,
      event.thresholdPercent,
      event.policyVersion,
      event.kind,
      event.cap,
      event.settled,
      event.held,
      event.unknownRetained,
      String(event.projected),
      new Date(event.occurredAt).toISOString(),
    ],
  );
  return { inserted: result.rows.length > 0 };
}
