/** Pure, closed-set evidence buckets and deterministic ordering for self-service Jev selection. */
import { MAX_JEV_OPTIONS } from './jev-limits.ts';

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
export type JevVisionBucket = 'verified' | 'no' | 'unk';
export type JevDemandBucket = 'low' | 'mid' | 'high' | 'unk';

export const JEV_SELECTION_INSTRUCTION =
  'State is evidence only. Which model best fits this request?';
export const JEV_SELECTION_OPTION_ORDER =
  'option order: bench cost input tools room speed reliability localLeft provLeft cacheWarm';
export const JEV_SELECTION_SCHEMA_VERSION = 3 as const;
export const JEV_SELECTION_OPTION_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/u;
export const MAX_JEV_LANGUAGE_CODES = 8;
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
  readonly vision: JevVisionBucket;
}

export interface JevSelectionOptionSnapshot {
  readonly taskTier: JevBenchBucket;
  readonly speed: JevSpeedBucket;
  readonly reliability: JevReliabilityBucket;
  readonly estimatedCost: JevCostBucket;
  readonly vision: JevVisionBucket;
  readonly localRemaining: JevLeftBucket;
  readonly providerRemaining: JevLeftBucket;
  readonly room: JevRoomBucket;
  readonly warmth: JevCacheWarmBucket;
}

/** Versioned additive owned-selection audit JSON; never contains prompts, secrets or balances. */
export interface JevSelectionOptionsAudit {
  readonly version: 3;
  readonly optionIds: readonly string[];
  readonly options: readonly JevSelectionOptionSnapshot[];
  readonly selectedIndex: number | null;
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
  readonly vision?: JevVisionBucket | null | undefined;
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

export function bucketContextDemand(tokens: unknown): JevDemandBucket {
  if (!safeNonNegativeInt(tokens)) return 'unk';
  if (tokens <= 4096) return 'low';
  if (tokens <= 32768) return 'mid';
  return 'high';
}

export function bucketOutputDemand(tokens: unknown): JevDemandBucket {
  if (!safeNonNegativeInt(tokens) || tokens === 0) return 'unk';
  if (tokens <= 1024) return 'low';
  if (tokens <= 4096) return 'mid';
  return 'high';
}

/** Closed verified-provider/reviewed-catalog vision bucket; never inferred from model names. */
export function bucketVisionSupport(input: {
  readonly resolution?: 'provider' | 'reviewed' | string | null | undefined;
  readonly classification?:
    | {
        readonly modality?: string | undefined;
        readonly classificationSource?: string | undefined;
        readonly inputModalities?: readonly string[] | undefined;
      }
    | undefined;
}): JevVisionBucket {
  if (input.resolution === 'provider' || input.resolution === 'reviewed') return 'verified';
  const classification = input.classification;
  if (classification === undefined) return 'unk';
  if (typeof classification.modality === 'string' && classification.modality !== 'chat')
    return 'no';
  if (
    classification.classificationSource === 'provider' &&
    Array.isArray(classification.inputModalities) &&
    !classification.inputModalities.includes('image')
  )
    return 'no';
  return 'unk';
}

export function normalizeJevLanguages(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  const codes: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && /^[a-z]{2,3}$/u.test(entry) && !codes.includes(entry))
      codes.push(entry);
    if (codes.length >= MAX_JEV_LANGUAGE_CODES) break;
  }
  codes.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return Object.freeze(codes);
}

export function buildJevSelectionRow(input: JevSelectionInput): JevSelectionRow {
  const demandTokens = input.demandTokens ?? input.contextTokens + input.outputTokens;
  const vision =
    input.vision === 'verified' || input.vision === 'no' || input.vision === 'unk'
      ? input.vision
      : 'unk';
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
    vision,
  });
}

