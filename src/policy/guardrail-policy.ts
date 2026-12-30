/**
 * Pure, deterministic scoped guardrail policy validation and evaluation.
 *
 * The module never reads the clock, environment, database or network. Callers
 * pass every input explicitly, and missing or malformed policy data fails
 * closed. Scopes intersect allowlists and union denylists; deny always wins.
 */

export const GUARDRAIL_SCOPE_KINDS = [
  'org',
  'principal',
  'key',
  'router',
  'provider_account',
] as const;

export type GuardrailScopeKind = (typeof GUARDRAIL_SCOPE_KINDS)[number];

export const DEFAULT_ALERT_THRESHOLD_PERCENT = 80;
export const HARD_LIMIT_PERCENT = 100;

export interface GuardrailDestination {
  readonly providerKind: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly region: string;
}

export interface GuardrailScope {
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly version: number;
  readonly generation: number;
  readonly requireZdr?: boolean;
  readonly sessionAffinityEnabled?: boolean;
  readonly allowedProviders?: readonly string[] | null;
  readonly deniedProviders?: readonly string[] | null;
  readonly allowedModels?: readonly string[] | null;
  readonly deniedModels?: readonly string[] | null;
  readonly allowedRegions?: readonly string[] | null;
  readonly deniedRegions?: readonly string[] | null;
  readonly dailyUsdMicros?: number | null;
  readonly monthlyUsdMicros?: number | null;
  readonly dailyTokens?: number | null;
  readonly monthlyTokens?: number | null;
  readonly requestsPerMinute?: number | null;
  readonly requestsPerDay?: number | null;
  readonly alertThresholdPercent?: number;
}

export interface GuardrailContext {
  readonly orgId: string;
  readonly principalId: string;
  readonly keyId: string;
  readonly routerId: string;
  readonly accountId?: string;
}

export interface GuardrailPolicyInput {
  readonly scopes: readonly GuardrailScope[];
  readonly context: GuardrailContext;
  readonly destination?: GuardrailDestination;
  readonly requestRequireZdr?: boolean;
  readonly nowMs: number;
}

export interface GuardrailWindow {
  readonly key: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly startIso: string;
  readonly endIso: string;
}

export interface GuardrailWindowPair {
  readonly day: GuardrailWindow;
  readonly month: GuardrailWindow;
}

export interface EffectiveGuardrailCaps {
  readonly dailyUsdMicros: number | null;
  readonly monthlyUsdMicros: number | null;
  readonly dailyTokens: number | null;
  readonly monthlyTokens: number | null;
  readonly requestsPerMinute: number | null;
  readonly requestsPerDay: number | null;
  readonly alertThresholdPercent: number | null;
  readonly anyCapConfigured: boolean;
}

export interface MatchedGuardrailScope {
  readonly scopeKind: GuardrailScopeKind;
  readonly scopeId: string;
  readonly version: number;
  readonly generation: number;
}

export interface ResolvedGuardrailPolicy {
  readonly allowedProviders: readonly string[] | null;
  readonly deniedProviders: readonly string[];
  readonly allowedModels: readonly string[] | null;
  readonly deniedModels: readonly string[];
  readonly allowedRegions: readonly string[] | null;
  readonly deniedRegions: readonly string[];
  readonly effectiveCaps: EffectiveGuardrailCaps;
  readonly effectiveZdrRequired: boolean;
  readonly sessionAffinityEnabled: boolean;
  readonly matchedScopes: readonly MatchedGuardrailScope[];
  readonly windows: GuardrailWindowPair;
  readonly resolvedAccountId: string | null;
}

export type GuardrailDecision = 'allow' | 'deny';

export type CandidateGuardrailReasonCode =
  | 'allowed'
  | 'invalid_destination'
  | 'account_scope_unbound'
  | 'account_scope_mismatch'
  | 'denied_provider'
  | 'provider_not_allowed'
  | 'denied_model'
  | 'model_not_allowed'
  | 'denied_region'
  | 'region_not_allowed';

