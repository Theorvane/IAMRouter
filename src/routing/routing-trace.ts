import {
  AUDIT_ATTEMPT_DIAGNOSTIC_REASONS,
  AUDIT_ATTEMPT_RETRY_BLOCKED_BY,
  AUDIT_HTTP404_DIAGNOSTIC_REASONS,
  JEV_FAILURE_STAGES,
  type JevFailureStage,
  validJevShortlistInvariant,
} from '../shared/audit/event-projection.ts';
import { type JevBudgetCap, MAX_JEV_OPTIONS, MAX_LEGACY_JEV_OPTIONS } from './jev-limits.ts';
import {
  JEV_SELECTION_OPTION_ID_PATTERN,
  type JevBenchBucket,
  type JevCacheWarmBucket,
  type JevCostBucket,
  type JevDemandBucket,
  type JevInputBucket,
  type JevLeftBucket,
  type JevReliabilityBucket,
  type JevRoomBucket,
  type JevSelectionOptionSnapshot,
  type JevSelectionOptionsAudit,
  type JevSelectionTask,
  type JevSpeedBucket,
  type JevToolsBucket,
  MAX_JEV_LANGUAGE_CODES,
  normalizeJevLanguages,
  normalizeJevSelectionOptions,
  parseJevSelectionOptionSnapshot,
} from './jev-selection-evidence.ts';

export type ExcludeReason =
  | 'iam-denied'
  | 'disabled'
  | 'capability'
  | 'quota'
  | 'unhealthy'
  | 'cooldown'
  | 'circuit-open'
  | 'attempt-limit';

export type NormalizedRoutingStrategy = 'priority' | 'weighted' | 'latency' | 'jev';
export type StageFallbackStrategy = 'priority' | 'weighted' | 'latency';

export interface JevDecisionOption {
  readonly candidateId: string;
  readonly probability: number;
}

export type JevShortlistReason = 'candidate-limit' | 'state-limit' | 'candidate-and-state-limit';

export interface JevShortlistSummary {
  readonly eligibleCount: number;
  readonly shortlistedCount: number;
  readonly omittedCount: number;
  readonly reason: JevShortlistReason;
}

