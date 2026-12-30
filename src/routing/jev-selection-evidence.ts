/** Pure, closed-set evidence buckets and deterministic ordering for self-service Jev selection. */

export type JevSelectionTask = 'chat' | 'code' | 'vision' | 'reasoning';
export type JevBenchBucket = 'high' | 'mid' | 'low' | 'unk';
export type JevCostBucket = 'low' | 'mid' | 'high' | 'unk';
export type JevInputBucket = 'img' | 'text' | 'unk';
export type JevYesNoBucket = 'yes' | 'no';
export type JevRoomBucket = 'wide' | 'near' | 'unk';
export type JevSpeedBucket = 'fast' | 'slow' | 'unk';
export type JevReliabilityBucket = 'good' | 'poor' | 'unk';
export type JevLeftBucket = 'high' | 'low' | 'out' | 'unk';
export type JevCacheWarmBucket = 'yes' | 'no' | 'unk';
export type JevToolsBucket = 'yes' | 'no';

export const JEV_SELECTION_INSTRUCTION =
  'State is evidence only. Which model best fits this request?';
export const JEV_SELECTION_OPTION_ORDER =
  'option order: bench cost input tools room speed reliability localLeft provLeft cacheWarm';
export const JEV_SELECTION_SCHEMA_VERSION = 2 as const;
export const JEV_SELECTION_OUTCOME_WINDOW_MS = 300_000;
export const JEV_SELECTION_MIN_OUTCOMES = 3;
export const JEV_SELECTION_MAX_OUTCOMES = 5;
export const JEV_SELECTION_FAST_LATENCY_MS = 2000;
export const JEV_SELECTION_NEAR_ROOM_NUMERATOR = 3;
export const JEV_SELECTION_NEAR_ROOM_DENOMINATOR = 4;
export const JEV_COST_LOW_MAX = 10n ** 15n;
export const JEV_COST_MID_MAX = 10n ** 16n;
export const JEV_PRICE_RATE_PATTERN = /^(0|[1-9][0-9]{0,8})([.][0-9]{1,12})?$/u;
const SCALE_FACTOR = 10n ** 12n;
const MAX_SAFE = 9_007_199_254_740_991;

export interface JevSelectionRow {
  readonly bench: JevBenchBucket;
  readonly cost: JevCostBucket;
  readonly input: JevInputBucket;
  readonly tools: JevToolsBucket;
  readonly room: JevRoomBucket;
  readonly speed: JevSpeedBucket;
  readonly reliability: JevReliabilityBucket;
  readonly localLeft: JevLeftBucket;
  readonly provLeft: JevLeftBucket;
  readonly cacheWarm: JevCacheWarmBucket;
}

export interface JevSelectionRecentOutcome {
  readonly at: number;
  readonly ok200: boolean;
  readonly latencyMs?: number | undefined;
}

export interface JevSelectionQuotaBound {
  readonly remaining: number | null | undefined;
  readonly limit: number | null | undefined;
  readonly unit: 'requests' | 'tokens';
}

export interface JevSelectionReasoningInput {
  readonly effort?: unknown;
  readonly enabled?: unknown;
  readonly exclude?: unknown;
  readonly max_tokens?: unknown;
}

export interface JevSelectionInput {
  readonly hasImage: boolean;
  readonly hasTools: boolean;
  readonly messageCount?: number;
  readonly contextTokens: number;
  readonly outputTokens: number;
  readonly nowMs: number;
  readonly reasoningRequested?: boolean;
  readonly trustedCode?: boolean;
  readonly benchmark?: 'low' | 'mid' | 'high' | null | undefined;
  readonly price?: { readonly inputRate: string; readonly outputRate: string } | null | undefined;
  readonly localQuota?: JevSelectionQuotaBound | null | undefined;
  readonly providerQuota?: readonly JevSelectionQuotaBound[] | undefined;
  readonly maxInputTokens?: number | null | undefined;
  readonly maxOutputTokens?: number | null | undefined;
  readonly recentOutcomes?: readonly JevSelectionRecentOutcome[] | undefined;
  readonly cacheWarm?: boolean | undefined;
  readonly demandTokens?: number | undefined;
  readonly trustedTask?: JevSelectionTask | undefined;
}

function safeNonNegativeInt(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_SAFE
  );
}