export function emptyJevSelectionRow(
  cacheWarm?: boolean,
  vision: JevVisionBucket = 'unk',
): JevSelectionRow {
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
    vision: vision === 'verified' || vision === 'no' || vision === 'unk' ? vision : 'unk',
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

export interface JevSelectionRollingRank {
  readonly band: number;
  readonly latencyBucket: RollingLatencyBucket;
}

const EMPTY_ROLLING_RANK: JevSelectionRollingRank = Object.freeze({
  band: 5,
  latencyBucket: 'unknown',
});

/** Total order for enforced routing: benchmark, rolling band, headroom, cost, p95, room, warmth, ID. */
export function compareJevSelectionRowsWithRolling(
  left: {
    readonly id: string;
    readonly row: JevSelectionRow;
    readonly rolling?: JevSelectionRollingRank | undefined;
  },
  right: {
    readonly id: string;
    readonly row: JevSelectionRow;
    readonly rolling?: JevSelectionRollingRank | undefined;
  },
): number {
  const leftRolling = left.rolling ?? EMPTY_ROLLING_RANK;
  const rightRolling = right.rolling ?? EMPTY_ROLLING_RANK;
  const leftBand = Number.isFinite(leftRolling.band) ? leftRolling.band : EMPTY_ROLLING_RANK.band;
  const rightBand = Number.isFinite(rightRolling.band)
    ? rightRolling.band
    : EMPTY_ROLLING_RANK.band;
  return (
    BENCH_RANK[left.row.bench] - BENCH_RANK[right.row.bench] ||
    rightBand - leftBand ||
    LEFT_RANK[left.row.localLeft] - LEFT_RANK[right.row.localLeft] ||
    LEFT_RANK[left.row.provLeft] - LEFT_RANK[right.row.provLeft] ||
    COST_RANK[left.row.cost] - COST_RANK[right.row.cost] ||
    compareRollingLatencyBuckets(leftRolling.latencyBucket, rightRolling.latencyBucket) ||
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

export function selectionOptionSnapshotFromRow(row: JevSelectionRow): JevSelectionOptionSnapshot {
  return Object.freeze({
    taskTier: row.bench,
    speed: row.speed,
    reliability: row.reliability,
    estimatedCost: row.cost,
    vision: row.vision,
    localRemaining: row.localLeft,
    providerRemaining: row.provLeft,
    room: row.room,
    warmth: row.cacheWarm,
  });
}

function closedDemand(value: unknown): JevDemandBucket {
  return value === 'low' || value === 'mid' || value === 'high' || value === 'unk' ? value : 'unk';
}

const SELECTION_COLUMNS = [
  'taskTier',
  'speed',
  'reliability',
  'estimatedCost',
  'vision',
  'localRemaining',
  'providerRemaining',
  'room',
  'warmth',
] as const;

/** Version 3 compact JSON request state with bounded short-ID options and closed enums. */
export function renderJevSelectionState(input: {
  readonly task: JevSelectionTask;
  readonly languages?: readonly string[] | undefined;
  readonly needsImage: boolean;
  readonly tools: boolean;
  readonly contextDemand: JevDemandBucket;
  readonly outputDemand: JevDemandBucket;
  readonly options: readonly { readonly id: string; readonly row: JevSelectionRow }[];
}): string {
  return JSON.stringify({
    v: JEV_SELECTION_SCHEMA_VERSION,
    task: input.task,
    languages: normalizeJevLanguages(input.languages ?? []),
    needsImage: input.needsImage === true,
    tools: input.tools === true,
    contextDemand: closedDemand(input.contextDemand),
    outputDemand: closedDemand(input.outputDemand),
    cols: ['id', ...SELECTION_COLUMNS],
    // Canonical IDs and closed enum values are single words. Share the header across rows.
    rows: input.options.slice(0, MAX_JEV_OPTIONS).map(({ id, row }) => {
      const snapshot = selectionOptionSnapshotFromRow(row);
      return [id, ...SELECTION_COLUMNS.map((column) => snapshot[column])].join(' ');
    }),
  });
}

/** Historical v2 line-oriented state kept only for offline v2 vs v3 calibration. */
export function renderLegacyJevSelectionState(input: {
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

function isPlainDataRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactDataKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  if (keys.length !== allowed.length) return false;
  for (const key of keys) {
    if (typeof key !== 'string' || !allowed.includes(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) return false;
  }
  return true;
}

function denseDataArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  if (Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) return false;
  }
  return true;
}

const SNAPSHOT_KEYS = [
  'taskTier',
  'speed',
  'reliability',
  'estimatedCost',
  'vision',
  'localRemaining',
  'providerRemaining',
  'room',
  'warmth',
] as const;

const BENCH_SET = new Set<string>(['high', 'mid', 'low', 'unk']);
const SPEED_SET = new Set<string>(['fast', 'slow', 'unk']);
const RELIABILITY_SET = new Set<string>(['good', 'poor', 'unk']);
const COST_SET = new Set<string>(['low', 'mid', 'high', 'unk']);
const VISION_SET = new Set<string>(['verified', 'no', 'unk']);
const LEFT_SET = new Set<string>(['high', 'low', 'out', 'unk']);
const ROOM_SET = new Set<string>(['wide', 'near', 'unk']);
const WARMTH_SET = new Set<string>(['yes', 'no', 'unk']);

export function parseJevSelectionOptionSnapshot(
  value: unknown,
): JevSelectionOptionSnapshot | undefined {
  if (!isPlainDataRecord(value) || !hasExactDataKeys(value, SNAPSHOT_KEYS)) return undefined;
  if (
    typeof value.taskTier !== 'string' ||
    !BENCH_SET.has(value.taskTier) ||
    typeof value.speed !== 'string' ||
    !SPEED_SET.has(value.speed) ||
    typeof value.reliability !== 'string' ||
    !RELIABILITY_SET.has(value.reliability) ||
    typeof value.estimatedCost !== 'string' ||
    !COST_SET.has(value.estimatedCost) ||
    typeof value.vision !== 'string' ||
    !VISION_SET.has(value.vision) ||
    typeof value.localRemaining !== 'string' ||
    !LEFT_SET.has(value.localRemaining) ||
    typeof value.providerRemaining !== 'string' ||
    !LEFT_SET.has(value.providerRemaining) ||
    typeof value.room !== 'string' ||
    !ROOM_SET.has(value.room) ||
    typeof value.warmth !== 'string' ||
    !WARMTH_SET.has(value.warmth)
  )
    return undefined;
  return selectionOptionSnapshotFromRow({
    bench: value.taskTier as JevBenchBucket,
    speed: value.speed as JevSpeedBucket,
    reliability: value.reliability as JevReliabilityBucket,
    cost: value.estimatedCost as JevCostBucket,
    vision: value.vision as JevVisionBucket,
    localLeft: value.localRemaining as JevLeftBucket,
    provLeft: value.providerRemaining as JevLeftBucket,
    room: value.room as JevRoomBucket,
    cacheWarm: value.warmth as JevCacheWarmBucket,
    input: 'unk',
    tools: 'no',
  });
}

/**
 * Strictly validates versioned selectionOptions audit JSON. Rejects extra keys, accessors,
 * duplicate/invalid IDs, count/order misalignment, out-of-range indices and invalid enums.
 */
export function normalizeJevSelectionOptions(value: unknown): JevSelectionOptionsAudit | undefined {
  if (!isPlainDataRecord(value)) return undefined;
  if (!hasExactDataKeys(value, ['version', 'optionIds', 'options', 'selectedIndex']))
    return undefined;
  if (value.version !== 3) return undefined;
  if (!denseDataArray(value.optionIds) || !denseDataArray(value.options)) return undefined;
  const optionIdsRaw = value.optionIds;
  const optionsRaw = value.options;
  if (
    optionIdsRaw.length < 2 ||
    optionIdsRaw.length > MAX_JEV_OPTIONS ||
    optionsRaw.length !== optionIdsRaw.length
  )
    return undefined;
  const optionIds: string[] = [];
  for (const entry of optionIdsRaw) {
    if (typeof entry !== 'string' || !JEV_SELECTION_OPTION_ID_PATTERN.test(entry)) return undefined;
    if (entry !== String.fromCharCode(65 + optionIds.length)) return undefined;
    optionIds.push(entry);
  }
  const options: JevSelectionOptionSnapshot[] = [];
  for (const entry of optionsRaw) {
    const snapshot = parseJevSelectionOptionSnapshot(entry);
    if (snapshot === undefined) return undefined;
    options.push(snapshot);
  }
  const selectedIndex = value.selectedIndex;
  if (
    selectedIndex !== null &&
    (typeof selectedIndex !== 'number' ||
      !Number.isSafeInteger(selectedIndex) ||
      selectedIndex < 0 ||
      selectedIndex >= optionIds.length)
  )
    return undefined;
  return Object.freeze({
    version: 3,
    optionIds: Object.freeze(optionIds),
    options: Object.freeze(options),
    selectedIndex,
  });
}

export type RoutingPromptLanguage = 'ko' | 'en' | 'mixed' | 'unknown';
export type RoutingPromptTask = 'easy' | 'chat' | 'code' | 'reasoning' | 'vision';
export type RoutingPromptComplexity = 'easy' | 'standard' | 'complex';

export interface RoutingPromptClassificationInput {
  readonly text: string;
  readonly hasPriorHistory?: boolean | undefined;
  readonly hasTools?: boolean | undefined;
  readonly hasImages?: boolean | undefined;
  readonly hasReasoning?: boolean | undefined;
  readonly truncated?: boolean | undefined;
  readonly explicitOutputLanguage?: string | null | undefined;
}

export interface RoutingPromptClassification {
  readonly language: RoutingPromptLanguage;
  readonly requiredLanguages: readonly string[];
  readonly task: RoutingPromptTask;
  readonly complexity: RoutingPromptComplexity;
  readonly easyVetoes: readonly string[];
}

const ROUTING_PROMPT_INSPECTION_CODE_POINTS = 4096;
const ROUTING_EASY_MAX_CODE_POINTS = 64;
const ROUTING_COMPLEX_MAX_CODE_POINTS = 256;
const HANGUL_PATTERN = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/u;
const LATIN_PATTERN = /[A-Za-z]/;
const ENGLISH_GREETINGS = new Set([
  'hello',
  'hi',
  'hey',
  'hiya',
  'yo',
  'good morning',
  'good afternoon',
  'good evening',
  'good night',
  'thanks',
  'thank you',
  'thanks a lot',
  'thank you very much',
  'bye',
  'goodbye',
  'see you',
  'welcome',
]);
const KOREAN_GREETINGS = new Set([
  '안녕',
  '안녕하세요',
  '안녕하십니까',
  '반가워',
  '반가워요',
  '반갑습니다',
  '좋은 아침',
  '좋은 아침이에요',
  '고마워',
  '고마워요',
  '고맙습니다',
  '감사해요',
  '감사합니다',
  '안녕히 가세요',
  '안녕히 계세요',
]);
const LANGUAGE_NAME_TO_CODE: Readonly<Record<string, string>> = {
  english: 'en',
  korean: 'ko',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  italian: 'it',
  portuguese: 'pt',
  russian: 'ru',
  japanese: 'ja',
  chinese: 'zh',
  arabic: 'ar',
  hindi: 'hi',
  dutch: 'nl',
  swedish: 'sv',
  turkish: 'tr',
  polish: 'pl',
  vietnamese: 'vi',
  thai: 'th',
  indonesian: 'id',
  ukrainian: 'uk',
  czech: 'cs',
  greek: 'el',
  hebrew: 'he',
  영어: 'en',
  한국어: 'ko',
  스페인어: 'es',
  프랑스어: 'fr',
  독일어: 'de',
  이탈리아어: 'it',
  포르투갈어: 'pt',
  러시아어: 'ru',
  일본어: 'ja',
  중국어: 'zh',
  아랍어: 'ar',
  힌디어: 'hi',
  네덜란드어: 'nl',
  베트남어: 'vi',
  태국어: 'th',
  인도네시아어: 'id',
};
function lookupLanguageCode(name: string): string | null {
  if (!Object.hasOwn(LANGUAGE_NAME_TO_CODE, name)) return null;
  return LANGUAGE_NAME_TO_CODE[name] ?? null;
}
const ENGLISH_OPEN_QUESTION_PATTERN =
  /^(?:why|how|what|when|where|who|which|whose|can|could|would|should|is|are|do|does|did|explain|describe|compare|summarize|tell|show|teach|help)\b/u;
const KOREAN_OPEN_QUESTION_CUES = [
  '왜',
  '어떻게',
  '뭐',
  '무엇',
  '설명',
  '알려',
  '비교',
  '차이',
  '인가요',
  '나요',
  '까요',
];
const TRANSLATION_INTENT_PATTERN = /\btranslate\b|\btranslations?\b|\btranslating\b|번역/u;
const TRANSLATION_QUOTED_TEXT_PATTERN = /\btranslate\s+(?:'[^']*'|"[^"]*"|‘[^’]*’|“[^”]*”)/u;
const TRANSLATION_DIRECTION_PATTERN =
  /\b(from|to|into|(?:translations?|translate(?: it| this| that)?) in)\s+/gu;
const TRANSLATION_INFINITIVE_PATTERN =
  /\b(?:how|easy|simple|hard|difficult) to (?=read\b|understand\b|say\b|pronounce\b|use\b|follow\b|remember\b)/gu;
// Keep quoted names whole so an unsupported name cannot resolve by its first word.
const LANGUAGE_NAME_PATTERN =
  /^(?:'([^']*)'|"([^"]*)"|‘([^’]*)’|“([^”]*)”|`([^`]*)`|([\w가-힣-]+))/u;
const LANGUAGE_LIST_SEPARATOR_PATTERN = /^\s*(?:,\s*(?:and\b)?|[&/]|\band\b)\s*/u;
const TRANSLATION_TERM_PATTERN = /'[^']*'|"[^"]*"|‘[^’]*’|“[^”]*”|[\w-]+|[^\s]/gu;
// Only unquoted modifiers of "translation" can describe style instead of a language.
const TRANSLATION_STYLES = new Set(
  [
    'literal formal informal casual polite natural accurate exact faithful free loose rough direct',
    'idiomatic concise brief short full complete detailed clear simple plain fluent verbatim',
    'word-for-word line-by-line side-by-side annotated revised corrected updated improved better',
    'clean final draft alternate alternative second new back machine human proper correct good quick',
    'summary equivalent corresponding matching parallel full-text own same original source target',
  ]
    .join(' ')
    .split(' '),
);

// Give "a German and French translation" the same list parser as "to German and French".
// Find the whole coordinated modifier before resolving any names, including unknown ones.
function normalizeTranslationTargets(instructions: string): string {
  const terms = [...instructions.matchAll(TRANSLATION_TERM_PATTERN)];
  const term = (index: number) => terms[index]?.[0] ?? '';
  let normalized = '';
  let cursor = 0;
  for (const [i, noun] of terms.entries()) {
    if (!/^translations?$/u.test(noun[0])) continue;
    if (
      /^(?:in|into|to)$/u.test(term(i + 1)) &&
      TRANSLATION_INSTRUCTION_PATTERN.test(term(i - 1))
    ) {
      continue;
    }
    const names: string[] = [];
    let first = i - 1;
    while (first >= 0) {
      // A language may precede or follow its style, including in coordinated lists.
      const end = first;
      while (TRANSLATION_STYLES.has(term(first))) first--;
      const name = term(first);
      if (
        !LANGUAGE_NAME_PATTERN.test(name) ||
        /^(?:a|an|the|this|that|your|my|its|translations?|and|in|into|to|from)$/u.test(name) ||
        (first < end && TRANSLATION_INSTRUCTION_PATTERN.test(name))
      ) {
        if (first === end) break;
        first++;
      } else {
        names.push(name);
        while (TRANSLATION_STYLES.has(term(first - 1))) first--;
      }
      if (/^(?:a|an|the)$/u.test(term(first - 1))) first--;
      const separator = term(first - 1);
      if (!/^(?:and|[,&/])$/u.test(separator)) break;
      const previous = first - (separator === 'and' && term(first - 2) === ',' ? 3 : 2);
      if (/^translations?$/u.test(term(previous))) break;
      first = previous;
    }
    if (names.length === 0) continue;
    if (term(first - 1) === 'also') first--;
    const start = terms[first]?.index;
    if (start === undefined || start < cursor) continue;
    normalized += instructions.slice(cursor, start);
    if (!/^(?:to|into|from|in)$/u.test(term(first - 1))) normalized += 'to ';
    normalized += `${names.reverse().join(' and ')} `;
    cursor = noun.index;
  }
  return normalized + instructions.slice(cursor);
}

const TRANSLATION_CLOSING_PATTERN =
  /^(?:please|thanks|thank you|if possible|if you (?:can|could|would)|when possible|much appreciated)\b/u;
const TRANSLATION_INSTRUCTION_PATTERN =
  /^(?:(?:then|also|next|finally|kindly) )?(?:keep|make|preserve|use|do|don't|format|explain|return|give|tell|show|include|exclude|avoid|add|provide|maintain|ensure|leave|write|summarize|translate|compare|list|output|spell|pronounce|note|retain|omit|put|append|plus|with)\b/u;
const TRANSLATION_KOREAN_TARGET_PATTERN = /([가-힣]{1,8})(?:으로|로)\s*번역/u;
const TRANSLATION_EASY_PATTERN =
  /^translate\s+['"‘’“”]?([\p{L}]+)['"‘’“”]?\s+(?:to|into)\s+['"‘“]?[a-z][a-z-]{1,20}['"’”]?[.!?]*$/u;
const ARITHMETIC_FACT_PATTERN = /^\d{1,4}\s*[+*/x×÷-]\s*\d{1,4}\s*=?\s*\?*\s*$/u;
const ENGLISH_ARITHMETIC_PATTERN =
  /^(?:what\s+is|what's|calculate|compute)\s+\d{1,4}\s*[+*/x×÷-]\s*\d{1,4}\s*[.?!]*\s*$/u;
const CODE_FENCE_PATTERN = /```|~~~|`/u;
const JSX_HTML_PATTERN = /<[a-z][^>]{0,200}>|<\/[a-z][^>]{0,200}>/u;
const REACT_PATTERN = /\breact(?:js|dom)?\b|리액트/u;
const CODE_WORD_PATTERN =
  /\b(?:code|coding|python|sql|javascript|typescript|golang|regex|api|algorithm|kotlin|php|perl|scala|docker|graphql|struct|ruby on rails)\b|\bc\+\+|\bnode(?:\.js|js)\b|코드|코딩|파이썬|쿼리|함수|클래스|컴포넌트|알고리즘|자바스크립트|타입스크립트|자바/u;
const PROGRAMMING_LANGUAGE_CONTEXT_PATTERN =
  /\b(?:rust|ruby|go|swift|c|java|bash) (?:program(?:ming)?|compiler|syntax|script|function|class|query|method|component|module|interface|type|enum|trait|crate|package|library|controller|implementation)\b/u;
const PROGRAMMING_REQUEST_PATTERN =
  /\b(?:write|implement|declare|define|create|generate|optimize|rewrite|compile) (?:an? |the |this )?(?:function|script|class|query|method|component|module|interface|program)\b/u;
const PROGRAMMING_SUBJECT_PATTERN =
  /\b(?:function|script|class|query|method|component|module|interface|program|write|implement|build|create|compile|rewrite|convert)\b/u;
const PROGRAMMING_TARGET_PATTERN = /\b(?:in|using) (?:rust|ruby|go|swift|java|bash)\b/u;
const CODE_ALGORITHM_PATTERN =
  /\b(?:(?:quick|merge|heap|bubble|insertion|selection|radix|counting)\s*sort|binary\s+search(?:\s+tree)?|binary\s+tree|linked\s+list|data\s+structures?|hash\s+table|hash\s+map|dynamic\s+programming|recursion|recursive\s+function|pseudocode|unit\s+tests?|sorting\s+algorithm|search\s+algorithm)\b/u;
const EXPLICIT_CODE_REQUEST_PATTERN =
  /\b(?:implement|write|build|create|generate|develop|code|program|fix|debug|refactor|optimi[sz]e|rewrite|compile|convert)\b[^.!?;]{0,60}\b(?:function|method|class|script|program|algorithm|query|component|module|interface|api|endpoint|snippet|regex|parser|compiler|database|schema|cli|server|backend|frontend|application|web\s+app|website|console\s+app|quicksort|linked\s+list|binary\s+search|binary\s+tree|data\s+structure|tests?)\b/u;
const REASONING_DIRECTIVE_PATTERN =
  /\b(?:step\s*by\s*step|chain of thought|reason through|(?:explain|walk through) (?:your |the )?reasoning|think carefully|prove|disprove|derive|deduce|analy[sz]e logically|logical(?:ly)? (?:reason|derive|analy[sz]e|prove|proof|analysis)|formal proof|theorem|lemma)\b|단계별로\s*(?:추론|생각|설명)|추론|증명|논리적으로\s*분석/u;
// Track output verbs across their clause, including repeated "in" phrases.
// The caller already bounds the inspection to ROUTING_PROMPT_INSPECTION_CODE_POINTS.
const OUTPUT_MARKER_PATTERN =
  /\b(respond|reply|answer|write|explain|output)\b|\b(in|into)\s|[.!?;](?=\s|$)/giu;
// Strip modifiers per list item, leaving a standalone style before a conjunction
// intact so that "in brief and Korean" still reaches the next target.
const OUTPUT_LANGUAGE_PREFIX =
  /^(?:(?:formal|informal|casual|polite|simple|plain|natural|clear|concise|brief|short|fluent|standard|native|proper|correct|literal|exact|accurate|idiomatic|both|either|all|each|the)\s(?!and\b|or\b))+/iu;
const OUTPUT_LANGUAGE_NOUN =
  /^\s(language|script|dialect|translation|version|text|output|response|reply|answer|summary|format|tone|style)\b/iu;
const OUTPUT_LIST_SEPARATOR = /^\s*(?:,\s*(?:(?:and|or)\b)?|[&/]|(?:and|or)\b)\s*/iu;

// A recognized language is a target by default. Only positive evidence of
// a place or subject makes an unquoted name a modifier, as in "Greek islands".
const SUBJECT_NOUNS = new Set(
  [
    'america americas islands island peninsula coast border region territory province state country',
    'kingdom republic federation dynasty empire mountains alps valley sea ocean river',
    'war wars revolution crisis economy market currency yen won peso franc pound ruble auction',
    'fries toast coffee tea wine cheese cuisine food dish dishes recipe culture history politics government',
    'army navy society people citizens speakers population architecture temples ruins museums',
    'literature cinema movie movies film films music art shepherd terrier flu wall grammar',
    'mythology myth myths poetry prose theater theatre drama opera novel novels fiction folklore',
    'legend legends philosophy religion tradition traditions customs calligraphy pottery sculpture',
    'painting paintings garden gardens festival festivals proverb proverbs idiom idioms ritual rituals',
    'ceremony ceremonies etiquette law laws medicine science cooking baking sports',
  ]
    .join(' ')
    .split(' '),
);

// Capitalization alone is weak evidence when the next word can introduce
// a request or qualify the answer. Lowercase suffixes need no such exception.
const CAPITALIZED_INSTRUCTION_WORDS = new Set(
  [
    'only please kindly always never every each now today here there strictly exclusively regardless',
    'starting going keep make use be do give return show explain summarize write reply answer respond',
    'also too just even still then first next from to for with without by at on in and or but so if when',
    'while thanks thank',
  ]
    .join(' ')
    .split(' '),
);

// Join only a single soft wrap inside a known place or event in explanatory
// prose. Direct instructions and paragraph breaks retain their boundaries.
const WRAPPED_EXPLANATORY_SUBJECT =
  /^(?:please )?explain ([^.!?;\n]+) in (?:latin\namerica|the (?:korean\nwar|greek\nislands|french\nrevolution|roman\nempire))\b/iu;

function modifiesSubject(rest: string): boolean {
  // A modifier and its noun must be on the same line.
  const word = /^ ([a-z]+)\b/iu.exec(rest)?.[1];
  if (!word) return false;
  const normalized = word.toLowerCase();
  if (SUBJECT_NOUNS.has(normalized)) return true;
  return /^[A-Z][a-z]/u.test(word) && !CAPITALIZED_INSTRUCTION_WORDS.has(normalized);
}

// Names without a reviewed code cannot establish coverage. Other nouns after
// "in" can be dates, styles, programming targets or the subject of the request.
const UNSUPPORTED_LANGUAGE_NAMES = new Set(
  [
    'afrikaans albanian amharic armenian assamese azerbaijani basque bengali bangla bosnian bulgarian burmese',
    'cantonese catalan croatian danish esperanto estonian farsi filipino finnish gaelic galician georgian',
    'gujarati hausa hungarian icelandic igbo irish kannada kazakh khmer klingon kurdish lao latin latvian',
    'lithuanian macedonian malay malayalam maltese mandarin maori marathi mongolian nepali norwegian',
    'odia pashto persian punjabi romanian serbian sinhala slovak slovenian somali swahili tagalog tamil',
    'telugu tibetan urdu uzbek welsh yiddish yoruba zulu elvish quenya sindarin dothraki',
  ]
    .join(' ')
    .split(' '),
);

// "Plain language" and programming language names describe style or code.
const NON_HUMAN_LANGUAGE_MODIFIER =
  /^(?:plain|simple|natural|clear|everyday|formal|informal|casual|technical|concise|accessible|programming|query|markup|kotlin|postgresql|sql|typescript|javascript|rust|go|java|python|c|c#|c\+\+|swift|ruby|bash|php|scala|perl|r|html|xml)$/u;

function outputLanguages(inspection: string) {
  const codes: string[] = [];
  let unresolved = false;
  let codeInspection = '';
  let cursor = 0;
  let outputClause = false;
  let hasTranslationTarget = false;
  for (const marker of inspection.matchAll(OUTPUT_MARKER_PATTERN)) {
    if (!marker[2]) {
      outputClause = marker[1] !== undefined;
      continue;
    }
    if (!outputClause) continue;
    let rest = inspection.slice(marker.index + marker[0].length);
    while (rest.length > 0) {
      rest = rest.replace(OUTPUT_LANGUAGE_PREFIX, '');
      const offset = inspection.length - rest.length;
      const item = LANGUAGE_NAME_PATTERN.exec(rest);
      if (!item) break;
      const target = item.slice(1).find((value) => value !== undefined) ?? '';
      rest = rest.slice(item[0].length);
      const normalizedTarget = target.toLowerCase();
      const name = normalizedTarget.replace(/ language$/u, '');
      const noun = OUTPUT_LANGUAGE_NOUN.exec(rest);
      const nounName = noun?.[1]?.toLowerCase();
      const quoted = item[0] !== target;
      if (!quoted && !noun && modifiesSubject(rest)) break;
      const explicitLanguage = name !== normalizedTarget || nounName === 'language';
      if (noun) rest = rest.slice(noun[0].length);
      const code = lookupLanguageCode(name);
      if (code !== null) {
        codes.push(code);
        if (nounName === 'translation') hasTranslationTarget = true;
        // Backticks around a language name alone are not an inline code request.
        if (item[0].startsWith('`')) {
          codeInspection += inspection.slice(cursor, offset) + name;
          cursor = offset + item[0].length;
        }
      } else if (
        UNSUPPORTED_LANGUAGE_NAMES.has(name) ||
        (explicitLanguage &&
          /^[a-z][a-z -]*$/u.test(name) &&
          !NON_HUMAN_LANGUAGE_MODIFIER.test(name))
      ) {
        unresolved = true;
      }
      const separator = OUTPUT_LIST_SEPARATOR.exec(rest);
      if (!separator) break;
      rest = rest.slice(separator[0].length);
      if (/^(?:in|into)\s/iu.test(rest)) break;
    }
  }
  return {
    codes,
    unresolved,
    hasTranslationTarget,
    codeInspection: codeInspection + inspection.slice(cursor),
  };
}
const MUSICAL_KEY_PATTERN =
  /\bkey of c\b[#♯♭]?|\bc[#♯♭]?[ -](?:maj(?:or)?|min(?:or)?|sharp|flat|dorian|lydian|mixolydian|phrygian|aeolian|locrian|ionian)\b/gu;
// Match only a directly requested work. A program can store or generate a song in C.
const MUSICAL_WORK_IN_C_PATTERN =
  /^\s*(?:can you )?(?:please )?(write|compose|create|generate|arrange) (?:me )?(?:(?:a|an|the|this|my) )?(?:(?:short|long|brief|simple|sad|happy|calm|upbeat|slow|fast|quiet|soft|bright|dark|sweet|gentle|catchy|piano|guitar|violin|vocal|jazz|blues|rock|pop|classical|folk|ambient|lo-fi|lofi|choral|acoustic|orchestral|instrumental|original|little|new|easy|hard) ){0,3}(?:melody|song|tune|ballad|sonata|symphony|chord progression|waltz|nocturne|etude|aria|duet|canon|fugue|jingle|anthem|lullaby|chorus|riff) in c[#♯♭b]?(?=\s*(?:[.,!?;:)]|$))/u;

function hasProgrammingTarget(inspection: string): boolean {
  // Search each clause once for a request, then scan only the suffix for its target.
  for (const clause of inspection.split(/[.!?;](?:\s|$)/u)) {
    // Remove only the musical reference, leaving independent C and C# targets intact.
    const text = clause.replace(MUSICAL_KEY_PATTERN, ' ').replace(MUSICAL_WORK_IN_C_PATTERN, '$1 ');
    if (/\bc#/u.test(text)) return true;
    const subject = PROGRAMMING_SUBJECT_PATTERN.exec(text);
    if (subject === null) continue;
    const request = text.slice(subject.index + subject[0].length);
    if (PROGRAMMING_TARGET_PATTERN.test(request)) return true;
    if (/\b(?:in|using) c\b(?![♯♭])/u.test(request)) return true;
  }
  return false;
}

const DEBUG_PATTERN =
  /\bdebug(?:ging|ger)?\b|\berror\b|\bexception\b|\bstack\s*trace\b|\bstacktrace\b|\btraceback\b|\btypeerror\b|\breferenceerror\b|\bsyntaxerror\b|\bbug\b|\bcrash(?:es|ed|ing)?\b|\bfix\b|\bfailing\b|디버그|디버깅|오류|에러|버그|예외|스택\s*트레이스/u;
const ARCHITECTURE_PATTERN =
  /\barchitect(?:ure|ural)?\b|\bsystem\s+design\b|\bdesign\s+pattern\b|\brefactor(?:ing)?\b|\bscalab(?:le|ility)\b|\bmicroservices?\b|\bdistributed\s+system\b|아키텍처|설계|리팩터|리팩토링|구조/u;
const NUMBERED_LIST_PATTERN = /(?:^|\s)\d{1,2}[.)]\s+[a-z\uAC00-\uD7A3]/u;
const BULLET_LIST_PATTERN = /(?:^|\s)[-*•]\s+[a-z\uAC00-\uD7A3]/u;
const SEQUENTIAL_INSTRUCTION_PATTERN =
  /\band\s+then\b|\bafter\s+that\b|\bfirst\b[\s\S]{0,120}\bthen\b|\bstep\s+\d|\bfollowing\s+steps\b|단계|절차|순서대로|먼저[\s\S]{0,120}(?:그다음|다음)/u;
const MULTIPLE_CLAUSE_PATTERN =
  /;\s*\S|,\s*(?:and|then|also|next|finally)\b|\band\s+(?:also|then)\b/u;

export function classifyRoutingPrompt(
  input: RoutingPromptClassificationInput,
): RoutingPromptClassification {
  const text = typeof input.text === 'string' ? input.text : '';
  let inspection = '';
  let codePointLength = 0;
  for (const character of text) {
    if (codePointLength < ROUTING_PROMPT_INSPECTION_CODE_POINTS) inspection += character;
    codePointLength++;
  }
  const inspectionTruncated = codePointLength > ROUTING_PROMPT_INSPECTION_CODE_POINTS;
  // Preserve line boundaries and case until output modifiers have been resolved.
  inspection = inspection
    .replace(/\r\n|[\r\u2028\u2029]/gu, '\n')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ ?\n ?/gu, '\n')
    .trim();
  const explanation = WRAPPED_EXPLANATORY_SUBJECT.exec(inspection)?.[1];
  if (explanation && !/\b(?:reply|respond|answer|write|output)\b/iu.test(explanation)) {
    inspection = inspection.replace('\n', ' ');
  }
  inspection = inspection.replace(/\n+/gu, '\n');
  const output = outputLanguages(inspection);
  inspection = inspection.replaceAll('\n', ' ').toLowerCase();

  const hasHangul = HANGUL_PATTERN.test(text);
  const hasLatin = LATIN_PATTERN.test(text);
  const supportedScriptStripped = inspection.replace(
    /[a-z\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/gu,
    '',
  );
  const hasUnsupportedScript = /\p{L}/u.test(supportedScriptStripped);

  const requiredLanguages: string[] = [];
  const addLanguage = (code: string) => {
    if (!requiredLanguages.includes(code)) requiredLanguages.push(code);
  };
  const translationIntent = TRANSLATION_INTENT_PATTERN.test(inspection);
  let translationMissingPair = false;
  const translationTargets: string[] = [];
  if (translationIntent) {
    const instructions = normalizeTranslationTargets(
      inspection
        .replace(TRANSLATION_QUOTED_TEXT_PATTERN, '')
        .replace(TRANSLATION_INFINITIVE_PATTERN, ''),
    );
    for (const direction of instructions.matchAll(TRANSLATION_DIRECTION_PATTERN)) {
      let rest = instructions.slice(direction.index + direction[0].length);
      while (true) {
        const item = LANGUAGE_NAME_PATTERN.exec(rest);
        if (item === null) {
          translationMissingPair = true;
          break;
        }
        const code = lookupLanguageCode(item.slice(1).find((name) => name !== undefined) ?? '');
        if (code === null) translationMissingPair = true;
        else if (direction[1] === 'from') addLanguage(code);
        else translationTargets.push(code);

        rest = rest.slice(item[0].length);
        const separator = LANGUAGE_LIST_SEPARATOR_PATTERN.exec(rest);
        if (separator === null) break;
        rest = rest.slice(separator[0].length);
        // Only unquoted clause starters can end a list. Unknown names still deny.
        if (
          /^(?:from|to|into)\s+/u.test(rest) ||
          /^(?:also )?(?:an? |the )?translations? (?:in|to|into) /u.test(rest) ||
          TRANSLATION_CLOSING_PATTERN.test(rest) ||
          TRANSLATION_INSTRUCTION_PATTERN.test(rest)
        ) {
          break;
        }
      }
    }
    if (translationTargets.length === 0) {
      const koreanTargetMatch = TRANSLATION_KOREAN_TARGET_PATTERN.exec(inspection);
      const koreanTarget = lookupLanguageCode(koreanTargetMatch?.[1] ?? '');
      if (koreanTarget !== null) translationTargets.push(koreanTarget);
      else if (!output.hasTranslationTarget) translationMissingPair = true;
    }
  }
  if (hasHangul) addLanguage('ko');
  if (hasLatin) addLanguage('en');
  for (const target of translationTargets) addLanguage(target);
  for (const code of output.codes) addLanguage(code);

  let anchoredEasy: 'greeting_en' | 'greeting_ko' | 'translation' | 'arithmetic' | null = null;
  if (codePointLength <= ROUTING_EASY_MAX_CODE_POINTS) {
    const greetingCandidate = inspection.replace(/[\s.!?~。！？～]+$/u, '');
    if (ENGLISH_GREETINGS.has(greetingCandidate)) {
      anchoredEasy = 'greeting_en';
    } else if (KOREAN_GREETINGS.has(greetingCandidate)) {
      anchoredEasy = 'greeting_ko';
    } else if (translationIntent) {
      const translationMatch = TRANSLATION_EASY_PATTERN.exec(inspection);
      if (translationMatch !== null) {
        const translatedWord = translationMatch[1] ?? '';
        const sourceCode = HANGUL_PATTERN.test(translatedWord)
          ? 'ko'
          : LATIN_PATTERN.test(translatedWord)
            ? 'en'
            : null;
        if (
          translationTargets.length === 1 &&
          sourceCode !== null &&
          translationTargets[0] !== sourceCode
        ) {
          anchoredEasy = 'translation';
        }
      }
    }
    if (
      anchoredEasy === null &&
      (ARITHMETIC_FACT_PATTERN.test(inspection) || ENGLISH_ARITHMETIC_PATTERN.test(inspection))
    ) {
      anchoredEasy = 'arithmetic';
    }
  }

  let language: RoutingPromptLanguage;
  if (hasUnsupportedScript) {
    language = 'unknown';
  } else if (hasHangul && hasLatin) {
    language = 'mixed';
  } else if (hasHangul) {
    language = 'ko';
  } else if (hasLatin) {
    language = 'en';
  } else if (anchoredEasy === 'arithmetic') {
    language = 'en';
    addLanguage('en');
  } else {
    language = 'unknown';
  }

  if (output.unresolved || (translationIntent && translationMissingPair)) language = 'unknown';

  const rawExplicit = input.explicitOutputLanguage;
  let explicitInvalid = false;
  if (typeof rawExplicit === 'string' && rawExplicit.trim().length > 0) {
    const normalizedExplicit = rawExplicit.trim().toLowerCase();
    const explicitBase = normalizedExplicit.split(/[-_]/u)[0] ?? '';
    if (/^[a-z]{2,3}$/u.test(explicitBase)) {
      addLanguage(explicitBase);
    } else {
      explicitInvalid = true;
      language = 'unknown';
    }
  }
  if (inspectionTruncated) language = 'unknown';

  const taskText = inspection.replace(/[-_‐‑–—,:]+/gu, ' ').replace(/\s+/gu, ' ');
  const hasCodeCue =
    CODE_FENCE_PATTERN.test(output.codeInspection) ||
    JSX_HTML_PATTERN.test(inspection) ||
    REACT_PATTERN.test(inspection) ||
    CODE_WORD_PATTERN.test(inspection) ||
    CODE_ALGORITHM_PATTERN.test(taskText) ||
    EXPLICIT_CODE_REQUEST_PATTERN.test(taskText) ||
    PROGRAMMING_LANGUAGE_CONTEXT_PATTERN.test(inspection) ||
    PROGRAMMING_REQUEST_PATTERN.test(inspection) ||
    hasProgrammingTarget(inspection) ||
    DEBUG_PATTERN.test(inspection) ||
    ARCHITECTURE_PATTERN.test(inspection);
  const hasReasoningDirective = REASONING_DIRECTIVE_PATTERN.test(taskText);
  const sentenceEndCount = (inspection.match(/[.!?](?:\s|$)/gu) ?? []).length;
  const multiStep =
    NUMBERED_LIST_PATTERN.test(inspection) ||
    BULLET_LIST_PATTERN.test(inspection) ||
    SEQUENTIAL_INSTRUCTION_PATTERN.test(inspection) ||
    MULTIPLE_CLAUSE_PATTERN.test(inspection) ||
    sentenceEndCount >= 2;
  const openQuestion =
    inspection.includes('?') ||
    inspection.includes('？') ||
    ENGLISH_OPEN_QUESTION_PATTERN.test(inspection) ||
    KOREAN_OPEN_QUESTION_CUES.some((cue) => inspection.includes(cue));

  const easyVetoes: string[] = [];
  if (input.hasPriorHistory === true) easyVetoes.push('prior_history');
  if (input.hasTools === true) easyVetoes.push('tools');
  if (input.hasImages === true) easyVetoes.push('images');
  if (input.hasReasoning === true) easyVetoes.push('reasoning');
  if (hasReasoningDirective) easyVetoes.push('reasoning_directive');
  if (input.truncated === true || inspectionTruncated) easyVetoes.push('truncated');
  if (hasCodeCue) easyVetoes.push('code_cue');
  if (multiStep) easyVetoes.push('multi_step');
  if (language === 'mixed') easyVetoes.push('mixed_script');
  if (translationMissingPair) easyVetoes.push('translation_missing_pair');
  if (requiredLanguages.includes('ko') && anchoredEasy !== 'greeting_ko') {
    easyVetoes.push('korean');
  }
  if (language === 'unknown' || explicitInvalid) easyVetoes.push('unknown_language');
  if (codePointLength > ROUTING_EASY_MAX_CODE_POINTS) easyVetoes.push('length');
  if (openQuestion && anchoredEasy === null) easyVetoes.push('open_question');
  if (anchoredEasy === null && easyVetoes.length === 0) easyVetoes.push('easy_grammar_miss');

  const easy = anchoredEasy !== null && easyVetoes.length === 0;
  let complexity: RoutingPromptComplexity;
  if (easy) {
    complexity = 'easy';
  } else if (
    hasCodeCue ||
    hasReasoningDirective ||
    multiStep ||
    input.hasReasoning === true ||
    input.hasImages === true ||
    codePointLength > ROUTING_COMPLEX_MAX_CODE_POINTS
  ) {
    complexity = 'complex';
  } else {
    complexity = 'standard';
  }

  let task: RoutingPromptTask;
  if (input.hasImages === true) {
    task = 'vision';
  } else if (hasCodeCue) {
    task = 'code';
  } else if (input.hasReasoning === true || hasReasoningDirective) {
    task = 'reasoning';
  } else if (easy) {
    task = 'easy';
  } else {
    task = 'chat';
  }

  return Object.freeze({
    language,
    requiredLanguages: Object.freeze([...requiredLanguages]),
    task,
    complexity,
    easyVetoes: Object.freeze([...easyVetoes]),
  });
}

export type RoutingCapabilityTier = 'low' | 'mid' | 'high';
export type RoutingEvidenceTier = RoutingCapabilityTier | 'unknown';

export interface RoutingCandidateEvidence {
  readonly tier: RoutingEvidenceTier;
  readonly supportedLanguages: readonly string[] | null;
  readonly verifiedAtMs: number | null;
  readonly expiresAtMs: number | null;
  readonly explicitWeak?: boolean | undefined;
  readonly upstreamModelId: string;
  readonly conflicting?: boolean | undefined;
}

export interface RoutingCandidateGateResult {
  readonly allowed: boolean;
  readonly effectiveTier: RoutingEvidenceTier;
  readonly requiredTier: RoutingCapabilityTier;
  readonly reason: string;
}

export function isSmallDenseModelId(upstreamModelId: string): boolean {
  if (typeof upstreamModelId !== 'string') return false;
  const id = upstreamModelId.trim().toLowerCase();
  if (id.length === 0) return false;
  if (/\bphi-(?:3(?:\.5)?|4)-mini\b/u.test(id)) return true;
  for (const match of id.matchAll(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z0-9])/gu)) {
    const size = Number.parseFloat(match[1] ?? '');
    if (Number.isFinite(size) && size <= 8) return true;
  }
  return false;
}

export function evaluateCandidateTierAndLanguage(input: {
  readonly prompt: RoutingPromptClassification;
  readonly evidence: RoutingCandidateEvidence;
  readonly nowMs: number;
}): RoutingCandidateGateResult {
  const { evidence, prompt, nowMs } = input;
  const tier = evidence.tier;
  const tierValid = tier === 'low' || tier === 'mid' || tier === 'high' || tier === 'unknown';
  const capped = evidence.explicitWeak === true || isSmallDenseModelId(evidence.upstreamModelId);
  let effectiveTier: RoutingEvidenceTier;
  if (!tierValid) {
    effectiveTier = 'unknown';
  } else if (capped && tier !== 'unknown') {
    effectiveTier = 'low';
  } else {
    effectiveTier = tier;
  }

  const rawRequiredLanguages: unknown = prompt.requiredLanguages;
  let requiredLanguagesValid =
    Array.isArray(rawRequiredLanguages) && rawRequiredLanguages.length > 0;
  const requiredLanguageCodes: string[] = [];
  if (Array.isArray(rawRequiredLanguages)) {
    for (const entry of rawRequiredLanguages) {
      if (
        typeof entry !== 'string' ||
        !/^[a-z]{2,3}$/u.test(entry) ||
        requiredLanguageCodes.includes(entry)
      ) {
        requiredLanguagesValid = false;
        break;
      }
      requiredLanguageCodes.push(entry);
    }
  }
  const promptLanguageKnown =
    prompt.language === 'ko' || prompt.language === 'en' || prompt.language === 'mixed';
  const consistentWithPromptLanguage =
    prompt.language === 'ko'
      ? requiredLanguageCodes.includes('ko')
      : prompt.language === 'en'
        ? requiredLanguageCodes.includes('en')
        : prompt.language === 'mixed'
          ? requiredLanguageCodes.includes('ko') && requiredLanguageCodes.includes('en')
          : false;
  const requiresKorean = prompt.language === 'ko' || requiredLanguageCodes.includes('ko');
  const easyPrompt =
    prompt.task === 'easy' &&
    prompt.complexity === 'easy' &&
    requiredLanguagesValid &&
    promptLanguageKnown &&
    consistentWithPromptLanguage;
  let requiredTier: RoutingCapabilityTier;
  if (
    prompt.task === 'code' ||
    prompt.task === 'reasoning' ||
    prompt.task === 'vision' ||
    prompt.complexity === 'complex'
  ) {
    requiredTier = 'high';
  } else if (!easyPrompt && requiresKorean) {
    requiredTier = 'high';
  } else if (prompt.complexity === 'standard') {
    requiredTier = 'mid';
  } else if (easyPrompt) {
    requiredTier = 'low';
  } else {
    requiredTier = 'high';
  }

  const deny = (reason: string): RoutingCandidateGateResult =>
    Object.freeze({ allowed: false, effectiveTier, requiredTier, reason });

  if (
    typeof nowMs !== 'number' ||
    !Number.isFinite(nowMs) ||
    nowMs < 0 ||
    !Number.isSafeInteger(nowMs)
  ) {
    return deny('now_invalid');
  }
  if (evidence.conflicting === true) return deny('evidence_conflicting');
  if (!tierValid) return deny('evidence_invalid');
  if (tier === 'unknown') return deny('tier_unknown');

  const supportedRaw = evidence.supportedLanguages;
  const supportedLanguages: string[] = [];
  if (Array.isArray(supportedRaw)) {
    for (const entry of supportedRaw) {
      if (typeof entry !== 'string') continue;
      const normalized = entry.trim().toLowerCase();
      if (normalized.length > 0 && !supportedLanguages.includes(normalized)) {
        supportedLanguages.push(normalized);
      }
    }
  }
  if (!Array.isArray(supportedRaw) || supportedLanguages.length === 0) {
    return deny('supported_languages_missing');
  }

  if (!promptLanguageKnown) return deny('language_unknown');
  if (!requiredLanguagesValid) return deny('required_languages_invalid');
  if (!consistentWithPromptLanguage) return deny('language_coverage_invalid');
  if (!requiredLanguageCodes.every((code) => supportedLanguages.includes(code))) {
    return deny('language_unsupported');
  }

  const verifiedAtMs = evidence.verifiedAtMs;
  if (verifiedAtMs === null || verifiedAtMs === undefined) {
    return deny('verified_at_missing');
  }
  if (
    typeof verifiedAtMs !== 'number' ||
    !Number.isFinite(verifiedAtMs) ||
    verifiedAtMs < 0 ||
    !Number.isSafeInteger(verifiedAtMs)
  ) {
    return deny('verified_at_invalid');
  }
  if (verifiedAtMs > nowMs) return deny('verified_at_future');

  const expiresAtMs = evidence.expiresAtMs;
  if (expiresAtMs === null || expiresAtMs === undefined) {
    return deny('expires_at_missing');
  }
  if (
    typeof expiresAtMs !== 'number' ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= 0 ||
    !Number.isSafeInteger(expiresAtMs)
  ) {
    return deny('expires_at_invalid');
  }
  if (expiresAtMs <= nowMs) return deny('evidence_expired');

  const effectiveRank =
    effectiveTier === 'low' ? 0 : effectiveTier === 'mid' ? 1 : effectiveTier === 'high' ? 2 : -1;
  const requiredRank = requiredTier === 'low' ? 0 : requiredTier === 'mid' ? 1 : 2;
  if (effectiveRank < requiredRank) return deny('tier_below_required');

  return Object.freeze({
    allowed: true,
    effectiveTier,
    requiredTier,
    reason: 'allowed',
  });
}

export const ROLLING_RELIABILITY_WINDOW_MS = 300_000;
export const ROLLING_RELIABILITY_MAX_ATTEMPTS = 20;
export const ROLLING_RELIABILITY_MIN_OK_SAMPLES = 3;

export interface RollingReliabilityKey {
  readonly routeFingerprint: string;
  readonly bindingRevision: string;
  readonly modelId: string;
}

export type RollingAttemptOutcome =
  | 'ok'
  | 'timeout'
  | 'rate_limited_429'
  | 'server_5xx'
  | 'other_failure';
export type RollingReliabilityStatus = 'unknown' | 'known';
export type RollingLatencyBucket = 'le_1s' | 'le_2s' | 'unknown' | 'le_4s' | 'gt_4s';

export interface RollingAttemptSample {
  readonly at: number;
  readonly outcome: RollingAttemptOutcome;
  readonly durationMs?: number | null | undefined;
}

export interface RollingReliabilitySummary {
  readonly n: number;
  readonly ok: number;
  readonly timeout: number;
  readonly rateLimited429: number;
  readonly server5xx: number;
  readonly otherFailure: number;
  readonly score: number;
  readonly status: RollingReliabilityStatus;
  readonly band: number;
  readonly quarantined: boolean;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly latencyBucket: RollingLatencyBucket;
}

const ROLLING_OUTCOMES: readonly RollingAttemptOutcome[] = [
  'ok',
  'timeout',
  'rate_limited_429',
  'server_5xx',
  'other_failure',
];
const ROLLING_LATENCY_BUCKET_RANK: Readonly<Record<RollingLatencyBucket, number>> = {
  le_1s: 0,
  le_2s: 1,
  unknown: 2,
  le_4s: 3,
  gt_4s: 4,
};

export function bucketRollingLatency(p95Ms: number | null | undefined): RollingLatencyBucket {
  if (typeof p95Ms !== 'number' || !Number.isFinite(p95Ms) || p95Ms < 0) return 'unknown';
  if (p95Ms <= 1000) return 'le_1s';
  if (p95Ms <= 2000) return 'le_2s';
  if (p95Ms <= 4000) return 'le_4s';
  return 'gt_4s';
}

export function compareRollingLatencyBuckets(
  left: RollingLatencyBucket,
  right: RollingLatencyBucket,
): number {
  return ROLLING_LATENCY_BUCKET_RANK[left] - ROLLING_LATENCY_BUCKET_RANK[right];
}

export function summarizeRollingReliability(
  samples: readonly RollingAttemptSample[] | null | undefined,
  nowMs: number,
): RollingReliabilitySummary {
  const validNow =
    typeof nowMs === 'number' &&
    Number.isFinite(nowMs) &&
    nowMs >= 0 &&
    Number.isSafeInteger(nowMs);
  const fresh: RollingAttemptSample[] = [];
  if (validNow && Array.isArray(samples)) {
    for (const sample of samples) {
      if (typeof sample !== 'object' || sample === null) continue;
      const at = sample.at;
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) continue;
      if (at > nowMs || at < nowMs - ROLLING_RELIABILITY_WINDOW_MS) continue;
      if (!ROLLING_OUTCOMES.includes(sample.outcome)) continue;
      fresh.push(sample);
    }
  }
  fresh.sort((left, right) => left.at - right.at);
  const bounded =
    fresh.length > ROLLING_RELIABILITY_MAX_ATTEMPTS
      ? fresh.slice(-ROLLING_RELIABILITY_MAX_ATTEMPTS)
      : fresh;

  let ok = 0;
  let timeout = 0;
  let rateLimited429 = 0;
  let server5xx = 0;
  let otherFailure = 0;
  const okLatencies: number[] = [];
  for (const sample of bounded) {
    if (sample.outcome === 'ok') {
      ok++;
      const duration = sample.durationMs;
      if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
        okLatencies.push(duration);
      }
    } else if (sample.outcome === 'timeout') {
      timeout++;
    } else if (sample.outcome === 'rate_limited_429') {
      rateLimited429++;
    } else if (sample.outcome === 'server_5xx') {
      server5xx++;
    } else {
      otherFailure++;
    }
  }
  const n = bounded.length;
  const denom = n + 4;
  const numerator = ok + 2 - (2 * timeout + rateLimited429 + server5xx + otherFailure);
  const score = numerator / denom;
  const band = Math.floor((10 * numerator) / denom);
  const quarantined = n >= 5 && ok * 5 < n;

  let p50Ms: number | null = null;
  let p95Ms: number | null = null;
  if (okLatencies.length >= ROLLING_RELIABILITY_MIN_OK_SAMPLES) {
    okLatencies.sort((left, right) => left - right);
    const p50Rank = Math.ceil((50 * okLatencies.length) / 100);
    const p95Rank = Math.ceil((95 * okLatencies.length) / 100);
    const p50Value = okLatencies[p50Rank - 1] ?? okLatencies[okLatencies.length - 1] ?? 0;
    const p95Value = okLatencies[p95Rank - 1] ?? okLatencies[okLatencies.length - 1] ?? 0;
    p50Ms = Math.ceil(p50Value / 100) * 100;
    p95Ms = Math.ceil(p95Value / 100) * 100;
  }

  return Object.freeze({
    n,
    ok,
    timeout,
    rateLimited429,
    server5xx,
    otherFailure,
    score,
    status: n === 0 ? 'unknown' : 'known',
    band,
    quarantined,
    p50Ms,
    p95Ms,
    latencyBucket: bucketRollingLatency(p95Ms),
  });
}

export function appendRollingAttempt(
  existing: readonly RollingAttemptSample[] | null | undefined,
  sample: RollingAttemptSample,
  nowMs: number,
): readonly RollingAttemptSample[] {
  if (
    typeof nowMs !== 'number' ||
    !Number.isFinite(nowMs) ||
    nowMs < 0 ||
    !Number.isSafeInteger(nowMs)
  ) {
    return Object.freeze([]);
  }
  const next: RollingAttemptSample[] = [];
  if (Array.isArray(existing)) {
    for (const entry of existing) {
      if (typeof entry !== 'object' || entry === null) continue;
      const at = entry.at;
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) continue;
      if (at > nowMs || at < nowMs - ROLLING_RELIABILITY_WINDOW_MS) continue;
      if (!ROLLING_OUTCOMES.includes(entry.outcome)) continue;
      next.push(entry);
    }
  }
  if (typeof sample === 'object' && sample !== null) {
    const at = sample.at;
    const validAt = typeof at === 'number' && Number.isSafeInteger(at) && at >= 0;
    const freshAt = validAt && at <= nowMs && at >= nowMs - ROLLING_RELIABILITY_WINDOW_MS;
    if (freshAt && ROLLING_OUTCOMES.includes(sample.outcome)) next.push(sample);
  }
  next.sort((left, right) => left.at - right.at);
  const bounded =
    next.length > ROLLING_RELIABILITY_MAX_ATTEMPTS
      ? next.slice(-ROLLING_RELIABILITY_MAX_ATTEMPTS)
      : next;
  return Object.freeze(bounded);
}
