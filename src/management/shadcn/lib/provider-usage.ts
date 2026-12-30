import {
  type CacheTokenMetrics,
  summarizeCacheTokenMetrics,
  type UsageRecord,
} from '../../../shared/usage/record-usage.ts';
import type { OverviewFreeCapacityItem, OverviewProviderUsageItem } from './quota-types.ts';

export const STACKED_BAR_VIEWBOX_WIDTH = 1000;

export interface ProviderPaletteEntry {
  readonly label: string;
  readonly fillClass: string;
  readonly swatchClass: string;
  readonly isFreeDefault?: boolean;
}

const KNOWN_PROVIDER_PALETTE: Readonly<Record<string, ProviderPaletteEntry>> = {
  openai: {
    label: 'OpenAI',
    fillClass: 'fill-slate-400',
    swatchClass: 'bg-slate-400',
    isFreeDefault: false,
  },
  anthropic: {
    label: 'Anthropic',
    fillClass: 'fill-amber-500',
    swatchClass: 'bg-amber-500',
    isFreeDefault: false,
  },
  google: {
    label: 'Google AI Studio',
    fillClass: 'fill-violet-500',
    swatchClass: 'bg-violet-500',
    isFreeDefault: false,
  },
  openrouter: {
    label: 'OpenRouter',
    fillClass: 'fill-emerald-500',
    swatchClass: 'bg-emerald-500',
    isFreeDefault: true,
  },
  groq: {
    label: 'Groq',
    fillClass: 'fill-sky-400',
    swatchClass: 'bg-sky-400',
    isFreeDefault: true,
  },
  cerebras: {
    label: 'Cerebras',
    fillClass: 'fill-indigo-500',
    swatchClass: 'bg-indigo-500',
    isFreeDefault: true,
  },
  nvidia: {
    label: 'NVIDIA NIM',
    fillClass: 'fill-lime-500',
    swatchClass: 'bg-lime-500',
    isFreeDefault: true,
  },
  mistral: {
    label: 'Mistral',
    fillClass: 'fill-orange-500',
    swatchClass: 'bg-orange-500',
    isFreeDefault: true,
  },
  cohere: {
    label: 'Cohere',
    fillClass: 'fill-rose-500',
    swatchClass: 'bg-rose-500',
    isFreeDefault: true,
  },
  cloudflare: {
    label: 'Cloudflare Workers AI',
    fillClass: 'fill-amber-500',
    swatchClass: 'bg-amber-500',
    isFreeDefault: true,
  },
  huggingface: {
    label: 'HuggingFace Router',
    fillClass: 'fill-yellow-500',
    swatchClass: 'bg-yellow-500',
    isFreeDefault: true,
  },
  ollama: {
    label: 'Ollama Cloud',
    fillClass: 'fill-teal-500',
    swatchClass: 'bg-teal-500',
    isFreeDefault: true,
  },
  kilo: {
    label: 'Kilo Gateway',
    fillClass: 'fill-cyan-500',
    swatchClass: 'bg-cyan-500',
    isFreeDefault: true,
  },
  ovh: {
    label: 'OVH AI Endpoints',
    fillClass: 'fill-blue-500',
    swatchClass: 'bg-blue-500',
    isFreeDefault: true,
  },
  puter: {
    label: 'Puter',
    fillClass: 'fill-purple-500',
    swatchClass: 'bg-purple-500',
    isFreeDefault: true,
  },
  opencode: {
    label: 'OpenCode Zen',
    fillClass: 'fill-fuchsia-500',
    swatchClass: 'bg-fuchsia-500',
    isFreeDefault: true,
  },
  codex: {
    label: 'Codex Account',
    fillClass: 'fill-emerald-600',
    swatchClass: 'bg-emerald-600',
    isFreeDefault: true,
  },
  unattributed: {
    label: 'Unattributed',
    fillClass: 'fill-slate-400',
    swatchClass: 'bg-slate-400',
    isFreeDefault: false,
  },
};

const FALLBACK_PALETTE: readonly Omit<ProviderPaletteEntry, 'label'>[] = [
  { fillClass: 'fill-cyan-500', swatchClass: 'bg-cyan-500' },
  { fillClass: 'fill-indigo-500', swatchClass: 'bg-indigo-500' },
  { fillClass: 'fill-teal-500', swatchClass: 'bg-teal-500' },
  { fillClass: 'fill-rose-500', swatchClass: 'bg-rose-500' },
  { fillClass: 'fill-sky-500', swatchClass: 'bg-sky-500' },
];