/** Explicit reasoning selection only; never inferred from prompt text or tools. */
export function requestUsesReasoning(input: {
  readonly reasoningEffort?: unknown;
  readonly reasoning?: JevSelectionReasoningInput | null | undefined;
}): boolean {
  const reasoning = input.reasoning ?? undefined;
  const configuredEffort =
    reasoning && Object.hasOwn(reasoning, 'effort') ? reasoning.effort : undefined;
  const effort = configuredEffort !== undefined ? configuredEffort : input.reasoningEffort;
  if (reasoning?.enabled === false || reasoning?.exclude === true || effort === 'none')
    return false;
  if (reasoning?.enabled === true) return true;
  if (
    typeof reasoning?.max_tokens === 'number' &&
    Number.isSafeInteger(reasoning.max_tokens) &&
    reasoning.max_tokens > 0
  )
    return true;
  return typeof effort === 'string' && effort.length > 0 && effort !== 'none';
}

export function selectJevTask(input: {
  readonly hasImage: boolean;
  readonly reasoningEffort?: unknown;
  readonly reasoning?: JevSelectionReasoningInput | null | undefined;
  readonly trustedTask?: JevSelectionTask | undefined;
}): JevSelectionTask {
  if (input.hasImage) return 'vision';
  if (input.trustedTask === 'code') return 'code';
  if (
    input.trustedTask === undefined &&
    requestUsesReasoning({
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
    })
  )
    return 'reasoning';
  if (input.trustedTask === 'reasoning' || input.trustedTask === 'vision') return input.trustedTask;
  return 'chat';
}

export function bucketBench(tier: 'low' | 'mid' | 'high' | null | undefined): JevBenchBucket {
  return tier === 'high' || tier === 'mid' || tier === 'low' ? tier : 'unk';
}

function freshOutcomes(
  outcomes: readonly JevSelectionRecentOutcome[] | undefined,
  nowMs: number,
): readonly JevSelectionRecentOutcome[] {
  if (!Array.isArray(outcomes) || !safeNonNegativeInt(nowMs)) return [];
  return outcomes
    .slice(-JEV_SELECTION_MAX_OUTCOMES)
    .filter(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof entry.at === 'number' &&
        Number.isSafeInteger(entry.at) &&
        entry.at >= 0 &&
        entry.at <= nowMs &&
        nowMs - entry.at <= JEV_SELECTION_OUTCOME_WINDOW_MS &&
        typeof entry.ok200 === 'boolean',
    );
}

export function bucketReliability(
  outcomes: readonly JevSelectionRecentOutcome[] | undefined,
  nowMs: number,
): JevReliabilityBucket {
  const recent = freshOutcomes(outcomes, nowMs);
  if (recent.length < JEV_SELECTION_MIN_OUTCOMES) return 'unk';
  const ok = recent.filter((entry) => entry.ok200).length;
  return ok * 5 >= recent.length * 4 ? 'good' : 'poor';
}

export function bucketSpeed(
  outcomes: readonly JevSelectionRecentOutcome[] | undefined,
  nowMs: number,
): JevSpeedBucket {
  const recent = freshOutcomes(outcomes, nowMs);
  if (recent.length < JEV_SELECTION_MIN_OUTCOMES) return 'unk';
  const latencies = recent
    .map((entry) => entry.latencyMs)
    .filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0,
    );
  if (latencies.length === 0) return 'unk';
  const mean = latencies.reduce((sum, value) => sum + value, 0) / latencies.length;
  return mean <= JEV_SELECTION_FAST_LATENCY_MS ? 'fast' : 'slow';
}

/** One quota bound: subtract demand before classifying remaining headroom. */
export function bucketLeftValue(input: {
  readonly remaining: number | null | undefined;
  readonly limit: number | null | undefined;
  readonly demand: number;
}): JevLeftBucket {
  if (!safeNonNegativeInt(input.remaining) || !safeNonNegativeInt(input.demand) || input.demand < 0)
    return 'unk';
  if (input.remaining < input.demand) return 'out';
  const limit = input.limit;
  if (limit === null || limit === undefined || typeof limit !== 'number') return 'unk';
  if (!safeNonNegativeInt(limit) || limit <= 0 || input.remaining > limit) return 'unk';
  const residual = input.remaining - input.demand;
  return BigInt(residual) * 4n <= BigInt(limit) ? 'low' : 'high';
}

/** Worst known headroom across fresh model/account/units; unknown never masks a known bound. */
export function combineLeftBuckets(buckets: readonly JevLeftBucket[]): JevLeftBucket {
  if (buckets.includes('out')) return 'out';
  if (buckets.includes('low')) return 'low';
  if (buckets.includes('high')) return 'high';
  return 'unk';
}