export type GuardrailReasonCode =
  | CandidateGuardrailReasonCode
  | 'invalid_input'
  | 'invalid_policy'
  | 'invalid_context';

export interface CandidateGuardrailEvaluation {
  readonly allowed: boolean;
  readonly reasonCode: CandidateGuardrailReasonCode;
}

export interface GuardrailExclusion {
  readonly providerKind: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly region: string;
  readonly reasonCode: CandidateGuardrailReasonCode;
}

export interface GuardrailPolicyResult {
  readonly decision: GuardrailDecision;
  readonly reasonCode: GuardrailReasonCode;
  readonly effectiveZdrRequired: boolean;
  readonly allowedProviders: readonly string[] | null;
  readonly deniedProviders: readonly string[];
  readonly allowedModels: readonly string[] | null;
  readonly deniedModels: readonly string[];
  readonly allowedRegions: readonly string[] | null;
  readonly deniedRegions: readonly string[];
  readonly effectiveCaps: EffectiveGuardrailCaps | null;
  readonly sessionAffinityEnabled: boolean;
  readonly matchedScopes: readonly MatchedGuardrailScope[];
  readonly windows: GuardrailWindowPair | null;
  readonly resolvedAccountId: string | null;
  readonly exclusions: readonly GuardrailExclusion[];
  readonly validationErrors: readonly string[];
}

export type GuardrailValidationReasonCode =
  | 'invalid_policy'
  | 'invalid_context'
  | 'invalid_destination'
  | 'invalid_input';

export class GuardrailPolicyValidationError extends Error {
  readonly issues: readonly string[];
  readonly reasonCode: GuardrailValidationReasonCode;

  constructor(
    issues: readonly string[],
    reasonCode: GuardrailValidationReasonCode = 'invalid_policy',
  ) {
    super(issues[0] ?? 'Invalid guardrail policy');
    this.name = 'GuardrailPolicyValidationError';
    this.issues = Object.freeze([...issues]);
    this.reasonCode = reasonCode;
  }
}

const allowedScopeKeys = new Set([
  'scopeKind',
  'scopeId',
  'version',
  'generation',
  'requireZdr',
  'sessionAffinityEnabled',
  'allowedProviders',
  'deniedProviders',
  'allowedModels',
  'deniedModels',
  'allowedRegions',
  'deniedRegions',
  'dailyUsdMicros',
  'monthlyUsdMicros',
  'dailyTokens',
  'monthlyTokens',
  'requestsPerMinute',
  'requestsPerDay',
  'alertThresholdPercent',
]);

const allowedContextKeys = new Set(['orgId', 'principalId', 'keyId', 'routerId', 'accountId']);
const allowedDestinationKeys = new Set(['providerKind', 'accountId', 'modelId', 'region']);
const allowedInputKeys = new Set([
  'scopes',
  'context',
  'destination',
  'requestRequireZdr',
  'nowMs',
]);

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;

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

function isIdentifier(value: unknown, maxLength = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= maxLength &&
    !hasControlChars(value) &&
    identifierPattern.test(value)
  );
}

function isSafePositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isSafeTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function safeFieldName(key: string): string {
  return /^[A-Za-z0-9_]{1,64}$/.test(key) ? key : '<invalid>';
}

function collectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
  issues: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(`${label} has unexpected field ${safeFieldName(key)}`);
  }
}

function normalizeStringList(
  value: unknown,
  field: string,
  issues: string[],
): readonly string[] | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value)) {
    issues.push(`${field} must be an array of trimmed non-empty strings or null`);
    return undefined;
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      issues.push(`${field} entries must be strings`);
      continue;
    }
    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed.length > 256 || hasControlChars(trimmed)) {
      issues.push(`${field} entries must be non-empty trimmed strings`);
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

function normalizeCap(
  value: unknown,
  field: string,
  minimum: number,
  issues: string[],
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    issues.push(`${field} must be null or a safe integer >= ${minimum}`);
    return undefined;
  }
  return value;
}

