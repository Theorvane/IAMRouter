/**
 * Pure, framework-free view model for the deduplicated Overview dashboard (#1194).
 * Shared by the built-in `/management` console and the shadcn workspace so the
 * KPI strip, the single usage/free-quota hero card, and the operational pulse
 * cards classify and summarize the same data identically.
 */

export const OVERVIEW_BAR_WIDTH = 1000;
export const NEAR_LIMIT_USED_PCT = 80;
export const HERO_TOP_PROVIDERS = 4;

export type OverviewQuotaFilter = 'all' | 'near' | 'exhausted';
export type OverviewQuotaState = 'ok' | 'near' | 'exhausted' | 'cooldown';
export type OverviewSeriesSlot = 1 | 2 | 3 | 4 | 'other';

export interface OverviewQuotaRowInput {
  readonly accountId: string;
  readonly label: string;
  readonly displayName?: string;
  readonly kind: string;
  readonly used: number;
  readonly limit: number;
  readonly remaining: number;
  readonly remainingPct: number;
  readonly unit: string;
  readonly resetPolicy: string;
  readonly resetAtMs: number;
  readonly cooldownUntilMs: number | null;
  readonly status: string;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function quotaUsedPct(row: OverviewQuotaRowInput): number {
  if (row.limit > 0) return clampPct((row.used / row.limit) * 100);
  return clampPct(100 - row.remainingPct);
}

export function classifyQuotaRow(row: OverviewQuotaRowInput, nowMs: number): OverviewQuotaState {
  if (row.cooldownUntilMs !== null && row.cooldownUntilMs > nowMs) return 'cooldown';
  if (row.status === 'out' || row.remaining <= 0) return 'exhausted';
  // The server's legacy `warn` status fires at <=25% remaining (75% used); the Overview
  // advertises a >=80% near-limit threshold, so classify by usage alone (#1196 review).
  const usedPct = row.limit > 0 ? (row.used / row.limit) * 100 : 100 - row.remainingPct;
  if (Number.isFinite(usedPct) && usedPct >= NEAR_LIMIT_USED_PCT) return 'near';
  return 'ok';
}

export function quotaMatchesFilter(
  row: OverviewQuotaRowInput,
  filter: OverviewQuotaFilter,
  nowMs: number,
): boolean {
  if (filter === 'all') return true;
  const state = classifyQuotaRow(row, nowMs);
  if (filter === 'near') return state === 'near';
  return state === 'exhausted' || state === 'cooldown';
}

/** Lowest remaining first, then label for a stable order. */
export function filterQuotaRows<T extends OverviewQuotaRowInput>(
  rows: readonly T[],
  filter: OverviewQuotaFilter,
  nowMs: number,
): T[] {
  return rows
    .filter((row) => quotaMatchesFilter(row, filter, nowMs))
    .sort(
      (a, b) =>
        a.remainingPct - b.remainingPct ||
        (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) ||
        (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0),
    );
}

export function countQuotaFilters(
  rows: readonly OverviewQuotaRowInput[],
  nowMs: number,
): Readonly<Record<OverviewQuotaFilter, number>> {
  let near = 0;
  let exhausted = 0;
  for (const row of rows) {
    const state = classifyQuotaRow(row, nowMs);
    if (state === 'near') near += 1;
    else if (state === 'exhausted' || state === 'cooldown') exhausted += 1;
  }
  return { all: rows.length, near, exhausted };
}

export interface OverviewFreePoolInput {
  readonly unit: string;
  readonly totalCapacity: number;
  readonly totalUsed: number;
  readonly providers: readonly {
    readonly providerId: string;
    readonly displayName: string;
    readonly used: number;
  }[];
}

export interface OverviewFreePoolSummary {
  readonly unit: string;
  readonly capacity: number;
  readonly used: number;
  readonly remaining: number;
  readonly usedPct: number;
  readonly remainingPct: number;
}

export function summarizeFreePool(
  pool: OverviewFreePoolInput | undefined,
): OverviewFreePoolSummary | null {
  if (!pool || !(pool.totalCapacity > 0)) return null;
  const used = Math.max(0, Math.min(pool.totalUsed, pool.totalCapacity));
  const usedPct = Math.round((used / pool.totalCapacity) * 1000) / 10;
  return {
    unit: pool.unit,
    capacity: pool.totalCapacity,
    used,
    remaining: pool.totalCapacity - used,
    usedPct,
    remainingPct: Math.round((100 - usedPct) * 10) / 10,
  };
}

export interface OverviewBarSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly sharePct: number;
  readonly x: number;
  readonly width: number;
  readonly slot: OverviewSeriesSlot;
  readonly isFreeTier: boolean;
  /** Number of providers folded into the "others" bucket (0 for named providers). */
  readonly folded: number;
}

export interface OverviewUsageProviderInput {
  readonly providerId: string;
  readonly displayName: string;
  readonly tokens: number;
  readonly isFreeTier: boolean;
}

