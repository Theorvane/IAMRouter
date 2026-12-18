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
  const summary = usage.state === 'ready' ? buildProviderUsageSummary(usage.data) : null;

  return (
    <Card className="gap-3.5 py-4 sm:gap-5 sm:py-6">
      <CardHeader className="flex flex-col gap-2 border-b px-4 pb-3.5 sm:grid sm:gap-3 sm:px-6 sm:pb-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <CardTitle className="text-base">Token usage by provider</CardTitle>
            <Badge variant="secondary" className="text-[11px] sm:text-xs">
              Current page
            </Badge>
            <Badge variant="outline" className="text-[11px] sm:text-xs">
              Quota cap: Pending API
            </Badge>
          </div>
          <CardDescription className="text-xs sm:text-sm">
            Stacked token share across actual inference providers on this page.
          </CardDescription>
        </div>
        <CardAction className="hidden sm:block sm:self-auto">
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 md:min-h-9"
            onClick={onOpenHistory}
          >
            Open history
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
            <p className="text-xs text-muted-foreground">Loading provider token breakdown…</p>
          </div>
        ) : usage.state === 'denied' ? (
          <Alert variant="destructive">
            <AlertTitle>Usage access denied (HTTP 403)</AlertTitle>
            <AlertDescription>
              Reading per-provider token usage requires usage:Read* permission.
            </AlertDescription>
          </Alert>
        ) : usage.state === 'unavailable' ? (
          <Alert variant="destructive">
            <AlertTitle>Usage unavailable</AlertTitle>
            <AlertDescription>GET /management/v1/usage could not be reached.</AlertDescription>
          </Alert>
        ) : summary && summary.segments.length > 0 ? (
          <>
            {/* FreeLLMAPI-inspired header telemetry line */}
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs tabular-nums">
              <span className="text-muted-foreground">
                <span className="font-semibold text-foreground">
                  {summary.totalTokens.toLocaleString('en-US')}
                </span>{' '}
                observed tokens
                <span className="mx-1.5">·</span>
                <span className="font-medium text-foreground">{summary.segments.length}</span>{' '}
                {summary.segments.length === 1 ? 'provider' : 'providers'}
                <span className="mx-1.5">·</span>
                {summary.reportedRecords}{' '}
                {summary.reportedRecords === 1 ? 'reported record' : 'reported records'}
              </span>
              <span className="text-muted-foreground">
                Total available quota:{' '}
                <span className="font-medium text-foreground">Pending API</span>
              </span>
            </div>

            {/* CSP-strict horizontal stacked bar: pure SVG geometry + Tailwind fill classes (zero style="") */}
            <div className="overflow-hidden rounded-full bg-muted">
              <svg
                viewBox={`0 0 ${STACKED_BAR_VIEWBOX_WIDTH} 12`}
                preserveAspectRatio="none"
                className="block h-3 w-full"
                role="img"
                aria-label={`Horizontal stacked token usage by provider: ${summary.segments
                  .map(
                    (seg) =>
                      `${seg.label} ${seg.sharePct}% (${seg.totalTokens.toLocaleString('en-US')} tokens)`,
                  )
                  .join(', ')}`}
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
                      {`${seg.label}: ${seg.totalTokens.toLocaleString('en-US')} tokens (${seg.sharePct}%) · ${seg.promptTokens.toLocaleString('en-US')} prompt + ${seg.completionTokens.toLocaleString('en-US')} completion · ${seg.requestCount} ${seg.requestCount === 1 ? 'request' : 'requests'}`}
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
                        {seg.requestCount} {seg.requestCount === 1 ? 'req' : 'reqs'}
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
                  ? 'additional record on this page has missing token usage and is excluded from bar proportions.'
                  : 'additional records on this page have missing token usage and are excluded from bar proportions.'}
              </p>
            ) : null}

            <div className="sm:hidden">
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-center min-h-11"
                onClick={onOpenHistory}
              >
                Open history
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
              No reported token usage on the current page yet.
              {summary && summary.excludedMissingRecords > 0
                ? ` (${summary.excludedMissingRecords} ${summary.excludedMissingRecords === 1 ? 'record has' : 'records have'} missing usage.)`
                : ''}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
