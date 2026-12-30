import { useState } from 'react';
import {
  buildFreeSegments,
  buildUsageSegments,
  classifyQuotaRow,
  countQuotaFilters,
  filterQuotaRows,
  formatCompact,
  OVERVIEW_BAR_WIDTH,
  type OverviewBarSegment,
  type OverviewQuotaFilter,
  quotaUsedPct,
  summarizeFreePool,
} from '../../overview-dashboard-model.ts';
import { Card } from '../ds/card.tsx';
import { useI18n } from '../lib/preferences.tsx';
import type { OverviewSummaryViewPayload } from '../lib/quota-types.ts';
import { cn } from '../lib/utils.ts';
import {
  Pill,
  quotaResetLabel,
  SectionHead,
  slotFillClass,
  slotSwatchClass,
  type Translate,
} from './overview-ui.tsx';

export type UsageHeroMode = 'all' | 'free';

export interface UsageQuotaHeroCardProps {
  readonly overview: OverviewSummaryViewPayload | null;
  readonly overviewState?: 'loading' | 'ready' | 'unavailable';
  readonly nowMs?: number;
  readonly initialMode?: UsageHeroMode;
  readonly initialFilter?: OverviewQuotaFilter;
}

function segmentLabel(seg: OverviewBarSegment, t: Translate): string {
  return seg.folded > 0 ? t('overview.v2.hero.othersLabel', { count: seg.folded }) : seg.label;
}

function StackedBar({
  segments,
  ariaLabel,
  t,
}: {
  readonly segments: readonly OverviewBarSegment[];
  readonly ariaLabel: string;
  readonly t: Translate;
}) {
  return (
    <div className="h-3.5 w-full overflow-hidden rounded-full bg-meter-track">
      <svg
        viewBox={`0 0 ${OVERVIEW_BAR_WIDTH} 14`}
        preserveAspectRatio="none"
        className="block h-3.5 w-full"
        role="img"
        aria-label={ariaLabel}
      >
        {segments
          .filter((seg) => seg.width > 0)
          .map((seg) => (
            <rect
              key={seg.key}
              x={seg.x}
              y={0}
              width={seg.width}
              height={14}
              className={slotFillClass(seg.slot)}
            >
              <title>
                {t('overview.v2.hero.segTooltip', {
                  label: segmentLabel(seg, t),
                  value: formatCompact(seg.value),
                  pct: seg.sharePct,
                })}
              </title>
            </rect>
          ))}
      </svg>
    </div>
  );
}

function EmptyTrack({ message }: { readonly message: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div
        aria-hidden="true"
        className="h-3.5 w-full rounded-full border border-dashed border-input bg-transparent"
      />
      <p className="text-xs text-muted-foreground">{message}</p>
    </div>
  );
}

/**
 * Row 2 of the deduplicated Overview: the single token-usage & free-quota hero card,
 * with an All usage / Free only toggle, a divider, and the integrated quota-limited list.
 */