function layoutSegments(
  items: readonly Omit<OverviewBarSegment, 'x' | 'width' | 'sharePct'>[],
  scale: number,
  fillToEnd: boolean,
): OverviewBarSegment[] {
  const positive = items.filter((item) => item.value > 0);
  if (!(scale > 0) || positive.length === 0) return [];
  const out: OverviewBarSegment[] = [];
  // Cumulative allocation keeps every segment inside the viewBox: widths always sum to at
  // most OVERVIEW_BAR_WIDTH. Tiny values get a 1-unit minimum while track remains; once the
  // track is consumed, later segments keep width 0 so their legend metadata survives.
  let cursor = 0;
  let cumulative = 0;
  positive.forEach((item, index) => {
    cumulative += item.value;
    const isLast = index === positive.length - 1;
    const target =
      isLast && fillToEnd
        ? OVERVIEW_BAR_WIDTH
        : Math.min(OVERVIEW_BAR_WIDTH, Math.round((cumulative / scale) * OVERVIEW_BAR_WIDTH));
    const remaining = OVERVIEW_BAR_WIDTH - cursor;
    const width = Math.min(remaining, Math.max(target - cursor, remaining > 0 ? 1 : 0));
    out.push({
      ...item,
      sharePct: Math.round((item.value / scale) * 1000) / 10,
      x: cursor,
      width,
    });
    cursor += width;
  });
  return out;
}

/** All-usage mode: top providers by tokens plus one "others" bucket. */
export function buildUsageSegments(
  providers: readonly OverviewUsageProviderInput[],
  topN: number = HERO_TOP_PROVIDERS,
): { readonly totalTokens: number; readonly segments: OverviewBarSegment[] } {
  const sorted = providers
    .filter((p) => p.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || (a.providerId < b.providerId ? -1 : 1));
  const totalTokens = sorted.reduce((sum, p) => sum + p.tokens, 0);
  const slots: readonly OverviewSeriesSlot[] = [1, 2, 3, 4];
  const top = sorted.slice(0, topN).map((p, index) => ({
    key: p.providerId,
    label: p.displayName || p.providerId,
    value: p.tokens,
    slot: slots[index] ?? ('other' as const),
    isFreeTier: p.isFreeTier,
    folded: 0,
  }));
  const rest = sorted.slice(topN);
  const items =
    rest.length > 0
      ? [
          ...top,
          {
            key: '__others__',
            label: '',
            value: rest.reduce((sum, p) => sum + p.tokens, 0),
            slot: 'other' as const,
            isFreeTier: rest.every((p) => p.isFreeTier),
            folded: rest.length,
          },
        ]
      : top;
  return { totalTokens, segments: layoutSegments(items, totalTokens, true) };
}

/** Free-only mode: used free capacity per provider scaled against total free capacity. */
export function buildFreeSegments(
  pool: OverviewFreePoolInput | undefined,
  topN: number = HERO_TOP_PROVIDERS,
): OverviewBarSegment[] {
  if (!pool || !(pool.totalCapacity > 0)) return [];
  const sorted = pool.providers
    .filter((p) => p.used > 0)
    .sort((a, b) => b.used - a.used || (a.providerId < b.providerId ? -1 : 1));
  const slots: readonly OverviewSeriesSlot[] = [1, 2, 3, 4];
  const top = sorted.slice(0, topN).map((p, index) => ({
    key: p.providerId,
    label: p.displayName || p.providerId,
    value: p.used,
    slot: slots[index] ?? ('other' as const),
    isFreeTier: true,
    folded: 0,
  }));
  const rest = sorted.slice(topN);
  const items =
    rest.length > 0
      ? [
          ...top,
          {
            key: '__others__',
            label: '',
            value: rest.reduce((sum, p) => sum + p.used, 0),
            slot: 'other' as const,
            isFreeTier: true,
            folded: rest.length,
          },
        ]
      : top;
  return layoutSegments(items, pool.totalCapacity, false);
}

export interface OverviewRouteInput {
  readonly alias: string;
  readonly strategy: string;
  readonly jevEnabled?: boolean;
  readonly candidates: readonly {
    readonly providerId?: string;
    readonly transportProviderId?: string;
    readonly upstreamModelId?: string;
    readonly priority?: number;
  }[];
}

export interface OverviewRouteSummary {
  readonly alias: string;
  readonly strategy: string;
  readonly jev: boolean;
  readonly chain: readonly string[];
}

function isJevStrategy(strategy: string): boolean {
  return strategy === 'jev' || strategy === 'jev-research';
}

export function summarizeRoutes(
  routes: readonly OverviewRouteInput[],
  limit = 3,
): { readonly total: number; readonly jevRoutes: number; readonly rows: OverviewRouteSummary[] } {
  const rows = routes.map((route) => ({
    alias: route.alias,
    strategy: route.strategy,
    jev: isJevStrategy(route.strategy) || route.jevEnabled === true,
    chain: [...route.candidates]
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
      .map((c) => c.providerId || c.transportProviderId || c.upstreamModelId || '?'),
  }));
  return {
    total: rows.length,
    jevRoutes: rows.filter((row) => row.jev).length,
    rows: rows.slice(0, limit),
  };
}