export interface JevTraceSelectionRow {
  readonly candidateId: string;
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

export interface JevTraceSelectionOptionV3 extends JevSelectionOptionSnapshot {
  readonly optionId: string;
  readonly candidateId: string;
}

/** Bounded selection-only v2 trace kept for legacy process-local reads. */
export interface JevSelectionTraceV2 {
  readonly version: 2;
  readonly coverage: 'process-local';
  readonly task: JevSelectionTask;
  readonly tools: JevToolsBucket;
  readonly ctx: number;
  readonly out: number;
  readonly stream: false;
  readonly rows: readonly JevTraceSelectionRow[];
  readonly candidateIds: readonly string[];
  readonly eligibleCount: number;
  readonly consideredCount: number;
  readonly shortlistedCount: number;
  readonly omittedCount: number;
  readonly maxOptions: number;
  readonly budgetCap?: JevBudgetCap;
  readonly firstRejectedCount?: number;
  readonly choice?: string | null;
  readonly margin?: number | null;
  readonly fallbackReason?: string;
}

/** Bounded selection-only v3 trace: actual sent option IDs, mapped candidate IDs and snapshots. */
export interface JevSelectionTraceV3 {
  readonly version: 3;
  readonly coverage: 'process-local';
  readonly task: JevSelectionTask;
  readonly languages: readonly string[];
  readonly needsImage: boolean;
  readonly tools: boolean;
  readonly contextDemand: JevDemandBucket;
  readonly outputDemand: JevDemandBucket;
  readonly stream: false;
  readonly options: readonly JevTraceSelectionOptionV3[];
  readonly optionIds: readonly string[];
  readonly candidateIds: readonly string[];
  readonly selectedIndex: number | null;
  readonly eligibleCount: number;
  readonly consideredCount: number;
  readonly shortlistedCount: number;
  readonly omittedCount: number;
  readonly maxOptions: number;
  readonly budgetCap?: JevBudgetCap;
  readonly firstRejectedCount?: number;
  readonly choice?: string | null;
  readonly margin?: number | null;
  readonly fallbackReason?: string;
}

export type JevSelectionTrace = JevSelectionTraceV2 | JevSelectionTraceV3;

export interface JevDecisionSummary {
  readonly outcome:
    | 'selected'
    | 'low-confidence'
    | 'timeout'
    | 'error'
    | 'disabled'
    | 'single-candidate'
    | 'tool-continuation'
    | 'circuit-open';
  readonly choice: string | null;
  readonly options?: readonly JevDecisionOption[];
  readonly margin?: number | null;
  readonly thresholds?: { readonly minProbability: number; readonly minMargin: number };
  readonly latencyMs?: number;
  readonly fallbackStrategy: StageFallbackStrategy;
  readonly fallbackReason?: string;
  readonly httpStatus?: number;
  readonly probabilities_calibrated?: boolean;
  readonly mode?: 'live' | 'simulated';
  /** Bounded non-secret shortlist counts and reason when eligible candidates exceeded local Jev caps. */
  readonly shortlist?: JevShortlistSummary;
  readonly shortlistCount?: number;
  readonly jevCandidateCount?: number;
  readonly jevFailureStage?: JevFailureStage;
  readonly topProbability?: number;
  readonly selectedProbability?: number;
  readonly minProbability?: number;
  readonly minMargin?: number;
  readonly budgetCap?: JevBudgetCap;
  readonly firstRejectedCount?: number;
  readonly selection?: JevSelectionTrace;
  readonly selectionOptions?: JevSelectionOptionsAudit;
}

/** Build a cancellation failure decision while preserving only bounded diagnostics. */
export function cancelledJevFailureDecision(
  decision: JevDecisionSummary | undefined,
  options: { readonly timeout: boolean; readonly fallbackStrategy: StageFallbackStrategy },
): JevDecisionSummary {
  let latencyMs: number | undefined;
  let httpStatus: number | undefined;
  let minProbability: number | undefined;
  let minMargin: number | undefined;
  let shortlist: JevShortlistSummary | undefined;
  let shortlistCount: number | undefined;
  let jevCandidateCount: number | undefined;
  let budgetCap: JevBudgetCap | undefined;
  let firstRejectedCount: number | undefined;
  let selectionOptions: JevSelectionOptionsAudit | undefined;
  if (decision) {
    if (typeof decision.latencyMs === 'number' && Number.isFinite(decision.latencyMs)) {
      const rounded = Math.round(decision.latencyMs);
      if (Number.isSafeInteger(rounded) && rounded >= 0) latencyMs = rounded;
    }
    if (
      typeof decision.httpStatus === 'number' &&
      Number.isSafeInteger(decision.httpStatus) &&
      decision.httpStatus >= 100 &&
      decision.httpStatus <= 599
    )
      httpStatus = decision.httpStatus;
    const unit = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
        ? value
        : undefined;
    minProbability = unit(decision.minProbability ?? decision.thresholds?.minProbability);
    minMargin = unit(decision.minMargin ?? decision.thresholds?.minMargin);
    if (decision.shortlist) {
      const candidateShortlist = decision.shortlist;
      if (
        Number.isSafeInteger(candidateShortlist.eligibleCount) &&
        Number.isSafeInteger(candidateShortlist.shortlistedCount) &&
        Number.isSafeInteger(candidateShortlist.omittedCount) &&
        validJevShortlistInvariant(
          candidateShortlist.eligibleCount,
          candidateShortlist.shortlistedCount,
          candidateShortlist.omittedCount,
          candidateShortlist.reason,
        )
      )
        shortlist = Object.freeze({
          eligibleCount: candidateShortlist.eligibleCount,
          shortlistedCount: candidateShortlist.shortlistedCount,
          omittedCount: candidateShortlist.omittedCount,
          reason: candidateShortlist.reason,
        });
    }
    if (
      typeof decision.shortlistCount === 'number' &&
      Number.isSafeInteger(decision.shortlistCount) &&
      decision.shortlistCount >= 0 &&
      decision.shortlistCount <= MAX_JEV_OPTIONS
    )
      shortlistCount = decision.shortlistCount;
    if (
      typeof decision.jevCandidateCount === 'number' &&
      Number.isSafeInteger(decision.jevCandidateCount) &&
      decision.jevCandidateCount >= 0
    )
      jevCandidateCount = decision.jevCandidateCount;
    if (
      decision.budgetCap === 'state-chars' ||
      decision.budgetCap === 'head' ||
      decision.budgetCap === 'rendered' ||
      decision.budgetCap === 'options'
    )
      budgetCap = decision.budgetCap;
    if (
      typeof decision.firstRejectedCount === 'number' &&
      Number.isSafeInteger(decision.firstRejectedCount) &&
      decision.firstRejectedCount >= 0
    )
      firstRejectedCount = decision.firstRejectedCount;
    if (decision.selectionOptions !== undefined) {
      const parsed = normalizeJevSelectionOptions(decision.selectionOptions);
      const normalized =
        parsed === undefined
          ? undefined
          : normalizeJevSelectionOptions({ ...parsed, selectedIndex: null });
      if (normalized !== undefined) selectionOptions = normalized;
    }
  }
  return {
    outcome: options.timeout ? 'timeout' : 'error',
    choice: null,
    fallbackStrategy: options.fallbackStrategy,
    fallbackReason: options.timeout ? 'timeout' : 'jev-error',
    jevFailureStage: options.timeout ? 'timeout' : 'abort',
    ...(latencyMs === undefined ? {} : { latencyMs }),
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(minProbability === undefined ? {} : { minProbability }),
    ...(minMargin === undefined ? {} : { minMargin }),
    ...(minProbability !== undefined && minMargin !== undefined
      ? {
          thresholds: Object.freeze({
            minProbability,
            minMargin,
          }),
        }
      : {}),
    ...(shortlist === undefined ? {} : { shortlist }),
    ...(shortlistCount === undefined ? {} : { shortlistCount }),
    ...(jevCandidateCount === undefined ? {} : { jevCandidateCount }),
    ...(budgetCap === undefined ? {} : { budgetCap }),
    ...(firstRejectedCount === undefined ? {} : { firstRejectedCount }),
    ...(selectionOptions === undefined ? {} : { selectionOptions }),
  };
}

export interface JevJudgmentSummary {
  readonly outcome: 'answered' | 'service_error_only' | 'unknown';
  readonly reason?: string;
  readonly topProbability?: number;
  readonly selectedProbability?: number;
  readonly margin?: number;
  readonly minProbability?: number;
  readonly minMargin?: number;
  readonly latencyMs?: number;
  readonly httpStatus?: number;
  readonly retryEnabled?: boolean;
  readonly retryTriggered?: boolean;
  readonly descriptorCount?: number;
  readonly budgetCap?: JevBudgetCap;
}

export interface PlannedExclusion {
  readonly candidateId: string;
  readonly stage: number;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly reason: ExcludeReason;
  readonly untilMs?: number;
}

export interface RoutingAttemptTrace {
  readonly attemptNumber: number;
  readonly stage: number;
  readonly candidateId: string;
  readonly transportProviderId?: string;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly status: 'succeeded' | 'failed' | 'skipped';
  readonly httpStatus?: number;
  readonly errorClass?: string;
  readonly disposition?: 'failover' | 'stop';
  readonly fallbackReason?: string;
  readonly latencyMs: number;
  readonly possiblyBilled: boolean;
  readonly billingGuarantee?: 'verified-nonbillable' | 'unverified';
  readonly diagnosticReason?: string;
  readonly retryBlockedBy?: (typeof AUDIT_ATTEMPT_RETRY_BLOCKED_BY)[number];
  readonly contentDelivered: boolean;
  readonly cacheReadTokens?: number | null;
  readonly cacheWriteTokens?: number | null;
  readonly jevJudgment?: JevJudgmentSummary;
}

export interface RoutingTraceRecord {
  readonly requestId: string;
  readonly occurredAtMs: number;
  readonly principalId: string;
  readonly modelAlias: string;
  readonly routeVersion: string;
  readonly mode: 'live' | 'dry-run';
  readonly strategy: NormalizedRoutingStrategy;
  readonly outcome: 'succeeded' | 'failed' | 'denied' | 'planned';
  readonly totalDurationMs: number;
  readonly maxAttempts: number;
  readonly totalTimeoutMs?: number;
  readonly plannedCandidates: readonly {
    readonly candidateId: string;
    readonly stage: number;
    readonly providerId: string;
    readonly upstreamModelId: string;
  }[];
  readonly excluded: readonly PlannedExclusion[];
  readonly jev?: JevDecisionSummary;
  readonly attempts: readonly RoutingAttemptTrace[];
  readonly finalCandidateId?: string | null;
  readonly finalProviderId?: string | null;
}

export interface RoutingTraceStore {
  record(trace: RoutingTraceRecord): void;
  get(requestId: string): RoutingTraceRecord | undefined;
  list(filter?: {
    readonly principalId?: string;
    readonly modelAlias?: string;
    readonly limit?: number;
  }): readonly RoutingTraceRecord[];
}

function safeId(value: string): string {
  return value.slice(0, 256).replace(/[\p{Cc}]/gu, '');
}

function safeInt(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

function boundedProbability(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? Number(value.toFixed(4))
    : undefined;
}

function boundedMargin(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= -1 && value <= 1
    ? Number(value.toFixed(4))
    : undefined;
}

function validHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

function sanitizeJevJudgment(
  value: JevJudgmentSummary | undefined,
): JevJudgmentSummary | undefined {
  if (!value) return undefined;
  const outcome =
    value.outcome === 'answered' ||
    value.outcome === 'service_error_only' ||
    value.outcome === 'unknown'
      ? value.outcome
      : 'unknown';
  const topProbability = boundedProbability(value.topProbability);
  const selectedProbability = boundedProbability(value.selectedProbability);
  const margin = boundedMargin(value.margin);
  const minProbability = boundedProbability(value.minProbability);
  const minMargin = boundedProbability(value.minMargin);
  const httpStatus = validHttpStatus(value.httpStatus);
  return Object.freeze({
    outcome,
    ...(typeof value.reason === 'string' && value.reason.length > 0
      ? { reason: safeId(value.reason).slice(0, 64) }
      : {}),
    ...(topProbability !== undefined ? { topProbability } : {}),
    ...(selectedProbability !== undefined ? { selectedProbability } : {}),
    ...(margin !== undefined ? { margin } : {}),
    ...(minProbability !== undefined ? { minProbability } : {}),
    ...(minMargin !== undefined ? { minMargin } : {}),
    ...(typeof value.latencyMs === 'number' && Number.isFinite(value.latencyMs)
      ? { latencyMs: safeInt(value.latencyMs) }
      : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(typeof value.retryEnabled === 'boolean' ? { retryEnabled: value.retryEnabled } : {}),
    ...(typeof value.retryTriggered === 'boolean' ? { retryTriggered: value.retryTriggered } : {}),
    ...(typeof value.descriptorCount === 'number' &&
    Number.isSafeInteger(value.descriptorCount) &&
    value.descriptorCount >= 0 &&
    value.descriptorCount <= 8
      ? { descriptorCount: value.descriptorCount }
      : {}),
    ...(value.budgetCap === 'state-chars' ||
    value.budgetCap === 'head' ||
    value.budgetCap === 'rendered' ||
    value.budgetCap === 'options'
      ? { budgetCap: value.budgetCap }
      : {}),
  });
}

const JEV_SELECTION_TASKS = new Set<string>(['chat', 'code', 'vision', 'reasoning']);
const JEV_BENCH_BUCKETS = new Set<string>(['high', 'mid', 'low', 'unk']);
const JEV_COST_BUCKETS = new Set<string>(['low', 'mid', 'high', 'unk']);
const JEV_INPUT_BUCKETS = new Set<string>(['img', 'text', 'unk']);
const JEV_YES_NO = new Set<string>(['yes', 'no']);
const JEV_ROOM_BUCKETS = new Set<string>(['wide', 'near', 'unk']);
const JEV_SPEED_BUCKETS = new Set<string>(['fast', 'slow', 'unk']);
const JEV_RELIABILITY_BUCKETS = new Set<string>(['good', 'poor', 'unk']);
const JEV_LEFT_BUCKETS = new Set<string>(['high', 'low', 'out', 'unk']);
const JEV_CACHE_WARM_BUCKETS = new Set<string>(['yes', 'no', 'unk']);

function sanitizeSelectionRow(value: unknown): JevTraceSelectionRow | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const candidateId = typeof row.candidateId === 'string' ? safeId(row.candidateId) : '';
  if (!candidateId) return undefined;
  if (
    typeof row.bench !== 'string' ||
    !JEV_BENCH_BUCKETS.has(row.bench) ||
    typeof row.cost !== 'string' ||
    !JEV_COST_BUCKETS.has(row.cost) ||
    typeof row.input !== 'string' ||
    !JEV_INPUT_BUCKETS.has(row.input) ||
    typeof row.tools !== 'string' ||
    !JEV_YES_NO.has(row.tools) ||
    typeof row.room !== 'string' ||
    !JEV_ROOM_BUCKETS.has(row.room) ||
    typeof row.speed !== 'string' ||
    !JEV_SPEED_BUCKETS.has(row.speed) ||
    typeof row.reliability !== 'string' ||
    !JEV_RELIABILITY_BUCKETS.has(row.reliability) ||
    typeof row.localLeft !== 'string' ||
    !JEV_LEFT_BUCKETS.has(row.localLeft) ||
    typeof row.provLeft !== 'string' ||
    !JEV_LEFT_BUCKETS.has(row.provLeft) ||
    typeof row.cacheWarm !== 'string' ||
    !JEV_CACHE_WARM_BUCKETS.has(row.cacheWarm)
  )
    return undefined;
  return Object.freeze({
    candidateId,
    bench: row.bench as JevBenchBucket,
    cost: row.cost as JevCostBucket,
    input: row.input as JevInputBucket,
    tools: row.tools as JevToolsBucket,
    room: row.room as JevRoomBucket,
    speed: row.speed as JevSpeedBucket,
    reliability: row.reliability as JevReliabilityBucket,
    localLeft: row.localLeft as JevLeftBucket,
    provLeft: row.provLeft as JevLeftBucket,
    cacheWarm: row.cacheWarm as JevCacheWarmBucket,
  });
}

function exactDataRecord(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length) return undefined;
  for (const key of own) {
    if (typeof key !== 'string' || !keys.includes(key)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)
      return undefined;
  }
  return value as Record<string, unknown>;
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

function sanitizeSelectionTraceV2(value: Record<string, unknown>): JevSelectionTraceV2 | undefined {
  if (
    value.version !== 2 ||
    typeof value.task !== 'string' ||
    !JEV_SELECTION_TASKS.has(value.task) ||
    (value.tools !== 'yes' && value.tools !== 'no') ||
    !Number.isSafeInteger(value.ctx) ||
    (value.ctx as number) < 0 ||
    (value.ctx as number) > 1_000_000_000 ||
    !Number.isSafeInteger(value.out) ||
    (value.out as number) < 0 ||
    (value.out as number) > 1_000_000_000 ||
    value.stream !== false ||
    !Array.isArray(value.rows) ||
    !Array.isArray(value.candidateIds)
  )
    return undefined;
  const rows = (value.rows as readonly unknown[])
    .slice(0, MAX_JEV_OPTIONS)
    .map(sanitizeSelectionRow)
    .filter((row): row is JevTraceSelectionRow => row !== undefined);
  const candidateIds = (value.candidateIds as readonly unknown[])
    .slice(0, MAX_JEV_OPTIONS)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .map((id) => safeId(id));
  if (
    candidateIds.length !== rows.length ||
    rows.some((row, index) => row.candidateId !== candidateIds[index])
  )
    return undefined;
  const boundedCount = (input: unknown, max: number): number | undefined =>
    typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 && input <= max
      ? input
      : undefined;
  const eligibleCount = boundedCount(value.eligibleCount, 1_000_000);
  const consideredCount = boundedCount(value.consideredCount, 1_000_000);
  const shortlistedCount = boundedCount(value.shortlistedCount, MAX_JEV_OPTIONS);
  const omittedCount = boundedCount(value.omittedCount, 1_000_000);
  const maxOptions = boundedCount(value.maxOptions, MAX_LEGACY_JEV_OPTIONS);
  if (
    eligibleCount === undefined ||
    consideredCount === undefined ||
    shortlistedCount === undefined ||
    omittedCount === undefined ||
    maxOptions === undefined ||
    maxOptions < 1 ||
    shortlistedCount < rows.length
  )
    return undefined;
  const firstRejectedCount = boundedCount(value.firstRejectedCount, 1_000_000);
  const choice =
    value.choice === null
      ? null
      : typeof value.choice === 'string' && value.choice.length > 0
        ? safeId(value.choice)
        : undefined;
  const margin = value.margin === null ? null : boundedMargin(value.margin);
  const fallbackReason =
    typeof value.fallbackReason === 'string' && value.fallbackReason.length > 0
      ? safeId(value.fallbackReason).slice(0, 64)
      : undefined;
  return Object.freeze({
    version: 2,
    coverage: 'process-local',
    task: value.task as JevSelectionTask,
    tools: value.tools,
    ctx: value.ctx as number,
    out: value.out as number,
    stream: false,
    rows: Object.freeze(rows),
    candidateIds: Object.freeze(candidateIds),
    eligibleCount,
    consideredCount,
    shortlistedCount,
    omittedCount,
    maxOptions,
    ...(value.budgetCap === 'state-chars' ||
    value.budgetCap === 'head' ||
    value.budgetCap === 'rendered' ||
    value.budgetCap === 'options'
      ? { budgetCap: value.budgetCap }
      : {}),
    ...(firstRejectedCount !== undefined ? { firstRejectedCount } : {}),
    ...(choice !== undefined ? { choice } : {}),
    ...(margin !== undefined ? { margin } : {}),
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
  });
}

const JEV_DEMAND_BUCKETS = new Set<string>(['low', 'mid', 'high', 'unk']);
const V3_OPTION_KEYS = [
  'optionId',
  'candidateId',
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
const V3_SNAPSHOT_KEYS = [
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

function sanitizeSelectionTraceV3(value: Record<string, unknown>): JevSelectionTraceV3 | undefined {
  if (
    value.version !== 3 ||
    typeof value.task !== 'string' ||
    !JEV_SELECTION_TASKS.has(value.task) ||
    !denseDataArray(value.languages) ||
    value.languages.length > MAX_JEV_LANGUAGE_CODES ||
    typeof value.needsImage !== 'boolean' ||
    typeof value.tools !== 'boolean' ||
    typeof value.contextDemand !== 'string' ||
    !JEV_DEMAND_BUCKETS.has(value.contextDemand) ||
    typeof value.outputDemand !== 'string' ||
    !JEV_DEMAND_BUCKETS.has(value.outputDemand) ||
    value.stream !== false ||
    !denseDataArray(value.options) ||
    !denseDataArray(value.optionIds) ||
    !denseDataArray(value.candidateIds) ||
    value.options.length !== value.optionIds.length ||
    value.options.length !== value.candidateIds.length ||
    value.options.length > MAX_JEV_OPTIONS
  )
    return undefined;
  const languagesRaw = value.languages;
  if (
    languagesRaw.some((entry) => typeof entry !== 'string' || !/^[a-z]{2,3}$/u.test(entry)) ||
    new Set(languagesRaw).size !== languagesRaw.length
  )
    return undefined;
  const languages = normalizeJevLanguages(languagesRaw);
  if (languages.length !== languagesRaw.length) return undefined;
  const optionIdsRaw = value.optionIds;
  const candidateIdsRaw = value.candidateIds;
  const optionsRaw = value.options;
  const optionIds: string[] = [];
  const candidateIds: string[] = [];
  const options: JevTraceSelectionOptionV3[] = [];
  for (let index = 0; index < optionsRaw.length; index++) {
    const entry = exactDataRecord(optionsRaw[index], V3_OPTION_KEYS);
    if (!entry) return undefined;
    const optionId = entry.optionId;
    const candidateIdRaw = entry.candidateId;
    const expectedOptionId = optionIdsRaw[index];
    const expectedCandidateId = candidateIdsRaw[index];
    if (
      typeof optionId !== 'string' ||
      !JEV_SELECTION_OPTION_ID_PATTERN.test(optionId) ||
      typeof expectedOptionId !== 'string' ||
      optionId !== expectedOptionId ||
      optionIds.includes(optionId) ||
      typeof candidateIdRaw !== 'string' ||
      typeof expectedCandidateId !== 'string' ||
      candidateIdRaw !== expectedCandidateId ||
      candidateIdRaw.length === 0
    )
      return undefined;
    const candidateId = safeId(candidateIdRaw);
    if (candidateId !== candidateIdRaw) return undefined;
    const snapshotRecord: Record<string, unknown> = {};
    for (const key of V3_SNAPSHOT_KEYS) snapshotRecord[key] = entry[key];
    const snapshot = parseJevSelectionOptionSnapshot(snapshotRecord);
    if (!snapshot) return undefined;
    optionIds.push(optionId);
    candidateIds.push(candidateId);
    options.push(Object.freeze({ optionId, candidateId, ...snapshot }));
  }
  const boundedCount = (input: unknown, max: number): number | undefined =>
    typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 && input <= max
      ? input
      : undefined;
  const eligibleCount = boundedCount(value.eligibleCount, 1_000_000);
  const consideredCount = boundedCount(value.consideredCount, 1_000_000);
  const shortlistedCount = boundedCount(value.shortlistedCount, MAX_JEV_OPTIONS);
  const omittedCount = boundedCount(value.omittedCount, 1_000_000);
  const maxOptions = boundedCount(value.maxOptions, MAX_LEGACY_JEV_OPTIONS);
  if (
    eligibleCount === undefined ||
    consideredCount === undefined ||
    shortlistedCount === undefined ||
    omittedCount === undefined ||
    maxOptions === undefined ||
    maxOptions < 1 ||
    shortlistedCount < options.length
  )
    return undefined;
  const selectedIndexRaw = value.selectedIndex;
  if (
    selectedIndexRaw !== null &&
    (typeof selectedIndexRaw !== 'number' ||
      !Number.isSafeInteger(selectedIndexRaw) ||
      selectedIndexRaw < 0 ||
      selectedIndexRaw >= options.length)
  )
    return undefined;
  const firstRejectedCount = boundedCount(value.firstRejectedCount, 1_000_000);
  const choice =
    value.choice === null
      ? null
      : typeof value.choice === 'string' && value.choice.length > 0
        ? safeId(value.choice)
        : undefined;
  const margin = value.margin === null ? null : boundedMargin(value.margin);
  const fallbackReason =
    typeof value.fallbackReason === 'string' && value.fallbackReason.length > 0
      ? safeId(value.fallbackReason).slice(0, 64)
      : undefined;
  return Object.freeze({
    version: 3,
    coverage: 'process-local',
    task: value.task as JevSelectionTask,
    languages,
    needsImage: value.needsImage,
    tools: value.tools,
    contextDemand: value.contextDemand as JevDemandBucket,
    outputDemand: value.outputDemand as JevDemandBucket,
    stream: false,
    options: Object.freeze(options),
    optionIds: Object.freeze(optionIds),
    candidateIds: Object.freeze(candidateIds),
    selectedIndex: selectedIndexRaw,
    eligibleCount,
    consideredCount,
    shortlistedCount,
    omittedCount,
    maxOptions,
    ...(value.budgetCap === 'state-chars' ||
    value.budgetCap === 'head' ||
    value.budgetCap === 'rendered' ||
    value.budgetCap === 'options'
      ? { budgetCap: value.budgetCap }
      : {}),
    ...(firstRejectedCount !== undefined ? { firstRejectedCount } : {}),
    ...(choice !== undefined ? { choice } : {}),
    ...(margin !== undefined ? { margin } : {}),
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
  });
}

function sanitizeSelectionTrace(value: unknown): JevSelectionTrace | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.version === 2) return sanitizeSelectionTraceV2(record);
  if (record.version === 3) return sanitizeSelectionTraceV3(record);
  return undefined;
}

/** Explicit allowlist projection: never retains prompts, response bodies, tokens, or provider keys. */
export function sanitizeRoutingTrace(trace: RoutingTraceRecord): RoutingTraceRecord {
  const jevTopProbability = boundedProbability(trace.jev?.topProbability);
  const jevSelectedProbability = boundedProbability(trace.jev?.selectedProbability);
  const jevMinProbability = boundedProbability(trace.jev?.minProbability);
  const jevMinMargin = boundedProbability(trace.jev?.minMargin);
  const jev: JevDecisionSummary | undefined = trace.jev
    ? Object.freeze({
        outcome: trace.jev.outcome,
        choice: trace.jev.choice === null ? null : safeId(trace.jev.choice),
        ...(trace.jev.options
          ? {
              options: Object.freeze(
                trace.jev.options.slice(0, 64).map((o) =>
                  Object.freeze({
                    candidateId: safeId(o.candidateId),
                    probability:
                      Number.isFinite(o.probability) && o.probability >= 0 && o.probability <= 1
                        ? Number(o.probability.toFixed(4))
                        : 0,
                  }),
                ),
              ),
            }
          : {}),
        ...(trace.jev.margin === undefined
          ? {}
          : {
              margin:
                trace.jev.margin === null
                  ? null
                  : Number.isFinite(trace.jev.margin)
                    ? Number(trace.jev.margin.toFixed(4))
                    : null,
            }),
        ...(trace.jev.thresholds
          ? {
              thresholds: Object.freeze({
                minProbability: trace.jev.thresholds.minProbability,
                minMargin: trace.jev.thresholds.minMargin,
              }),
            }
          : {}),
        ...(trace.jev.latencyMs === undefined ? {} : { latencyMs: safeInt(trace.jev.latencyMs) }),
        fallbackStrategy: trace.jev.fallbackStrategy,
        ...(trace.jev.fallbackReason === undefined
          ? {}
          : { fallbackReason: safeId(trace.jev.fallbackReason) }),
        ...(typeof trace.jev.httpStatus === 'number' &&
        Number.isSafeInteger(trace.jev.httpStatus) &&
        trace.jev.httpStatus >= 100 &&
        trace.jev.httpStatus <= 599
          ? { httpStatus: trace.jev.httpStatus }
          : {}),
        ...(typeof trace.jev.probabilities_calibrated === 'boolean'
          ? { probabilities_calibrated: trace.jev.probabilities_calibrated }
          : {}),
        ...(trace.jev.mode === 'live' || trace.jev.mode === 'simulated'
          ? { mode: trace.jev.mode }
          : {}),
        ...(trace.jev.shortlist &&
        (trace.jev.shortlist.reason === 'candidate-limit' ||
          trace.jev.shortlist.reason === 'state-limit' ||
          trace.jev.shortlist.reason === 'candidate-and-state-limit')
          ? (() => {
              const { eligibleCount, shortlistedCount, omittedCount, reason } = trace.jev.shortlist;
              const isValidForCap = (cap: number) =>
                (reason === 'candidate-limit' && eligibleCount > cap && shortlistedCount === cap) ||
                (reason === 'state-limit' &&
                  eligibleCount <= cap &&
                  shortlistedCount < eligibleCount) ||
                (reason === 'candidate-and-state-limit' &&
                  eligibleCount > cap &&
                  shortlistedCount < cap);
              const valid =
                Number.isSafeInteger(eligibleCount) &&
                Number.isSafeInteger(shortlistedCount) &&
                Number.isSafeInteger(omittedCount) &&
                eligibleCount >= 2 &&
                eligibleCount <= 8192 &&
                shortlistedCount >= 0 &&
                shortlistedCount <= MAX_LEGACY_JEV_OPTIONS &&
                shortlistedCount <= eligibleCount &&
                omittedCount >= 1 &&
                shortlistedCount + omittedCount === eligibleCount &&
                (isValidForCap(MAX_JEV_OPTIONS) || isValidForCap(MAX_LEGACY_JEV_OPTIONS));
              return valid
                ? {
                    shortlist: Object.freeze({
                      eligibleCount,
                      shortlistedCount,
                      omittedCount,
                      reason,
                    }),
                  }
                : {};
            })()
          : {}),
        ...(jevTopProbability !== undefined ? { topProbability: jevTopProbability } : {}),
        ...(jevSelectedProbability !== undefined
          ? { selectedProbability: jevSelectedProbability }
          : {}),
        ...(jevMinProbability !== undefined ? { minProbability: jevMinProbability } : {}),
        ...(jevMinMargin !== undefined ? { minMargin: jevMinMargin } : {}),
        ...(typeof trace.jev.jevCandidateCount === 'number' &&
        Number.isSafeInteger(trace.jev.jevCandidateCount) &&
        trace.jev.jevCandidateCount >= 0
          ? { jevCandidateCount: trace.jev.jevCandidateCount }
          : {}),
        ...(typeof trace.jev.shortlistCount === 'number' &&
        Number.isSafeInteger(trace.jev.shortlistCount) &&
        trace.jev.shortlistCount >= 0 &&
        trace.jev.shortlistCount <= MAX_JEV_OPTIONS
          ? { shortlistCount: trace.jev.shortlistCount }
          : {}),
        ...(trace.jev.jevFailureStage !== undefined &&
        (trace.jev.outcome === 'error' || trace.jev.outcome === 'timeout') &&
        (JEV_FAILURE_STAGES as readonly string[]).includes(trace.jev.jevFailureStage)
          ? { jevFailureStage: trace.jev.jevFailureStage }
          : {}),
        ...(trace.jev.budgetCap === 'state-chars' ||
        trace.jev.budgetCap === 'head' ||
        trace.jev.budgetCap === 'rendered' ||
        trace.jev.budgetCap === 'options'
          ? { budgetCap: trace.jev.budgetCap }
          : {}),
        ...(typeof trace.jev.firstRejectedCount === 'number' &&
        Number.isSafeInteger(trace.jev.firstRejectedCount) &&
        trace.jev.firstRejectedCount >= 0 &&
        trace.jev.firstRejectedCount <= 1_000_000
          ? { firstRejectedCount: trace.jev.firstRejectedCount }
          : {}),
        ...(() => {
          const selection = sanitizeSelectionTrace(trace.jev.selection);
          return selection
            ? {
                selection: Object.freeze({
                  ...selection,
                  choice:
                    selection.choice !== undefined
                      ? selection.choice
                      : trace.jev.choice === null
                        ? null
                        : safeId(trace.jev.choice),
                  margin:
                    selection.margin !== undefined
                      ? selection.margin
                      : trace.jev.margin === undefined
                        ? null
                        : trace.jev.margin === null
                          ? null
                          : Number.isFinite(trace.jev.margin)
                            ? Number(trace.jev.margin.toFixed(4))
                            : null,
                  ...(trace.jev.fallbackReason === undefined
                    ? {}
                    : { fallbackReason: safeId(trace.jev.fallbackReason) }),
                }),
              }
            : {};
        })(),
        ...(() => {
          const selectionOptions =
            trace.jev.selectionOptions === undefined
              ? undefined
              : normalizeJevSelectionOptions(trace.jev.selectionOptions);
          return selectionOptions === undefined ? {} : { selectionOptions };
        })(),
      })
    : undefined;

  return Object.freeze({
    requestId: safeId(trace.requestId),
    occurredAtMs: safeInt(trace.occurredAtMs),
    principalId: safeId(trace.principalId),
    modelAlias: safeId(trace.modelAlias),
    routeVersion: safeId(trace.routeVersion),
    mode: trace.mode,
    strategy: trace.strategy,
    outcome: trace.outcome,
    totalDurationMs: safeInt(trace.totalDurationMs),
    maxAttempts: Math.max(1, safeInt(trace.maxAttempts)),
    ...(trace.totalTimeoutMs === undefined
      ? {}
      : { totalTimeoutMs: Math.max(1, safeInt(trace.totalTimeoutMs)) }),
    plannedCandidates: Object.freeze(
      trace.plannedCandidates.slice(0, 128).map((c) =>
        Object.freeze({
          candidateId: safeId(c.candidateId),
          stage: Math.trunc(c.stage),
          providerId: safeId(c.providerId),
          upstreamModelId: safeId(c.upstreamModelId),
        }),
      ),
    ),
    excluded: Object.freeze(
      trace.excluded.slice(0, 128).map((e) =>
        Object.freeze({
          candidateId: safeId(e.candidateId),
          stage: Math.trunc(e.stage),
          providerId: safeId(e.providerId),
          upstreamModelId: safeId(e.upstreamModelId),
          reason: e.reason,
          ...(e.untilMs === undefined ? {} : { untilMs: safeInt(e.untilMs) }),
        }),
      ),
    ),
    ...(jev === undefined ? {} : { jev }),
    attempts: Object.freeze(
      trace.attempts.slice(0, 32).map((a) => {
        const attemptJudgment = sanitizeJevJudgment(a.jevJudgment);
        return Object.freeze({
          attemptNumber: a.status === 'skipped' ? 0 : Math.max(1, safeInt(a.attemptNumber)),
          stage: Math.trunc(a.stage),
          candidateId: safeId(a.candidateId),
          ...(a.transportProviderId === undefined
            ? {}
            : { transportProviderId: safeId(a.transportProviderId) }),
          providerId: safeId(a.providerId),
          upstreamModelId: safeId(a.upstreamModelId),
          status: a.status,
          ...(a.httpStatus === undefined ? {} : { httpStatus: safeInt(a.httpStatus) }),
          ...(a.errorClass === undefined ? {} : { errorClass: safeId(a.errorClass) }),
          ...(a.disposition === undefined ? {} : { disposition: a.disposition }),
          ...(a.fallbackReason === undefined ? {} : { fallbackReason: safeId(a.fallbackReason) }),
          latencyMs: safeInt(a.latencyMs),
          possiblyBilled: Boolean(a.possiblyBilled),
          ...(a.billingGuarantee === 'verified-nonbillable' || a.billingGuarantee === 'unverified'
            ? { billingGuarantee: a.billingGuarantee }
            : {}),
          ...(a.status === 'failed' &&
          a.diagnosticReason !== undefined &&
          (AUDIT_HTTP404_DIAGNOSTIC_REASONS.some((reason) => reason === a.diagnosticReason) ||
            AUDIT_ATTEMPT_DIAGNOSTIC_REASONS.some((reason) => reason === a.diagnosticReason))
            ? { diagnosticReason: a.diagnosticReason }
            : {}),
          ...(a.status === 'failed' &&
          a.retryBlockedBy !== undefined &&
          AUDIT_ATTEMPT_RETRY_BLOCKED_BY.includes(a.retryBlockedBy)
            ? { retryBlockedBy: a.retryBlockedBy }
            : {}),
          contentDelivered: Boolean(a.contentDelivered),
          ...(a.cacheReadTokens === undefined ||
          !(
            a.cacheReadTokens === null ||
            (typeof a.cacheReadTokens === 'number' &&
              Number.isSafeInteger(a.cacheReadTokens) &&
              a.cacheReadTokens >= 0)
          )
            ? {}
            : { cacheReadTokens: a.cacheReadTokens }),
          ...(a.cacheWriteTokens === undefined ||
          !(
            a.cacheWriteTokens === null ||
            (typeof a.cacheWriteTokens === 'number' &&
              Number.isSafeInteger(a.cacheWriteTokens) &&
              a.cacheWriteTokens >= 0)
          )
            ? {}
            : { cacheWriteTokens: a.cacheWriteTokens }),
          ...(attemptJudgment === undefined ? {} : { jevJudgment: attemptJudgment }),
        });
      }),
    ),
    ...(trace.finalCandidateId === undefined
      ? {}
      : {
          finalCandidateId: trace.finalCandidateId === null ? null : safeId(trace.finalCandidateId),
        }),
    ...(trace.finalProviderId === undefined
      ? {}
      : { finalProviderId: trace.finalProviderId === null ? null : safeId(trace.finalProviderId) }),
  });
}

/**
 * Strips IAM-denied exclusions, internal transportProviderId, selection rows/options and
 * selectionOptions for callers lacking routing:ReadConfiguration while retaining bounded
 * counts/caps and process-local coverage. Reads both process-local v2 and v3 traces.
 */
export function redactRoutingTraceForSelf(trace: RoutingTraceRecord): RoutingTraceRecord {
  let strippedSelection: { readonly jev?: JevDecisionSummary } = {};
  if (trace.jev) {
    const { selectionOptions: _omittedSelectionOptions, ...jevWithoutOptions } = trace.jev;
    const selection = trace.jev.selection;
    const redactedSelection =
      selection === undefined
        ? undefined
        : selection.version === 3
          ? Object.freeze({
              ...selection,
              options: Object.freeze([]),
              optionIds: Object.freeze([]),
              candidateIds: Object.freeze([]),
              selectedIndex: null,
            })
          : Object.freeze({
              ...selection,
              rows: Object.freeze([]),
              candidateIds: Object.freeze([]),
            });
    strippedSelection = {
      jev:
        redactedSelection === undefined
          ? jevWithoutOptions
          : { ...jevWithoutOptions, selection: redactedSelection },
    };
  }
  return sanitizeRoutingTrace({
    ...trace,
    ...strippedSelection,
    excluded: trace.excluded.filter((entry) => entry.reason !== 'iam-denied'),
    attempts: trace.attempts.map(({ transportProviderId: _omitted, ...rest }) => rest),
  });
}

/** Bounded in-memory ring buffer of sanitized non-secret routing traces. */
export function createRoutingTraceStore(maxEntries = 200): RoutingTraceStore {
  const limitMax = Math.max(1, Math.min(2000, Math.floor(maxEntries)));
  const ring: RoutingTraceRecord[] = [];
  const byId = new Map<string, RoutingTraceRecord>();

  return {
    record(trace) {
      const sanitized = sanitizeRoutingTrace(trace);
      if (byId.has(sanitized.requestId)) {
        const idx = ring.findIndex((item) => item.requestId === sanitized.requestId);
        if (idx >= 0) ring.splice(idx, 1);
      }
      ring.unshift(sanitized);
      byId.set(sanitized.requestId, sanitized);
      while (ring.length > limitMax) {
        const evicted = ring.pop();
        if (evicted) byId.delete(evicted.requestId);
      }
    },

    get(requestId) {
      return byId.get(requestId);
    },

    list(filter) {
      const limit = Math.max(1, Math.min(100, Math.floor(filter?.limit ?? 50)));
      const out: RoutingTraceRecord[] = [];
      for (const item of ring) {
        if (filter?.principalId && item.principalId !== filter.principalId) continue;
        if (filter?.modelAlias && item.modelAlias !== filter.modelAlias) continue;
        out.push(item);
        if (out.length >= limit) break;
      }
      return out;
    },
  };
}