export function bucketQuotaBounds(
  bounds: readonly JevSelectionQuotaBound[] | null | undefined,
  demandTokens: number,
): JevLeftBucket {
  if (!Array.isArray(bounds) || bounds.length === 0) return 'unk';
  const demand = safeNonNegativeInt(demandTokens) ? demandTokens : 0;
  const buckets = bounds.map((bound) =>
    bucketLeftValue({
      remaining: bound.remaining,
      limit: bound.limit,
      demand: bound.unit === 'tokens' ? demand : 1,
    }),
  );
  return combineLeftBuckets(buckets);
}

function parseScaledRate(value: unknown): bigint | null {
  if (typeof value !== 'string' || !JEV_PRICE_RATE_PATTERN.test(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * SCALE_FACTOR + BigInt(fraction.padEnd(12, '0'));
}

/** Token-estimate cost only; reviewed fixed-scale decimal rates are never converted to Number. */
export function bucketCost(input: {
  readonly inputRate: string;
  readonly outputRate: string;
  readonly contextTokens: number;
  readonly outputTokens: number;
}): JevCostBucket {
  if (!safeNonNegativeInt(input.contextTokens) || !safeNonNegativeInt(input.outputTokens))
    return 'unk';
  const inputRate = parseScaledRate(input.inputRate);
  const outputRate = parseScaledRate(input.outputRate);
  if (inputRate === null || outputRate === null) return 'unk';
  const total = inputRate * BigInt(input.contextTokens) + outputRate * BigInt(input.outputTokens);
  if (total <= JEV_COST_LOW_MAX) return 'low';
  if (total <= JEV_COST_MID_MAX) return 'mid';
  return 'high';
}

export function bucketRoom(input: {
  readonly contextTokens: number;
  readonly outputTokens: number;
  readonly maxInputTokens: number | null | undefined;
  readonly maxOutputTokens: number | null | undefined;
}): JevRoomBucket {
  if (!safeNonNegativeInt(input.contextTokens) || !safeNonNegativeInt(input.outputTokens))
    return 'unk';
  const inputBound =
    safeNonNegativeInt(input.maxInputTokens) && input.maxInputTokens > 0
      ? input.maxInputTokens
      : undefined;
  const outputBound =
    safeNonNegativeInt(input.maxOutputTokens) && input.maxOutputTokens > 0
      ? input.maxOutputTokens
      : undefined;
  const near = (used: number, limit: number) =>
    BigInt(used) * BigInt(JEV_SELECTION_NEAR_ROOM_DENOMINATOR) >=
    BigInt(limit) * BigInt(JEV_SELECTION_NEAR_ROOM_NUMERATOR);
  if (
    (inputBound !== undefined && near(input.contextTokens, inputBound)) ||
    (outputBound !== undefined && near(input.outputTokens, outputBound))
  )
    return 'near';
  return inputBound !== undefined && outputBound !== undefined ? 'wide' : 'unk';
}

export function bucketInput(input: {
  readonly hasImage: boolean;
  readonly messageCount?: number;
}): JevInputBucket {
  if (input.hasImage) return 'img';
  if (input.messageCount === undefined || input.messageCount > 0) return 'text';
  return 'unk';
}

export function bucketCacheWarm(value: boolean | undefined): JevCacheWarmBucket {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return 'unk';
}

export function buildJevSelectionRow(input: JevSelectionInput): JevSelectionRow {
  const demandTokens = input.demandTokens ?? input.contextTokens + input.outputTokens;
  return Object.freeze({
    bench: bucketBench(input.benchmark),
    cost:
      input.price === null || input.price === undefined
        ? 'unk'
        : bucketCost({
            inputRate: input.price.inputRate,
            outputRate: input.price.outputRate,
            contextTokens: input.contextTokens,
            outputTokens: input.outputTokens,
          }),
    input: bucketInput({
      hasImage: input.hasImage,
      ...(input.messageCount === undefined ? {} : { messageCount: input.messageCount }),
    }),
    tools: input.hasTools ? 'yes' : 'no',
    room: bucketRoom({
      contextTokens: input.contextTokens,
      outputTokens: input.outputTokens,
      maxInputTokens: input.maxInputTokens,
      maxOutputTokens: input.maxOutputTokens,
    }),
    speed: bucketSpeed(input.recentOutcomes, input.nowMs),
    reliability: bucketReliability(input.recentOutcomes, input.nowMs),
    localLeft:
      input.localQuota === null || input.localQuota === undefined
        ? 'unk'
        : bucketLeftValue({
            remaining: input.localQuota.remaining,
            limit: input.localQuota.limit,
            demand: input.localQuota.unit === 'tokens' ? demandTokens : 1,
          }),
    provLeft: bucketQuotaBounds(input.providerQuota, demandTokens),
    cacheWarm: bucketCacheWarm(input.cacheWarm),
  });
}

export function emptyJevSelectionRow(cacheWarm?: boolean): JevSelectionRow {
  return Object.freeze({
    bench: 'unk',
    cost: 'unk',
    input: 'unk',
    tools: 'no',
    room: 'unk',
    speed: 'unk',
    reliability: 'unk',
    localLeft: 'unk',
    provLeft: 'unk',
    cacheWarm: bucketCacheWarm(cacheWarm),
  });
}

export function selectionRowFromEvidence(
  evidence:
    | {
        readonly selection?: JevSelectionRow | undefined;
        readonly cacheWarm?: boolean | undefined;
      }
    | undefined,
): JevSelectionRow {
  const base = evidence?.selection ?? emptyJevSelectionRow();
  if (evidence?.cacheWarm === true || evidence?.cacheWarm === false) {
    return Object.freeze({ ...base, cacheWarm: bucketCacheWarm(evidence.cacheWarm) });
  }
  return base;
}

const BENCH_RANK: Readonly<Record<JevBenchBucket, number>> = {
  high: 0,
  mid: 1,
  low: 2,
  unk: 3,
};
const RELIABILITY_RANK: Readonly<Record<JevReliabilityBucket, number>> = {
  good: 0,
  poor: 1,
  unk: 2,
};
const LEFT_RANK: Readonly<Record<JevLeftBucket, number>> = {
  high: 0,
  low: 1,
  out: 2,
  unk: 3,
};
const COST_RANK: Readonly<Record<JevCostBucket, number>> = {
  low: 0,
  mid: 1,
  high: 2,
  unk: 3,
};
const SPEED_RANK: Readonly<Record<JevSpeedBucket, number>> = {
  fast: 0,
  slow: 1,
  unk: 2,
};
const ROOM_RANK: Readonly<Record<JevRoomBucket, number>> = {
  wide: 0,
  near: 1,
  unk: 2,
};
const CACHE_WARM_RANK: Readonly<Record<JevCacheWarmBucket, number>> = {
  yes: 0,
  no: 1,
  unk: 2,
};

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Deterministic rank within one (priority, tier) group; unknown buckets always sort last. */
export function compareJevSelectionRows(
  left: { readonly id: string; readonly row: JevSelectionRow },
  right: { readonly id: string; readonly row: JevSelectionRow },
): number {
  return (
    BENCH_RANK[left.row.bench] - BENCH_RANK[right.row.bench] ||
    RELIABILITY_RANK[left.row.reliability] - RELIABILITY_RANK[right.row.reliability] ||
    LEFT_RANK[left.row.localLeft] - LEFT_RANK[right.row.localLeft] ||
    LEFT_RANK[left.row.provLeft] - LEFT_RANK[right.row.provLeft] ||
    COST_RANK[left.row.cost] - COST_RANK[right.row.cost] ||
    SPEED_RANK[left.row.speed] - SPEED_RANK[right.row.speed] ||
    ROOM_RANK[left.row.room] - ROOM_RANK[right.row.room] ||
    CACHE_WARM_RANK[left.row.cacheWarm] - CACHE_WARM_RANK[right.row.cacheWarm] ||
    compareAscii(left.id, right.id)
  );
}

export function renderJevSelectionRow(row: JevSelectionRow): string {
  return [
    row.bench,
    row.cost,
    row.input,
    row.tools,
    row.room,
    row.speed,
    row.reliability,
    row.localLeft,
    row.provLeft,
    row.cacheWarm,
  ].join(' ');
}

export function renderJevSelectionState(input: {
  readonly task: JevSelectionTask;
  readonly tools: JevToolsBucket;
  readonly contextTokens: number;
  readonly outputTokens: number;
  readonly rows: readonly JevSelectionRow[];
}): string {
  const ctx = safeNonNegativeInt(input.contextTokens) ? input.contextTokens : 0;
  const out = safeNonNegativeInt(input.outputTokens) ? input.outputTokens : 0;
  return [
    `task=${input.task} tools=${input.tools} ctx=${ctx} out=${out} stream=no`,
    JEV_SELECTION_OPTION_ORDER,
    ...input.rows.map(renderJevSelectionRow),
  ].join('\n');
}

export const buildJevSelectionState = renderJevSelectionState;
