import { useState } from 'react';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../ds/card.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { formatCompactTokens } from '../lib/provider-usage.ts';
import type { OverviewProviderQuotaRow } from '../lib/quota-types.ts';

export interface RemainingQuotaCardProps {
  readonly quotas: readonly OverviewProviderQuotaRow[];
  readonly observedAtMs?: number | undefined;
}

function formatShortDuration(ms: number): string {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const totalMin = Math.ceil(sec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${Math.ceil(hours / 24)}d`;
}

/**
 * Finalized v5 clean top-to-bottom horizontal bar-list Remaining Quota card.
 * Displays ONLY quota-limited providers (free-tier, account-plan, or user-capped).
 * Zero nested rectangular cards and zero inline style="" attributes (strict CSP).
 */
export function RemainingQuotaCard({ quotas, observedAtMs }: RemainingQuotaCardProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<'all' | 'free'>('all');
  const [sort, setSort] = useState<'low' | 'high'>('low');

  const nowMs = observedAtMs ?? Date.now();
  const freeAccountCount = quotas.filter((q) => q.kind === 'free' || q.kind === 'account').length;
  const visible = quotas
    .filter((q) => filter === 'all' || q.kind === 'free' || q.kind === 'account')
    .sort((a, b) =>
      sort === 'low' ? a.remainingPct - b.remainingPct : b.remainingPct - a.remainingPct,
    );

  const formatResetLabel = (row: OverviewProviderQuotaRow): string => {
    const inCooldown = row.cooldownUntilMs !== null && row.cooldownUntilMs > nowMs;
    const formatResetPart = () => {
      if (inCooldown && (row.resetPolicy === 'midnight_utc' || row.resetPolicy === 'midnight_pt')) {
        return t('overview.remainingQuota.midnightReset');
      }
      const diff = Math.max(1000, row.resetAtMs - nowMs);
      const sec = Math.ceil(diff / 1000);
      if (sec < 60) return t('overview.remainingQuota.resetInSec', { sec });
      const totalMin = Math.ceil(sec / 60);
      if (totalMin < 60) return t('overview.remainingQuota.resetInMin', { min: totalMin });
      const hours = Math.floor(totalMin / 60);
      const mins = totalMin % 60;
      if (hours < 48) {
        return t('overview.remainingQuota.resetInHourMin', { hours, min: mins });
      }
      return t('overview.remainingQuota.resetInDays', { days: Math.ceil(hours / 24) });
    };
    const resetText = formatResetPart();
    if (inCooldown && row.cooldownUntilMs !== null) {
      return t('overview.remainingQuota.cooldownWithReset', {
        cooldown: formatShortDuration(row.cooldownUntilMs - nowMs),
        reset: resetText,
      });
    }
    return resetText;
  };

  return (
    <Card className="gap-3.5 py-4 sm:gap-4 sm:py-6" data-card="remaining-quota">
      <CardHeader className="flex flex-col gap-3 border-b px-4 pb-3.5 sm:flex-row sm:items-start sm:justify-between sm:px-6 sm:pb-4">
        <div className="space-y-1">
          <CardTitle className="text-base">{t('overview.remainingQuota.title')}</CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            {t('overview.remainingQuota.subtitle')}
          </CardDescription>
        </div>
        <CardAction className="flex flex-wrap items-center gap-2 sm:self-auto">
          <fieldset
            aria-label={t('overview.remainingQuota.filterAria')}
            className="m-0 inline-flex w-fit items-center rounded-lg border border-border bg-muted p-[3px] text-muted-foreground"
          >
            {(
              [
                {
                  value: 'all',
                  label: t('overview.remainingQuota.filterAll', { count: quotas.length }),
                },
                {
                  value: 'free',
                  label: t('overview.remainingQuota.filterFree', { count: freeAccountCount }),
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={filter === opt.value}
                onClick={() => setFilter(opt.value)}
                className={
                  filter === opt.value
                    ? 'inline-flex h-7 items-center rounded-md bg-background px-2.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                    : 'inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                }
              >
                {opt.label}
              </button>
            ))}
          </fieldset>
          <fieldset
            aria-label={t('overview.remainingQuota.sortAria')}
            className="m-0 inline-flex w-fit items-center rounded-lg border border-border bg-muted p-[3px] text-muted-foreground"
          >
            {(
              [
                { value: 'low', label: t('overview.remainingQuota.sortLow') },
                { value: 'high', label: t('overview.remainingQuota.sortHigh') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={sort === opt.value}
                onClick={() => setSort(opt.value)}
                className={
                  sort === opt.value
                    ? 'inline-flex h-7 items-center rounded-md bg-background px-2.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                    : 'inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                }
              >
                {opt.label}
              </button>
            ))}
          </fieldset>
        </CardAction>
      </CardHeader>

      <CardContent className="px-4 sm:px-6">
        {visible.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            {quotas.length === 0
              ? t('overview.remainingQuota.empty')
              : t('overview.remainingQuota.emptyFiltered')}
          </p>
        ) : (
          <div className="flex flex-col divide-y divide-border/60" data-slot="quota-bar-list">
            {visible.map((row) => {
              const pct = Math.min(100, Math.max(0, row.remainingPct));
              const inCooldown = row.cooldownUntilMs !== null && row.cooldownUntilMs > nowMs;
              const statusBadgeClass =
                row.status === 'out'
                  ? 'bg-rose-500/15 text-rose-800 dark:text-rose-300'
                  : row.status === 'warn'
                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300';
              const fillClass =
                row.status === 'out'
                  ? 'fill-rose-500'
                  : row.status === 'warn'
                    ? 'fill-amber-500'
                    : 'fill-emerald-500';
              const numClass =
                row.status === 'out'
                  ? 'text-rose-800 dark:text-rose-300'
                  : row.status === 'warn'
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-emerald-800 dark:text-emerald-300';
              const statusText =
                row.status === 'out'
                  ? inCooldown
                    ? t('overview.remainingQuota.statusOut')
                    : t('overview.remainingQuota.statusExhausted')
                  : row.status === 'warn'
                    ? t('overview.remainingQuota.statusWarn')
                    : t('overview.remainingQuota.statusOk');

              return (
                <div
                  key={row.accountId}
                  data-quota-row={row.accountId}
                  className="grid grid-cols-1 items-center gap-2.5 py-3 first:pt-0.5 last:pb-0.5 sm:grid-cols-[minmax(175px,1.35fr)_minmax(130px,2fr)_minmax(150px,auto)] sm:gap-3.5"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-foreground">
                      <span className="truncate">{row.label}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-bold whitespace-nowrap ${statusBadgeClass}`}
                      >
                        {statusText}
                      </span>
                    </div>
                    <span className="truncate font-mono text-[11.5px] text-muted-foreground">
                      {row.accountId}
                    </span>
                  </div>

                  <div className="flex flex-col gap-1">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-track">
                      <svg
                        viewBox="0 0 1000 8"
                        preserveAspectRatio="none"
                        className="block h-2 w-full"
                        role="img"
                        aria-label={t('overview.remainingQuota.barAria', {
                          label: row.label,
                          remaining: formatCompactTokens(row.remaining),
                          limit: formatCompactTokens(row.limit),
                          unit: row.unit,
                          pct,
                        })}
                      >
                        {pct > 0 ? (
                          <rect
                            x={0}
                            y={0}
                            width={Math.round(pct * 10)}
                            height={8}
                            rx={4}
                            className={fillClass}
                          />
                        ) : null}
                      </svg>
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {formatResetLabel(row)}
                    </span>
                  </div>

                  <div
                    className={`text-right text-xs font-bold tabular-nums whitespace-nowrap ${numClass}`}
                  >
                    {formatCompactTokens(row.remaining)} / {formatCompactTokens(row.limit)}{' '}
                    {row.unit}
                    <span className="block text-[11px] font-medium text-muted-foreground">
                      {t('overview.remainingQuota.pctRemaining', { pct })}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
