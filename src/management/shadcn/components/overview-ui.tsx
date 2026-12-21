import type * as React from 'react';
import type { TranslationKey, TranslationVars } from '../../i18n/index.ts';
import type { OverviewQuotaRowInput, OverviewSeriesSlot } from '../../overview-dashboard-model.ts';
import { cn } from '../lib/utils.ts';

export type Translate = (key: TranslationKey, vars?: TranslationVars) => string;
export type PillTone = 'ok' | 'warn' | 'danger' | 'accent' | 'muted';

const PILL_TONE: Record<PillTone, string> = {
  ok: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  warn: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400',
  danger: 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-400',
  accent: 'bg-highlight-soft text-highlight-ink',
  muted: 'bg-muted text-muted-foreground',
};

/** Small status pill (neutral surfaces, purple only for accent highlights). */
export function Pill({
  tone,
  dot = false,
  children,
}: {
  readonly tone: PillTone;
  readonly dot?: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold',
        PILL_TONE[tone],
      )}
    >
      {dot ? <span aria-hidden="true" className="size-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  );
}

const SLOT_FILL: Record<string, string> = {
  '1': 'fill-chart-1',
  '2': 'fill-chart-2',
  '3': 'fill-chart-3',
  '4': 'fill-chart-4',
  other: 'fill-chart-5',
};
const SLOT_SWATCH: Record<string, string> = {
  '1': 'bg-chart-1',
  '2': 'bg-chart-2',
  '3': 'bg-chart-3',
  '4': 'bg-chart-4',
  other: 'bg-chart-5',
};

export function slotFillClass(slot: OverviewSeriesSlot): string {
  return SLOT_FILL[String(slot)] ?? SLOT_FILL.other ?? '';
}
export function slotSwatchClass(slot: OverviewSeriesSlot): string {
  return SLOT_SWATCH[String(slot)] ?? SLOT_SWATCH.other ?? '';
}

function shortDuration(ms: number): string {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const totalMin = Math.ceil(sec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${Math.ceil(hours / 24)}d`;
}

/** Reset schedule / cooldown label for one quota-limited provider row. */
export function quotaResetLabel(row: OverviewQuotaRowInput, nowMs: number, t: Translate): string {
  const inCooldown = row.cooldownUntilMs !== null && row.cooldownUntilMs > nowMs;
  let reset: string;
  if (inCooldown && (row.resetPolicy === 'midnight_utc' || row.resetPolicy === 'midnight_pt')) {
    reset = t('overview.remainingQuota.midnightReset');
  } else {
    const sec = Math.ceil(Math.max(1000, row.resetAtMs - nowMs) / 1000);
    const totalMin = Math.ceil(sec / 60);
    const hours = Math.floor(totalMin / 60);
    reset =
      sec < 60
        ? t('overview.remainingQuota.resetInSec', { sec })
        : totalMin < 60
          ? t('overview.remainingQuota.resetInMin', { min: totalMin })
          : hours < 48
            ? t('overview.remainingQuota.resetInHourMin', { hours, min: totalMin % 60 })
            : t('overview.remainingQuota.resetInDays', { days: Math.ceil(hours / 24) });
  }
  if (inCooldown && row.cooldownUntilMs !== null) {
    return t('overview.remainingQuota.cooldownWithReset', {
      cooldown: shortDuration(row.cooldownUntilMs - nowMs),
      reset,
    });
  }
  return reset;
}

export function strategyLabel(strategy: string, t: Translate): string {
  if (strategy === 'jev' || strategy === 'jev-research') return t('overview.v2.strategy.jev');
  if (strategy === 'priority') return t('overview.v2.strategy.priority');
  if (strategy === 'weighted') return t('overview.v2.strategy.weighted');
  if (strategy === 'latency') return t('overview.v2.strategy.latency');
  if (strategy === 'administrator-priority') return t('overview.v2.strategy.adminPriority');
  return strategy;
}

/** Section header shared by the hero and pulse cards. */
export function SectionHead({
  title,
  sub,
  badge,
  action,
}: {
  readonly title: React.ReactNode;
  readonly sub: React.ReactNode;
  readonly badge?: React.ReactNode;
  readonly action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
          {badge}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>
      </div>
      {action}
    </div>
  );
}
