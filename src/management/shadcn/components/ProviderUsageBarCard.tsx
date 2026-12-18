import { ArrowRight } from 'lucide-react';
import type { UsageRecord } from '../../../usage/record-usage.ts';
import { Badge } from '../ds/badge.tsx';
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
  buildProviderUsageSummary,
  formatCompactTokens,
  STACKED_BAR_VIEWBOX_WIDTH,
} from '../lib/provider-usage.ts';

export type ProviderUsageState =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly data: readonly UsageRecord[] }
  | { readonly state: 'denied' | 'unavailable' };

export interface ProviderUsageBarCardProps {
  readonly usage: ProviderUsageState;
  readonly onOpenHistory: () => void;
}

export function ProviderUsageBarCard({ usage, onOpenHistory }: ProviderUsageBarCardProps) {
  const { t } = useI18n();
  const summary = usage.state === 'ready' ? buildProviderUsageSummary(usage.data) : null;

  return (
    <Card className="gap-3.5 py-4 sm:gap-5 sm:py-6">
      <CardHeader className="flex flex-col gap-2 border-b px-4 pb-3.5 sm:grid sm:gap-3 sm:px-6 sm:pb-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <CardTitle className="text-base">{t('overview.providerBar.shadcnTitle')}</CardTitle>
            <Badge variant="secondary" className="text-[11px] sm:text-xs">
              {t('overview.currentPageBadge')}
            </Badge>
            <Badge variant="outline" className="text-[11px] sm:text-xs">
              {t('overview.providerBar.quotaCapPending')}
            </Badge>
          </div>
          <CardDescription className="text-xs sm:text-sm">
            {t('overview.providerBar.shadcnSubtitle')}
          </CardDescription>
        </div>
        <CardAction className="hidden sm:block sm:self-auto">
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 md:min-h-9"
            onClick={onOpenHistory}
          >
            {t('overview.shadcn.openHistory')}
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-3 px-4 sm:gap-4 sm:px-6">
        {usage.state === 'loading' ? (
          <div className="space-y-2">
            <div
              aria-hidden="true"
              className="h-3 w-full rounded-full border border-dashed border-input bg-muted/60"
            />
            <p className="text-xs text-muted-foreground">{t('overview.providerBar.loading')}</p>
          </div>
        ) : usage.state === 'denied' ? (
          <Alert variant="destructive">
            <AlertTitle>{t('overview.shadcn.usageDeniedTitle')}</AlertTitle>
            <AlertDescription>{t('overview.providerBar.deniedDesc')}</AlertDescription>
          </Alert>
        ) : usage.state === 'unavailable' ? (
          <Alert variant="destructive">
            <AlertTitle>{t('overview.shadcn.usageUnavailableTitle')}</AlertTitle>
            <AlertDescription>{t('overview.shadcn.usageUnavailableDesc')}</AlertDescription>
          </Alert>
        ) : summary && summary.segments.length > 0 ? (
          <>
            {/* FreeLLMAPI-inspired header telemetry line */}
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs tabular-nums">
              <span className="text-muted-foreground">
                <span className="font-semibold text-foreground">
                  {summary.totalTokens.toLocaleString('en-US')}
                </span>{' '}
                {t('overview.providerBar.observedTokensLabel')}
                <span className="mx-1.5">·</span>
                <span className="font-medium text-foreground">{summary.segments.length}</span>{' '}
                {summary.segments.length === 1
                  ? t('overview.providerBar.providerSingular')
                  : t('overview.providerBar.providerPlural')}
                <span className="mx-1.5">·</span>
                {summary.reportedRecords}{' '}
                {summary.reportedRecords === 1
                  ? t('overview.providerBar.reportedRecordSingular')
                  : t('overview.providerBar.reportedRecordPlural')}
              </span>
              <span className="text-muted-foreground">
                {t('overview.providerBar.totalAvailableQuota')}{' '}
                <span className="font-medium text-foreground">
                  {t('overview.providerBar.pendingApi')}
                </span>
              </span>
            </div>

            {/* CSP-strict horizontal stacked bar: pure SVG geometry + Tailwind fill classes (zero style="") */}
            <div className="overflow-hidden rounded-full bg-muted">
              <svg
                viewBox={`0 0 ${STACKED_BAR_VIEWBOX_WIDTH} 12`}
                preserveAspectRatio="none"
                className="block h-3 w-full"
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
                    height={12}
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

            {/* FreeLLMAPI-inspired compact multi-column provider legend */}
            <div className="grid grid-cols-2 gap-2 text-xs tabular-nums lg:grid-cols-4 lg:gap-x-4">
              {summary.segments.map((seg) => (
                <div
                  key={seg.providerId}
                  className="flex items-center gap-2 min-w-0 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2"
                >
                  <span
                    className={`size-2.5 rounded-sm shrink-0 ${seg.swatchClass}`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground truncate">{seg.label}</span>
                      <span className="font-mono text-foreground shrink-0">
                        {formatCompactTokens(seg.totalTokens)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-muted-foreground">
                      <span className="truncate">
                        {seg.requestCount}{' '}
                        {seg.requestCount === 1
                          ? t('overview.providerBar.reqSingular')
                          : t('overview.providerBar.reqPlural')}
                      </span>
                      <span className="font-mono shrink-0">{seg.sharePct}%</span>
                    </div>
                  </div>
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
              className="h-3 w-full rounded-full border border-dashed border-input bg-muted/40"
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
