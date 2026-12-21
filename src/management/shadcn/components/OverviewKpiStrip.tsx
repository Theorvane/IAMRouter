import type * as React from 'react';
import {
  formatCompact,
  type OverviewAccountSummary,
  resolveRoutingState,
  summarizeFreePool,
} from '../../overview-dashboard-model.ts';
import { useI18n } from '../lib/preferences.tsx';
import type { OverviewSummaryViewPayload } from '../lib/quota-types.ts';
import { Pill } from './overview-ui.tsx';

export type OverviewAccountsKpiState =
  | { readonly state: 'loading' }
  | { readonly state: 'restricted' }
  | { readonly state: 'unavailable' }
  | { readonly state: 'ready'; readonly data: OverviewAccountSummary };

export type OverviewRoutingKpiState =
  | { readonly state: 'loading' }
  | { readonly state: 'unavailable' }
  | {
      readonly state: 'ready';
      readonly published: boolean;
      readonly routeCount: number;
      readonly jevRouteCount: number;
      readonly jevConfigured: boolean;
      readonly jevOrigin?: string | undefined;
    };

export interface OverviewKpiStripProps {
  readonly overview: OverviewSummaryViewPayload | null;
  readonly overviewState?: 'loading' | 'ready' | 'unavailable';
  readonly accounts: OverviewAccountsKpiState;
  readonly routing: OverviewRoutingKpiState;
}

function KpiTile({
  id,
  label,
  value,
  badge,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly badge?: React.ReactNode;
  readonly children?: React.ReactNode;
}) {
  return (
    <article
      data-ov2-kpi={id}
      className="flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card px-4 py-3.5 text-card-foreground shadow-sm"
    >
      <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        {label}
      </span>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-mono text-[22px] font-bold tracking-tight tabular-nums text-foreground">
          {value}
        </span>
        {badge}
      </div>
      {children}
    </article>
  );
}