function validateScopeEntry(raw: unknown, index: number, issues: string[]): GuardrailScope | null {
  const label = `scope[${index}]`;
  if (!isPlainObject(raw)) {
    issues.push(`${label} must be an object`);
    return null;
  }
  collectUnknownKeys(raw, allowedScopeKeys, label, issues);

  const scopeKind = raw.scopeKind;
  if (
    typeof scopeKind !== 'string' ||
    !GUARDRAIL_SCOPE_KINDS.includes(scopeKind as GuardrailScopeKind)
  ) {
    issues.push(`${label}.scopeKind is invalid`);
  }
  const scopeId = raw.scopeId;
  if (!isIdentifier(scopeId)) issues.push(`${label}.scopeId is invalid`);
  const version = raw.version;
  if (!isSafePositiveInteger(version)) issues.push(`${label}.version must be an integer >= 1`);
  const generation = raw.generation;
  if (!isSafePositiveInteger(generation))
    issues.push(`${label}.generation must be an integer >= 1`);

  let requireZdr: boolean | undefined;
  if (raw.requireZdr !== undefined) {
    if (typeof raw.requireZdr !== 'boolean') issues.push(`${label}.requireZdr must be boolean`);
    else requireZdr = raw.requireZdr;
  }
  let sessionAffinityEnabled: boolean | undefined;
  if (raw.sessionAffinityEnabled !== undefined) {
    if (typeof raw.sessionAffinityEnabled !== 'boolean') {
      issues.push(`${label}.sessionAffinityEnabled must be boolean`);
    } else {
      sessionAffinityEnabled = raw.sessionAffinityEnabled;
      if (sessionAffinityEnabled && scopeKind !== 'router') {
        issues.push(`${label}.sessionAffinityEnabled is only valid on router scopes`);
      }
    }
  }

  const allowedProviders = normalizeStringList(
    raw.allowedProviders,
    `${label}.allowedProviders`,
    issues,
  );
  const deniedProviders = normalizeStringList(
    raw.deniedProviders,
    `${label}.deniedProviders`,
    issues,
  );
  const allowedModels = normalizeStringList(raw.allowedModels, `${label}.allowedModels`, issues);
  const deniedModels = normalizeStringList(raw.deniedModels, `${label}.deniedModels`, issues);
  const allowedRegions = normalizeStringList(raw.allowedRegions, `${label}.allowedRegions`, issues);
  const deniedRegions = normalizeStringList(raw.deniedRegions, `${label}.deniedRegions`, issues);

  const dailyUsdMicros = normalizeCap(raw.dailyUsdMicros, `${label}.dailyUsdMicros`, 0, issues);
  const monthlyUsdMicros = normalizeCap(
    raw.monthlyUsdMicros,
    `${label}.monthlyUsdMicros`,
    0,
    issues,
  );
  const dailyTokens = normalizeCap(raw.dailyTokens, `${label}.dailyTokens`, 0, issues);
  const monthlyTokens = normalizeCap(raw.monthlyTokens, `${label}.monthlyTokens`, 0, issues);
  const requestsPerMinute = normalizeCap(
    raw.requestsPerMinute,
    `${label}.requestsPerMinute`,
    1,
    issues,
  );
  const requestsPerDay = normalizeCap(raw.requestsPerDay, `${label}.requestsPerDay`, 1, issues);

  let alertThresholdPercent: number | undefined;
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

  if (
    typeof scopeKind !== 'string' ||
    !GUARDRAIL_SCOPE_KINDS.includes(scopeKind as GuardrailScopeKind) ||
    !isIdentifier(scopeId) ||
    !isSafePositiveInteger(version) ||
    !isSafePositiveInteger(generation)
  ) {
    return null;
  }

  const normalized: {
    scopeKind: GuardrailScopeKind;
    scopeId: string;
    version: number;
    generation: number;
    requireZdr?: boolean;
    sessionAffinityEnabled?: boolean;
    allowedProviders?: readonly string[] | null;
    deniedProviders?: readonly string[] | null;
    allowedModels?: readonly string[] | null;
    deniedModels?: readonly string[] | null;
    allowedRegions?: readonly string[] | null;
    deniedRegions?: readonly string[] | null;
    dailyUsdMicros?: number | null;
    monthlyUsdMicros?: number | null;
    dailyTokens?: number | null;
    monthlyTokens?: number | null;
    requestsPerMinute?: number | null;
    requestsPerDay?: number | null;
    alertThresholdPercent?: number;
  } = {
    scopeKind: scopeKind as GuardrailScopeKind,
    scopeId,
    version,
    generation,
  };
  if (requireZdr !== undefined) normalized.requireZdr = requireZdr;
  if (sessionAffinityEnabled !== undefined)
    normalized.sessionAffinityEnabled = sessionAffinityEnabled;
  if (allowedProviders !== undefined) normalized.allowedProviders = allowedProviders;
  if (deniedProviders !== undefined) normalized.deniedProviders = deniedProviders;
  if (allowedModels !== undefined) normalized.allowedModels = allowedModels;
  if (deniedModels !== undefined) normalized.deniedModels = deniedModels;
  if (allowedRegions !== undefined) normalized.allowedRegions = allowedRegions;
  if (deniedRegions !== undefined) normalized.deniedRegions = deniedRegions;
  if (dailyUsdMicros !== undefined) normalized.dailyUsdMicros = dailyUsdMicros;
  if (monthlyUsdMicros !== undefined) normalized.monthlyUsdMicros = monthlyUsdMicros;
  if (dailyTokens !== undefined) normalized.dailyTokens = dailyTokens;
  if (monthlyTokens !== undefined) normalized.monthlyTokens = monthlyTokens;
  if (requestsPerMinute !== undefined) normalized.requestsPerMinute = requestsPerMinute;
  if (requestsPerDay !== undefined) normalized.requestsPerDay = requestsPerDay;
  if (alertThresholdPercent !== undefined) normalized.alertThresholdPercent = alertThresholdPercent;
  return normalized;
}

