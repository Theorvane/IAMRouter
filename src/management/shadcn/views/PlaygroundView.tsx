import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Play,
  RefreshCw,
  Settings,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { ConfigurationDisplay, ConfigurationRead } from '../../owned-configuration-client.ts';
import { Badge } from '../ds/badge.tsx';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription } from '../ds/callout.tsx';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../ds/card.tsx';
import { Label } from '../ds/field.tsx';
import { Input } from '../ds/input.tsx';
import { PageHeader } from '../ds/page-header.tsx';
import { Separator } from '../ds/separator.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ds/table.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { loadRoutingViewState } from '../lib/routing-loader.ts';
import { BoundaryCard } from './BoundaryCard.tsx';

export type PlaygroundDraftRoute = ConfigurationDisplay['routes'][number];

interface DryRunResponse {
  readonly requestId: string;
  readonly alias: string;
  readonly routeId: string;
  readonly routeVersion: string;
  readonly strategy: string;
  readonly maxAttempts: number;
  readonly totalTimeoutMs: number;
  readonly routeAllowed: boolean;
  readonly stages: readonly {
    readonly stage: number;
    readonly strategy: string;
    readonly candidates: readonly {
      readonly candidateId: string;
      readonly stage: number;
      readonly providerId: string;
      readonly transportProviderId?: string;
      readonly upstreamModelId: string;
      readonly weight: number;
    }[];
  }[];
  readonly attemptsPlanned: readonly {
    readonly candidateId: string;
    readonly stage: number;
    readonly providerId: string;
    readonly transportProviderId?: string;
    readonly upstreamModelId: string;
    readonly weight: number;
  }[];
  readonly excluded: readonly {
    readonly candidateId: string;
    readonly stage: number;
    readonly providerId: string;
    readonly upstreamModelId: string;
    readonly reason: string;
    readonly untilMs?: number;
  }[];
  readonly hiddenDeniedCount?: number;
  readonly jev?: {
    readonly outcome: string;
    readonly choice: string | null;
    readonly options?: readonly { readonly candidateId: string; readonly probability: number }[];
    readonly margin?: number | null;
    readonly thresholds?: { readonly minProbability: number; readonly minMargin: number };
    readonly latencyMs?: number;
    readonly fallbackStrategy: string;
    readonly fallbackReason?: string;
    readonly probabilities_calibrated?: boolean;
    readonly mode?: 'live' | 'simulated';
  };
  readonly nextAvailableAtMs: number | null;
  readonly trace: TraceRecord;
}

interface TraceRecord {
  readonly requestId: string;
  readonly occurredAtMs: number;
  readonly principalId: string;
  readonly modelAlias: string;
  readonly routeVersion: string;
  readonly mode: 'live' | 'dry-run';
  readonly strategy: string;
  readonly outcome: string;
  readonly totalDurationMs: number;
  readonly maxAttempts?: number;
  readonly totalTimeoutMs?: number;
  readonly plannedCandidates?: readonly {
    readonly candidateId: string;
    readonly stage: number;
    readonly providerId: string;
    readonly upstreamModelId: string;
  }[];
  readonly excluded?: readonly {
    readonly candidateId: string;
    readonly stage: number;
    readonly providerId: string;
    readonly upstreamModelId: string;
    readonly reason: string;
    readonly untilMs?: number;
  }[];
  readonly jev?: {
    readonly outcome: string;
    readonly choice: string | null;
    readonly options?: readonly { readonly candidateId: string; readonly probability: number }[];
    readonly margin?: number | null;
    readonly thresholds?: { readonly minProbability: number; readonly minMargin: number };
    readonly latencyMs?: number;
    readonly fallbackStrategy: string;
    readonly fallbackReason?: string;
    readonly probabilities_calibrated?: boolean;
    readonly mode?: 'live' | 'simulated';
  };
  readonly attempts: readonly {
    readonly attemptNumber: number;
    readonly stage: number;
    readonly candidateId: string;
    readonly providerId: string;
    readonly upstreamModelId: string;
    readonly status: 'succeeded' | 'failed' | 'skipped';
    readonly httpStatus?: number;
    readonly errorClass?: string;
    readonly disposition?: 'failover' | 'stop';
    readonly fallbackReason?: string;
    readonly latencyMs: number;
    readonly possiblyBilled: boolean;
    readonly contentDelivered?: boolean;
  }[];
  readonly finalCandidateId?: string | null;
}

