import {
  Activity,
  ArrowRight,
  Cpu,
  CreditCard,
  Gauge,
  History,
  KeyRound,
  Route,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { UsageRecord } from '../../../usage/record-usage.ts';
import {
  type CatalogModel,
  type CatalogRequest,
  createSsoManagementCatalogClient,
} from '../../catalog-client.ts';
import {
  type CurrentPrincipal,
  createCurrentPrincipalClient,
} from '../../current-principal-client.ts';
import {
  type ConfigurationRead,
  readOwnedConfiguration,
} from '../../owned-configuration-client.ts';
import { createSsoUsageClient } from '../../usage-client.ts';
import { ProviderUsageBarCard } from '../components/ProviderUsageBarCard.tsx';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.tsx';
import { Separator } from '../components/ui/separator.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { resolveProviderVisual } from '../lib/provider-usage.ts';

export type ShadcnNavView =
  | 'overview'
  | 'models'
  | 'history'
  | 'tokens'
  | 'iam'
  | 'account'
  | 'settings'
  | 'routing'
  | 'playground';

type SectionResult<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly data: T }
  | { readonly state: 'denied' | 'unavailable' };

export interface OverviewViewProps {
  readonly request: CatalogRequest;
  readonly onNavigate: (view: ShadcnNavView) => void;
  readonly onUnauthenticated: () => void;
}

function sumDecimalCost(
  records: readonly UsageRecord[],
  key: 'estimatedCost' | 'upstreamBilledCost',
  unknownLabel: string,
): string {
  const map = new Map<string, { units: bigint; scale: number }>();
  for (const row of records) {
    const cost = row[key];
    if (!cost) continue;
    const [whole = '0', fraction = ''] = cost.amountDecimal.split('.');
    const units = BigInt(`${whole}${fraction}`);
    const prev = map.get(cost.currency) ?? { units: 0n, scale: 0 };
    const scale = Math.max(prev.scale, fraction.length);
    map.set(cost.currency, {
      units:
        prev.units * 10n ** BigInt(scale - prev.scale) +
        units * 10n ** BigInt(scale - fraction.length),
      scale,
    });
  }
  return (
    [...map.entries()]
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
      .join('; ') || unknownLabel
  );
}

function summarizeTokens(records: readonly UsageRecord[]) {
  let total = 0;
  let prompt = 0;
  let completion = 0;
  let reportedCount = 0;
  let missingCount = 0;
  for (const row of records) {
    if (row.usage.status === 'reported' || row.usage.status === 'partial') {
      reportedCount += 1;
      total += row.usage.totalTokens ?? 0;
      prompt += row.usage.promptTokens ?? 0;
      completion += row.usage.completionTokens ?? 0;
    } else {
      missingCount += 1;
    }
  }
  return { total, prompt, completion, reportedCount, missingCount };
}