export function validateGuardrailScopes(scopes: unknown): readonly GuardrailScope[] {
  if (!Array.isArray(scopes)) {
    throw new GuardrailPolicyValidationError(['scopes must be an array']);
  }
  const issues: string[] = [];
  const seen = new Set<string>();
  let orgScopeId: string | null = null;
  const normalized: GuardrailScope[] = [];
  for (let index = 0; index < scopes.length; index++) {
    const entry = validateScopeEntry(scopes[index], index, issues);
    if (!entry) continue;
    const key = `${entry.scopeKind}\u0000${entry.scopeId}`;
    if (seen.has(key)) {
      issues.push(`duplicate scope entry for ${entry.scopeKind}`);
      continue;
    }
    seen.add(key);
    if (entry.scopeKind === 'org') {
      if (orgScopeId !== null && orgScopeId !== entry.scopeId) {
        issues.push('multiple distinct org scope IDs are not allowed');
        continue;
      }
      orgScopeId = entry.scopeId;
    }
    normalized.push(entry);
  }
  if (issues.length > 0) throw new GuardrailPolicyValidationError(issues);
  return normalized;
}

function validateGuardrailContext(raw: unknown): GuardrailContext {
  if (!isPlainObject(raw)) {
    throw new GuardrailPolicyValidationError(['context must be an object'], 'invalid_context');
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, allowedContextKeys, 'context', issues);
  for (const field of ['orgId', 'principalId', 'keyId', 'routerId'] as const) {
    if (!isIdentifier(raw[field])) issues.push(`context.${field} is invalid`);
  }
  if (raw.accountId !== undefined && !isIdentifier(raw.accountId)) {
    issues.push('context.accountId is invalid');
  }
  if (issues.length > 0) throw new GuardrailPolicyValidationError(issues, 'invalid_context');
  const context: {
    orgId: string;
    principalId: string;
    keyId: string;
    routerId: string;
    accountId?: string;
  } = {
    orgId: raw.orgId as string,
    principalId: raw.principalId as string,
    keyId: raw.keyId as string,
    routerId: raw.routerId as string,
  };
  if (typeof raw.accountId === 'string') context.accountId = raw.accountId;
  return context;
}

