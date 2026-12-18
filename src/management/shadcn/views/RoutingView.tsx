import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FlaskConical,
  Info,
  RefreshCw,
  RotateCcw,
  Route,
  Save,
  Sparkles,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type {
  ConfigurationDisplay,
  ConfigurationRead,
  ConfigurationRouteStrategy,
  Destination,
} from '../../owned-configuration-client.ts';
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
import { loadRoutingViewState, type RoutingRevisionSummary } from '../lib/routing-loader.ts';
import { BoundaryCard } from './BoundaryCard.tsx';
import type { PlaygroundDraftRoute } from './PlaygroundView.tsx';

interface TargetStateItem {
  readonly targetKey: string;
  readonly circuit: 'closed' | 'open' | 'half-open';
  readonly blockedUntilMs: number | null;
  readonly reason: string | null;
  readonly strikes: number;
  readonly consecutiveFailures: number;
  readonly latencyEmaMs: number | null;
  readonly samples: number;
}

interface EditableRoute {
  id: string;
  alias: string;
  strategy: ConfigurationRouteStrategy;
  maxAttempts: number;
  totalTimeoutMs: number;
  sharePrompt: boolean;
  jevEnabled: boolean;
  minProbability: number;
  minMargin: number;
  timeoutMs: number;
  question: string;
  onUndecided: 'priority' | 'weighted' | 'latency';
  candidates: (Destination & { weight: number })[];
}

export interface RoutingViewProps {
  readonly request: CatalogRequest;
  readonly canWrite?: boolean;
  readonly onOpenPlayground?: (draftRoute: PlaygroundDraftRoute) => void;
  readonly onUnauthenticated: () => void;
}

const STRATEGIES: readonly { readonly id: ConfigurationRouteStrategy; readonly label: string }[] = [
  { id: 'priority', label: 'Priority' },
  { id: 'weighted', label: 'Weighted' },
  { id: 'latency', label: 'Latency' },
  { id: 'jev-research', label: 'Jev Choice' },
];

function toEditableRoutes(config: ConfigurationDisplay): EditableRoute[] {
  return config.routes.map((r) => ({
    id: r.id,
    alias: r.alias,
    strategy: r.strategy === 'administrator-priority' ? 'priority' : r.strategy,
    maxAttempts: r.policy?.maxAttempts ?? Math.max(1, Math.min(4, r.candidates.length)),
    totalTimeoutMs: r.policy?.totalTimeoutMs ?? 45_000,
    sharePrompt: r.sharePrompt,
    jevEnabled: Boolean(r.jevEnabled),
    minProbability: r.minProbability ?? 0.7,
    minMargin: r.minMargin ?? 0.2,
    timeoutMs: r.timeoutMs ?? 3000,
    question: r.question ?? '',
    onUndecided: r.onUndecided ?? 'priority',
    candidates: [...r.candidates]
      .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))
      .map((c) => ({ ...c, weight: c.weight ?? 1 })),
  }));
}

function groupByStage(candidates: readonly (Destination & { weight: number })[]) {
  const map = new Map<number, (Destination & { weight: number })[]>();
  for (const cand of candidates) {
    const bucket = map.get(cand.priority) ?? [];
    bucket.push(cand);
    map.set(cand.priority, bucket);
  }
  return [...map.entries()].sort(([a], [b]) => a - b);
}

