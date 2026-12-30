import {
  type CacheTokenMetrics,
  summarizeCacheTokenMetrics,
  type UsageRecord,
} from '../shared/usage/record-usage.ts';
import type { CatalogElement } from './catalog-view.ts';

export { type CacheTokenMetrics, summarizeCacheTokenMetrics };

/** Counts from validated ledger rows in the current page. */
export function summarizeUsageOutcomes(records: readonly UsageRecord[]) {
  const requestIds = new Set<string>();
  const outcomes = { succeeded: 0, failed: 0, unknown: 0 };
  for (const record of records) {
    requestIds.add(record.requestId);
    outcomes[record.outcome] += 1;
  }
  return { requests: requestIds.size, ...outcomes };
}

export interface UsageLatencySummary {
  readonly count: number;
  readonly minMs: number;
  readonly avgMs: number;
  readonly maxMs: number;
}

export interface UsageModelBreakdownRow {
  readonly modelAlias: string;
  readonly requests: number;
  readonly attempts: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly unknown: number;
  readonly totalTokens: number | null;
  readonly measuredTokenAttempts: number;
  readonly avgLatencyMs: number | null;
  readonly estimatedCost: string;
  readonly reportedCost: string;
}

export interface UsageProviderBreakdownRow {
  readonly providerId: string;
  readonly attempts: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly unknown: number;
  readonly totalTokens: number | null;
  readonly measuredTokenAttempts: number;
  readonly estimatedCost: string;
  readonly reportedCost: string;
}

export interface UsagePageAnalytics {
  readonly outcomes: ReturnType<typeof summarizeUsageOutcomes>;
  readonly cache: CacheTokenMetrics;
  readonly tokens: {
    readonly totalTokens: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly reported: number;
    readonly partial: number;
    readonly missing: number;
    readonly invalid: number;
  };
  readonly latency: UsageLatencySummary | null;
  readonly estimatedCost: string;
  readonly reportedCost: string;
  readonly byModel: readonly UsageModelBreakdownRow[];
  readonly byProvider: readonly UsageProviderBreakdownRow[];
}

function summarizeLatency(records: readonly UsageRecord[]): UsageLatencySummary | null {
  let count = 0;
  let sum = 0;
  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  for (const record of records) {
    if (
      typeof record.latencyMs === 'number' &&
      Number.isFinite(record.latencyMs) &&
      record.latencyMs >= 0
    ) {
      count += 1;
      sum += record.latencyMs;
      if (record.latencyMs < minMs) minMs = record.latencyMs;
      if (record.latencyMs > maxMs) maxMs = record.latencyMs;
    }
  }
  return count === 0 ? null : { count, minMs, avgMs: Math.round(sum / count), maxMs };
}