export type OverviewRoutingState = 'live' | 'configured' | 'off';

export function resolveRoutingState(input: {
  readonly published: boolean;
  readonly routeCount: number;
  readonly jevConfigured: boolean;
  readonly jevRouteCount: number;
}): OverviewRoutingState {
  if (!input.published || input.routeCount === 0) return 'off';
  if (input.jevConfigured && input.jevRouteCount > 0) return 'live';
  return 'configured';
}

export interface OverviewAccountInput {
  readonly enabled: boolean;
  readonly billingTier?: string | null;
  readonly quotaLimit?: number | null;
}

export interface OverviewAccountSummary {
  readonly enabled: number;
  readonly total: number;
  readonly quotaLimited: number;
  readonly unlimited: number;
}

export function summarizeProviderAccounts(
  accounts: readonly OverviewAccountInput[],
): OverviewAccountSummary {
  const enabled = accounts.filter((a) => a.enabled);
  const quotaLimited = enabled.filter(
    (a) =>
      a.billingTier !== 'payg' &&
      typeof a.quotaLimit === 'number' &&
      Number.isFinite(a.quotaLimit) &&
      a.quotaLimit > 0,
  ).length;
  return {
    enabled: enabled.length,
    total: accounts.length,
    quotaLimited,
    unlimited: enabled.length - quotaLimited,
  };
}

export interface OverviewActivityInput {
  readonly requestId: string;
  readonly occurredAt: number;
  readonly modelAlias: string;
  readonly outcome: string;
  readonly latencyMs: number | null;
}

export type OverviewEvent =
  | {
      readonly kind: 'quota-exhausted' | 'quota-cooldown' | 'quota-near';
      readonly key: string;
      readonly label: string;
      readonly usedPct: number;
      readonly resetAtMs: number;
      readonly cooldownUntilMs: number | null;
    }
  | {
      readonly kind: 'request-failed';
      readonly key: string;
      readonly modelAlias: string;
      readonly occurredAt: number;
      readonly latencyMs: number | null;
    };

/**
 * Quota alerts (most urgent first), then failed recent requests (newest first).
 * Activity is already IAM-scoped by the server; no principal identifiers are copied.
 */
export function buildRecentEvents(input: {
  readonly quotas: readonly OverviewQuotaRowInput[];
  readonly activity: readonly OverviewActivityInput[];
  readonly nowMs: number;
  readonly limit?: number;
}): OverviewEvent[] {
  const limit = input.limit ?? 4;
  const rank: Record<OverviewQuotaState, number> = { cooldown: 0, exhausted: 1, near: 2, ok: 3 };
  const quotaEvents: OverviewEvent[] = input.quotas
    .map((row) => ({ row, state: classifyQuotaRow(row, input.nowMs) }))
    .filter(({ state }) => state !== 'ok')
    .sort((a, b) => rank[a.state] - rank[b.state] || a.row.remainingPct - b.row.remainingPct)
    .map(({ row, state }) => ({
      kind:
        state === 'cooldown'
          ? ('quota-cooldown' as const)
          : state === 'exhausted'
            ? ('quota-exhausted' as const)
            : ('quota-near' as const),
      key: `quota:${row.accountId}`,
      label: row.label || row.displayName || row.accountId,
      usedPct: quotaUsedPct(row),
      resetAtMs: row.resetAtMs,
      cooldownUntilMs: row.cooldownUntilMs,
    }));
  const failed: OverviewEvent[] = input.activity
    .filter((a) => a.outcome === 'failed')
    .sort((a, b) => b.occurredAt - a.occurredAt)
    .map((a) => ({
      kind: 'request-failed' as const,
      key: `request:${a.requestId}:${a.occurredAt}`,
      modelAlias: a.modelAlias,
      occurredAt: a.occurredAt,
      latencyMs: a.latencyMs,
    }));
  return [...quotaEvents, ...failed].slice(0, limit);
}

/** Compact number formatting shared by both UIs (e.g. 18.6M, 820K, 4,820). */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/u, '')}M`;
  if (abs >= 10_000) return `${Math.round(n / 1_000)}K`;
  return Math.round(n).toLocaleString('en-US');
}

/** Relative "x ago" parts for event timestamps; callers translate the unit. */
export function relativeAgo(
  occurredAt: number,
  nowMs: number,
): { readonly unit: 's' | 'm' | 'h' | 'd'; readonly value: number } {
  const sec = Math.max(0, Math.floor((nowMs - occurredAt) / 1000));
  if (sec < 60) return { unit: 's', value: sec };
  const min = Math.floor(sec / 60);
  if (min < 60) return { unit: 'm', value: min };
  const hours = Math.floor(min / 60);
  if (hours < 48) return { unit: 'h', value: hours };
  return { unit: 'd', value: Math.floor(hours / 24) };
}