export function RoutingView({
  request,
  canWrite = false,
  onOpenPlayground,
  onUnauthenticated,
}: RoutingViewProps) {
  const [status, setStatus] = useState<
    'loading' | 'ready' | 'denied' | 'unavailable' | 'unauthenticated'
  >('loading');
  const [data, setData] = useState<ConfigurationRead | null>(null);
  const [revisions, setRevisions] = useState<readonly RoutingRevisionSummary[]>([]);
  const [selectedRevision, setSelectedRevision] = useState<number | null>(null);
  const [lookupInput, setLookupInput] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  // Phase 1 v4 multi-stage draft & live cooldown/circuit state
  const [draftRoutes, setDraftRoutes] = useState<EditableRoute[] | null>(null);
  const [targetStates, setTargetStates] = useState<readonly TargetStateItem[]>([]);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(() => {
    setLookupError(null);
    setReloadTick((t) => t + 1);
  }, []);

  const loadTargetStates = useCallback(async () => {
    try {
      const res = await request('/management/v1/routing/state', { cache: 'no-store' });
      if (res.ok) {
        const body = (await res.json()) as { targets?: TargetStateItem[] };
        if (Array.isArray(body.targets)) setTargetStates(body.targets);
      }
    } catch {
      // Optional on read-only preview runtimes.
    }
  }, [request]);

  useEffect(() => {
    if (reloadTick < 0) return;
    let active = true;
    const abort = new AbortController();
    setStatus('loading');

    void loadRoutingViewState(request, selectedRevision, abort.signal).then((res) => {
      if (!active || res.status === 'cancelled') return;
      if (res.status === 'unauthenticated') {
        active = false;
        setData(null);
        setRevisions([]);
        setStatus('unauthenticated');
        onUnauthenticated();
        return;
      }
      if (res.status === 'denied' || res.status === 'unavailable') {
        setData(null);
        setRevisions([]);
        setStatus(res.status);
        return;
      }
      setData(res.data);
      setRevisions(res.revisions);
      setStatus('ready');
    });
    void loadTargetStates();

    return () => {
      active = false;
      abort.abort();
    };
  }, [request, onUnauthenticated, selectedRevision, reloadTick, loadTargetStates]);

  const resetTargetState = useCallback(
    async (targetKey?: string) => {
      try {
        const res = await request('/management/v1/routing/state/reset', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(targetKey ? { targetKey } : {}),
        });
        if (res.status === 401) {
          onUnauthenticated();
          return;
        }
        if (res.ok) {
          const body = (await res.json()) as { targets?: TargetStateItem[] };
          if (Array.isArray(body.targets)) setTargetStates(body.targets);
          setNotice({
            tone: 'ok',
            text: targetKey
              ? `Reset cooldown/circuit state for ${targetKey}.`
              : 'Reset all target cooldown/circuit states.',
          });
        } else {
          setNotice({ tone: 'err', text: `Reset failed (HTTP ${res.status}).` });
        }
      } catch {
        setNotice({ tone: 'err', text: 'Unable to reset routing target state.' });
      }
    },
    [request, onUnauthenticated],
  );

  const saveDraftRevision = useCallback(async () => {
    if (!draftRoutes || !data?.configuration) return;
    setSaving(true);
    setNotice(null);
    const configuration = {
      schemaVersion: 1,
      providers: data.configuration.providers.map((p) => ({
        id: p.id,
        kind: p.kind,
        origin: p.origin,
      })),
      routes: draftRoutes.map((route) => {
        const isJev = route.strategy === 'jev' || route.strategy === 'jev-research';
        return {
          id: route.id,
          alias: route.alias,
          strategy: route.strategy,
          policy: {
            maxAttempts: route.maxAttempts,
            totalTimeoutMs: route.totalTimeoutMs,
          },
          candidates: route.candidates.map((c) => ({
            id: c.id,
            transportProviderId: c.transportProviderId,
            providerId: c.providerId,
            upstreamModelId: c.upstreamModelId,
            providerSlug: c.providerSlug,
            priority: c.priority,
            weight: c.weight,
            ...(c.description ? { description: c.description } : {}),
          })),
          research: {
            enabled: isJev ? route.jevEnabled : false,
            environment: 'research',
            sharePrompt: route.sharePrompt,
            ...(isJev
              ? {
                  minProbability: route.minProbability,
                  minMargin: route.minMargin,
                  timeoutMs: route.timeoutMs,
                  onUndecided: route.onUndecided,
                  ...(route.question.trim() ? { question: route.question.trim() } : {}),
                }
              : {}),
          },
        };
      }),
    };
    try {
      const res = await request('/management/v1/routing-configurations/create', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ configuration }),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.status === 201) {
        const created = (await res.json()) as { revision: number };
        setDraftRoutes(null);
        setSelectedRevision(created.revision);
        setNotice({
          tone: 'ok',
          text: `Saved immutable revision ${created.revision}. Publish to make it active.`,
        });
        refresh();
      } else {
        setNotice({ tone: 'err', text: `Save revision rejected (HTTP ${res.status}).` });
      }
    } catch {
      setNotice({ tone: 'err', text: 'Failed to save draft revision.' });
    } finally {
      setSaving(false);
    }
  }, [draftRoutes, data, request, onUnauthenticated, refresh]);

  const publishRevision = useCallback(
    async (revision: number) => {
      if (!data) return;
      setSaving(true);
      setNotice(null);
      try {
        const res = await request('/management/v1/routing-configurations/publish', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            revision,
            expectedRevision: data.publication.revision,
            expectedGeneration: data.publication.generation,
          }),
        });
        if (res.status === 401) {
          onUnauthenticated();
          return;
        }
        if (res.ok) {
          setNotice({ tone: 'ok', text: `Published revision ${revision}.` });
          refresh();
        } else {
          setNotice({ tone: 'err', text: `Publish rejected (HTTP ${res.status}).` });
        }
      } catch {
        setNotice({ tone: 'err', text: 'Failed to publish revision.' });
      } finally {
        setSaving(false);
      }
    },
    [data, request, onUnauthenticated, refresh],
  );

  if (status === 'unauthenticated') return <BoundaryCard kind="unauthenticated" />;
  if (status === 'denied') return <BoundaryCard kind="denied" />;
  if (status === 'unavailable') return <BoundaryCard kind="unavailable" onRetry={refresh} />;

  const activeRevision = selectedRevision ?? data?.publication.revision ?? null;
  const stateByTarget = new Map(targetStates.map((s) => [s.targetKey, s]));

  return (
    <section aria-label="Routing configuration" className="flex flex-col gap-4 sm:gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Routes &amp; Fallback Chains
          </h1>
          <p className="text-xs text-muted-foreground sm:text-sm">
            Configure multi-stage automatic fallback chains, stage strategies (Priority, Weighted,
            Latency, Jev Choice), cooldown/circuit status, and immutable revisions.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canWrite && data?.configuration && !draftRoutes ? (
            <Button
              variant="default"
              size="sm"
              onClick={() => {
                if (data.configuration) setDraftRoutes(toEditableRoutes(data.configuration));
              }}
            >
              Edit multi-stage chain
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={refresh}>
            <RefreshCw className="size-4" aria-hidden="true" />
            Refresh publication
          </Button>
        </div>
      </div>

      <Separator />

      <Alert>
        <Info className="size-4" aria-hidden="true" />
        <AlertDescription>
          <strong>Runtime readiness: unknown.</strong> Multi-stage failover automatically advances
          on retryable 429, 5xx, and pre-content timeouts while stopping on 4xx client errors.
          Publication records an immutable revision pointer.
        </AlertDescription>
      </Alert>

      {notice ? (
        <Alert variant={notice.tone === 'err' ? 'destructive' : 'default'}>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      ) : null}

      {/* Cooldown & Circuit Breaker Status Panel */}
      {targetStates.length > 0 ? (
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="text-base">Cooldown &amp; Circuit Breaker Status</CardTitle>
            <CardDescription>
              Failure-cause-aware target state (Retry-After cooldowns, consecutive 5xx/timeout
              circuits, and measured latency EMA).
            </CardDescription>
            {canWrite ? (
              <CardAction>
                <Button variant="outline" size="sm" onClick={() => void resetTargetState()}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  Reset all
                </Button>
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent className="pt-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {targetStates.map((st) => (
                <div
                  key={st.targetKey}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-[#fafbfc] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="m-0 truncate font-mono font-semibold">{st.targetKey}</p>
                    <p className="m-0 text-muted-foreground">
                      {st.latencyEmaMs !== null
                        ? `EMA ${st.latencyEmaMs}ms (${st.samples})`
                        : 'No latency samples'}
                      {st.reason ? ` · ${st.reason}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className={
                        st.circuit === 'closed'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : st.circuit === 'half-open'
                            ? 'border-amber-200 bg-amber-50 text-amber-950'
                            : 'border-rose-200 bg-rose-50 text-rose-900'
                      }
                    >
                      {st.circuit === 'closed'
                        ? 'Healthy'
                        : st.circuit === 'half-open'
                          ? 'Probing'
                          : st.reason === 'rate-limit'
                            ? 'Cooldown'
                            : 'Circuit open'}
                    </Badge>
                    {canWrite && st.circuit !== 'closed' ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Reset ${st.targetKey}`}
                        onClick={() => void resetTargetState(st.targetKey)}
                      >
                        <RotateCcw className="size-3.5" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Draft Multi-Stage Chain Editor */}
      {draftRoutes ? (
        <Card className="border-[#b9c9ee] bg-[#fbfcff]">
          <CardHeader className="border-b">
            <CardTitle className="text-base">Draft Multi-Stage Fallback Chain Editor</CardTitle>
            <CardDescription>
              Candidates sharing the same stage number form a stage lane governed by the selected
              strategy. When a stage exhausts retryable targets, execution advances to the next
              stage.
            </CardDescription>
            <CardAction className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setDraftRoutes(null)}>
                Discard draft
              </Button>
              <Button size="sm" disabled={saving} onClick={() => void saveDraftRevision()}>
                <Save className="size-3.5" aria-hidden="true" />
                {saving ? 'Saving…' : 'Save revision'}
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-5 pt-4">
            {draftRoutes.map((route, routeIdx) => {
              const stages = groupByStage(route.candidates);
              const isJev = route.strategy === 'jev-research' || route.strategy === 'jev';
              const updateRoute = (patch: Partial<EditableRoute>) => {
                setDraftRoutes((prev) =>
                  prev ? prev.map((r, i) => (i === routeIdx ? { ...r, ...patch } : r)) : null,
                );
              };
              const updateCandidate = (
                candId: string,
                patch: Partial<Destination & { weight: number }>,
              ) => {
                updateRoute({
                  candidates: route.candidates.map((c) =>
                    c.id === candId ? { ...c, ...patch } : c,
                  ),
                });
              };
              return (
                <div
                  key={route.id}
                  className="flex flex-col gap-4 rounded-xl border border-border bg-white p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Route className="size-4 text-[#2457c5]" aria-hidden="true" />
                      <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold">
                        {route.alias}
                      </code>
                      <fieldset
                        aria-label="Route strategy"
                        className="m-0 inline-flex border-0 rounded-lg bg-[#e9ecf1] p-0.5"
                      >
                        {STRATEGIES.map((st) => {
                          const active =
                            route.strategy === st.id ||
                            (st.id === 'jev-research' && route.strategy === 'jev') ||
                            (st.id === 'priority' && route.strategy === 'administrator-priority');
                          return (
                            <button
                              key={st.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => updateRoute({ strategy: st.id })}
                              className={
                                active
                                  ? 'inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-[#16181d] shadow-xs'
                                  : 'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-[#4a5260] hover:text-[#16181d]'
                              }
                            >
                              {st.id === 'jev-research' ? (
                                <Sparkles className="size-3 text-[#5c38a8]" aria-hidden="true" />
                              ) : null}
                              {st.label}
                            </button>
                          );
                        })}
                      </fieldset>
                    </div>
                    {onOpenPlayground ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          onOpenPlayground({
                            id: route.id,
                            alias: route.alias,
                            strategy: route.strategy,
                            candidates: route.candidates,
                            policy: {
                              maxAttempts: route.maxAttempts,
                              totalTimeoutMs: route.totalTimeoutMs,
                            },
                            sharePrompt: route.sharePrompt,
                            jevEnabled: route.jevEnabled,
                            minProbability: route.minProbability,
                            minMargin: route.minMargin,
                            timeoutMs: route.timeoutMs,
                            ...(route.question ? { question: route.question } : {}),
                            onUndecided: route.onUndecided,
                          })
                        }
                      >
                        <FlaskConical className="size-3.5" aria-hidden="true" />
                        Dry-run draft
                      </Button>
                    ) : null}
                  </div>

                  {/* Route Policy Controls */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`max-attempts-${route.id}`} className="text-xs">
                        Max attempts
                      </Label>
                      <Input
                        id={`max-attempts-${route.id}`}
                        type="number"
                        min={1}
                        max={32}
                        value={route.maxAttempts}
                        onChange={(e) =>
                          updateRoute({ maxAttempts: Math.max(1, Number(e.target.value) || 1) })
                        }
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`total-timeout-${route.id}`} className="text-xs">
                        Total budget (ms)
                      </Label>
                      <Input
                        id={`total-timeout-${route.id}`}
                        type="number"
                        min={1000}
                        max={300000}
                        value={route.totalTimeoutMs}
                        onChange={(e) =>
                          updateRoute({
                            totalTimeoutMs: Math.max(1000, Number(e.target.value) || 45000),
                          })
                        }
                      />
                    </div>
                    {isJev ? (
                      <>
                        <div className="flex flex-col gap-1">
                          <Label htmlFor={`jev-minp-${route.id}`} className="text-xs">
                            Jev min prob (0–1)
                          </Label>
                          <Input
                            id={`jev-minp-${route.id}`}
                            type="number"
                            step="0.05"
                            min={0}
                            max={1}
                            value={route.minProbability}
                            onChange={(e) =>
                              updateRoute({
                                minProbability: Math.min(1, Math.max(0, Number(e.target.value))),
                              })
                            }
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <Label htmlFor={`jev-fall-${route.id}`} className="text-xs">
                            Jev fallback
                          </Label>
                          <select
                            id={`jev-fall-${route.id}`}
                            className="h-9 rounded-md border border-input bg-background px-2 text-xs"
                            value={route.onUndecided}
                            onChange={(e) =>
                              updateRoute({
                                onUndecided: e.target.value as 'priority' | 'weighted' | 'latency',
                              })
                            }
                          >
                            <option value="priority">Priority</option>
                            <option value="weighted">Weighted</option>
                            <option value="latency">Latency</option>
                          </select>
                        </div>
                      </>
                    ) : null}
                  </div>

                  {/* Multi-Stage Pipeline Lanes */}
                  <div className="flex gap-3 overflow-x-auto rounded-lg border border-border bg-[#f7f8fa] p-3">
                    {stages.map(([stageNum, stageCands], sIdx) => (
                      <div
                        key={stageNum}
                        className="flex min-w-56 flex-col gap-2 rounded-lg border border-[#dde1e9] bg-[#f0f2f6] p-2.5"
                      >
                        <div className="flex items-center justify-between text-xs font-semibold">
                          <span>
                            Stage {sIdx + 1} (prio {stageNum})
                          </span>
                          <Badge variant="secondary" className="text-[10px]">
                            {stageCands.length} target{stageCands.length === 1 ? '' : 's'}
                          </Badge>
                        </div>
                        {stageCands.map((cand) => {
                          const st = stateByTarget.get(cand.id);
                          return (
                            <div
                              key={cand.id}
                              className="flex flex-col gap-2 rounded-md border border-[#d9dde6] bg-white p-2.5 text-xs"
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate font-mono font-semibold">{cand.id}</span>
                                {st && st.circuit !== 'closed' ? (
                                  <Badge
                                    variant="outline"
                                    className="border-amber-200 bg-amber-50 text-amber-950 text-[10px]"
                                  >
                                    <AlertTriangle className="size-2.5" aria-hidden="true" />
                                    {st.reason ?? st.circuit}
                                  </Badge>
                                ) : null}
                              </div>
                              <p className="m-0 truncate font-mono text-[11px] text-muted-foreground">
                                {cand.providerId} / {cand.upstreamModelId}
                              </p>
                              <div className="grid grid-cols-2 gap-1.5">
                                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                                  Stage / Prio
                                  <input
                                    type="number"
                                    className="h-7 rounded border border-input px-1.5 font-mono text-xs text-foreground"
                                    value={cand.priority}
                                    onChange={(e) =>
                                      updateCandidate(cand.id, {
                                        priority: Number.parseInt(e.target.value, 10) || 0,
                                      })
                                    }
                                  />
                                </label>
                                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                                  Weight
                                  <input
                                    type="number"
                                    min={1}
                                    max={1000}
                                    className="h-7 rounded border border-input px-1.5 font-mono text-xs text-foreground"
                                    value={cand.weight}
                                    onChange={(e) =>
                                      updateCandidate(cand.id, {
                                        weight: Math.max(
                                          1,
                                          Number.parseInt(e.target.value, 10) || 1,
                                        ),
                                      })
                                    }
                                  />
                                </label>
                              </div>
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Move ${cand.id} to earlier stage`}
                                  onClick={() =>
                                    updateCandidate(cand.id, { priority: cand.priority - 10 })
                                  }
                                >
                                  <ArrowUp className="size-3" aria-hidden="true" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Move ${cand.id} to later stage`}
                                  onClick={() =>
                                    updateCandidate(cand.id, { priority: cand.priority + 10 })
                                  }
                                >
                                  <ArrowDown className="size-3" aria-hidden="true" />
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      {/* Publication & Revision Controls */}
      <Card>
        <CardHeader className="border-b flex flex-col gap-2 sm:grid">
          <CardTitle className="tabular-nums">
            {data
              ? `Published revision: ${data.publication.revision ?? 'None'} · Generation ${data.publication.generation}`
              : 'Loading publication…'}
          </CardTitle>
          <CardDescription>
            Saved immutable revisions from POST /management/v1/routing-configurations/read.
          </CardDescription>
          <CardAction className="flex flex-wrap items-center gap-2">
            {canWrite &&
            activeRevision !== null &&
            activeRevision !== data?.publication.revision ? (
              <Button
                size="sm"
                disabled={saving}
                onClick={() => void publishRevision(activeRevision)}
              >
                <Upload className="size-3.5" aria-hidden="true" />
                Publish rev {activeRevision}
              </Button>
            ) : null}
            {data?.publication.revision !== null && data?.publication.revision !== undefined ? (
              <Badge
                variant="outline"
                className="border-emerald-200 bg-emerald-50 text-emerald-900"
              >
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                Revision {data.publication.revision} published
              </Badge>
            ) : (
              <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-950">
                Unpublished
              </Badge>
            )}
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {revisions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {revisions.map((rev) => (
                <Button
                  key={rev.revision}
                  variant={activeRevision === rev.revision ? 'default' : 'outline'}
                  size="sm"
                  className="min-h-11 md:min-h-9"
                  onClick={() => setSelectedRevision(rev.revision)}
                >
                  Revision {rev.revision}
                  {data?.publication.revision === rev.revision ? ' (published)' : ''}
                </Button>
              ))}
            </div>
          ) : null}

          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = lookupInput.trim();
              if (!/^[1-9]\d*$/u.test(trimmed)) {
                setLookupError('Enter a positive integer revision number.');
                return;
              }
              setLookupError(null);
              setSelectedRevision(Number(trimmed));
            }}
          >
            <div className="flex flex-1 min-w-48 flex-col gap-1.5">
              <Label htmlFor="routing-rev-lookup">Saved revision number</Label>
              <Input
                id="routing-rev-lookup"
                className="min-h-11 md:min-h-9"
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
                placeholder="e.g. 2"
                aria-invalid={lookupError ? 'true' : undefined}
              />
            </div>
            <Button
              type="submit"
              variant="outline"
              className="w-full min-h-11 sm:w-auto md:min-h-9"
            >
              Read saved revision
            </Button>
          </form>
          {lookupError ? (
            <p role="alert" className="text-xs font-semibold text-destructive">
              {lookupError}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {data?.configuration ? (
        <>
          <Card>
            <CardHeader className="border-b">
              <CardTitle>Registered destinations</CardTitle>
              <CardDescription>
                Allowed upstream origins registered in revision {activeRevision ?? 'current'}.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.configuration.providers.map((provider) => (
                <div
                  key={provider.id}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-background p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
                      {provider.id}
                    </code>
                    <Badge
                      variant="outline"
                      className={
                        provider.kind === 'openrouter'
                          ? 'border-violet-200 bg-violet-50 text-violet-950'
                          : 'border-sky-200 bg-sky-50 text-sky-950'
                      }
                    >
                      {provider.kind === 'openrouter' ? 'OpenRouter' : `Direct (${provider.kind})`}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground break-all">{provider.origin}</p>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b">
              <CardTitle>Ordered route candidates</CardTitle>
              <CardDescription>
                Multi-stage routing table with transport, final inference providers, stage priority,
                and live cooldown status.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {data.configuration.routes.map((route) => (
                <div key={route.id} className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Route className="size-4 text-muted-foreground" aria-hidden="true" />
                      <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
                        {route.alias}
                      </code>
                      <Badge
                        variant="secondary"
                        className={
                          route.strategy === 'jev' || route.strategy === 'jev-research'
                            ? 'bg-[#f0ebfb] text-[#5c38a8]'
                            : undefined
                        }
                      >
                        {route.strategy}
                      </Badge>
                      {route.policy?.maxAttempts ? (
                        <Badge variant="outline">Max attempts: {route.policy.maxAttempts}</Badge>
                      ) : null}
                      <Badge variant="outline">
                        Prompt sharing: {route.sharePrompt ? 'enabled' : 'disabled'}
                      </Badge>
                    </div>
                    {onOpenPlayground ? (
                      <Button variant="outline" size="sm" onClick={() => onOpenPlayground(route)}>
                        <FlaskConical className="size-3.5" aria-hidden="true" />
                        Test in Playground
                      </Button>
                    ) : null}
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Stage / Prio</TableHead>
                        <TableHead>Candidate ID</TableHead>
                        <TableHead>Weight</TableHead>
                        <TableHead>Transport</TableHead>
                        <TableHead>Final provider</TableHead>
                        <TableHead>Upstream model</TableHead>
                        <TableHead>Circuit</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {route.candidates.map((cand) => {
                        const st = stateByTarget.get(cand.id);
                        return (
                          <TableRow key={cand.id}>
                            <TableCell className="font-mono font-semibold">
                              {cand.priority}
                            </TableCell>
                            <TableCell className="font-mono text-xs">{cand.id}</TableCell>
                            <TableCell className="font-mono text-xs">{cand.weight ?? 1}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {cand.transportProviderId}
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className={
                                  cand.providerSlug
                                    ? 'border-violet-200 bg-violet-50 text-violet-950'
                                    : 'border-sky-200 bg-sky-50 text-sky-950'
                                }
                              >
                                {cand.providerId}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs">
                              {cand.upstreamModelId}
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className={
                                  !st || st.circuit === 'closed'
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                                    : 'border-amber-200 bg-amber-50 text-amber-950'
                                }
                              >
                                {!st || st.circuit === 'closed'
                                  ? 'Healthy'
                                  : (st.reason ?? st.circuit)}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      ) : null}
    </section>
  );
}