export interface PlaygroundViewProps {
  readonly request: CatalogRequest;
  readonly initialDraftRoute?: PlaygroundDraftRoute | null;
  readonly jevChoiceEnabled?: boolean;
  readonly jevChoiceOrigin?: string;
  readonly onConfigureJev?: () => void;
  readonly onUnauthenticated: () => void;
}

const FAILURE_OPTIONS = [
  ['ok', 'playground.failOpt.ok'],
  ['429', 'playground.failOpt.429'],
  ['503', 'playground.failOpt.503'],
  ['500', 'playground.failOpt.500'],
  ['timeout', 'playground.failOpt.timeout'],
  ['400', 'playground.failOpt.400'],
  ['401', 'playground.failOpt.401'],
  ['content-cut', 'playground.failOpt.content-cut'],
] as const;

const JEV_MODE_OPTIONS = [
  ['ok', 'playground.jevOpt.ok'],
  ['low-confidence', 'playground.jevOpt.low-confidence'],
  ['timeout', 'playground.jevOpt.timeout'],
  ['error', 'playground.jevOpt.error'],
  ['disabled', 'playground.jevOpt.disabled'],
] as const;

export function PlaygroundView({
  request,
  initialDraftRoute = null,
  jevChoiceEnabled = false,
  jevChoiceOrigin,
  onConfigureJev,
  onUnauthenticated,
}: PlaygroundViewProps) {
  const { t } = useI18n();
  const [config, setConfig] = useState<ConfigurationRead | null>(null);
  const [selectedAlias, setSelectedAlias] = useState<string>(initialDraftRoute?.alias ?? '');
  const [useDraft, setUseDraft] = useState<boolean>(Boolean(initialDraftRoute));
  const [seedInput, setSeedInput] = useState<string>('1');
  const [jevMode, setJevMode] = useState<string>(jevChoiceEnabled ? 'live' : 'ok');
  const [jevModeUserSet, setJevModeUserSet] = useState<boolean>(false);
  const [simFailures, setSimFailures] = useState<Record<string, string>>({});

  useEffect(() => {
    if (jevChoiceEnabled) {
      if (!jevModeUserSet) setJevMode('live');
    } else {
      setJevMode((prev) => (prev === 'live' ? 'ok' : prev));
    }
  }, [jevChoiceEnabled, jevModeUserSet]);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<DryRunResponse | null>(null);
  const [traces, setTraces] = useState<readonly TraceRecord[]>([]);
  const [selectedTrace, setSelectedTrace] = useState<TraceRecord | null>(null);
  const [unauthenticated, setUnauthenticated] = useState(false);

  const loadContext = useCallback(
    async (signal?: AbortSignal) => {
      const res = await loadRoutingViewState(request, null, signal);
      if (signal?.aborted) return;
      if (res.status === 'unauthenticated') {
        setUnauthenticated(true);
        onUnauthenticated();
        return;
      }
      if (res.status === 'ready') {
        setConfig(res.data);
        const firstAlias = res.data.configuration?.routes[0]?.alias;
        if (firstAlias) {
          setSelectedAlias((prev) => prev || firstAlias);
        }
      }
      try {
        const traceRes = await request('/management/v1/routing/traces?limit=25', {
          cache: 'no-store',
          ...(signal ? { signal } : {}),
        });
        if (signal?.aborted) return;
        if (traceRes.status === 401) {
          setUnauthenticated(true);
          onUnauthenticated();
          return;
        }
        if (traceRes.ok) {
          const body = (await traceRes.json()) as { data?: TraceRecord[] };
          if (!signal?.aborted && Array.isArray(body.data)) setTraces(body.data);
        }
      } catch {
        // Traces are optional on read-only previews.
      }
    },
    [request, onUnauthenticated],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadContext(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadContext]);

  const routes = config?.configuration?.routes ?? [];
  const activeRoute =
    useDraft && initialDraftRoute
      ? initialDraftRoute
      : (routes.find((r) => r.alias === selectedAlias) ?? routes[0] ?? initialDraftRoute);

  const runDryRun = useCallback(async () => {
    if (!activeRoute) return;
    setRunning(true);
    setErrorMsg(null);
    const seed = Number.parseInt(seedInput, 10);
    const body: Record<string, unknown> = {
      alias: activeRoute.alias,
      seed: Number.isSafeInteger(seed) && seed >= 0 ? seed : 1,
      simulatedFailures: Object.fromEntries(
        activeRoute.candidates.map((c) => [c.id, simFailures[c.id] ?? 'ok']),
      ),
      ...(activeRoute.strategy === 'jev' || activeRoute.strategy === 'jev-research'
        ? jevMode === 'live' && jevChoiceEnabled
          ? { liveJev: true }
          : { simulatedJev: { mode: jevMode === 'live' ? 'ok' : jevMode } }
        : {}),
      ...(useDraft && initialDraftRoute
        ? {
            draftRoute: {
              id: initialDraftRoute.id,
              alias: initialDraftRoute.alias,
              strategy: initialDraftRoute.strategy,
              candidates: initialDraftRoute.candidates.map((c) => ({
                id: c.id,
                transportProviderId: c.transportProviderId,
                providerId: c.providerId,
                upstreamModelId: c.upstreamModelId,
                providerSlug: c.providerSlug,
                priority: c.priority,
                ...(c.weight === undefined ? {} : { weight: c.weight }),
                ...(c.description === undefined ? {} : { description: c.description }),
              })),
              ...(initialDraftRoute.policy ? { policy: initialDraftRoute.policy } : {}),
              research: {
                enabled: Boolean(initialDraftRoute.jevEnabled),
                sharePrompt: initialDraftRoute.sharePrompt,
                ...(initialDraftRoute.minProbability === undefined
                  ? {}
                  : { minProbability: initialDraftRoute.minProbability }),
                ...(initialDraftRoute.minMargin === undefined
                  ? {}
                  : { minMargin: initialDraftRoute.minMargin }),
                ...(initialDraftRoute.timeoutMs === undefined
                  ? {}
                  : { timeoutMs: initialDraftRoute.timeoutMs }),
                ...(initialDraftRoute.question === undefined
                  ? {}
                  : { question: initialDraftRoute.question }),
                ...(initialDraftRoute.onUndecided === undefined
                  ? {}
                  : { onUndecided: initialDraftRoute.onUndecided }),
              },
            },
          }
        : {}),
    };

    try {
      const res = await request('/management/v1/routing/dry-run', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        setUnauthenticated(true);
        onUnauthenticated();
        return;
      }
      if (!res.ok) {
        setErrorMsg(t('playground.errHttp', { status: res.status }));
        return;
      }
      const data = (await res.json()) as DryRunResponse;
      setSelectedTrace(null);
      setResult(data);
    } catch {
      setErrorMsg(t('playground.errUnavailable'));
    } finally {
      setRunning(false);
    }
  }, [
    activeRoute,
    seedInput,
    simFailures,
    jevMode,
    jevChoiceEnabled,
    useDraft,
    initialDraftRoute,
    request,
    onUnauthenticated,
    t,
  ]);

  if (unauthenticated) return <BoundaryCard kind="unauthenticated" />;

  const activeTrace = selectedTrace ?? result?.trace ?? null;
  const maxWaterfallMs = Math.max(
    1,
    ...(activeTrace?.attempts.map((a) => a.latencyMs) ?? [1]),
    activeTrace?.totalDurationMs ?? 1,
  );

  return (
    <section aria-label={t('playground.aria')} className="flex flex-col gap-4 sm:gap-6">
      <PageHeader
        eyebrow={t('nav.group.routingModels')}
        title={t('playground.title')}
        description={t('playground.subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={
                jevChoiceEnabled
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                  : 'border-border bg-muted text-muted-foreground'
              }
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              {jevChoiceEnabled ? t('routing.jevBadgeActive') : t('routing.jevBadgeDisabled')}
              {jevChoiceEnabled && jevChoiceOrigin ? ` · ${jevChoiceOrigin}` : ''}
            </Badge>
            {onConfigureJev ? (
              <Button variant="outline" size="sm" onClick={onConfigureJev}>
                <Settings className="size-4" aria-hidden="true" />
                {t('playground.configureJev')}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => void loadContext()}>
              <RefreshCw className="size-4" aria-hidden="true" />
              {t('playground.refreshRoutesTraces')}
            </Button>
          </div>
        }
      />

      <Separator />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Controls */}
        <Card className="lg:col-span-5">
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2 text-base">
              <FlaskConical className="size-4 text-brand" aria-hidden="true" />
              {t('playground.scenarioTitle')}
            </CardTitle>
            <CardDescription>{t('playground.scenarioDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 pt-4">
            {initialDraftRoute ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={useDraft ? 'default' : 'outline'}
                  onClick={() => setUseDraft(true)}
                >
                  {t('playground.draftRouteBtn', { alias: initialDraftRoute.alias })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={!useDraft ? 'default' : 'outline'}
                  onClick={() => setUseDraft(false)}
                >
                  {t('playground.publishedRoutesBtn')}
                </Button>
              </div>
            ) : null}

            {!useDraft ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playground-route-select">{t('playground.modelRouteAlias')}</Label>
                <select
                  id="playground-route-select"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                  value={activeRoute?.alias ?? ''}
                  onChange={(e) => {
                    setSelectedAlias(e.target.value);
                    setSimFailures({});
                  }}
                >
                  {routes.length === 0 ? (
                    <option value="">{t('playground.noPublishedRoutes')}</option>
                  ) : null}
                  {routes.map((r) => (
                    <option key={r.id} value={r.alias}>
                      {r.alias} ({r.strategy})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playground-seed">{t('playground.rngSeed')}</Label>
                <Input
                  id="playground-seed"
                  type="number"
                  min={0}
                  value={seedInput}
                  onChange={(e) => setSeedInput(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playground-jev-mode">{t('playground.jevSimLabel')}</Label>
                <select
                  id="playground-jev-mode"
                  className="h-9 rounded-md border border-input bg-background px-2.5 text-sm text-foreground"
                  value={jevMode === 'live' && !jevChoiceEnabled ? 'ok' : jevMode}
                  onChange={(e) => {
                    setJevModeUserSet(true);
                    setJevMode(e.target.value);
                  }}
                >
                  {jevChoiceEnabled ? (
                    <option value="live">{t('playground.jevOpt.live')}</option>
                  ) : null}
                  {JEV_MODE_OPTIONS.map(([val, labelKey]) => (
                    <option key={val} value={val}>
                      {t(labelKey)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {activeRoute ? (
              <div className="flex flex-col gap-2">
                <Label>{t('playground.simFailurePerCand')}</Label>
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3">
                  {activeRoute.candidates.map((cand) => (
                    <div
                      key={cand.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-semibold text-foreground">{cand.id}</span>
                        <span className="ml-2 text-muted-foreground">
                          {t('routing.stageNum', { stage: cand.priority })} · {cand.upstreamModelId}
                        </span>
                      </div>
                      <select
                        aria-label={t('playground.simOutcomeAria', { id: cand.id })}
                        className="h-8 rounded border border-input bg-background px-2 text-xs text-foreground"
                        value={simFailures[cand.id] ?? 'ok'}
                        onChange={(e) =>
                          setSimFailures((prev) => ({ ...prev, [cand.id]: e.target.value }))
                        }
                      >
                        {FAILURE_OPTIONS.map(([val, labelKey]) => (
                          <option key={val} value={val}>
                            {t(labelKey)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <Button
              type="button"
              disabled={!activeRoute || running}
              onClick={() => void runDryRun()}
              className="w-full"
            >
              <Play className="size-4" aria-hidden="true" />
              {running ? t('playground.runningPlanner') : t('playground.runDryRunWaterfall')}
            </Button>

            {errorMsg ? (
              <Alert variant="destructive">
                <AlertDescription>{errorMsg}</AlertDescription>
              </Alert>
            ) : null}
          </CardContent>
        </Card>

        {/* Right Plan & Trace Waterfall */}
        <Card className="lg:col-span-7">
          <CardHeader className="border-b">
            <CardTitle className="text-base">
              {selectedTrace
                ? t('playground.liveTraceTitle', { requestId: selectedTrace.requestId })
                : t('playground.waterfallTitle')}
            </CardTitle>
            <CardDescription>
              {selectedTrace
                ? t('playground.liveTraceDesc', {
                    alias: selectedTrace.modelAlias,
                    strategy: selectedTrace.strategy,
                    routeVersion: selectedTrace.routeVersion,
                    duration: selectedTrace.totalDurationMs,
                  })
                : result
                  ? t('playground.dryRunDesc', {
                      alias: result.alias,
                      strategy: result.strategy,
                      maxAttempts: result.maxAttempts,
                      budget: result.totalTimeoutMs,
                    })
                  : t('playground.emptyDesc')}
            </CardDescription>
            {activeTrace ? (
              <CardAction className="flex items-center gap-2">
                {selectedTrace ? (
                  <Button variant="outline" size="xs" onClick={() => setSelectedTrace(null)}>
                    {result ? t('playground.backToDryRun') : t('playground.clearTrace')}
                  </Button>
                ) : null}
                <Badge
                  variant="outline"
                  className={
                    activeTrace.outcome === 'succeeded' || activeTrace.outcome === 'planned'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                      : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                  }
                >
                  {activeTrace.outcome}
                </Badge>
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-4 pt-4">
            {activeTrace ? (
              <>
                {/* Step 1: Route & Stage Plan */}
                {(() => {
                  const plannedCount = selectedTrace
                    ? (selectedTrace.plannedCandidates?.length ?? selectedTrace.attempts.length)
                    : (result?.attemptsPlanned.length ?? activeTrace.attempts.length);
                  const excludedItems = selectedTrace
                    ? (selectedTrace.excluded ?? [])
                    : (result?.excluded ?? activeTrace.excluded ?? []);
                  const routeAllowed = selectedTrace
                    ? selectedTrace.outcome !== 'denied'
                    : (result?.routeAllowed ?? activeTrace.outcome !== 'denied');
                  const hiddenDeniedCount = selectedTrace ? 0 : (result?.hiddenDeniedCount ?? 0);
                  const activeJev = selectedTrace
                    ? selectedTrace.jev
                    : (result?.jev ?? activeTrace.jev);
                  return (
                    <>
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                          {routeAllowed ? (
                            <CheckCircle2
                              className="size-4 text-emerald-600 dark:text-emerald-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <XCircle
                              className="size-4 text-rose-600 dark:text-rose-400"
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            {t('playground.step1Summary', {
                              planned: plannedCount,
                              excluded: excludedItems.length,
                            })}
                            {hiddenDeniedCount
                              ? t('playground.hiddenDeniedSuffix', { count: hiddenDeniedCount })
                              : ''}
                          </span>
                        </div>
                        {excludedItems.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5 pl-6">
                            {excludedItems.map((ex) => (
                              <Badge
                                key={`${ex.candidateId}-${ex.reason}`}
                                variant="outline"
                                className="border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200 font-mono text-[11px]"
                              >
                                <AlertTriangle className="size-3" aria-hidden="true" />
                                {ex.candidateId}: {ex.reason}
                              </Badge>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      {/* Step 2: Jev Choice Summary */}
                      {activeJev ? (
                        <div className="rounded-lg border border-border bg-muted/40 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-foreground">
                            <span className="flex items-center gap-1.5">
                              <Sparkles className="size-3.5 text-brand" aria-hidden="true" />
                              {t('playground.step2Jev', { outcome: activeJev.outcome })}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {activeJev.mode ? (
                                <Badge
                                  variant="outline"
                                  className={
                                    activeJev.mode === 'live'
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                                      : 'border-border bg-muted text-muted-foreground'
                                  }
                                >
                                  {activeJev.mode === 'live'
                                    ? t('playground.jevModeLive')
                                    : t('playground.jevModeSimulated')}
                                </Badge>
                              ) : null}
                              {typeof activeJev.latencyMs === 'number' ? (
                                <Badge variant="outline" className="font-mono">
                                  {t('playground.jevLatencyBadge', { ms: activeJev.latencyMs })}
                                </Badge>
                              ) : null}
                              {activeJev.probabilities_calibrated === false ? (
                                <Badge variant="outline">{t('playground.jevUncalibrated')}</Badge>
                              ) : null}
                              {activeJev.fallbackReason ? (
                                <Badge variant="outline" className="font-mono">
                                  {t('playground.jevFallbackReasonBadge', {
                                    reason: activeJev.fallbackReason,
                                  })}
                                </Badge>
                              ) : null}
                              <Badge variant="outline">
                                {t('playground.fallbackBadge', {
                                  strategy: activeJev.fallbackStrategy,
                                })}
                              </Badge>
                            </div>
                          </div>
                          {activeJev.options && activeJev.options.length > 0 ? (
                            <div className="mt-2.5 flex flex-col gap-1.5">
                              {activeJev.options.map((opt) => {
                                const pct = Math.min(
                                  100,
                                  Math.max(0, Math.round(opt.probability * 100)),
                                );
                                const chosen = opt.candidateId === activeJev.choice;
                                return (
                                  <div
                                    key={opt.candidateId}
                                    className="grid grid-cols-[120px_1fr_44px] items-center gap-2 text-xs text-foreground"
                                  >
                                    <span className="truncate font-mono">{opt.candidateId}</span>
                                    <svg
                                      viewBox="0 0 100 10"
                                      preserveAspectRatio="none"
                                      className="block h-2.5 w-full overflow-hidden rounded bg-violet-200/70 dark:bg-violet-900/60"
                                      aria-hidden="true"
                                    >
                                      <rect
                                        x="0"
                                        y="0"
                                        width={pct}
                                        height="10"
                                        rx="2"
                                        className={
                                          chosen ? 'fill-brand' : 'fill-muted-foreground/60'
                                        }
                                      />
                                    </svg>
                                    <span className="text-right font-mono tabular-nums">
                                      {pct}%
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  );
                })()}

                {/* Step 3: Attempt Waterfall */}
                <div className="flex flex-col gap-2">
                  <p className="m-0 text-xs font-semibold text-foreground">
                    {t('playground.step3Waterfall', { ms: activeTrace.totalDurationMs })}
                  </p>
                  {activeTrace.attempts.length === 0 ? (
                    <p className="m-0 text-xs text-muted-foreground">
                      {t('playground.noAttemptsExecuted')}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {activeTrace.attempts.map((att) => {
                        const widthPct = Math.max(
                          4,
                          Math.min(100, Math.round((att.latencyMs / maxWaterfallMs) * 100)),
                        );
                        const barFill =
                          att.status === 'succeeded'
                            ? '#1c8a4b'
                            : att.status === 'skipped'
                              ? '#9ca6b5'
                              : '#c5352c';
                        return (
                          <div
                            key={`${att.status}-${att.attemptNumber}-${att.stage}-${att.candidateId}`}
                            className="rounded-lg border border-border bg-card p-2.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Badge variant="secondary" className="font-mono">
                                  {att.status === 'skipped'
                                    ? t('playground.skippedStage', { stage: att.stage })
                                    : t('playground.attemptStage', {
                                        num: att.attemptNumber,
                                        stage: att.stage,
                                      })}
                                </Badge>
                                <span className="font-mono font-semibold text-foreground">
                                  {att.candidateId}
                                </span>
                                <span className="text-muted-foreground">
                                  {att.providerId} / {att.upstreamModelId}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                {att.httpStatus ? (
                                  <Badge variant="outline" className="font-mono">
                                    HTTP {att.httpStatus}
                                  </Badge>
                                ) : null}
                                <Badge
                                  variant="outline"
                                  className={
                                    att.status === 'succeeded'
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                                      : att.status === 'skipped'
                                        ? 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-300'
                                        : att.disposition === 'failover'
                                          ? 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                                          : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                                  }
                                >
                                  {att.status === 'succeeded'
                                    ? t('playground.succeeded')
                                    : att.status === 'skipped'
                                      ? t('playground.skippedReason', {
                                          reason: att.fallbackReason ?? 'unavailable',
                                        })
                                      : `${att.disposition ?? 'stop'} (${att.fallbackReason ?? att.errorClass ?? 'error'})`}
                                </Badge>
                                <span className="font-mono tabular-nums text-muted-foreground">
                                  {att.latencyMs}ms
                                </span>
                              </div>
                            </div>
                            <svg
                              viewBox="0 0 100 8"
                              preserveAspectRatio="none"
                              className="mt-2 block h-2 w-full overflow-hidden rounded bg-muted"
                              aria-hidden="true"
                            >
                              <rect x="0" y="0" width={widthPct} height="8" rx="2" fill={barFill} />
                            </svg>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <p className="m-0 py-8 text-center text-xs text-muted-foreground">
                {t('playground.emptyPrompt')}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Routing Traces */}
      <Card>
        <CardHeader className="border-b">
          <CardTitle className="text-base">{t('playground.tracesTitle')}</CardTitle>
          <CardDescription>{t('playground.tracesDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          {traces.length === 0 ? (
            <p className="m-0 text-xs text-muted-foreground">{t('playground.tracesEmpty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('playground.colRequestId')}</TableHead>
                  <TableHead>{t('models.colAlias')}</TableHead>
                  <TableHead>{t('routing.fieldStrategy')}</TableHead>
                  <TableHead>{t('overview.activity.colOutcome')}</TableHead>
                  <TableHead>{t('history.colAttempts')}</TableHead>
                  <TableHead>{t('playground.colDuration')}</TableHead>
                  <TableHead>{t('playground.colFinalTarget')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {traces.map((tr) => (
                  <TableRow
                    key={tr.requestId}
                    aria-selected={selectedTrace?.requestId === tr.requestId}
                    className={
                      selectedTrace?.requestId === tr.requestId
                        ? 'cursor-pointer bg-muted/60'
                        : 'cursor-pointer'
                    }
                    onClick={() => setSelectedTrace(tr)}
                  >
                    <TableCell className="font-mono text-xs">{tr.requestId}</TableCell>
                    <TableCell className="font-mono text-xs">{tr.modelAlias}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{tr.strategy}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={
                          tr.outcome === 'succeeded'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                            : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                        }
                      >
                        {tr.outcome}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{tr.attempts.length}</TableCell>
                    <TableCell className="font-mono text-xs">{tr.totalDurationMs}ms</TableCell>
                    <TableCell className="font-mono text-xs">
                      {tr.finalCandidateId ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