function validateGuardrailDestination(raw: unknown): GuardrailDestination {
  if (!isPlainObject(raw)) {
    throw new GuardrailPolicyValidationError(
      ['destination must be an object'],
      'invalid_destination',
    );
  }
  const issues: string[] = [];
  collectUnknownKeys(raw, allowedDestinationKeys, 'destination', issues);
  if (!isIdentifier(raw.providerKind, 128)) issues.push('destination.providerKind is invalid');
  if (!isIdentifier(raw.accountId)) issues.push('destination.accountId is invalid');
  if (!isIdentifier(raw.modelId, 512)) issues.push('destination.modelId is invalid');
  if (!isIdentifier(raw.region, 128)) issues.push('destination.region is invalid');
  if (issues.length > 0) throw new GuardrailPolicyValidationError(issues, 'invalid_destination');
  return {
    providerKind: raw.providerKind as string,
    accountId: raw.accountId as string,
    modelId: raw.modelId as string,
    region: raw.region as string,
  };
}

export function parseUsdStringToMicros(value: string): number {
  if (typeof value !== 'string') throw new RangeError('USD amount must be a string');
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,6}))?$/.exec(value);
  if (!match)
    throw new RangeError(
      'USD amount must be an exact non-negative decimal with at most 6 fractional digits',
    );
  const whole = match[1] ?? '';
  const fraction = (match[2] ?? '').padEnd(6, '0');
  const micros = BigInt(whole) * 1_000_000n + BigInt(fraction.length === 0 ? '0' : fraction);
  if (micros > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('USD amount exceeds safe integer micro-USD range');
  }
  return Number(micros);
}

function requireTimestamp(nowMs: number): void {
  if (!isSafeTimestamp(nowMs)) {
    throw new RangeError('nowMs must be a non-negative safe integer timestamp');
  }
}