function Meta({ children }: { readonly children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground tabular-nums">{children}</p>;
}

function hostOf(origin: string | undefined): string | undefined {
  if (!origin) return undefined;
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** Row 1 of the deduplicated Overview: numbers and status pills only, no charts. */
export function OverviewKpiStrip({
  overview,
  overviewState,
  accounts,
  routing,
}: OverviewKpiStripProps) {
  const { t } = useI18n();
  const state = overviewState ?? (overview ? 'ready' : 'loading');
  const loading = t('overview.v2.kpi.loading');

  const providers =
    accounts.state === 'restricted' ? (
      <KpiTile
        id="providers"
        label={t('overview.v2.kpi.providers')}
        value="—"
        badge={<Pill tone="muted">{t('overview.v2.kpi.providersRestricted')}</Pill>}
      >
        <Meta>{t('overview.v2.kpi.providersRestrictedMeta')}</Meta>
      </KpiTile>
    ) : accounts.state === 'unavailable' ? (
      <KpiTile id="providers" label={t('overview.v2.kpi.providers')} value="—">
        <Meta>{t('overview.v2.kpi.providersUnavailable')}</Meta>
      </KpiTile>
    ) : accounts.state === 'loading' ? (
      <KpiTile id="providers" label={t('overview.v2.kpi.providers')} value={loading} />
    ) : (
      <KpiTile
        id="providers"
        label={t('overview.v2.kpi.providers')}
        value={`${accounts.data.enabled.toLocaleString('en-US')} / ${accounts.data.total.toLocaleString('en-US')}`}
        badge={
          accounts.data.enabled === 0 ? (
            <Pill tone="muted">{t('overview.v2.kpi.providersNone')}</Pill>
          ) : accounts.data.enabled < accounts.data.total ? (
            <Pill tone="warn" dot>
              {t('overview.v2.kpi.providersPartial')}
            </Pill>
          ) : (
            <Pill tone="ok" dot>
              {t('overview.v2.kpi.providersHealthy')}
            </Pill>
          )
        }
      >
        <Meta>
          {t('overview.v2.kpi.providersMeta', {
            limited: accounts.data.quotaLimited.toLocaleString('en-US'),
            unlimited: accounts.data.unlimited.toLocaleString('en-US'),
          })}
        </Meta>
      </KpiTile>
    );

  const w = overview?.kpis.window24h;
  const quota = overview?.quota;
  const quotaLines =
    quota && quota.mode === 'configured' ? (
      <>
        {quota.requestsLimit !== null ? (
          <Meta>
            {t('overview.v2.kpi.requestQuota', {
              used: quota.requestsUsed.toLocaleString('en-US'),
              limit: quota.requestsLimit.toLocaleString('en-US'),
              remaining: (
                quota.requestsRemaining ?? Math.max(0, quota.requestsLimit - quota.requestsUsed)
              ).toLocaleString('en-US'),
            })}
          </Meta>
        ) : null}
        {quota.budgetByCurrency.map((b) => (
          <Meta key={b.currency}>
            {t('overview.v2.kpi.budgetLine', {
              used: b.used,
              limit: b.limit,
              currency: b.currency,
            })}
          </Meta>
        ))}
      </>
    ) : null;
  const requests = !w ? (
    <KpiTile
      id="requests24h"
      label={t('overview.v2.kpi.requests24h')}
      value={state === 'loading' ? loading : '—'}
    >
      {quotaLines}
    </KpiTile>
  ) : (
    <KpiTile
      id="requests24h"
      label={t('overview.v2.kpi.requests24h')}
      value={w.requests.toLocaleString('en-US')}
      badge={
        w.successRatePct === null ? null : (
          <Pill tone={w.successRatePct >= 95 ? 'ok' : w.successRatePct >= 80 ? 'warn' : 'danger'}>
            {t('overview.v2.kpi.successPill', { pct: w.successRatePct })}
          </Pill>
        )
      }
    >
      <Meta>
        {w.requests === 0
          ? t('overview.v2.kpi.requestsNone')
          : w.avgLatencyMs === null
            ? t('overview.v2.kpi.requestsMetaNoLatency', {
                fallbacks: w.fallbackAttempts.toLocaleString('en-US'),
              })
            : t('overview.v2.kpi.requestsMeta', {
                ms: w.avgLatencyMs.toLocaleString('en-US'),
                fallbacks: w.fallbackAttempts.toLocaleString('en-US'),
              })}
      </Meta>
      {quotaLines}
      {w.truncated ? (
        <Meta>
          {t('overview.v2.kpi.requestsPartial', { limit: (2000).toLocaleString('en-US') })}
        </Meta>
      ) : null}
    </KpiTile>
  );

  const pool = summarizeFreePool(overview?.providerUsage?.freePool);
  const free = !overview ? (
    <KpiTile
      id="freeQuota"
      label={t('overview.v2.kpi.freeQuota')}
      value={state === 'loading' ? loading : '—'}
    />
  ) : !pool ? (
    <KpiTile id="freeQuota" label={t('overview.v2.kpi.freeQuota')} value="—">
      <Meta>{t('overview.v2.kpi.freeNone')}</Meta>
    </KpiTile>
  ) : (
    <KpiTile
      id="freeQuota"
      label={t('overview.v2.kpi.freeQuota')}
      value={`${pool.remainingPct}%`}
      badge={
        <Pill tone={pool.remainingPct <= 0 ? 'danger' : pool.remainingPct < 20 ? 'warn' : 'accent'}>
          {t('overview.v2.kpi.freeRemainingPill', {
            amount: formatCompact(pool.remaining),
            unit: pool.unit,
          })}
        </Pill>
      }
    >
      <Meta>
        {t('overview.v2.kpi.freeMeta', {
          used: formatCompact(pool.used),
          capacity: formatCompact(pool.capacity),
          unit: pool.unit,
        })}
      </Meta>
    </KpiTile>
  );

  const routingTile =
    routing.state === 'unavailable' ? (
      <KpiTile id="routing" label={t('overview.v2.kpi.routing')} value="—">
        <Meta>{t('overview.v2.kpi.routingUnavailable')}</Meta>
      </KpiTile>
    ) : routing.state === 'loading' ? (
      <KpiTile id="routing" label={t('overview.v2.kpi.routing')} value={loading} />
    ) : (
      (() => {
        const routingState = resolveRoutingState(routing);
        const host = hostOf(routing.jevOrigin);
        return (
          <KpiTile
            id="routing"
            label={t('overview.v2.kpi.routing')}
            value={
              routingState === 'live'
                ? t('overview.v2.kpi.routingLive')
                : routingState === 'configured'
                  ? t('overview.v2.kpi.routingConfigured')
                  : t('overview.v2.kpi.routingOff')
            }
            badge={
              routing.jevConfigured ? (
                <Pill tone="ok" dot>
                  {t('overview.v2.kpi.routingJevConnected')}
                </Pill>
              ) : (
                <Pill tone="muted">{t('overview.v2.kpi.routingJevOff')}</Pill>
              )
            }
          >
            <Meta>
              {routing.jevConfigured && host
                ? t('overview.v2.kpi.routingMetaJev', { count: routing.routeCount, origin: host })
                : t('overview.v2.kpi.routingMeta', { count: routing.routeCount })}
            </Meta>
          </KpiTile>
        );
      })()
    );

  return (
    <section
      aria-label={t('overview.v2.kpiAria')}
      data-ov2="kpis"
      className="grid grid-cols-1 gap-3 min-[481px]:grid-cols-2 lg:grid-cols-4"
    >
      {providers}
      {requests}
      {free}
      {routingTile}
    </section>
  );
}