export function resolveProviderVisual(providerId: string | null): ProviderPaletteEntry {
  if (!providerId || providerId.trim().length === 0) {
    return KNOWN_PROVIDER_PALETTE.unattributed as ProviderPaletteEntry;
  }
  const normalized = providerId.trim().toLowerCase();
  const known = KNOWN_PROVIDER_PALETTE[normalized];
  if (known) return known;

  for (const [key, entry] of Object.entries(KNOWN_PROVIDER_PALETTE)) {
    if (key !== 'unattributed' && normalized.startsWith(`${key}-`)) {
      return { ...entry, label: providerId.trim() };
    }
  }

  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  const fallback = FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length] ?? {
    fillClass: 'fill-slate-500',
    swatchClass: 'bg-slate-500',
  };
  return {
    label: providerId.trim(),
    ...fallback,
  };
}

export interface ProviderUsageSegment {
  readonly providerId: string;
  readonly label: string;
  readonly isFreeTier: boolean;
  readonly totalTokens: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly requestCount: number;
  readonly sharePct: number;
  readonly x: number;
  readonly width: number;
  readonly fillClass: string;
  readonly swatchClass: string;
}

export interface ProviderUsageSummary {
  readonly totalTokens: number;
  readonly totalRequests: number;
  readonly reportedRecords: number;
  readonly excludedMissingRecords: number;
  readonly cache: CacheTokenMetrics;
  readonly segments: readonly ProviderUsageSegment[];
}

export interface FreeCapacitySegment {
  readonly providerId: string;
  readonly label: string;
  readonly used: number;
  readonly limit: number;
  readonly pctOfCapacity: number;
  readonly x: number;
  readonly width: number;
  readonly fillClass: string;
  readonly swatchClass: string;
}

export function buildProviderUsageSummary(records: readonly UsageRecord[]): ProviderUsageSummary {
  const cache = summarizeCacheTokenMetrics(records);
  const buckets = new Map<
    string,
    {
      providerId: string;
      totalTokens: number;
      promptTokens: number;
      completionTokens: number;
      requestCount: number;
    }
  >();

  let totalTokens = 0;
  let reportedRecords = 0;
  let excludedMissingRecords = 0;

  for (const row of records) {
    const isReported = row.usage.status === 'reported' || row.usage.status === 'partial';
    const rowTokens = row.usage.totalTokens;
    if (!isReported || rowTokens === null || rowTokens <= 0) {
      excludedMissingRecords += 1;
      continue;
    }
    reportedRecords += 1;
    totalTokens += rowTokens;

    const rawProvider =
      row.actualInferenceProviderId && row.actualInferenceProviderId.trim().length > 0
        ? row.actualInferenceProviderId.trim()
        : 'unattributed';
    const key = rawProvider.toLowerCase();
    const existing = buckets.get(key);
    if (existing) {
      existing.totalTokens += rowTokens;
      existing.promptTokens += row.usage.promptTokens ?? 0;
      existing.completionTokens += row.usage.completionTokens ?? 0;
      existing.requestCount += 1;
    } else {
      buckets.set(key, {
        providerId: rawProvider,
        totalTokens: rowTokens,
        promptTokens: row.usage.promptTokens ?? 0,
        completionTokens: row.usage.completionTokens ?? 0,
        requestCount: 1,
      });
    }
  }

  if (totalTokens <= 0 || buckets.size === 0) {
    return {
      totalTokens: 0,
      totalRequests: 0,
      reportedRecords,
      excludedMissingRecords,
      cache,
      segments: [],
    };
  }

  const sorted = [...buckets.values()].sort((a, b) => {
    if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens;
    return a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0;
  });

  const segments: ProviderUsageSegment[] = [];
  let cursor = 0;
  let totalRequests = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    if (!item) continue;
    totalRequests += item.requestCount;
    const isLast = i === sorted.length - 1;
    const rawWidth = Math.round((item.totalTokens / totalTokens) * STACKED_BAR_VIEWBOX_WIDTH);
    const width = isLast
      ? Math.max(0, STACKED_BAR_VIEWBOX_WIDTH - cursor)
      : Math.max(1, Math.min(rawWidth, STACKED_BAR_VIEWBOX_WIDTH - cursor));
    const sharePct = Math.round((item.totalTokens / totalTokens) * 1000) / 10;
    const visual = resolveProviderVisual(
      item.providerId === 'unattributed' ? null : item.providerId,
    );

    segments.push({
      providerId: item.providerId,
      label: visual.label,
      isFreeTier: visual.isFreeDefault === true,
      totalTokens: item.totalTokens,
      promptTokens: item.promptTokens,
      completionTokens: item.completionTokens,
      requestCount: item.requestCount,
      sharePct,
      x: cursor,
      width,
      fillClass: visual.fillClass,
      swatchClass: visual.swatchClass,
    });
    cursor += width;
  }

  return {
    totalTokens,
    totalRequests,
    reportedRecords,
    excludedMissingRecords,
    cache,
    segments,
  };
}