/** Structured current-page analytics from durable validated usage rows; never fabricates zeros. */
export function summarizeUsageAnalytics(records: readonly UsageRecord[]): UsagePageAnalytics {
  const outcomes = summarizeUsageOutcomes(records);
  const tokens = {
    totalTokens: 0,
    promptTokens: 0,
    completionTokens: 0,
    reported: 0,
    partial: 0,
    missing: 0,
    invalid: 0,
  };
  const modelGroups = new Map<string, UsageRecord[]>();
  const providerGroups = new Map<string, UsageRecord[]>();

  for (const record of records) {
    tokens[record.usage.status] += 1;
    if (record.usage.status === 'reported' || record.usage.status === 'partial') {
      tokens.totalTokens += record.usage.totalTokens ?? 0;
      tokens.promptTokens += record.usage.promptTokens ?? 0;
      tokens.completionTokens += record.usage.completionTokens ?? 0;
    }
    const modelBucket = modelGroups.get(record.modelAlias);
    if (modelBucket) modelBucket.push(record);
    else modelGroups.set(record.modelAlias, [record]);

    const providerKey = record.actualInferenceProviderId ?? 'unattributed';
    const providerBucket = providerGroups.get(providerKey);
    if (providerBucket) providerBucket.push(record);
    else providerGroups.set(providerKey, [record]);
  }

  const byModel: UsageModelBreakdownRow[] = [...modelGroups.entries()]
    .map(([modelAlias, rows]) => {
      const modelOutcomes = summarizeUsageOutcomes(rows);
      const modelLatency = summarizeLatency(rows);
      let modelTokens = 0;
      let measuredTokenAttempts = 0;
      for (const row of rows) {
        if (
          (row.usage.status === 'reported' || row.usage.status === 'partial') &&
          row.usage.totalTokens !== null
        ) {
          modelTokens += row.usage.totalTokens;
          measuredTokenAttempts += 1;
        }
      }
      return {
        modelAlias,
        requests: modelOutcomes.requests,
        attempts: rows.length,
        succeeded: modelOutcomes.succeeded,
        failed: modelOutcomes.failed,
        unknown: modelOutcomes.unknown,
        totalTokens: measuredTokenAttempts === 0 ? null : modelTokens,
        measuredTokenAttempts,
        avgLatencyMs: modelLatency ? modelLatency.avgMs : null,
        estimatedCost: totals(rows, 'estimatedCost'),
        reportedCost: totals(rows, 'upstreamBilledCost'),
      };
    })
    .sort((a, b) => b.attempts - a.attempts || a.modelAlias.localeCompare(b.modelAlias));

  const byProvider: UsageProviderBreakdownRow[] = [...providerGroups.entries()]
    .map(([providerId, rows]) => {
      const providerOutcomes = summarizeUsageOutcomes(rows);
      let providerTokens = 0;
      let measuredTokenAttempts = 0;
      for (const row of rows) {
        if (
          (row.usage.status === 'reported' || row.usage.status === 'partial') &&
          row.usage.totalTokens !== null
        ) {
          providerTokens += row.usage.totalTokens;
          measuredTokenAttempts += 1;
        }
      }
      return {
        providerId,
        attempts: rows.length,
        succeeded: providerOutcomes.succeeded,
        failed: providerOutcomes.failed,
        unknown: providerOutcomes.unknown,
        totalTokens: measuredTokenAttempts === 0 ? null : providerTokens,
        measuredTokenAttempts,
        estimatedCost: totals(rows, 'estimatedCost'),
        reportedCost: totals(rows, 'upstreamBilledCost'),
      };
    })
    .sort(
      (a, b) =>
        (b.totalTokens ?? -1) - (a.totalTokens ?? -1) || a.providerId.localeCompare(b.providerId),
    );

  return {
    outcomes,
    cache: summarizeCacheTokenMetrics(records),
    tokens,
    latency: summarizeLatency(records),
    estimatedCost: totals(records, 'estimatedCost'),
    reportedCost: totals(records, 'upstreamBilledCost'),
    byModel,
    byProvider,
  };
}

type Amount = { units: bigint; scale: number };

// Inputs are validated ledger decimal strings. Never round money through Number.
function totals(records: readonly UsageRecord[], key: 'estimatedCost' | 'upstreamBilledCost') {
  const currencies = new Map<string, Amount>();
  for (const record of records) {
    const cost = record[key];
    if (!cost) continue;
    const [whole, fraction = ''] = cost.amountDecimal.split('.');
    const units = BigInt(whole + fraction);
    const previous = currencies.get(cost.currency) ?? { units: 0n, scale: 0 };
    const scale = Math.max(previous.scale, fraction.length);
    currencies.set(cost.currency, {
      units:
        previous.units * 10n ** BigInt(scale - previous.scale) +
        units * 10n ** BigInt(scale - fraction.length),
      scale,
    });
  }
  return (
    [...currencies.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([currency, { units, scale }]) => {
        const digits = units.toString().padStart(scale + 1, '0');
        const decimal =
          scale === 0
            ? digits
            : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
                .replace(/0+$/u, '')
                .replace(/\.$/u, '');
        return `${decimal} ${currency}`;
      })
      .join('; ') || 'Unknown'
  );
}