export function UsageQuotaHeroCard({
  overview,
  overviewState,
  nowMs,
  initialMode = 'all',
  initialFilter = 'all',
}: UsageQuotaHeroCardProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<UsageHeroMode>(initialMode);
  const [filter, setFilter] = useState<OverviewQuotaFilter>(initialFilter);
  const state = overviewState ?? (overview ? 'ready' : 'loading');
  const now = nowMs ?? overview?.observedAt ?? Date.now();
  const isSelf = overview?.scope === 'self';

  const usage = overview?.providerUsage;
  const cache = state === 'ready' ? usage?.cache : undefined;
  const cachePct = (value: number | null | undefined) =>
    value == null ? t('common.unknown') : `${value}%`;
  const cacheCount = (value: number | null | undefined) =>
    value == null ? t('common.unknown') : formatCompact(value);
  const all = buildUsageSegments(usage?.providers ?? []);
  const freePool = usage?.freePool;
  const pool = summarizeFreePool(freePool);
  const freeSegments = buildFreeSegments(freePool);
  const others = all.segments.find((s) => s.folded > 0);

  const quotas = isSelf ? [] : (overview?.providerQuotas ?? []);
  const counts = countQuotaFilters(quotas, now);
  const visible = filterQuotaRows(quotas, filter, now);

  const summary = (big: string, caption: string, right: string) => (
    <div className="flex flex-wrap items-baseline justify-between gap-3">
      <div className="flex flex-wrap items-baseline gap-1.5">
        <strong className="font-mono text-xl font-bold tabular-nums text-foreground">{big}</strong>
        <span className="text-[13px] font-medium text-muted-foreground">{caption}</span>
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">{right}</span>
    </div>
  );

  const legendItem = (seg: OverviewBarSegment, scale: number, withTier: boolean) => (
    <li key={seg.key} className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={cn('size-2 shrink-0 rounded-xs', slotSwatchClass(seg.slot))}
      />
      <span>{segmentLabel(seg, t)}</span>
      {withTier && seg.folded === 0 ? (
        <span
          className={
            seg.isFreeTier
              ? 'rounded-full bg-highlight-soft px-1.5 py-px text-[10px] font-semibold text-highlight-ink'
              : 'rounded-full border px-1.5 py-px text-[10px] font-semibold text-muted-foreground'
          }
        >
          {seg.isFreeTier ? t('overview.v2.hero.badgeFree') : t('overview.v2.hero.badgePaid')}
        </span>
      ) : null}
      <strong className="font-mono font-semibold text-foreground">
        {formatCompact(seg.value)}
      </strong>
      <span className="font-mono">
        {scale > 0 ? Math.round((seg.value / scale) * 1000) / 10 : 0}%
      </span>
    </li>
  );

  const body =
    state === 'loading' && !overview ? (
      <EmptyTrack message={t('overview.v2.hero.loading')} />
    ) : state === 'unavailable' && !overview ? (
      <EmptyTrack message={t('overview.v2.hero.unavailable')} />
    ) : mode === 'free' ? (
      pool ? (
        <div className="flex flex-col gap-2">
          {summary(
            t('overview.v2.hero.freeValue', {
              used: pool.used.toLocaleString('en-US'),
              capacity: pool.capacity.toLocaleString('en-US'),
              unit: pool.unit,
            }),
            t('overview.v2.hero.freeCaption', {
              usedPct: pool.usedPct,
              remainingPct: pool.remainingPct,
            }),
            t('overview.v2.hero.freeRight', {
              remaining: formatCompact(pool.remaining),
              unit: pool.unit,
            }),
          )}
          <StackedBar
            segments={freeSegments}
            ariaLabel={t('overview.v2.hero.barAriaFree', {
              used: pool.used.toLocaleString('en-US'),
              capacity: pool.capacity.toLocaleString('en-US'),
              unit: pool.unit,
            })}
            t={t}
          />
          <ul className="mt-0.5 flex flex-wrap gap-x-3.5 gap-y-2 text-xs text-muted-foreground tabular-nums">
            {freeSegments.map((seg) => legendItem(seg, pool.capacity, false))}
            <li className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2 rounded-xs border border-line-strong bg-meter-track"
              />
              <span>
                {t('overview.v2.hero.freeRemainingLegend', {
                  remaining: formatCompact(pool.remaining),
                  pct: pool.remainingPct,
                })}
              </span>
            </li>
          </ul>
          {freePool?.otherUnitCount && freePool.otherUnitCount > 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('overview.v2.hero.otherUnitsNote', { count: freePool.otherUnitCount })}
            </p>
          ) : null}
        </div>
      ) : (
        <EmptyTrack message={t('overview.v2.hero.freeEmpty')} />
      )
    ) : all.totalTokens > 0 && all.segments.length > 0 ? (
      <div className="flex flex-col gap-2">
        {summary(
          t('overview.v2.hero.allValue', { tokens: formatCompact(all.totalTokens) }),
          t('overview.v2.hero.allCaption', {
            requests: (usage?.totalRequests ?? 0).toLocaleString('en-US'),
          }),
          others
            ? t('overview.v2.hero.allRight', {
                top: all.segments.length - 1,
                others: others.folded,
              })
            : t('overview.v2.hero.allRightCount', { count: all.segments.length }),
        )}
        <StackedBar
          segments={all.segments}
          ariaLabel={t('overview.v2.hero.barAriaAll', {
            tokens: all.totalTokens.toLocaleString('en-US'),
          })}
          t={t}
        />
        <ul className="mt-0.5 flex flex-wrap gap-x-3.5 gap-y-2 text-xs text-muted-foreground tabular-nums">
          {all.segments.map((seg) => legendItem(seg, all.totalTokens, true))}
        </ul>
      </div>
    ) : (
      <EmptyTrack message={t('overview.v2.hero.allEmpty')} />
    );

  const filterOptions: readonly { readonly value: OverviewQuotaFilter; readonly label: string }[] =
    [
      { value: 'all', label: t('overview.v2.quota.filterAll', { count: counts.all }) },
      { value: 'near', label: t('overview.v2.quota.filterNear', { count: counts.near }) },
      {
        value: 'exhausted',
        label: t('overview.v2.quota.filterExhausted', { count: counts.exhausted }),
      },
    ];

  const quotaSection = isSelf ? (
    <p className="text-xs text-muted-foreground">{t('overview.v2.quota.adminOnly')}</p>
  ) : !overview ? (
    <p className="text-xs text-muted-foreground">{t('overview.v2.kpi.loading')}</p>
  ) : (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <h3 className="text-[13px] font-semibold text-foreground">
          {t('overview.v2.quota.title', { count: quotas.length })}
        </h3>
        <fieldset
          aria-label={t('overview.v2.quota.filterAria')}
          className="m-0 flex flex-wrap gap-1.5 border-0 p-0"
        >
          {filterOptions.map((opt) => (
            <button
              key={opt.value}
              type="button"
              data-ov2-qfilter={opt.value}
              aria-pressed={filter === opt.value}
              onClick={() => setFilter(opt.value)}
              className={
                filter === opt.value
                  ? 'rounded-full border border-highlight bg-highlight-soft px-2.5 py-1 text-[11px] font-semibold text-highlight-ink outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                  : 'rounded-full border bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
              }
            >
              {opt.label}
            </button>
          ))}
        </fieldset>
      </div>
      {visible.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {quotas.length === 0
            ? t('overview.v2.quota.empty')
            : t('overview.v2.quota.emptyFiltered')}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5" data-slot="quota-bar-list">
          {visible.map((row) => {
            const rowState = classifyQuotaRow(row, now);
            const usedPct = quotaUsedPct(row);
            const remainingPct = Math.min(100, Math.max(0, Math.round(row.remainingPct)));
            const label = row.label || row.displayName;
            return (
              <div
                key={row.accountId}
                data-quota-account={row.accountId}
                data-ov2-qstate={rowState}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5 rounded-lg bg-muted px-2.5 py-2 sm:grid-cols-[minmax(140px,165px)_minmax(0,1fr)_minmax(110px,125px)_minmax(76px,auto)] sm:gap-3"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-[13px] font-semibold text-foreground">
                    {label}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {quotaResetLabel(row, now, t)}
                  </span>
                </div>
                <div className="col-span-full h-2 overflow-hidden rounded-full bg-meter-track sm:col-span-1">
                  <svg
                    viewBox="0 0 1000 8"
                    preserveAspectRatio="none"
                    className="block h-2 w-full"
                    role="img"
                    aria-label={t('overview.v2.quota.barAria', {
                      label,
                      used: formatCompact(row.used),
                      limit: formatCompact(row.limit),
                      unit: row.unit,
                    })}
                  >
                    {usedPct > 0 ? (
                      <rect
                        x={0}
                        y={0}
                        width={usedPct * 10}
                        height={8}
                        rx={4}
                        className={
                          rowState === 'ok'
                            ? 'fill-highlight'
                            : rowState === 'near'
                              ? 'fill-amber-500'
                              : 'fill-red-500'
                        }
                      />
                    ) : null}
                  </svg>
                </div>
                <div className="flex flex-col text-right font-mono text-xs font-semibold tabular-nums text-foreground">
                  <span>
                    {t('overview.v2.quota.usedOfCap', {
                      used: formatCompact(row.used),
                      limit: formatCompact(row.limit),
                      unit: row.unit,
                    })}
                  </span>
                  <span className="text-[11px] font-normal text-muted-foreground">
                    {t('overview.v2.quota.remainingPct', { pct: remainingPct })}
                  </span>
                </div>
                <div className="text-right">
                  {rowState === 'cooldown' ? (
                    <Pill tone="danger">{t('overview.v2.quota.pillCooldown')}</Pill>
                  ) : rowState === 'exhausted' ? (
                    <Pill tone="danger">{t('overview.v2.quota.pillExhausted')}</Pill>
                  ) : rowState === 'near' ? (
                    <Pill tone="warn">
                      {t('overview.v2.quota.pillNear', { pct: remainingPct })}
                    </Pill>
                  ) : (
                    <Pill tone="ok">{t('overview.v2.quota.pillOk', { pct: remainingPct })}</Pill>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <Card className="gap-0 px-4 py-4 sm:px-5" data-ov2="hero" data-card="usage-quota-hero">
      <div className="mb-3.5">
        <SectionHead
          title={t('overview.v2.hero.title')}
          sub={mode === 'all' ? t('overview.v2.hero.subAll') : t('overview.v2.hero.subFree')}
          badge={isSelf ? <Pill tone="accent">{t('overview.v2.hero.scopePersonal')}</Pill> : null}
          action={
            <fieldset
              aria-label={t('overview.v2.hero.modeAria')}
              className="m-0 inline-flex gap-0.5 rounded-lg border bg-muted p-[3px]"
            >
              {(
                [
                  { value: 'all', label: t('overview.v2.hero.modeAll') },
                  { value: 'free', label: t('overview.v2.hero.modeFree') },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  data-ov2-umode={opt.value}
                  aria-pressed={mode === opt.value}
                  onClick={() => setMode(opt.value)}
                  className={
                    mode === opt.value
                      ? 'inline-flex h-7 items-center rounded-md bg-card px-2.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                      : 'inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                  }
                >
                  {opt.label}
                </button>
              ))}
            </fieldset>
          }
        />
      </div>
      {body}
      {cache ? (
        <div
          data-ov2="cache"
          className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums"
        >
          <span>
            {t('overview.v2.hero.cacheCoverage', {
              reported: cache.cacheReadReportedAttempts,
              attempts: cache.attempts,
            })}
          </span>
          <span>
            {t('overview.v2.hero.cacheHitRate', {
              rate: cachePct(cache.hitRatePct),
              positive: cache.cacheReadPositiveAttempts,
              reported: cache.cacheReadReportedAttempts,
            })}
          </span>
          <span>
            {t('overview.v2.hero.cacheTokenFraction', {
              fraction: cachePct(cache.tokenFractionPct),
              read: cacheCount(cache.cacheReadMatchedTokensTotal),
              prompt: cacheCount(cache.promptMatchedTokensTotal),
            })}
          </span>
          <span>
            {t('overview.v2.hero.cacheWriteTokens', {
              tokens: cacheCount(cache.cacheWriteTokensTotal),
              reported: cache.cacheWriteReportedAttempts,
            })}
          </span>
          {cache.possibleDuplicateAttempts > 0 ? (
            <span>
              {t('overview.v2.hero.cacheDuplicates', { count: cache.possibleDuplicateAttempts })}
            </span>
          ) : null}
        </div>
      ) : null}
      <hr data-ov2="hero-divider" className="mt-[18px] mb-3.5 h-px border-0 bg-border" />
      {quotaSection}
    </Card>
  );
}
