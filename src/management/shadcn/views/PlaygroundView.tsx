import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Play,
  RefreshCw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { ConfigurationDisplay, ConfigurationRead } from '../../owned-configuration-client.ts';
import { Alert, AlertDescription } from '../components/ui/alert.tsx';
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
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';
import { Separator } from '../components/ui/separator.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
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
  readonly onUnauthenticated: () => void;
}

const FAILURE_OPTIONS = [
  ['ok', 'OK (200)'],
  ['429', '429 Rate Limit'],
  ['503', '503 Service Unavailable'],
  ['500', '500 Internal Error'],
  ['timeout', 'Timeout (504)'],
  ['400', '400 Bad Request'],
  ['401', '401 Unauthorized'],
  ['content-cut', 'Mid-stream Cut'],
] as const;

const JEV_MODE_OPTIONS = [
  ['ok', 'Auto / Selected'],
  ['low-confidence', 'Low confidence (fallback)'],
  ['timeout', 'Timeout (fallback)'],
  ['error', 'Jev error (fallback)'],
  ['disabled', 'Disabled (fallback)'],
] as const;

export function PlaygroundView({
  request,
  initialDraftRoute = null,
  onUnauthenticated,
}: PlaygroundViewProps) {
  const [config, setConfig] = useState<ConfigurationRead | null>(null);
  const [selectedAlias, setSelectedAlias] = useState<string>(initialDraftRoute?.alias ?? '');
  const [useDraft, setUseDraft] = useState<boolean>(Boolean(initialDraftRoute));
  const [seedInput, setSeedInput] = useState<string>('1');
  const [jevMode, setJevMode] = useState<string>('ok');
  const [simFailures, setSimFailures] = useState<Record<string, string>>({});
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
        ? { simulatedJev: { mode: jevMode } }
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
        setErrorMsg(`Dry-run returned HTTP ${res.status}.`);
        return;
      }
      const data = (await res.json()) as DryRunResponse;
      setSelectedTrace(null);
      setResult(data);
    } catch {
      setErrorMsg('Dry-run planner is unavailable on this runtime.');
    } finally {
      setRunning(false);
    }
  }, [
    activeRoute,
    seedInput,
    simFailures,
    jevMode,
    useDraft,
    initialDraftRoute,
    request,
    onUnauthenticated,
  ]);

  if (unauthenticated) return <BoundaryCard kind="unauthenticated" />;

  const activeTrace = selectedTrace ?? result?.trace ?? null;
  const maxWaterfallMs = Math.max(
    1,
    ...(activeTrace?.attempts.map((a) => a.latencyMs) ?? [1]),
    activeTrace?.totalDurationMs ?? 1,
  );

  return (
    <section aria-label="Routing dry-run playground" className="flex flex-col gap-4 sm:gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Test / Dry-Run Playground
          </h1>
          <p className="text-xs text-muted-foreground sm:text-sm">
            Simulate multi-stage routing, cooldown skips, Jev Choice fallbacks, and upstream failure
            waterfalls using the exact live routing planner without calling upstream providers.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadContext()}>
          <RefreshCw className="size-4" aria-hidden="true" />
          Refresh routes &amp; traces
        </Button>
      </div>

      <Separator />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Controls */}
        <Card className="lg:col-span-5">
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2 text-base">
              <FlaskConical className="size-4 text-[#2457c5]" aria-hidden="true" />
              Dry-run scenario
            </CardTitle>
            <CardDescription>
              Zero upstream calls or provider billing. Powered by POST
              /management/v1/routing/dry-run.
            </CardDescription>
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
                  Draft route ({initialDraftRoute.alias})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={!useDraft ? 'default' : 'outline'}
                  onClick={() => setUseDraft(false)}
                >
                  Published routes
                </Button>
              </div>
            ) : null}

            {!useDraft ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playground-route-select">Model route alias</Label>
                <select
                  id="playground-route-select"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={activeRoute?.alias ?? ''}
                  onChange={(e) => {
                    setSelectedAlias(e.target.value);
                    setSimFailures({});
                  }}
                >
                  {routes.length === 0 ? <option value="">No published routes</option> : null}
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
                <Label htmlFor="playground-seed">RNG Seed</Label>
                <Input
                  id="playground-seed"
                  type="number"
                  min={0}
                  value={seedInput}
                  onChange={(e) => setSeedInput(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playground-jev-mode">Jev Choice simulation</Label>
                <select
                  id="playground-jev-mode"
                  className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
                  value={jevMode}
                  onChange={(e) => setJevMode(e.target.value)}
                >
                  {JEV_MODE_OPTIONS.map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {activeRoute ? (
              <div className="flex flex-col gap-2">
                <Label>Simulated upstream failure per candidate</Label>
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-[#fafbfc] p-3">
                  {activeRoute.candidates.map((cand) => (
                    <div
                      key={cand.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-semibold text-foreground">{cand.id}</span>
                        <span className="ml-2 text-muted-foreground">
                          Stage {cand.priority} · {cand.upstreamModelId}
                        </span>
                      </div>
                      <select
                        aria-label={`Simulated outcome for ${cand.id}`}
                        className="h-8 rounded border border-input bg-white px-2 text-xs"
                        value={simFailures[cand.id] ?? 'ok'}
                        onChange={(e) =>
                          setSimFailures((prev) => ({ ...prev, [cand.id]: e.target.value }))
                        }
                      >
                        {FAILURE_OPTIONS.map(([val, label]) => (
                          <option key={val} value={val}>
                            {label}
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
              {running ? 'Running planner…' : 'Run dry-run plan & waterfall'}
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
                ? `Live trace waterfall · ${selectedTrace.requestId}`
                : 'Step-by-step routing plan & trace waterfall'}
            </CardTitle>
            <CardDescription>
              {selectedTrace
                ? `Alias ${selectedTrace.modelAlias} · Strategy: ${selectedTrace.strategy} · Route: ${selectedTrace.routeVersion} · Duration: ${selectedTrace.totalDurationMs}ms`
                : result
                  ? `Alias ${result.alias} · Strategy: ${result.strategy} · Max attempts: ${result.maxAttempts} · Budget: ${result.totalTimeoutMs}ms`
                  : 'Run a dry-run scenario or select a recent live trace below to inspect stage ordering, exclusions, Jev decision, and failover waterfall.'}
            </CardDescription>
            {activeTrace ? (
              <CardAction className="flex items-center gap-2">
                {selectedTrace ? (
                  <Button variant="outline" size="xs" onClick={() => setSelectedTrace(null)}>
                    {result ? 'Back to dry-run' : 'Clear trace'}
                  </Button>
                ) : null}
                <Badge
                  variant="outline"
                  className={
                    activeTrace.outcome === 'succeeded' || activeTrace.outcome === 'planned'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-rose-200 bg-rose-50 text-rose-900'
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
                            <CheckCircle2 className="size-4 text-[#1c8a4b]" aria-hidden="true" />
                          ) : (
                            <XCircle className="size-4 text-[#b3261e]" aria-hidden="true" />
                          )}
                          <span>
                            1. IAM &amp; Stage Plan: {plannedCount} planned attempt(s),{' '}
                            {excludedItems.length} excluded
                            {hiddenDeniedCount
                              ? ` (+${hiddenDeniedCount} hidden denied target(s))`
                              : ''}
                          </span>
                        </div>
                        {excludedItems.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5 pl-6">
                            {excludedItems.map((ex) => (
                              <Badge
                                key={`${ex.candidateId}-${ex.reason}`}
                                variant="outline"
                                className="border-amber-200 bg-amber-50 text-amber-950 font-mono text-[11px]"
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
                        <div className="rounded-lg border border-[#d8ccf3] bg-[#faf8fe] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#5c38a8]">
                            <span className="flex items-center gap-1.5">
                              <Sparkles className="size-3.5" aria-hidden="true" />
                              2. Jev Choice Decision: {activeJev.outcome}
                            </span>
                            <Badge variant="outline" className="border-[#d8ccf3] text-[#5c38a8]">
                              Fallback: {activeJev.fallbackStrategy}
                            </Badge>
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
                                    className="grid grid-cols-[120px_1fr_44px] items-center gap-2 text-xs"
                                  >
                                    <span className="truncate font-mono">{opt.candidateId}</span>
                                    <svg
                                      viewBox="0 0 100 10"
                                      preserveAspectRatio="none"
                                      className="block h-2.5 w-full overflow-hidden rounded bg-[#ebe6f7]"
                                      aria-hidden="true"
                                    >
                                      <rect
                                        x="0"
                                        y="0"
                                        width={pct}
                                        height="10"
                                        rx="2"
                                        fill={chosen ? '#2457c5' : '#9ca6b5'}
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
                    3. Attempt Execution Waterfall ({activeTrace.totalDurationMs} ms total)
                  </p>
                  {activeTrace.attempts.length === 0 ? (
                    <p className="m-0 text-xs text-muted-foreground">
                      No attempts executed (all candidates excluded or route denied).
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
                            className="rounded-lg border border-border bg-white p-2.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Badge variant="secondary" className="font-mono">
                                  {att.status === 'skipped'
                                    ? `Skipped · Stage ${att.stage}`
                                    : `#${att.attemptNumber} · Stage ${att.stage}`}
                                </Badge>
                                <span className="font-mono font-semibold">{att.candidateId}</span>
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
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                                      : att.status === 'skipped'
                                        ? 'border-slate-200 bg-slate-50 text-slate-700'
                                        : att.disposition === 'failover'
                                          ? 'border-amber-200 bg-amber-50 text-amber-950'
                                          : 'border-rose-200 bg-rose-50 text-rose-900'
                                  }
                                >
                                  {att.status === 'succeeded'
                                    ? 'Succeeded'
                                    : att.status === 'skipped'
                                      ? `skipped (${att.fallbackReason ?? 'unavailable'})`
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
                              className="mt-2 block h-2 w-full overflow-hidden rounded bg-[#eef0f4]"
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
                Select a route and simulated outcomes on the left, then click{' '}
                <strong>Run dry-run plan &amp; waterfall</strong>, or click any live trace below.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Routing Traces */}
      <Card>
        <CardHeader className="border-b">
          <CardTitle className="text-base">Recent per-attempt routing traces</CardTitle>
          <CardDescription>
            Non-secret attempt telemetry from GET /management/v1/routing/traces. Prompts, responses,
            and provider keys are never recorded.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          {traces.length === 0 ? (
            <p className="m-0 text-xs text-muted-foreground">
              No live routing traces captured on this runtime yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Request ID</TableHead>
                  <TableHead>Alias</TableHead>
                  <TableHead>Strategy</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>Duration</TableHead>
                  <TableHead>Final Target</TableHead>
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
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                            : 'border-rose-200 bg-rose-50 text-rose-900'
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