export function OverviewView({ request, onNavigate, onUnauthenticated }: OverviewViewProps) {
  const { t } = useI18n();
  const [principal, setPrincipal] = useState<SectionResult<CurrentPrincipal>>({ state: 'loading' });
  const [models, setModels] = useState<SectionResult<readonly CatalogModel[]>>({
    state: 'loading',
  });
  const [routing, setRouting] = useState<SectionResult<ConfigurationRead>>({ state: 'loading' });
  const [usage, setUsage] = useState<SectionResult<readonly UsageRecord[]>>({ state: 'loading' });
  const [overview, setOverview] = useState<{
    readonly scope: 'admin' | 'self';
    readonly kpis: {
      readonly totalRequests: number;
      readonly succeededRequests: number;
      readonly failedRequests: number;
      readonly successRatePct: number | null;
      readonly errorRatePct: number | null;
      readonly avgLatencyMs: number | null;
      readonly p95LatencyMs: number | null;
      readonly totalTokens: number;
      readonly promptTokens: number;
      readonly completionTokens: number;
    };
    readonly quota: {
      readonly mode: 'configured' | 'unlimited';
      readonly configuredPrincipals: number;
      readonly requestsLimit: number | null;
      readonly requestsUsed: number;
      readonly requestsRemaining: number | null;
      readonly requestsUtilizationPct: number | null;
      readonly tokensUsed: number;
      readonly budgetByCurrency: readonly {
        readonly currency: string;
        readonly limit: string;
        readonly used: string;
        readonly remaining: string;
        readonly utilizationPct: number;
      }[];
    };
    readonly topModels: readonly {
      readonly modelAlias: string;
      readonly requests: number;
      readonly succeeded: number;
      readonly failed: number;
      readonly totalTokens: number;
      readonly avgLatencyMs: number | null;
    }[];
  } | null>(null);

  useEffect(() => {
    let active = true;
    const principalClient = createCurrentPrincipalClient(request);
    const catalogClient = createSsoManagementCatalogClient(request);
    const usageClient = createSsoUsageClient(request);
    const routingAbort = new AbortController();

    void principalClient.read().then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      setPrincipal(
        res.state === 'ready'
          ? { state: 'ready', data: res.data }
          : res.state === 'denied'
            ? { state: 'denied' }
            : { state: 'unavailable' },
      );
    });

    void catalogClient.list().then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      setModels(
        res.state === 'ready'
          ? { state: 'ready', data: res.data }
          : res.state === 'denied'
            ? { state: 'denied' }
            : { state: 'unavailable' },
      );
    });

    void readOwnedConfiguration(request, null, routingAbort.signal).then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      setRouting(
        res.state === 'ready'
          ? { state: 'ready', data: res.data }
          : res.state === 'denied'
            ? { state: 'denied' }
            : { state: 'unavailable' },
      );
    });

    void usageClient.read({ limit: 20 }).then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      setUsage(
        res.state === 'ready'
          ? { state: 'ready', data: res.data }
          : res.state === 'denied'
            ? { state: 'denied' }
            : { state: 'unavailable' },
      );
    });

    void request('/management/v1/overview', { cache: 'no-store' })
      .then(async (res) => {
        if (!active || !res.ok) return;
        const body = (await res.json()) as typeof overview;
        if (active && body && typeof body === 'object' && 'kpis' in body && 'quota' in body) {
          setOverview(body);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      principalClient.invalidate();
      catalogClient.invalidate();
      usageClient.invalidate();
      routingAbort.abort();
    };
  }, [request, onUnauthenticated]);

  const usageRows = usage.state === 'ready' ? usage.data : [];
  const tokenSummary = summarizeTokens(usageRows);
  const estimatedTotal = sumDecimalCost(usageRows, 'estimatedCost', t('common.unknown'));
  const reportedTotal = sumDecimalCost(usageRows, 'upstreamBilledCost', t('common.unknown'));
  const modelList = models.state === 'ready' ? models.data : [];

  return (
    <section aria-label={t('nav.overview.label')} className="flex flex-col gap-4 sm:gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3 sm:gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            {t('nav.overview.label')}
          </h1>
          <p className="text-xs text-muted-foreground sm:text-sm">{t('overview.shadcnSubtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <Badge variant="secondary">{t('overview.runtimeReadinessUnknown')}</Badge>
          <Badge
            variant="outline"
            className="border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
          >
            {t('overview.notActivated')}
          </Badge>
        </div>
      </div>

      <Separator />

      {overview ? (
        <Card className="gap-4 py-4 sm:py-5">
          <CardHeader className="border-b px-4 pb-3 sm:px-6">
            <CardTitle>
              {overview.scope === 'self'
                ? t('overview.quota.titlePersonal')
                : t('overview.quota.titleGlobal')}
            </CardTitle>
            <CardDescription>
              {overview.scope === 'self'
                ? t('overview.quota.descPersonal')
                : t('overview.quota.descGlobal')}
            </CardDescription>
            <CardAction>
              <Badge variant="secondary">
                {overview.quota.mode === 'configured'
                  ? t('overview.quota.configuredLimits')
                  : t('overview.quota.unlimitedUnconfigured')}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">{t('overview.kpi.totalRequests')}</p>
                <p className="text-lg font-semibold tabular-nums">
                  {overview.kpis.totalRequests.toLocaleString('en-US')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('overview.okFailShort', {
                    succeeded: overview.kpis.succeededRequests,
                    failed: overview.kpis.failedRequests,
                  })}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">{t('overview.kpi.successError')}</p>
                <p className="text-lg font-semibold tabular-nums">
                  {overview.kpis.successRatePct === null
                    ? t('overview.kpi.noRequests')
                    : t('overview.kpi.pctOk', { pct: overview.kpis.successRatePct })}
                </p>
                <p className="text-xs text-muted-foreground">
                  {overview.kpis.errorRatePct === null
                    ? '—'
                    : t('overview.kpi.pctErrors', { pct: overview.kpis.errorRatePct })}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">{t('overview.kpi.latency')}</p>
                <p className="text-lg font-semibold tabular-nums">
                  {overview.kpis.avgLatencyMs === null
                    ? t('overview.kpi.noData')
                    : `${overview.kpis.avgLatencyMs} ms`}
                </p>
                <p className="text-xs text-muted-foreground">
                  P95:{' '}
                  {overview.kpis.p95LatencyMs === null ? '—' : `${overview.kpis.p95LatencyMs} ms`}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">
                  {t('overview.quota.requestQuotaRemaining')}
                </p>
                <p className="text-lg font-semibold tabular-nums">
                  {overview.quota.requestsLimit === null
                    ? t('overview.quota.unlimitedCount', {
                        used: overview.quota.requestsUsed.toLocaleString('en-US'),
                      })
                    : `${overview.quota.requestsUsed.toLocaleString('en-US')} / ${overview.quota.requestsLimit.toLocaleString('en-US')}`}
                </p>
                {overview.quota.requestsUtilizationPct !== null ? (
                  <progress
                    max={100}
                    value={overview.quota.requestsUtilizationPct}
                    aria-label={t('overview.quota.quotaUtilizationAria')}
                    className="mt-1 h-2 w-full"
                  />
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {overview.quota.requestsRemaining === null
                    ? t('overview.quota.noRequestLimit')
                    : t('overview.quota.remainingWithPct', {
                        remaining: overview.quota.requestsRemaining.toLocaleString('en-US'),
                        pct: overview.quota.requestsUtilizationPct ?? 0,
                      })}
                </p>
              </div>
            </div>

            {overview.topModels.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('overview.topModels.colTopModel')}</TableHead>
                    <TableHead>{t('overview.topModels.colRequests')}</TableHead>
                    <TableHead>{t('overview.topModels.colTokens')}</TableHead>
                    <TableHead>{t('overview.topModels.colAvgLatency')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {overview.topModels.map((m) => (
                    <TableRow key={m.modelAlias}>
                      <TableCell className="font-mono text-xs font-medium">
                        {m.modelAlias}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">
                        {m.requests} ({m.succeeded} ok / {m.failed} fail)
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">
                        {m.totalTokens.toLocaleString('en-US')}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">
                        {m.avgLatencyMs === null ? '—' : `${m.avgLatencyMs} ms`}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* Top 4 Dashboard KPI Cards */}
      <section
        aria-label={t('overview.observedUsage')}
        className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4"
      >
        <Card className="gap-1.5 py-3 sm:gap-2 sm:py-4">
          <CardHeader className="px-3 sm:px-4">
            <CardDescription className="text-[11px] font-medium leading-tight sm:text-xs">
              {t('overview.observedUsage')}
            </CardDescription>
            <CardAction>
              <Activity className="size-3.5 text-muted-foreground sm:size-4" aria-hidden="true" />
            </CardAction>
          </CardHeader>
          <CardContent className="px-3 sm:px-4 space-y-0.5 sm:space-y-1">
            <p className="text-base font-semibold tracking-tight tabular-nums sm:text-lg">
              {usage.state === 'loading'
                ? t('common.loadingEllipsis')
                : usage.state === 'denied'
                  ? t('common.accessDenied')
                  : usage.state === 'unavailable'
                    ? t('common.unavailable')
                    : t('overview.tokensCount', {
                        count: tokenSummary.total.toLocaleString('en-US'),
                      })}
            </p>
            <p className="text-[11px] text-muted-foreground tabular-nums leading-snug sm:text-xs">
              {usage.state === 'ready'
                ? t('overview.estBilledLine', {
                    estimated: estimatedTotal,
                    billed: reportedTotal,
                  })
                : t('overview.currentPageOnly')}
            </p>
          </CardContent>
        </Card>

        <Card className="gap-1.5 py-3 sm:gap-2 sm:py-4">
          <CardHeader className="px-3 sm:px-4">
            <CardDescription className="text-[11px] font-medium leading-tight sm:text-xs">
              {t('overview.totalQuota')}
            </CardDescription>
            <CardAction>
              <Gauge className="size-3.5 text-muted-foreground sm:size-4" aria-hidden="true" />
            </CardAction>
          </CardHeader>
          <CardContent className="px-3 sm:px-4 space-y-0.5 sm:space-y-1">
            <p className="text-base font-semibold tracking-tight tabular-nums sm:text-lg">
              {overview
                ? overview.quota.mode === 'configured' && overview.quota.requestsLimit !== null
                  ? t('overview.quota.reqOfLimit', {
                      used: overview.quota.requestsUsed.toLocaleString('en-US'),
                      limit: overview.quota.requestsLimit.toLocaleString('en-US'),
                    })
                  : t('overview.quota.unlimited')
                : t('common.notConfigured')}
            </p>
            <p className="text-[11px] text-muted-foreground leading-snug sm:text-xs">
              {overview
                ? overview.quota.mode === 'configured' && overview.quota.requestsRemaining !== null
                  ? t('overview.quota.remainingWindow', {
                      remaining: overview.quota.requestsRemaining.toLocaleString('en-US'),
                    })
                  : t('overview.quota.noReservationLimit')
                : t('overview.quota.readsEndpoint')}
            </p>
          </CardContent>
        </Card>

        <Card className="gap-1.5 py-3 sm:gap-2 sm:py-4">
          <CardHeader className="px-3 sm:px-4">
            <CardDescription className="text-[11px] font-medium leading-tight sm:text-xs">
              {t('overview.availableModels')}
            </CardDescription>
            <CardAction>
              <Cpu className="size-3.5 text-muted-foreground sm:size-4" aria-hidden="true" />
            </CardAction>
          </CardHeader>
          <CardContent className="px-3 sm:px-4 space-y-0.5 sm:space-y-1">
            <p className="text-base font-semibold tracking-tight tabular-nums sm:text-lg">
              {models.state === 'loading'
                ? t('common.loadingEllipsis')
                : models.state === 'denied'
                  ? t('common.accessDenied')
                  : models.state === 'unavailable'
                    ? t('common.unavailable')
                    : t(
                        modelList.length === 1
                          ? 'overview.modelCountSingular'
                          : 'overview.modelCountPlural',
                        { count: modelList.length },
                      )}
            </p>
            <p className="text-[11px] text-muted-foreground leading-snug sm:text-xs">
              {t('overview.authorizedAliases')}
            </p>
          </CardContent>
        </Card>

        <Card className="gap-1.5 py-3 sm:gap-2 sm:py-4">
          <CardHeader className="px-3 sm:px-4">
            <CardDescription className="text-[11px] font-medium leading-tight sm:text-xs">
              {t('overview.subscription')}
            </CardDescription>
            <CardAction>
              <CreditCard className="size-3.5 text-muted-foreground sm:size-4" aria-hidden="true" />
            </CardAction>
          </CardHeader>
          <CardContent className="px-3 sm:px-4 space-y-0.5 sm:space-y-1">
            <p className="text-base font-semibold tracking-tight truncate sm:text-lg">
              {principal.state === 'ready'
                ? principal.data.id
                : principal.state === 'loading'
                  ? t('common.loadingEllipsis')
                  : principal.state === 'denied'
                    ? t('common.accessDenied')
                    : t('common.unavailable')}
            </p>
            <p className="text-[11px] text-muted-foreground leading-snug sm:text-xs">
              {principal.state === 'ready'
                ? t('overview.planApiPending', { kind: principal.data.kind })
                : t('overview.planEndpointPending')}
            </p>
          </CardContent>
        </Card>
      </section>

      {/* Full-Width Stacked Provider Token Bar */}
      <ProviderUsageBarCard usage={usage} onOpenHistory={() => onNavigate('history')} />

      {/* Main Dashboard Grid: Usage/Quota/Subscription + Available Models */}
      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2">
        <Card className="gap-4 py-4 sm:gap-6 sm:py-6">
          <CardHeader className="flex flex-col gap-3 border-b px-4 pb-4 sm:grid sm:px-6 sm:pb-6">
            <CardTitle>{t('overview.shadcn.usageCardTitle')}</CardTitle>
            <CardDescription>{t('overview.shadcn.usageCardDesc')}</CardDescription>
            <CardAction className="w-full sm:w-auto">
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-center min-h-11 sm:w-auto md:min-h-9"
                onClick={() => onNavigate('history')}
              >
                {t('overview.shadcn.openHistory')}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <p className="text-xs font-semibold text-foreground">
                    {t('overview.shadcn.subBoxTitle')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('overview.shadcn.principalLabel')}{' '}
                    <span className="font-mono font-medium text-foreground">
                      {principal.state === 'ready'
                        ? principal.data.id
                        : t('overview.shadcn.checking')}
                    </span>
                  </p>
                </div>
                <Badge variant="secondary">
                  {overview
                    ? overview.quota.mode === 'configured'
                      ? t('overview.quota.configuredLimitsActive')
                      : t('overview.quota.unlimitedNoCap')
                    : t('overview.quota.summaryFallback')}
                </Badge>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-md border border-border bg-card p-2 sm:p-2.5">
                  <span className="text-[11px] text-muted-foreground block sm:text-xs">
                    {t('overview.quota.usedWindow')}
                  </span>
                  <span className="font-semibold tabular-nums text-foreground">
                    {overview
                      ? `${overview.quota.requestsUsed.toLocaleString('en-US')} req`
                      : usage.state === 'ready'
                        ? t('overview.tokShort', {
                            count: tokenSummary.total.toLocaleString('en-US'),
                          })
                        : '—'}
                  </span>
                </div>
                <div className="rounded-md border border-border bg-card p-2 sm:p-2.5">
                  <span className="text-[11px] text-muted-foreground block sm:text-xs">
                    {t('overview.quota.totalCap')}
                  </span>
                  <span className="font-semibold tabular-nums text-foreground">
                    {overview
                      ? overview.quota.requestsLimit !== null
                        ? `${overview.quota.requestsLimit.toLocaleString('en-US')} req`
                        : t('overview.quota.unlimited')
                      : '—'}
                  </span>
                </div>
                <div className="rounded-md border border-border bg-card p-2 sm:p-2.5">
                  <span className="text-[11px] text-muted-foreground block sm:text-xs">
                    {t('overview.quota.remainingLabel')}
                  </span>
                  <span className="font-semibold tabular-nums text-foreground">
                    {overview
                      ? overview.quota.requestsRemaining !== null
                        ? `${overview.quota.requestsRemaining.toLocaleString('en-US')} req`
                        : t('overview.quota.unlimited')
                      : '—'}
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <div
                  aria-hidden="true"
                  className="h-2 w-full rounded-full border border-dashed border-input bg-background"
                />
                <p className="text-xs text-muted-foreground">
                  {usage.state === 'ready'
                    ? t('overview.shadcn.currentPageSample', {
                        prompt: tokenSummary.prompt.toLocaleString('en-US'),
                        completion: tokenSummary.completion.toLocaleString('en-US'),
                        reported: tokenSummary.reportedCount,
                        missing: tokenSummary.missingCount,
                      })
                    : t('overview.shadcn.quotaFromEndpoint')}
                </p>
              </div>
            </div>

            {usage.state === 'denied' ? (
              <Alert variant="destructive">
                <AlertTitle>{t('overview.shadcn.usageDeniedTitle')}</AlertTitle>
                <AlertDescription>{t('overview.shadcn.usageDeniedDesc')}</AlertDescription>
              </Alert>
            ) : usage.state === 'unavailable' ? (
              <Alert variant="destructive">
                <AlertTitle>{t('overview.shadcn.usageUnavailableTitle')}</AlertTitle>
                <AlertDescription>{t('overview.shadcn.usageUnavailableDesc')}</AlertDescription>
              </Alert>
            ) : usage.state === 'ready' && usageRows.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('overview.recentUsage.colModelProvider')}</TableHead>
                    <TableHead>{t('overview.recentUsage.colTokens')}</TableHead>
                    <TableHead>{t('overview.recentUsage.colEstBilled')}</TableHead>
                    <TableHead>{t('overview.shadcn.colStatus')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {usageRows.map((row) => {
                    const providerVisual = resolveProviderVisual(row.actualInferenceProviderId);
                    return (
                      <TableRow key={`${row.requestId}-${row.attemptId}`}>
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <span className="font-mono text-xs font-medium">{row.modelAlias}</span>
                            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                              <span
                                className={`size-2 rounded-xs shrink-0 ${providerVisual.swatchClass}`}
                                aria-hidden="true"
                              />
                              <span>{providerVisual.label}</span>
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="tabular-nums text-xs">
                          {row.usage.totalTokens !== null
                            ? row.usage.totalTokens.toLocaleString('en-US')
                            : row.usage.status}
                        </TableCell>
                        <TableCell className="tabular-nums text-xs">
                          {row.estimatedCost ? row.estimatedCost.amountDecimal : '—'} /{' '}
                          {row.upstreamBilledCost ? row.upstreamBilledCost.amountDecimal : '—'}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={row.outcome === 'succeeded' ? 'secondary' : 'outline'}
                            className={
                              row.outcome === 'succeeded'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                                : 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                            }
                          >
                            {row.outcome}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : usage.state === 'ready' ? (
              <p className="text-xs text-muted-foreground">{t('overview.shadcn.noUsageRecords')}</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t('overview.shadcn.loadingUsageRecords')}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Available Models Dashboard Card */}
        <Card className="gap-4 py-4 sm:gap-6 sm:py-6">
          <CardHeader className="flex flex-col gap-3 border-b px-4 pb-4 sm:grid sm:px-6 sm:pb-6">
            <CardTitle>{t('overview.availableModels')}</CardTitle>
            <CardDescription>{t('overview.shadcn.modelsCardDesc')}</CardDescription>
            <CardAction className="w-full sm:w-auto">
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-center min-h-11 sm:w-auto md:min-h-9"
                onClick={() => onNavigate('models')}
              >
                {t('overview.shadcn.openModels')}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
            {models.state === 'denied' ? (
              <Alert variant="destructive">
                <AlertTitle>{t('overview.shadcn.modelsDeniedTitle')}</AlertTitle>
                <AlertDescription>{t('overview.shadcn.modelsDeniedDesc')}</AlertDescription>
              </Alert>
            ) : models.state === 'unavailable' ? (
              <Alert variant="destructive">
                <AlertTitle>{t('overview.shadcn.modelsUnavailableTitle')}</AlertTitle>
                <AlertDescription>{t('overview.shadcn.modelsUnavailableDesc')}</AlertDescription>
              </Alert>
            ) : models.state === 'loading' ? (
              <p className="text-xs text-muted-foreground">{t('overview.shadcn.loadingModels')}</p>
            ) : modelList.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('overview.shadcn.noModelsPublished')}
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('overview.shadcn.colModelAlias')}</TableHead>
                    <TableHead>{t('overview.shadcn.colContext')}</TableHead>
                    <TableHead>{t('overview.shadcn.colModalities')}</TableHead>
                    <TableHead>{t('overview.shadcn.colBasePrice')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {modelList.map((model) => (
                    <TableRow key={model.id}>
                      <TableCell>
                        <div className="flex flex-col gap-0.5">
                          <code className="font-mono text-xs font-semibold text-foreground">
                            {model.id}
                          </code>
                          {model.name ? (
                            <span className="text-xs text-muted-foreground">{model.name}</span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">
                        {model.context_length === undefined
                          ? t('common.unpublished')
                          : model.context_length === null
                            ? t('common.unknown')
                            : model.context_length.toLocaleString('en-US')}
                      </TableCell>
                      <TableCell className="text-xs">
                        {model.architecture
                          ? `${model.architecture.input_modalities.join(', ') || t('common.none')} → ${model.architecture.output_modalities.join(', ') || t('common.none')}`
                          : t('common.unpublished')}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs text-muted-foreground">
                        {model.pricing?.prompt ? (
                          <div className="flex flex-col">
                            <span>In: {model.pricing.prompt}</span>
                            <span>Out: {model.pricing.completion ?? '—'}</span>
                          </div>
                        ) : (
                          t('common.unpublished')
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Bottom Row: Routing Status + Quick Access / API Boundaries */}
      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2">
        <Card className="gap-4 py-4 sm:gap-6 sm:py-6">
          <CardHeader className="flex flex-col gap-3 border-b px-4 pb-4 sm:grid sm:px-6 sm:pb-6">
            <CardTitle>{t('overview.shadcn.routingCardTitle')}</CardTitle>
            <CardDescription>{t('overview.shadcn.routingCardDesc')}</CardDescription>
            <CardAction className="w-full sm:w-auto">
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-center min-h-11 sm:w-auto md:min-h-9"
                onClick={() => onNavigate('routing')}
              >
                {t('overview.shadcn.openRouting')}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 px-4 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background p-4">
              <div className="flex items-center gap-2">
                <Route className="size-4 text-muted-foreground" aria-hidden="true" />
                <div>
                  <p className="text-sm font-semibold text-foreground tabular-nums">
                    {routing.state === 'ready'
                      ? routing.data.publication.revision === null
                        ? t('overview.shadcn.unpublishedGen', {
                            generation: routing.data.publication.generation,
                          })
                        : t('overview.shadcn.publishedRevGen', {
                            revision: routing.data.publication.revision,
                            generation: routing.data.publication.generation,
                          })
                      : routing.state === 'denied'
                        ? t('overview.shadcn.accessDenied403')
                        : routing.state === 'unavailable'
                          ? t('overview.shadcn.notMountedUnavailable')
                          : t('common.loadingEllipsis')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    POST /management/v1/routing-configurations/read
                  </p>
                </div>
              </div>
              <Badge variant="secondary">{t('overview.runtimeReadinessUnknown')}</Badge>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button
                variant="outline"
                className="justify-between min-h-11 md:min-h-9"
                onClick={() => onNavigate('tokens')}
              >
                <span className="inline-flex items-center gap-2">
                  <KeyRound className="size-4" aria-hidden="true" />
                  {t('overview.shadcn.manageProxyTokens')}
                </span>
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                className="justify-between min-h-11 md:min-h-9"
                onClick={() => onNavigate('history')}
              >
                <span className="inline-flex items-center gap-2">
                  <History className="size-4" aria-hidden="true" />
                  {t('overview.shadcn.usageAuditLogs')}
                </span>
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="gap-4 py-4 sm:gap-6 sm:py-6">
          <CardHeader className="flex flex-col gap-2 border-b px-4 pb-4 sm:grid sm:px-6 sm:pb-6">
            <CardTitle>{t('overview.shadcn.distinctStatesTitle')}</CardTitle>
            <CardDescription>{t('overview.shadcn.distinctStatesDesc')}</CardDescription>
            <CardAction className="self-start sm:self-auto">
              <Badge variant="secondary">
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                {t('overview.shadcn.zeroFakeMetrics')}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5 px-4 text-xs sm:px-6">
            {(
              [
                [
                  t('overview.shadcn.state1Title'),
                  t('overview.providerBar.pendingApi'),
                  t('overview.shadcn.state1Desc'),
                ],
                [
                  t('overview.shadcn.state2Title'),
                  t('overview.providerBar.pendingApi'),
                  t('overview.shadcn.state2Desc'),
                ],
                [
                  t('overview.shadcn.state3Title'),
                  t('overview.runtimeReadinessUnknown'),
                  t('overview.shadcn.state3Desc'),
                ],
                [
                  t('overview.shadcn.state4Title'),
                  t('overview.shadcn.state4Badge'),
                  t('overview.shadcn.state4Desc'),
                ],
              ] as const
            ).map(([title, badge, desc]) => (
              <div
                key={title}
                className="flex flex-col gap-1 rounded-lg border border-border bg-background p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">{title}</span>
                  <Badge variant="secondary">{badge}</Badge>
                </div>
                <p className="text-muted-foreground">{desc}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
