import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import type { UsageRecord } from '../../../usage/record-usage.ts';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription, AlertTitle } from '../ds/callout.tsx';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../ds/card.tsx';
import { useI18n } from '../lib/preferences.tsx';
import {
  buildFreeCapacitySegments,
  buildProviderUsageSummary,
  buildProviderUsageSummaryFromOverview,
  formatCompactTokens,
  STACKED_BAR_VIEWBOX_WIDTH,
} from '../lib/provider-usage.ts';
import type { OverviewProviderUsagePayload } from '../lib/quota-types.ts';

export type ProviderUsageState =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly data: readonly UsageRecord[] }
  | { readonly state: 'denied' | 'unavailable' };

export interface ProviderUsageBarCardProps {
  readonly usage: ProviderUsageState;
  readonly overviewProviderUsage?: OverviewProviderUsagePayload | undefined;
  readonly onOpenHistory: () => void;
}

export function ProviderUsageBarCard({
  usage,
  overviewProviderUsage,
  onOpenHistory,
}: ProviderUsageBarCardProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'all' | 'free'>('all');

  const summary =
    overviewProviderUsage && overviewProviderUsage.providers.length > 0
      ? buildProviderUsageSummaryFromOverview(overviewProviderUsage.providers)
      : usage.state === 'ready'
        ? buildProviderUsageSummary(usage.data)
        : null;

  const freePool = overviewProviderUsage?.freePool;
  const freeSegments =
    freePool && freePool.totalCapacity > 0
      ? buildFreeCapacitySegments(freePool.providers, freePool.totalCapacity)
      : [];

  return (
    <Card className="gap-3.5 py-4 sm:gap-5 sm:py-6" data-card="provider-usage-bar">
      <CardHeader className="flex flex-col gap-3 border-b px-4 pb-3.5 sm:flex-row sm:items-start sm:justify-between sm:px-6 sm:pb-5">
        <div className="space-y-1">
          <CardTitle className="text-base">{t('overview.usageBar.title')}</CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            {mode === 'all' ? t('overview.usageBar.subAll') : t('overview.usageBar.subFree')}
          </CardDescription>
        </div>
        <CardAction className="flex flex-wrap items-center gap-2 sm:self-auto">
          <fieldset
            aria-label={t('overview.usageBar.modeAria')}
            className="m-0 inline-flex w-fit items-center rounded-lg border border-border bg-muted p-[3px] text-muted-foreground"
          >
            {(
              [
                { value: 'all', label: t('overview.usageBar.modeAll') },
                { value: 'free', label: t('overview.usageBar.modeFree') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={mode === opt.value}
                onClick={() => setMode(opt.value)}
                className={
                  mode === opt.value
                    ? 'inline-flex h-7 items-center rounded-md bg-background px-2.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                    : 'inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                }
              >
                {opt.label}
              </button>
            ))}
          </fieldset>
          <Button
            variant="outline"
            size="sm"
            className="hidden min-h-9 sm:inline-flex"
            onClick={onOpenHistory}
          >
            {t('overview.shadcn.openHistory')}
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-3.5 px-4 sm:px-6">
        {mode === 'free' ? (
          freePool && freePool.totalCapacity > 0 && freeSegments.length > 0 ? (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs tabular-nums">
                <span className="text-muted-foreground">
                  {t('overview.usageBar.summaryFreeLabel')}
                </span>
                <strong className="font-semibold text-foreground">
                  {t('overview.usageBar.summaryFreeValue', {
                    used: freePool.totalUsed.toLocaleString('en-US'),
                    capacity: freePool.totalCapacity.toLocaleString('en-US'),
                    unit: freePool.unit,
                    pct: freePool.usedPct,
                  })}
                </strong>
              </div>

              {/* 100% bar track = total free capacity; filled colored segments = used volume; unfilled track = remaining */}
              <div className="overflow-hidden rounded-full bg-track">
                <svg
                  viewBox={`0 0 ${STACKED_BAR_VIEWBOX_WIDTH} 14`}
                  preserveAspectRatio="none"
                  className="block h-3.5 w-full"
                  role="img"
                  aria-label={t('overview.usageBar.freeBarAria', {
                    used: freePool.totalUsed.toLocaleString('en-US'),
                    capacity: freePool.totalCapacity.toLocaleString('en-US'),
                    unit: freePool.unit,
                    pct: freePool.usedPct,
                  })}
                >
                  {freeSegments
                    .filter((seg) => seg.width > 0)
                    .map((seg) => (
                      <rect
                        key={seg.providerId}
                        x={seg.x}
                        y={0}
                        width={seg.width}
                        height={14}
                        rx={2}
                        className={seg.fillClass}
                      >
                        <title>
                          {t('overview.usageBar.freeTooltip', {
                            provider: seg.label,
                            used: seg.used.toLocaleString('en-US'),
                            unit: freePool.unit,
                            pct: seg.pctOfCapacity,
                          })}
                        </title>
                      </rect>
                    ))}
                </svg>
              </div>

              <div className="grid grid-cols-1 gap-2.5 text-xs tabular-nums sm:grid-cols-2 lg:grid-cols-4">
                {freeSegments.map((seg) => (
                  <div
                    key={seg.providerId}
                    className="flex items-center justify-between gap-2 min-w-0 rounded-lg border border-border bg-track/70 px-2.5 py-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`size-2.5 rounded-xs shrink-0 ${seg.swatchClass}`}
                        aria-hidden="true"
                      />
                      <span className="font-semibold text-foreground truncate">{seg.label}</span>
                    </div>
                    <span className="text-muted-foreground shrink-0">
                      <strong className="font-semibold text-foreground">
                        {formatCompactTokens(seg.used)} {freePool.unit}
                      </strong>{' '}
                      {seg.pctOfCapacity}%
                    </span>
                  </div>
                ))}
              </div>
              {freePool.otherUnitCount && freePool.otherUnitCount > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('overview.usageBar.otherUnitsNote', { count: freePool.otherUnitCount })}
                </p>
              ) : null}
            </>
          ) : (
            <div className="space-y-2">
              <div
                aria-hidden="true"
                className="h-3.5 w-full rounded-full border border-dashed border-input bg-track/60"
              />
              <p className="text-xs text-muted-foreground">{t('overview.usageBar.freeEmpty')}</p>
            </div>
          )
        ) : usage.state === 'loading' && !summary ? (
          <div className="space-y-2">
            <div
              aria-hidden="true"
              className="h-3.5 w-full rounded-full border border-dashed border-input bg-muted/60"
            />
            <p className="text-xs text-muted-foreground">{t('overview.providerBar.loading')}</p>
          </div>
        ) : usage.state === 'denied' && !summary ? (
          <Alert variant="destructive">
            <AlertTitle>{t('overview.shadcn.usageDeniedTitle')}</AlertTitle>
            <AlertDescription>{t('overview.providerBar.deniedDesc')}</AlertDescription>
          </Alert>
        ) : usage.state === 'unavailable' && !summary ? (
          <Alert variant="destructive">
            <AlertTitle>{t('overview.shadcn.usageUnavailableTitle')}</AlertTitle>
            <AlertDescription>{t('overview.shadcn.usageUnavailableDesc')}</AlertDescription>
          </Alert>
        ) : summary && summary.segments.length > 0 ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs tabular-nums">
              <span className="text-muted-foreground">
                {t('overview.usageBar.summaryAllLabel')}
              </span>
              <strong className="font-semibold text-foreground">
                {t('overview.usageBar.summaryAllValue', {
                  tokens: formatCompactTokens(summary.totalTokens),
                  requests: summary.totalRequests.toLocaleString('en-US'),
                })}
              </strong>
            </div>

            {/* CSP-strict horizontal stacked bar: pure SVG geometry + Tailwind fill classes (zero style="") */}
            <div className="overflow-hidden rounded-full bg-track">
              <svg
                viewBox={`0 0 ${STACKED_BAR_VIEWBOX_WIDTH} 14`}
                preserveAspectRatio="none"
                className="block h-3.5 w-full"
                role="img"
                aria-label={t('overview.providerBar.aria', {
                  tokens: summary.totalTokens.toLocaleString('en-US'),
                })}
              >
                {summary.segments.map((seg) => (
                  <rect
                    key={seg.providerId}
                    x={seg.x}
                    y={0}
                    width={seg.width}
                    height={14}
                    rx={2}
                    className={seg.fillClass}
                  >
                    <title>
                      {t('overview.providerBar.tooltip', {
                        provider: seg.label,
                        tokens: seg.totalTokens.toLocaleString('en-US'),
                        requests: seg.requestCount,
                      })}
                    </title>
                  </rect>
                ))}
              </svg>
            </div>

            {/* Compact legend items with Free vs Pay-as-you-go badges */}
            <div className="grid grid-cols-1 gap-2.5 text-xs tabular-nums sm:grid-cols-2 lg:grid-cols-4">
              {summary.segments.map((seg) => (
                <div
                  key={seg.providerId}
                  className="flex items-center justify-between gap-2 min-w-0 rounded-lg border border-border bg-track/70 px-2.5 py-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`size-2.5 rounded-xs shrink-0 ${seg.swatchClass}`}
                      aria-hidden="true"
                    />
                    <span className="font-semibold text-foreground truncate">{seg.label}</span>
                    <span
                      className={
                        seg.isFreeTier
                          ? 'rounded-full bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold text-brand shrink-0'
                          : 'rounded-full border border-border bg-card px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground shrink-0'
                      }
                    >
                      {seg.isFreeTier
                        ? t('overview.usageBar.badgeFree')
                        : t('overview.usageBar.badgePayg')}
                    </span>
                  </div>
                  <span className="text-muted-foreground shrink-0">
                    <strong className="font-semibold text-foreground">
                      {formatCompactTokens(seg.totalTokens)}
                    </strong>{' '}
                    {Math.round(seg.sharePct)}%
                  </span>
                </div>
              ))}
            </div>

            {summary.excludedMissingRecords > 0 ? (
              <p className="text-xs text-muted-foreground">
                {summary.excludedMissingRecords}{' '}
                {summary.excludedMissingRecords === 1
                  ? t('overview.providerBar.excludedShadcnSingular')
                  : t('overview.providerBar.excludedShadcnPlural')}
              </p>
            ) : null}

            <div className="sm:hidden">
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-center min-h-11"
                onClick={onOpenHistory}
              >
                {t('overview.shadcn.openHistory')}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </>
        ) : (
          <div className="space-y-2">
            <div
              aria-hidden="true"
              className="h-3.5 w-full rounded-full border border-dashed border-input bg-muted/40"
            />
            <p className="text-xs text-muted-foreground">
              {t('overview.providerBar.empty')}
              {summary && summary.excludedMissingRecords > 0
                ? ` ${t(
                    summary.excludedMissingRecords === 1
                      ? 'overview.providerBar.missingUsageNoteSingular'
                      : 'overview.providerBar.missingUsageNotePlural',
                    { count: summary.excludedMissingRecords },
                  )}`
                : ''}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