function utcMilliseconds(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

export function utcCalendarDayWindow(nowMs: number): GuardrailWindow {
  requireTimestamp(nowMs);
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const startMs = utcMilliseconds(year, month, day);
  const endMs = utcMilliseconds(year, month, day + 1);
  return {
    key: `utc-day:${pad(year, 4)}-${pad(month + 1, 2)}-${pad(day, 2)}`,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export function utcCalendarMonthWindow(nowMs: number): GuardrailWindow {
  requireTimestamp(nowMs);
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const startMs = utcMilliseconds(year, month, 1);
  const endMs = utcMilliseconds(year, month + 1, 1);
  return {
    key: `utc-month:${pad(year, 4)}-${pad(month + 1, 2)}`,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export interface CarriedUnsettledHold {
  readonly windowKey: string;
  readonly carriedAcrossRollover: boolean;
}

export function retainUnsettledHoldsAcrossRollover<T extends { readonly windowKey: string }>(
  holds: readonly T[],
  window: Pick<GuardrailWindow, 'key'>,
): {
  readonly windowKey: string;
  readonly retained: readonly (T & { readonly carriedAcrossRollover: boolean })[];
} {
  if (!isPlainObject(window) || typeof window.key !== 'string' || !window.key.startsWith('utc-')) {
    throw new RangeError('window key must be a UTC calendar window key');
  }
  if (!Array.isArray(holds)) throw new RangeError('holds must be an array');
  const retained: (T & { readonly carriedAcrossRollover: boolean })[] = [];
  for (const hold of holds) {
    if (!isPlainObject(hold) || typeof hold.windowKey !== 'string' || hold.windowKey.length === 0) {
      throw new RangeError('each unsettled hold requires a windowKey');
    }
    const carried = {
      ...hold,
      carriedAcrossRollover: hold.windowKey !== window.key,
    } as T & { readonly carriedAcrossRollover: boolean };
    retained.push(carried);
  }
  return { windowKey: window.key, retained };
}

function scopeApplies(
  scope: GuardrailScope,
  context: GuardrailContext,
  accountId: string | undefined,
): boolean {
  switch (scope.scopeKind) {
    case 'org':
      return scope.scopeId === context.orgId;
    case 'principal':
      return scope.scopeId === context.principalId;
    case 'key':
      return scope.scopeId === context.keyId;
    case 'router':
      return scope.scopeId === context.routerId;
    case 'provider_account':
      return accountId !== undefined && scope.scopeId === accountId;
  }
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function intersectAllowlist(
  current: readonly string[] | null,
  next: readonly string[] | null | undefined,
): readonly string[] | null {
  if (next === undefined || next === null) return current;
  if (current === null) return [...next];
  const allowed = new Set(next);
  return current.filter((entry) => allowed.has(entry));
}

function unionDenylist(target: Set<string>, next: readonly string[] | null | undefined): void {
  if (next === undefined || next === null) return;
  for (const entry of next) target.add(entry);
}

function capAtMost(current: number | null, next: number | null | undefined): number | null {
  if (next === undefined || next === null) return current;
  if (current === null) return next;
  return Math.min(current, next);
}

function buildResolvedPolicy(
  scopes: readonly GuardrailScope[],
  context: GuardrailContext,
  accountId: string | undefined,
  requestRequireZdr: boolean,
  nowMs: number,
): ResolvedGuardrailPolicy {
  const kindOrder = new Map<GuardrailScopeKind, number>(
    GUARDRAIL_SCOPE_KINDS.map((kind, index) => [kind, index]),
  );
  const matched = scopes
    .filter((scope) => scopeApplies(scope, context, accountId))
    .sort((left, right) => {
      const kindDelta =
        (kindOrder.get(left.scopeKind) ?? 0) - (kindOrder.get(right.scopeKind) ?? 0);
      return kindDelta !== 0 ? kindDelta : compareText(left.scopeId, right.scopeId);
    });

  let allowedProviders: readonly string[] | null = null;
  let allowedModels: readonly string[] | null = null;
  let allowedRegions: readonly string[] | null = null;
  const deniedProviders = new Set<string>();
  const deniedModels = new Set<string>();
  const deniedRegions = new Set<string>();

  let dailyUsdMicros: number | null = null;
  let monthlyUsdMicros: number | null = null;
  let dailyTokens: number | null = null;
  let monthlyTokens: number | null = null;
  let requestsPerMinute: number | null = null;
  let requestsPerDay: number | null = null;
  let alertThresholdPercent: number | null = null;
  let effectiveZdrRequired = requestRequireZdr;
  let sessionAffinityEnabled = false;

  for (const scope of matched) {
    allowedProviders = intersectAllowlist(allowedProviders, scope.allowedProviders);
    allowedModels = intersectAllowlist(allowedModels, scope.allowedModels);
    allowedRegions = intersectAllowlist(allowedRegions, scope.allowedRegions);

    unionDenylist(deniedProviders, scope.deniedProviders);
    unionDenylist(deniedModels, scope.deniedModels);
    unionDenylist(deniedRegions, scope.deniedRegions);

    dailyUsdMicros = capAtMost(dailyUsdMicros, scope.dailyUsdMicros);
    monthlyUsdMicros = capAtMost(monthlyUsdMicros, scope.monthlyUsdMicros);
    dailyTokens = capAtMost(dailyTokens, scope.dailyTokens);
    monthlyTokens = capAtMost(monthlyTokens, scope.monthlyTokens);
    requestsPerMinute = capAtMost(requestsPerMinute, scope.requestsPerMinute);
    requestsPerDay = capAtMost(requestsPerDay, scope.requestsPerDay);

    const scopeHasCap = [
      scope.dailyUsdMicros,
      scope.monthlyUsdMicros,
      scope.dailyTokens,
      scope.monthlyTokens,
      scope.requestsPerMinute,
      scope.requestsPerDay,
    ].some((value) => value !== undefined && value !== null);
    if (scopeHasCap) {
      const threshold = scope.alertThresholdPercent ?? DEFAULT_ALERT_THRESHOLD_PERCENT;
      alertThresholdPercent =
        alertThresholdPercent === null ? threshold : Math.min(alertThresholdPercent, threshold);
    }

    if (scope.requireZdr === true) effectiveZdrRequired = true;
    if (scope.scopeKind === 'router' && scope.sessionAffinityEnabled === true) {
      sessionAffinityEnabled = true;
    }
  }

  const anyCapConfigured =
    dailyUsdMicros !== null ||
    monthlyUsdMicros !== null ||
    dailyTokens !== null ||
    monthlyTokens !== null ||
    requestsPerMinute !== null ||
    requestsPerDay !== null;

  return {
    allowedProviders,
    deniedProviders: [...deniedProviders].sort(compareText),
    allowedModels,
    deniedModels: [...deniedModels].sort(compareText),
    allowedRegions,
    deniedRegions: [...deniedRegions].sort(compareText),
    effectiveCaps: {
      dailyUsdMicros,
      monthlyUsdMicros,
      dailyTokens,
      monthlyTokens,
      requestsPerMinute,
      requestsPerDay,
      alertThresholdPercent: anyCapConfigured ? alertThresholdPercent : null,
      anyCapConfigured,
    },
    effectiveZdrRequired,
    sessionAffinityEnabled,
    matchedScopes: matched.map((scope) => ({
      scopeKind: scope.scopeKind,
      scopeId: scope.scopeId,
      version: scope.version,
      generation: scope.generation,
    })),
    windows: {
      day: utcCalendarDayWindow(nowMs),
      month: utcCalendarMonthWindow(nowMs),
    },
    resolvedAccountId: accountId ?? null,
  };
}

function validationIssues(error: unknown): readonly string[] {
  if (error instanceof GuardrailPolicyValidationError) return error.issues;
  return ['invalid input'];
}

function validatePolicyEnvelope(input: unknown): {
  readonly scopes: readonly GuardrailScope[];
  readonly context: GuardrailContext;
  readonly destination?: GuardrailDestination;
  readonly requestRequireZdr: boolean;
  readonly nowMs: number;
} {
  if (!isPlainObject(input)) {
    throw new GuardrailPolicyValidationError(['input must be an object']);
  }
  const issues: string[] = [];
  collectUnknownKeys(input, allowedInputKeys, 'input', issues);
  if (issues.length > 0) throw new GuardrailPolicyValidationError(issues);
  if (!isSafeTimestamp(input.nowMs)) {
    throw new GuardrailPolicyValidationError(
      ['nowMs must be a non-negative safe integer timestamp'],
      'invalid_input',
    );
  }
  if (input.requestRequireZdr !== undefined && typeof input.requestRequireZdr !== 'boolean') {
    throw new GuardrailPolicyValidationError(['requestRequireZdr must be boolean']);
  }
  const scopes = validateGuardrailScopes(input.scopes);
  const context = validateGuardrailContext(input.context);
  for (const scope of scopes) {
    if (scope.scopeKind === 'org' && scope.scopeId !== context.orgId) {
      throw new GuardrailPolicyValidationError(
        ['org scope scopeId must match context.orgId'],
        'invalid_context',
      );
    }
  }
  let destination: GuardrailDestination | undefined;
  if (input.destination !== undefined) {
    destination = validateGuardrailDestination(input.destination);
  }
  if (
    destination !== undefined &&
    context.accountId !== undefined &&
    context.accountId !== destination.accountId
  ) {
    throw new GuardrailPolicyValidationError(
      ['context.accountId must match destination.accountId when both are provided'],
      'invalid_context',
    );
  }
  return {
    scopes,
    context,
    ...(destination === undefined ? {} : { destination }),
    requestRequireZdr: input.requestRequireZdr === true,
    nowMs: input.nowMs,
  };
}

export function resolveGuardrailPolicy(input: GuardrailPolicyInput): ResolvedGuardrailPolicy {
  const envelope = validatePolicyEnvelope(input);
  return buildResolvedPolicy(
    envelope.scopes,
    envelope.context,
    envelope.destination?.accountId ?? envelope.context.accountId,
    envelope.requestRequireZdr,
    envelope.nowMs,
  );
}

export function evaluateCandidateDestination(
  policy: ResolvedGuardrailPolicy,
  rawDestination: unknown,
): CandidateGuardrailEvaluation {
  let destination: GuardrailDestination;
  try {
    destination = validateGuardrailDestination(rawDestination);
  } catch {
    return { allowed: false, reasonCode: 'invalid_destination' };
  }
  if (policy.resolvedAccountId === null) {
    return { allowed: false, reasonCode: 'account_scope_unbound' };
  }
  if (destination.accountId !== policy.resolvedAccountId) {
    return { allowed: false, reasonCode: 'account_scope_mismatch' };
  }
  if (policy.deniedProviders.includes(destination.providerKind)) {
    return { allowed: false, reasonCode: 'denied_provider' };
  }
  if (
    policy.allowedProviders !== null &&
    !policy.allowedProviders.includes(destination.providerKind)
  ) {
    return { allowed: false, reasonCode: 'provider_not_allowed' };
  }
  if (policy.deniedModels.includes(destination.modelId)) {
    return { allowed: false, reasonCode: 'denied_model' };
  }
  if (policy.allowedModels !== null && !policy.allowedModels.includes(destination.modelId)) {
    return { allowed: false, reasonCode: 'model_not_allowed' };
  }
  if (policy.deniedRegions.includes(destination.region)) {
    return { allowed: false, reasonCode: 'denied_region' };
  }
  if (policy.allowedRegions !== null && !policy.allowedRegions.includes(destination.region)) {
    return { allowed: false, reasonCode: 'region_not_allowed' };
  }
  return { allowed: true, reasonCode: 'allowed' };
}

function failClosedResult(
  reasonCode: GuardrailReasonCode,
  errors: readonly string[],
): GuardrailPolicyResult {
  return {
    decision: 'deny',
    reasonCode,
    effectiveZdrRequired: true,
    allowedProviders: [],
    deniedProviders: [],
    allowedModels: [],
    deniedModels: [],
    allowedRegions: [],
    deniedRegions: [],
    effectiveCaps: null,
    sessionAffinityEnabled: false,
    matchedScopes: [],
    windows: null,
    resolvedAccountId: null,
    exclusions: [],
    validationErrors: [...errors],
  };
}

export function evaluateGuardrailPolicy(input: GuardrailPolicyInput): GuardrailPolicyResult {
  let envelope: ReturnType<typeof validatePolicyEnvelope>;
  try {
    envelope = validatePolicyEnvelope(input);
  } catch (error) {
    const reasonCode =
      error instanceof GuardrailPolicyValidationError ? error.reasonCode : 'invalid_policy';
    return failClosedResult(reasonCode, validationIssues(error));
  }

  let resolved: ResolvedGuardrailPolicy;
  try {
    resolved = buildResolvedPolicy(
      envelope.scopes,
      envelope.context,
      envelope.destination?.accountId ?? envelope.context.accountId,
      envelope.requestRequireZdr,
      envelope.nowMs,
    );
  } catch (error) {
    return failClosedResult('invalid_input', validationIssues(error));
  }

  if (envelope.destination === undefined) {
    return {
      decision: 'allow',
      reasonCode: 'allowed',
      ...resolved,
      exclusions: [],
      validationErrors: [],
    };
  }

  const evaluation = evaluateCandidateDestination(resolved, envelope.destination);
  const destination = envelope.destination;
  return {
    decision: evaluation.allowed ? 'allow' : 'deny',
    reasonCode: evaluation.reasonCode,
    ...resolved,
    exclusions: evaluation.allowed
      ? []
      : [
          {
            providerKind: destination.providerKind,
            accountId: destination.accountId,
            modelId: destination.modelId,
            region: destination.region,
            reasonCode: evaluation.reasonCode,
          },
        ],
    validationErrors: [],
  };
}
