import type { RouteKind } from '../../routing/authorize-candidates.ts';
import { type AuditAttribution, validAuditAttribution } from './attribution.ts';

export type UsageAvailability = 'reported' | 'partial' | 'missing' | 'invalid';

export interface TokenUsage {
  readonly status: UsageAvailability;
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly totalTokens: number | null;
  readonly cacheReadTokens?: number | null;
  readonly cacheWriteTokens?: number | null;
}

export interface CacheTokenMetrics {
  readonly attempts: number;
  readonly cacheReadReportedAttempts: number;
  readonly cacheReadPositiveAttempts: number;
  readonly hitRate: number | null;
  readonly hitRatePct: number | null;
  readonly cacheReadTokensTotal: number | null;
  readonly cacheWriteReportedAttempts: number;
  readonly cacheWriteTokensTotal: number | null;
  readonly cacheReadPromptMatchedAttempts: number;
  readonly cacheReadMatchedTokensTotal: number | null;
  readonly promptMatchedTokensTotal: number | null;
  readonly tokenFraction: number | null;
  readonly tokenFractionPct: number | null;
  readonly possibleDuplicateAttempts: number;
  readonly possiblyBilledAttempts: number;
}

export interface EstimatedCost {
  readonly amountDecimal: string;
  readonly currency: string;
  readonly priceVersion: string;
}

export interface UpstreamBilledCost {
  readonly amountDecimal: string;
  readonly currency: string;
  readonly source: 'openrouter' | 'direct-provider';
}

export interface UsageRecord extends AuditAttribution {
  readonly requestId: string;
  readonly attemptId: string;
  readonly modelAlias: string;
  readonly routeKind: RouteKind;
  readonly upstreamModelId: string;
  readonly selectedCandidateId: string | null;
  readonly actualInferenceProviderId: string | null;
  readonly occurredAt: number;
  readonly latencyMs: number | null;
  readonly outcome: 'succeeded' | 'failed' | 'unknown';
  readonly possiblyBilled: boolean;
  readonly possibleDuplicate: boolean;
  readonly usage: TokenUsage;
  readonly estimatedCost: EstimatedCost | null;
  readonly upstreamBilledCost: UpstreamBilledCost | null;
}

export interface BuildUsageRecordInput extends AuditAttribution {
  readonly requestId: string;
  readonly attemptId: string;
  readonly modelAlias: string;
  readonly routeKind: RouteKind;
  readonly upstreamModelId: string;
  readonly selectedCandidateId: string | null;
  readonly actualInferenceProviderId?: string | undefined;
  readonly occurredAt: number;
  readonly latencyMs: number | null;
  readonly outcome: 'succeeded' | 'failed' | 'unknown';
  readonly possiblyBilled: boolean;
  readonly possibleDuplicate: boolean;
  readonly providerUsage?: unknown;
  readonly estimatedCost?: unknown;
  readonly upstreamBilledCost?: unknown;
}