/** Summary of already authorized, validated current-page rows only.
 * Duplicates stay included; no currency conversion or reconciliation is inferred.
 * The owning ready render controls the lifetime of these nodes and their rows.
 */
export function renderUsagePageSummary(
  document: CatalogElement['ownerDocument'],
  records: readonly UsageRecord[],
): CatalogElement {
  const el = (tag: string, text?: string, className?: string) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className !== undefined) node.setAttribute('class', className);
    return node;
  };
  const section = el('section', undefined, 'og-card');
  section.setAttribute('aria-label', 'Current page cost summary');
  const head = el('div', undefined, 'og-card-header');
  head.append(el('h2', 'Current page only — not an invoice or all-pages total', 'og-card-title'));
  const grid = el('div', undefined, 'og-kpi-grid');

  const estimated = records.filter((row) => row.estimatedCost !== null).length;
  const reported = records.filter((row) => row.upstreamBilledCost !== null).length;

  const tile = (label: string, lines: readonly string[]) => {
    const card = el('article', undefined, 'og-kpi-card');
    card.append(el('p', label, 'og-kpi-label'));
    for (const line of lines) card.append(el('p', line, 'og-kpi-line'));
    return card;
  };

  const outcomes = summarizeUsageOutcomes(records);
  const cache = summarizeCacheTokenMetrics(records);
  const pct = (value: number | null) => (value === null ? 'Unknown' : `${value}%`);
  const cacheMatched =
    cache.cacheReadMatchedTokensTotal === null || cache.promptMatchedTokensTotal === null
      ? 'Unknown'
      : `${cache.cacheReadMatchedTokensTotal}/${cache.promptMatchedTokensTotal}`;
  grid.append(
    tile('Estimated cost', [
      `Estimated totals: ${totals(records, 'estimatedCost')}`,
      `Estimated cost coverage: ${estimated} of ${records.length} records`,
    ]),
    tile('Reported cost', [
      `Reported totals: ${totals(records, 'upstreamBilledCost')}`,
      `Reported cost coverage: ${reported} of ${records.length} records`,
    ]),
    tile('Usage availability', [
      `Records: ${records.length}`,
      ...(['reported', 'partial', 'missing', 'invalid'] as const).map(
        (state) =>
          `${state.charAt(0).toUpperCase()}${state.slice(1)} usage: ${records.filter((row) => row.usage.status === state).length}`,
      ),
    ]),
    tile('Cache accounting', [
      `Cache read coverage: ${cache.cacheReadReportedAttempts} of ${cache.attempts} records`,
      `Cache read hit rate: ${pct(cache.hitRatePct)} (${cache.cacheReadPositiveAttempts}/${cache.cacheReadReportedAttempts} reporting)`,
      `Cache token fraction: ${pct(cache.tokenFractionPct)} (${cacheMatched} matched)`,
      `Cache write tokens: ${cache.cacheWriteTokensTotal ?? 'Unknown'} on ${cache.cacheWriteReportedAttempts} reporting`,
      `Possible duplicates kept separate: ${cache.possibleDuplicateAttempts}; no savings inferred`,
    ]),
    tile('Recorded outcomes', [
      `Distinct requests: ${outcomes.requests}`,
      `Attempts succeeded: ${outcomes.succeeded}`,
      `Attempts failed: ${outcomes.failed}`,
      `Attempts unknown: ${outcomes.unknown}`,
    ]),
    tile('Accounting flags', [
      `Possibly billed: ${records.filter((row) => row.possiblyBilled).length}`,
      `Possible duplicates: ${records.filter((row) => row.possibleDuplicate).length} (included, not deduplicated)`,
    ]),
  );

  section.append(head, grid);
  return section;
}
