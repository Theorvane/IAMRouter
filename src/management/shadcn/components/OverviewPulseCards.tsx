import type * as React from 'react';
import {
  buildRecentEvents,
  type OverviewRouteSummary,
  relativeAgo,
} from '../../overview-dashboard-model.ts';
import { Card } from '../ds/card.tsx';
import { useI18n } from '../lib/preferences.tsx';
import type { OverviewSummaryViewPayload } from '../lib/quota-types.ts';
import {
  Pill,
  quotaResetLabel,
  SectionHead,
  strategyLabel,
  type Translate,
} from './overview-ui.tsx';

export type OverviewRoutesState =
  | { readonly state: 'loading' }
  | { readonly state: 'unavailable' }
  | {
      readonly state: 'ready';
      readonly total: number;
      readonly rows: readonly OverviewRouteSummary[];
      /** Published revision, or null when nothing is published. */
      readonly revision?: number | null;
    };

export interface OverviewPulseCardsProps {
  readonly routes: OverviewRoutesState;
  readonly jevConfigured: boolean;
  readonly overview: OverviewSummaryViewPayload | null;
  readonly nowMs?: number;
  readonly onOpenRouting?: (() => void) | undefined;
  readonly onOpenHistory: () => void;
}

function MiniItem({
  main,
  sub,
  pill,
}: {
  readonly main: string;
  readonly sub: string;
  readonly pill: React.ReactNode;
}) {
  return (
    <li className="flex items-center justify-between gap-2.5 rounded-lg border bg-card px-2.5 py-2 text-xs">
      <div className="flex min-w-0 flex-col">
        <span className="font-semibold text-foreground">{main}</span>
        <span className="mt-0.5 font-mono text-[11px] break-words text-muted-foreground">
          {sub}
        </span>
      </div>
      {pill}
    </li>
  );
}

function LinkButton({ label, onClick }: { readonly label: string; readonly onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-sm text-xs font-medium text-highlight-ink outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {label}
    </button>
  );
}

function ago(at: number, now: number, t: Translate): string {
  const { unit, value } = relativeAgo(at, now);
  if (unit === 's') return t('overview.v2.events.agoS', { n: value });
  if (unit === 'm') return t('overview.v2.events.agoM', { n: value });
  if (unit === 'h') return t('overview.v2.events.agoH', { n: value });
  return t('overview.v2.events.agoD', { n: value });
}

/** Row 3 of the deduplicated Overview: routes and recent alerts, with no usage figures. */
export function OverviewPulseCards({
  routes,
  jevConfigured,
  overview,
  nowMs,
  onOpenRouting,
  onOpenHistory,
}: OverviewPulseCardsProps) {
  const { t } = useI18n();
  const now = nowMs ?? overview?.observedAt ?? Date.now();
  const quotas = overview?.scope === 'self' ? [] : (overview?.providerQuotas ?? []);
  const events = buildRecentEvents({
    quotas,
    activity: overview?.recentActivity ?? [],
    nowMs: now,
  });
  const quotaByKey = new Map(quotas.map((q) => [`quota:${q.accountId}`, q]));

  const publicationNote =
    routes.state === 'ready' ? (
      <p className="text-xs text-muted-foreground">
        {routes.revision === undefined || routes.revision === null
          ? t('common.unpublished')
          : t('overview.routing.publishedRev', { revision: routes.revision })}{' '}
        · {t('overview.publicationNotActivation')}
      </p>
    ) : null;

  const routesBody =
    routes.state === 'unavailable' ? (
      <p className="text-xs text-muted-foreground">{t('overview.v2.routes.unavailable')}</p>
    ) : routes.state === 'loading' ? (
      <p className="text-xs text-muted-foreground">{t('overview.v2.routes.loading')}</p>
    ) : routes.rows.length === 0 ? (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">{t('overview.v2.routes.empty')}</p>
        {publicationNote}
      </div>
    ) : (
      <div className="flex flex-col gap-2">
        <ul className="flex flex-col gap-2">
          {routes.rows.map((row) => (
            <MiniItem
              key={row.alias}
              main={`${row.alias} · ${strategyLabel(row.strategy, t)}`}
              sub={
                row.chain.length > 0 ? row.chain.join(' → ') : t('overview.v2.routes.noCandidates')
              }
              pill={
                row.jev ? (
                  jevConfigured ? (
                    <Pill tone="accent">{t('overview.v2.routes.pillJev')}</Pill>
                  ) : (
                    <Pill tone="warn">{t('overview.v2.routes.pillJevPending')}</Pill>
                  )
                ) : (
                  <Pill tone="ok">{t('overview.v2.routes.pillPublished')}</Pill>
                )
              }
            />
          ))}
        </ul>
        {publicationNote}
        {routes.total > routes.rows.length ? (
          <p className="text-xs text-muted-foreground">
            {t('overview.v2.routes.more', { count: routes.total - routes.rows.length })}
          </p>
        ) : null}
      </div>
    );

  const eventsBody =
    events.length === 0 ? (
      <p className="text-xs text-muted-foreground">
        {overview ? t('overview.v2.events.empty') : t('overview.v2.kpi.loading')}
      </p>
    ) : (
      <ul className="flex flex-col gap-2">
        {events.map((event) => {
          if (event.kind === 'request-failed') {
            const when = ago(event.occurredAt, now, t);
            return (
              <MiniItem
                key={event.key}
                main={t('overview.v2.events.requestFailed', { model: event.modelAlias })}
                sub={event.latencyMs === null ? when : `${when} · ${event.latencyMs} ms`}
                pill={<Pill tone="danger">{t('overview.v2.events.pillFailed')}</Pill>}
              />
            );
          }
          const row = quotaByKey.get(event.key);
          const sub = row ? quotaResetLabel(row, now, t) : '';
          return event.kind === 'quota-cooldown' ? (
            <MiniItem
              key={event.key}
              main={t('overview.v2.events.quotaCooldown', { label: event.label })}
              sub={sub}
              pill={<Pill tone="danger">{t('overview.v2.events.pillCooldown')}</Pill>}
            />
          ) : event.kind === 'quota-exhausted' ? (
            <MiniItem
              key={event.key}
              main={t('overview.v2.events.quotaExhausted', { label: event.label })}
              sub={sub}
              pill={<Pill tone="danger">{t('overview.v2.events.pillExhausted')}</Pill>}
            />
          ) : (
            <MiniItem
              key={event.key}
              main={t('overview.v2.events.quotaNear', { label: event.label, pct: event.usedPct })}
              sub={sub}
              pill={<Pill tone="warn">{t('overview.v2.events.pillWarn')}</Pill>}
            />
          );
        })}
      </ul>
    );

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <Card className="gap-2.5 px-4 py-4 sm:px-5" data-ov2="routes">
        <SectionHead
          title={t('overview.v2.routes.title')}
          sub={t('overview.v2.routes.sub')}
          action={
            onOpenRouting ? (
              <LinkButton label={t('overview.v2.routes.open')} onClick={onOpenRouting} />
            ) : null
          }
        />
        {routesBody}
      </Card>
      <Card className="gap-2.5 px-4 py-4 sm:px-5" data-ov2="events">
        <SectionHead
          title={t('overview.v2.events.title')}
          sub={t('overview.v2.events.sub')}
          action={<LinkButton label={t('overview.v2.events.open')} onClick={onOpenHistory} />}
        />
        {eventsBody}
      </Card>
    </div>
  );
}