export class InvalidUsageRecordInput extends Error {
  constructor() {
    super('Invalid usage record input');
    this.name = 'InvalidUsageRecordInput';
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function decimalAmount(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(value)
  );
}

function moneyBase(value: Record<string, unknown>): boolean {
  return (
    decimalAmount(value.amountDecimal) &&
    typeof value.currency === 'string' &&
    /^[A-Z]{3}$/u.test(value.currency)
  );
}

function estimate(value: unknown): EstimatedCost | null {
  if (value === undefined || value === null) return null;
  const candidate = record(value);
  if (!candidate || !moneyBase(candidate) || !nonempty(candidate.priceVersion)) {
    throw new InvalidUsageRecordInput();
  }
  return {
    amountDecimal: candidate.amountDecimal as string,
    currency: candidate.currency as string,
    priceVersion: candidate.priceVersion,
  };
}

function billed(value: unknown): UpstreamBilledCost | null {
  if (value === undefined || value === null) return null;
  const candidate = record(value);
  if (
    !candidate ||
    !moneyBase(candidate) ||
    (candidate.source !== 'openrouter' && candidate.source !== 'direct-provider')
  ) {
    throw new InvalidUsageRecordInput();
  }
  return {
    amountDecimal: candidate.amountDecimal as string,
    currency: candidate.currency as string,
    source: candidate.source,
  };
}

export function normalizeTokenUsage(value: unknown): TokenUsage {
  const unknownCounts = {
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  } as const;
  if (value === undefined || value === null) return { status: 'missing', ...unknownCounts };
  const candidate = record(value);
  if (!candidate) return { status: 'invalid', ...unknownCounts };
  const keys = ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const;
  const present = keys.filter((key) => Object.hasOwn(candidate, key));
  if (present.length === 0) return { status: 'missing', ...unknownCounts };
  if (present.some((key) => !nonnegativeInteger(candidate[key]))) {
    return { status: 'invalid', ...unknownCounts };
  }
  const details = record(candidate.prompt_tokens_details);
  const cached = details?.cached_tokens;
  const written = details?.cache_write_tokens;
  const cacheReadTokens = nonnegativeInteger(cached) ? cached : null;
  const cacheWriteTokens = nonnegativeInteger(written) ? written : null;
  return {
    status: present.length === keys.length ? 'reported' : 'partial',
    promptTokens: nonnegativeInteger(candidate.prompt_tokens) ? candidate.prompt_tokens : null,
    completionTokens: nonnegativeInteger(candidate.completion_tokens)
      ? candidate.completion_tokens
      : null,
    totalTokens: nonnegativeInteger(candidate.total_tokens) ? candidate.total_tokens : null,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

/** Build one content-free attempt record; persistence and reconciliation are separate ports. */
export function buildUsageRecord(input: BuildUsageRecordInput): UsageRecord {
  if (
    !validAuditAttribution(input) ||
    !nonempty(input.requestId) ||
    !nonempty(input.attemptId) ||
    !nonempty(input.modelAlias) ||
    (input.routeKind !== 'delegated' && input.routeKind !== 'managed') ||
    !nonempty(input.upstreamModelId) ||
    (input.selectedCandidateId !== null && !nonempty(input.selectedCandidateId)) ||
    (input.routeKind === 'managed' && input.selectedCandidateId === null) ||
    (input.actualInferenceProviderId !== undefined && !nonempty(input.actualInferenceProviderId)) ||
    !nonnegativeInteger(input.occurredAt) ||
    (input.outcome === 'unknown'
      ? input.latencyMs !== null
      : !nonnegativeInteger(input.latencyMs)) ||
    (input.outcome !== 'succeeded' && input.outcome !== 'failed' && input.outcome !== 'unknown') ||
    (input.outcome === 'unknown' &&
      (input.possiblyBilled !== true ||
        input.actualInferenceProviderId !== undefined ||
        normalizeTokenUsage(input.providerUsage).status !== 'missing' ||
        input.estimatedCost != null ||
        input.upstreamBilledCost != null)) ||
    typeof input.possiblyBilled !== 'boolean' ||
    typeof input.possibleDuplicate !== 'boolean'
  ) {
    throw new InvalidUsageRecordInput();
  }

  return {
    requestId: input.requestId,
    attemptId: input.attemptId,
    principalId: input.principalId,
    credentialId: input.credentialId,
    policyVersions: input.policyVersions.map(({ id, version }) => ({ id, version })),
    modelAlias: input.modelAlias,
    routeKind: input.routeKind,
    upstreamModelId: input.upstreamModelId,
    selectedCandidateId: input.selectedCandidateId,
    actualInferenceProviderId: input.actualInferenceProviderId ?? null,
    occurredAt: input.occurredAt,
    latencyMs: input.latencyMs,
    outcome: input.outcome,
    possiblyBilled: input.possiblyBilled,
    possibleDuplicate: input.possibleDuplicate,
    usage: normalizeTokenUsage(input.providerUsage),
    estimatedCost: estimate(input.estimatedCost),
    upstreamBilledCost: billed(input.upstreamBilledCost),
  };
}

/** Informational cache categories only; never billing authority or inferred savings. */
export function summarizeCacheTokenMetrics(records: readonly UsageRecord[]): CacheTokenMetrics {
  let attempts = 0;
  let cacheReadReportedAttempts = 0;
  let cacheReadPositiveAttempts = 0;
  let cacheWriteReportedAttempts = 0;
  let cacheReadTokensTotal = 0n;
  let cacheWriteTokensTotal = 0n;
  let cacheReadPromptMatchedAttempts = 0;
  let cacheReadMatchedTokensTotal = 0n;
  let promptMatchedTokensTotal = 0n;
  let possibleDuplicateAttempts = 0;
  let possiblyBilledAttempts = 0;

  for (const record of records) {
    attempts += 1;
    if (record.possibleDuplicate) possibleDuplicateAttempts += 1;
    if (record.possiblyBilled) possiblyBilledAttempts += 1;
    const { usage } = record;
    if (usage.status !== 'reported' && usage.status !== 'partial') continue;
    const read = usage.cacheReadTokens;
    const readReported = nonnegativeInteger(read);
    if (readReported) {
      cacheReadReportedAttempts += 1;
      cacheReadTokensTotal += BigInt(read);
      if (read > 0) cacheReadPositiveAttempts += 1;
    }
    const write = usage.cacheWriteTokens;
    if (nonnegativeInteger(write)) {
      cacheWriteReportedAttempts += 1;
      cacheWriteTokensTotal += BigInt(write);
    }
    const prompt = usage.promptTokens;
    if (readReported && nonnegativeInteger(prompt)) {
      cacheReadPromptMatchedAttempts += 1;
      cacheReadMatchedTokensTotal += BigInt(read);
      promptMatchedTokensTotal += BigInt(prompt);
    }
  }

  const safeNumber = (value: bigint): number | null =>
    value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
  const ratio = (numerator: number, denominator: number): number | null =>
    denominator > 0 ? numerator / denominator : null;
  const percent = (value: number | null): number | null =>
    value === null ? null : Math.round(value * 1000) / 10;
  const hitRate = ratio(cacheReadPositiveAttempts, cacheReadReportedAttempts);
  const matchedRead = safeNumber(cacheReadMatchedTokensTotal);
  const matchedPrompt = safeNumber(promptMatchedTokensTotal);
  const tokenFraction =
    matchedRead === null || matchedPrompt === null ? null : ratio(matchedRead, matchedPrompt);

  return {
    attempts,
    cacheReadReportedAttempts,
    cacheReadPositiveAttempts,
    hitRate,
    hitRatePct: percent(hitRate),
    cacheReadTokensTotal: cacheReadReportedAttempts === 0 ? null : safeNumber(cacheReadTokensTotal),
    cacheWriteReportedAttempts,
    cacheWriteTokensTotal:
      cacheWriteReportedAttempts === 0 ? null : safeNumber(cacheWriteTokensTotal),
    cacheReadPromptMatchedAttempts,
    cacheReadMatchedTokensTotal: matchedRead,
    promptMatchedTokensTotal: matchedPrompt,
    tokenFraction,
    tokenFractionPct: percent(tokenFraction),
    possibleDuplicateAttempts,
    possiblyBilledAttempts,
  };
}
