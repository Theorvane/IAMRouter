import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import {
  type OverviewAccountInput,
  summarizeProviderAccounts,
  summarizeRoutes,
} from '../../overview-dashboard-model.ts';
import { readOwnedConfiguration } from '../../owned-configuration-client.ts';
import {
  type OverviewAccountsKpiState,
  OverviewKpiStrip,
  type OverviewRoutingKpiState,
} from '../components/OverviewKpiStrip.tsx';
import { OverviewPulseCards, type OverviewRoutesState } from '../components/OverviewPulseCards.tsx';
import { UsageQuotaHeroCard } from '../components/UsageQuotaHeroCard.tsx';
import { Button } from '../ds/button.tsx';
import { PageHeader } from '../ds/page-header.tsx';
import { useI18n } from '../lib/preferences.tsx';
import type { OverviewSummaryViewPayload } from '../lib/quota-types.ts';

export type ShadcnNavView =
  | 'overview'
  | 'models'
  | 'history'
  | 'tokens'
  | 'iam'
  | 'account'
  | 'settings'
  | 'routing'
  | 'providers'
  | 'playground';

export interface OverviewViewProps {
  readonly request: CatalogRequest;
  readonly onNavigate: (view: ShadcnNavView) => void;
  readonly onUnauthenticated: () => void;
  /** Fail-closed: provider accounts and the add-provider action are admin-only. */
  readonly isAdmin?: boolean;
  readonly providerAccountsEnabled?: boolean;
  readonly jevChoiceEnabled?: boolean;
  readonly jevChoiceOrigin?: string | undefined;
  /** Whether the Routing view is visible to this principal (quick-jump link). */
  readonly routingVisible?: boolean;
}

type RoutingLoad =
  | { readonly state: 'loading' }
  | { readonly state: 'unavailable' }
  | {
      readonly state: 'ready';
      readonly published: boolean;
      readonly revision: number | null;
      readonly routes: ReturnType<typeof summarizeRoutes>;
    };

/**
 * Deduplicated Overview (#1194): a 4-KPI strip, one token-usage & free-quota hero card,
 * and a two-column operational pulse (routes, recent events). Token usage appears once.
 */
export function OverviewView({
  request,
  onNavigate,
  onUnauthenticated,
  isAdmin = false,
  providerAccountsEnabled = false,
  jevChoiceEnabled = false,
  jevChoiceOrigin,
  routingVisible = false,
}: OverviewViewProps) {
  const { t } = useI18n();
  const [overview, setOverview] = useState<OverviewSummaryViewPayload | null>(null);
  const [overviewState, setOverviewState] = useState<'loading' | 'ready' | 'unavailable'>(
    'loading',
  );
  const [accounts, setAccounts] = useState<OverviewAccountsKpiState>({ state: 'loading' });
  const [routing, setRouting] = useState<RoutingLoad>({ state: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const canReadAccounts = isAdmin && providerAccountsEnabled;

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    void reloadKey;

    void request('/management/v1/overview', { cache: 'no-store' })
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401) {
          active = false;
          setOverview(null);
          setOverviewState('unavailable');
          onUnauthenticated();
          return;
        }
        if (!res.ok) {
          setOverview(null);
          setOverviewState('unavailable');
          return;
        }
        const body = (await res.json()) as unknown;
        if (
          active &&
          body &&
          typeof body === 'object' &&
          'kpis' in body &&
          'quota' in body &&
          'scope' in body
        ) {
          setOverview(body as OverviewSummaryViewPayload);
          setOverviewState('ready');
        } else if (active) {
          setOverview(null);
          setOverviewState('unavailable');
        }
      })
      .catch(() => {
        if (active) {
          setOverview(null);
          setOverviewState('unavailable');
        }
      });

    if (canReadAccounts) {
      void request('/management/v1/provider-accounts', { cache: 'no-store' })
        .then(async (res) => {
          if (!active) return;
          if (res.status === 401) {
            active = false;
            onUnauthenticated();
            return;
          }
          if (!res.ok) {
            setAccounts({ state: 'unavailable' });
            return;
          }
          const body = (await res.json()) as { data?: unknown };
          if (!active) return;
          if (Array.isArray(body.data)) {
            const rows = body.data.filter(
              (row): row is OverviewAccountInput =>
                typeof row === 'object' && row !== null && 'enabled' in row,
            );
            setAccounts({ state: 'ready', data: summarizeProviderAccounts(rows) });
          } else {
            setAccounts({ state: 'unavailable' });
          }
        })
        .catch(() => {
          if (active) setAccounts({ state: 'unavailable' });
        });
    }

    void readOwnedConfiguration(request, null, abort.signal).then(async (res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      if (res.state !== 'ready') {
        setRouting({ state: 'unavailable' });
        return;
      }
      const revision = res.data.publication.revision;
      if (revision === null) {
        setRouting({
          state: 'ready',
          published: false,
          revision: null,
          routes: summarizeRoutes([]),
        });
        return;
      }
      const published = await readOwnedConfiguration(request, revision, abort.signal);
      if (!active) return;
      if (published.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      setRouting(
        published.state === 'ready'
          ? {
              state: 'ready',
              published: true,
              revision,
              routes: summarizeRoutes(published.data.configuration?.routes ?? []),
            }
          : { state: 'unavailable' },
      );
    });

    return () => {
      active = false;
      abort.abort();
    };
  }, [request, onUnauthenticated, canReadAccounts, reloadKey]);

  const routingKpi: OverviewRoutingKpiState =
    routing.state === 'ready'
      ? {
          state: 'ready',
          published: routing.published,
          routeCount: routing.routes.total,
          jevRouteCount: routing.routes.jevRoutes,
          jevConfigured: jevChoiceEnabled,
          jevOrigin: jevChoiceOrigin,
        }
      : routing;
  const routesState: OverviewRoutesState =
    routing.state === 'ready'
      ? {
          state: 'ready',
          total: routing.routes.total,
          rows: routing.routes.rows,
          revision: routing.revision,
        }
      : routing;

  return (
    <section aria-label={t('nav.overview.label')} className="flex flex-col gap-4">
      <PageHeader
        eyebrow={t('nav.group.overview')}
        title={t('nav.overview.label')}
        description={t('overview.v2.subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={reload}>
              {t('overview.v2.refresh')}
            </Button>
            {isAdmin ? (
              <Button size="sm" onClick={() => onNavigate('providers')}>
                {t('overview.v2.addProvider')}
              </Button>
            ) : null}
          </div>
        }
      />

      <OverviewKpiStrip
        overview={overview}
        overviewState={overviewState}
        accounts={canReadAccounts ? accounts : { state: 'restricted' }}
        routing={routingKpi}
      />

      <UsageQuotaHeroCard overview={overview} overviewState={overviewState} />

      <OverviewPulseCards
        routes={routesState}
        jevConfigured={jevChoiceEnabled}
        overview={overview}
        onOpenRouting={routingVisible ? () => onNavigate('routing') : undefined}
        onOpenHistory={() => onNavigate('history')}
      />
    </section>
  );
}
