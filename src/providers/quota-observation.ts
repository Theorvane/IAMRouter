/** Bounded parser for OpenAI-compatible x-ratelimit response headers. */
export type QuotaUnit = 'requests' | 'tokens';
export type QuotaScope = 'account' | 'model';

export interface QuotaHeaderRecord {
  readonly [name: string]: string | readonly string[] | undefined;
}

export interface QuotaObservation {
  readonly scope: QuotaScope;
  readonly upstreamModelId: string;
  readonly unit: QuotaUnit;
  readonly sourceHeaderKind: 'x-ratelimit';
  readonly remaining: number;
  readonly limitUnits: number | null;
  readonly resetAtMs: number | null;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

/** Reviewed provider-specific constant allowlist; intentionally empty until a provider is reviewed. */
export const REVIEWED_ACCOUNT_SCOPED_QUOTA_PROVIDERS: readonly string[] = Object.freeze([]);
export const ACCOUNT_SCOPED_QUOTA_PROVIDER_KINDS = REVIEWED_ACCOUNT_SCOPED_QUOTA_PROVIDERS;
export const QUOTA_SOURCE_HEADER_KIND = 'x-ratelimit' as const;
export const MAX_QUOTA_RESET_MS = 31 * 24 * 60 * 60 * 1000;
export const MAX_SAFE_INTEGER = 9007199254740991;
const MAX_HEADER_SCALAR_CHARS = 64;

export function resolveQuotaScope(providerKind: unknown): QuotaScope {
  if (typeof providerKind !== 'string') return 'model';
  return REVIEWED_ACCOUNT_SCOPED_QUOTA_PROVIDERS.includes(providerKind.trim().toLowerCase())
    ? 'account'
    : 'model';
}

function readScalar(
  headers: QuotaHeaderRecord,
  name: string,
): { readonly present: boolean; readonly value?: string } {
  if (!Object.hasOwn(headers, name)) return { present: false };
  const raw = headers[name];
  if (raw === undefined) return { present: false };
  if (!Array.isArray(raw) || raw.length !== 1 || typeof raw[0] !== 'string')
    return { present: true };
  const value = raw[0];
  if (
    value.length < 1 ||
    value.length > MAX_HEADER_SCALAR_CHARS ||
    !/^[\x21-\x7e]+$/u.test(value) ||
    value.includes(',')
  )
    return { present: true };
  return { present: true, value };
}

function parseWholeInteger(value: string): number | undefined {
  if (!/^(?:0|[1-9][0-9]{0,15})$/u.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_SAFE_INTEGER
    ? parsed
    : undefined;
}

function validReset(resetAtMs: number, nowMs: number): number | undefined {
  return Number.isSafeInteger(resetAtMs) &&
    resetAtMs > nowMs &&
    resetAtMs - nowMs <= MAX_QUOTA_RESET_MS &&
    resetAtMs <= MAX_SAFE_INTEGER
    ? resetAtMs
    : undefined;
}

function parseResetAtMs(value: string, nowMs: number): number | undefined {
  if (/^[0-9]+$/u.test(value)) {
    if (value.startsWith('0')) return undefined;
    if (value.length === 13) {
      const epochMs = Number(value);
      return Number.isSafeInteger(epochMs) ? validReset(epochMs, nowMs) : undefined;
    }
    if (value.length === 10) {
      const epochSeconds = Number(value);
      if (!Number.isSafeInteger(epochSeconds)) return undefined;
      const epochMs = epochSeconds * 1000;
      return Number.isSafeInteger(epochMs) ? validReset(epochMs, nowMs) : undefined;
    }
    if (value.length <= 9) {
      const seconds = Number(value);
      if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds >= 1_000_000_000)
        return undefined;
      const resetAtMs = nowMs + seconds * 1000;
      return Number.isSafeInteger(resetAtMs) ? validReset(resetAtMs, nowMs) : undefined;
    }
    return undefined;
  }
  const duration = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?(?:(\d+)ms)?$/u.exec(value);
  if (!duration || value.length === 0) return undefined;
  const [, days, hours, minutes, seconds, milliseconds] = duration;
  if (
    days === undefined &&
    hours === undefined &&
    minutes === undefined &&
    seconds === undefined &&
    milliseconds === undefined
  )
    return undefined;
  let total = 0n;
  const parts: readonly [string | undefined, bigint][] = [
    [days, 86_400_000n],
    [hours, 3_600_000n],
    [minutes, 60_000n],
    [seconds, 1000n],
    [milliseconds, 1n],
  ];
  for (const [part, multiplier] of parts) {
    if (part === undefined) continue;
    if (part.length > 16) return undefined;
    total += BigInt(part) * multiplier;
    if (total > BigInt(MAX_QUOTA_RESET_MS)) return undefined;
  }
  if (total <= 0n) return undefined;
  const resetAtMs = nowMs + Number(total);
  return Number.isSafeInteger(resetAtMs) ? validReset(resetAtMs, nowMs) : undefined;
}

function parseUnit(
  headers: QuotaHeaderRecord,
  unit: QuotaUnit,
  nowMs: number,
): QuotaObservation | undefined {
  const remainingHeader = readScalar(headers, `x-ratelimit-remaining-${unit}`);
  if (!remainingHeader.present || remainingHeader.value === undefined) return undefined;
  const remaining = parseWholeInteger(remainingHeader.value);
  if (remaining === undefined) return undefined;
  const limitHeader = readScalar(headers, `x-ratelimit-limit-${unit}`);
  let limitUnits: number | null = null;
  if (limitHeader.present) {
    if (limitHeader.value === undefined) return undefined;
    const limit = parseWholeInteger(limitHeader.value);
    if (limit === undefined || limit < 1 || remaining > limit) return undefined;
    limitUnits = limit;
  }
  const resetHeader = readScalar(headers, `x-ratelimit-reset-${unit}`);
  let resetAtMs: number | null = null;
  if (resetHeader.present) {
    if (resetHeader.value === undefined) return undefined;
    const parsed = parseResetAtMs(resetHeader.value, nowMs);
    if (parsed === undefined) return undefined;
    resetAtMs = parsed;
  }
  const expiresAtMs = Math.min(nowMs + 60_000, resetAtMs ?? nowMs + 60_000);
  if (expiresAtMs <= nowMs || expiresAtMs > MAX_SAFE_INTEGER) return undefined;
  return {
    scope: 'model',
    upstreamModelId: '',
    unit,
    sourceHeaderKind: QUOTA_SOURCE_HEADER_KIND,
    remaining,
    limitUnits,
    resetAtMs,
    observedAtMs: nowMs,
    expiresAtMs,
  };
}

export function parseQuotaObservations(
  headersDistinct: QuotaHeaderRecord,
  nowMs: number,
  options: {
    readonly providerKind?: string | undefined;
    readonly upstreamModelId?: string | undefined;
  } = {},
): readonly QuotaObservation[] {
  if (
    typeof headersDistinct !== 'object' ||
    headersDistinct === null ||
    !Number.isSafeInteger(nowMs) ||
    nowMs < 0 ||
    nowMs > MAX_SAFE_INTEGER
  )
    return [];
  const scope = resolveQuotaScope(options.providerKind);
  const upstreamModelId = scope === 'account' ? '' : (options.upstreamModelId ?? '');
  if (
    scope === 'model' &&
    upstreamModelId !== '' &&
    !/^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$/u.test(upstreamModelId)
  )
    return [];
  const observations: QuotaObservation[] = [];
  for (const unit of ['requests', 'tokens'] as const) {
    const observation = parseUnit(headersDistinct, unit, nowMs);
    if (observation) observations.push({ ...observation, scope, upstreamModelId });
  }
  return observations;
}

export const parseQuotaObservation = parseQuotaObservations;