export function buildProviderUsageSummaryFromOverview(
  providers: readonly OverviewProviderUsageItem[],
  cache?: CacheTokenMetrics,
): ProviderUsageSummary {
  const positive = providers.filter((p) => p.tokens > 0);
  const totalTokens = positive.reduce((sum, p) => sum + p.tokens, 0);
  const totalRequests = providers.reduce((sum, p) => sum + p.requests, 0);
  const resolvedCache = cache ?? {
    ...summarizeCacheTokenMetrics([]),
    attempts: totalRequests,
  };
  if (totalTokens <= 0 || positive.length === 0) {
    return {
      totalTokens: 0,
      totalRequests,
      reportedRecords: totalRequests,
      excludedMissingRecords: 0,
      cache: resolvedCache,
      segments: [],
    };
  }
  const sorted = [...positive].sort(
    (a, b) => b.tokens - a.tokens || a.providerId.localeCompare(b.providerId),
  );
  const gap = sorted.length > 1 ? 2 : 0;
  const available = STACKED_BAR_VIEWBOX_WIDTH - gap * (sorted.length - 1);
  let cursor = 0;
  const segments: ProviderUsageSegment[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    if (!item) continue;
    const isLast = i === sorted.length - 1;
    const rawWidth = Math.round((item.tokens / totalTokens) * available);
    const width = isLast
      ? Math.max(0, STACKED_BAR_VIEWBOX_WIDTH - cursor)
      : Math.max(1, Math.min(rawWidth, STACKED_BAR_VIEWBOX_WIDTH - cursor));
    const visual = resolveProviderVisual(
      item.providerId === 'unattributed' ? null : item.providerId,
    );
    segments.push({
      providerId: item.providerId,
      label: item.displayName || visual.label,
      isFreeTier: item.isFreeTier,
      totalTokens: item.tokens,
      promptTokens: item.promptTokens,
      completionTokens: item.completionTokens,
      requestCount: item.requests,
      sharePct: Math.round((item.tokens / totalTokens) * 1000) / 10,
      x: cursor,
      width,
      fillClass: visual.fillClass,
      swatchClass: visual.swatchClass,
    });
    cursor += width + gap;
  }

  return {
    totalTokens,
    totalRequests,
    reportedRecords: totalRequests,
    excludedMissingRecords: 0,
    cache: resolvedCache,
    segments,
  };
}

/**
 * Computes stacked segments for "Free only" mode where 100% of the track width equals
 * `totalCapacity` and each colored segment represents that provider's used volume out of
 * total free capacity (unfilled track = remaining capacity naturally).
 */
export function buildFreeCapacitySegments(
  providers: readonly OverviewFreeCapacityItem[],
  totalCapacity: number,
): readonly FreeCapacitySegment[] {
  if (totalCapacity <= 0 || providers.length === 0) return [];
  const sorted = [...providers].sort(
    (a, b) => b.used - a.used || b.limit - a.limit || a.providerId.localeCompare(b.providerId),
  );
  const segments: FreeCapacitySegment[] = [];
  let cursor = 0;
  const activeCount = sorted.filter((p) => p.used > 0).length;
  let seenActive = 0;

  for (const item of sorted) {
    const visual = resolveProviderVisual(item.providerId);
    const pctOfCapacity = Math.round((item.used / totalCapacity) * 100);
    let width = 0;
    const x = cursor;
    if (item.used > 0 && cursor < STACKED_BAR_VIEWBOX_WIDTH) {
      seenActive += 1;
      const rawWidth = Math.round((item.used / totalCapacity) * STACKED_BAR_VIEWBOX_WIDTH);
      width = Math.max(2, Math.min(rawWidth, STACKED_BAR_VIEWBOX_WIDTH - cursor));
      cursor += width + (seenActive < activeCount ? 2 : 0);
    }
    segments.push({
      providerId: item.providerId,
      label: item.displayName || visual.label,
      used: item.used,
      limit: item.limit,
      pctOfCapacity,
      x,
      width,
      fillClass: visual.fillClass,
      swatchClass: visual.swatchClass,
    });
  }
  return segments;
}

export function formatCompactTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2).replace(/\.?0+$/u, '')}M`;
  if (count >= 10_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/u, '')}K`;
  return count.toLocaleString('en-US');
}
