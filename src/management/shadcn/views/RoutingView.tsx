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
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type {
  ConfigurationDisplay,
  ConfigurationRead,
  ConfigurationRouteStrategy,
  Destination,
} from '../../owned-configuration-client.ts';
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
import { Switch } from '../ds/switch.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ds/table.tsx';
import { useI18n } from '../lib/preferences.tsx';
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

export interface JevConfigPayload {
  readonly enabled: boolean;
  readonly endpointUrl: string | null;
  readonly origin: string | null;
  readonly model: string | null;
  readonly timeoutMs: number;
  readonly defaultSharePrompt: boolean;
  readonly tokenConfigured: boolean;
  readonly tokenUpdatedAt: number | null;
  readonly updatedAt: number | null;
  readonly source: 'database' | 'environment' | 'unconfigured';
  readonly writable?: boolean;
  readonly envFallbackAvailable?: boolean;
}

export interface JevTestResultPayload {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly status: number | null;
  readonly modelUsed: string | null;
  readonly error: string | null;
}

export interface RoutingViewProps {
  readonly request: CatalogRequest;
  readonly canWrite?: boolean;
  readonly canWriteJev?: boolean;
  readonly jevConfigWritable?: boolean;
  readonly jevChoiceEnabled?: boolean;
  readonly jevChoiceOrigin?: string;
  readonly onJevStatusChanged?: (next: {
    readonly active: boolean;
    readonly origin: string | null;
  }) => void;
  readonly onOpenPlayground?: (draftRoute: PlaygroundDraftRoute) => void;
  readonly onUnauthenticated: () => void;
}

const STRATEGIES: readonly {
  readonly id: ConfigurationRouteStrategy;
  readonly labelKey:
    | 'routing.strategyPriority'
    | 'routing.strategyWeighted'
    | 'routing.strategyLatency'
    | 'routing.strategyJevChoice';
}[] = [
  { id: 'priority', labelKey: 'routing.strategyPriority' },
  { id: 'weighted', labelKey: 'routing.strategyWeighted' },
  { id: 'latency', labelKey: 'routing.strategyLatency' },
  { id: 'jev-research', labelKey: 'routing.strategyJevChoice' },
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
  canWriteJev,
  jevConfigWritable = false,
  jevChoiceEnabled = false,
  jevChoiceOrigin,
  onJevStatusChanged,
  onOpenPlayground,
  onUnauthenticated,
}: RoutingViewProps) {
  const { t } = useI18n();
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
  const [stateJev, setStateJev] = useState<{ configured: boolean; origin?: string } | null>(null);
  const [jevConfig, setJevConfig] = useState<JevConfigPayload | null>(null);
  const [jevEnabled, setJevEnabled] = useState(false);
  const [jevEndpointUrl, setJevEndpointUrl] = useState('');
  const [jevToken, setJevToken] = useState('');
  const [jevClearToken, setJevClearToken] = useState(false);
  const [jevModel, setJevModel] = useState('');
  const [jevTimeoutMs, setJevTimeoutMs] = useState('3000');
  const [jevDefaultSharePrompt, setJevDefaultSharePrompt] = useState(false);
  const [jevSaving, setJevSaving] = useState(false);
  const [jevTesting, setJevTesting] = useState(false);
  const [jevResetting, setJevResetting] = useState(false);
  const [jevNotice, setJevNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [jevTestResult, setJevTestResult] = useState<JevTestResultPayload | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Clear write-only token input on pagehide (matching built-in dashboard secret hygiene).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const clearSecrets = () => {
      setJevToken('');
      setJevClearToken(false);
    };
    window.addEventListener('pagehide', clearSecrets);
    return () => {
      window.removeEventListener('pagehide', clearSecrets);
    };
  }, []);

  const applyJevPayload = useCallback(
    (payload: JevConfigPayload) => {
      setJevConfig(payload);
      setJevEnabled(payload.enabled);
      setJevEndpointUrl(payload.endpointUrl ?? payload.origin ?? '');
      setJevToken('');
      setJevClearToken(false);
      setJevModel(payload.model ?? '');
      setJevTimeoutMs(String(payload.timeoutMs ?? 3000));
      setJevDefaultSharePrompt(payload.defaultSharePrompt);
      const active = payload.enabled && payload.tokenConfigured;
      setStateJev({
        configured: active,
        ...(payload.origin ? { origin: payload.origin } : {}),
      });
      onJevStatusChanged?.({ active, origin: payload.origin });
    },
    [onJevStatusChanged],
  );

  const loadJevConfig = useCallback(async () => {
    try {
      const res = await request('/management/v1/routing/jev', { cache: 'no-store' });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const body = (await res.json()) as JevConfigPayload;
        applyJevPayload(body);
      }
    } catch {
      // Optional on preview runtimes.
    }
  }, [request, onUnauthenticated, applyJevPayload]);

  const saveJevConfig = useCallback(async () => {
    const endpoint = jevEndpointUrl.trim();
    if (!endpoint) {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.endpointRequired') });
      return;
    }
    const timeoutVal = Number.parseInt(jevTimeoutMs, 10);
    if (!Number.isSafeInteger(timeoutVal) || timeoutVal < 500 || timeoutVal > 30000) {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.timeoutRangeError') });
      return;
    }
    setJevSaving(true);
    setJevNotice(null);
    try {
      const body: Record<string, unknown> = {
        enabled: jevEnabled,
        endpointUrl: endpoint,
        model: jevModel.trim() || null,
        timeoutMs: timeoutVal,
        defaultSharePrompt: jevDefaultSharePrompt,
        ...(jevToken.trim() ? { token: jevToken.trim() } : {}),
        ...(jevClearToken ? { clearToken: true } : {}),
      };
      const res = await request('/management/v1/routing/jev', {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const saved = (await res.json()) as JevConfigPayload;
        applyJevPayload(saved);
        setJevNotice({ tone: 'ok', text: t('routing.jevConfig.savedNotice') });
      } else {
        const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
        setJevNotice({
          tone: 'err',
          text: errBody?.message ?? t('routing.jevConfig.saveFailed'),
        });
      }
    } catch {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.saveFailed') });
    } finally {
      setJevSaving(false);
    }
  }, [
    jevEnabled,
    jevEndpointUrl,
    jevModel,
    jevTimeoutMs,
    jevDefaultSharePrompt,
    jevToken,
    jevClearToken,
    request,
    onUnauthenticated,
    applyJevPayload,
    t,
  ]);

  const testJevConnection = useCallback(async () => {
    setJevTesting(true);
    setJevTestResult(null);
    setJevNotice(null);
    try {
      const timeoutVal = Number.parseInt(jevTimeoutMs, 10);
      const body: Record<string, unknown> = {
        ...(jevEndpointUrl.trim() ? { endpointUrl: jevEndpointUrl.trim() } : {}),
        ...(jevToken.trim() ? { token: jevToken.trim() } : {}),
        ...(jevClearToken ? { clearToken: true } : {}),
        model: jevModel.trim() || null,
        ...(Number.isSafeInteger(timeoutVal) && timeoutVal >= 500 && timeoutVal <= 30000
          ? { timeoutMs: timeoutVal }
          : {}),
      };
      const res = await request('/management/v1/routing/jev/test', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const result = (await res.json()) as JevTestResultPayload;
        setJevTestResult(result);
      } else {
        const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
        setJevNotice({
          tone: 'err',
          text: errBody?.message ?? t('routing.jevConfig.testFailed'),
        });
      }
    } catch {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.testFailed') });
    } finally {
      setJevTesting(false);
    }
  }, [
    jevEndpointUrl,
    jevToken,
    jevClearToken,
    jevModel,
    jevTimeoutMs,
    request,
    onUnauthenticated,
    t,
  ]);

  const resetJevConfig = useCallback(async () => {
    setJevResetting(true);
    setJevNotice(null);
    setJevTestResult(null);
    try {
      const res = await request('/management/v1/routing/jev', {
        method: 'DELETE',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const resetBody = (await res.json()) as JevConfigPayload;
        applyJevPayload(resetBody);
        setJevNotice({ tone: 'ok', text: t('routing.jevConfig.resetNotice') });
      } else {
        setJevNotice({ tone: 'err', text: t('routing.jevConfig.resetFailed') });
      }
    } catch {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.resetFailed') });
    } finally {
      setJevResetting(false);
    }
  }, [request, onUnauthenticated, applyJevPayload, t]);

  const refresh = useCallback(() => {
    setLookupError(null);
    setReloadTick((tck) => tck + 1);
  }, []);

  const loadTargetStates = useCallback(async () => {
    try {
      const res = await request('/management/v1/routing/state', { cache: 'no-store' });
      if (res.ok) {
        const body = (await res.json()) as {
          targets?: TargetStateItem[];
          capabilities?: { jevChoice?: boolean };
          jev?: { configured?: boolean; origin?: string };
        };
        if (Array.isArray(body.targets)) setTargetStates(body.targets);
        if (body.jev || body.capabilities) {
          setStateJev({
            configured: body.jev?.configured === true || body.capabilities?.jevChoice === true,
            ...(typeof body.jev?.origin === 'string' ? { origin: body.jev.origin } : {}),
          });
        }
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
    void loadJevConfig();

    return () => {
      active = false;
      abort.abort();
    };
  }, [request, onUnauthenticated, selectedRevision, reloadTick, loadTargetStates, loadJevConfig]);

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
              ? t('routing.resetTargetNotice', { target: targetKey })
              : t('routing.resetAllNotice'),
          });
        } else {
          setNotice({ tone: 'err', text: t('routing.resetFailedHttp', { status: res.status }) });
        }
      } catch {
        setNotice({ tone: 'err', text: t('routing.resetUnavailable') });
      }
    },
    [request, onUnauthenticated, t],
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
          text: t('routing.savedImmutableNotice', { revision: created.revision }),
        });
        refresh();
      } else {
        setNotice({ tone: 'err', text: t('routing.saveRejectedHttp', { status: res.status }) });
      }
    } catch {
      setNotice({ tone: 'err', text: t('routing.saveFailed') });
    } finally {
      setSaving(false);
    }
  }, [draftRoutes, data, request, onUnauthenticated, refresh, t]);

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
          setNotice({ tone: 'ok', text: t('routing.publishedNoticeSimple', { revision }) });
          refresh();
        } else {
          setNotice({
            tone: 'err',
            text: t('routing.publishRejectedHttp', { status: res.status }),
          });
        }
      } catch {
        setNotice({ tone: 'err', text: t('routing.publishFailed') });
      } finally {
        setSaving(false);
      }
    },
    [data, request, onUnauthenticated, refresh, t],
  );

  if (status === 'unauthenticated') return <BoundaryCard kind="unauthenticated" />;
  if (status === 'denied') return <BoundaryCard kind="denied" />;
  if (status === 'unavailable') return <BoundaryCard kind="unavailable" onRetry={refresh} />;

  const activeRevision = selectedRevision ?? data?.publication.revision ?? null;
  const stateByTarget = new Map(targetStates.map((s) => [s.targetKey, s]));
  const jevActive = stateJev?.configured ?? jevChoiceEnabled;
  const effectiveJevOrigin = stateJev?.origin ?? jevChoiceOrigin;
  const hasJevWritePerm = canWriteJev ?? canWrite;
  const jevStorageWritable = jevConfig ? jevConfig.writable === true : jevConfigWritable;
  const jevEditable = hasJevWritePerm && jevStorageWritable;

  return (
    <section aria-label={t('routing.shadcnTitle')} className="flex flex-col gap-4 sm:gap-6">
      <PageHeader
        eyebrow={t('nav.group.routingModels')}
        title={t('routing.v4Title')}
        description={t('routing.v4Subtitle')}
        actions={
          <>
            <Badge
              variant="outline"
              className={
                jevActive
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                  : 'border-border bg-muted text-muted-foreground'
              }
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              {jevActive ? t('routing.jevBadgeActive') : t('routing.jevBadgeDisabled')}
              {jevActive && effectiveJevOrigin ? ` · ${effectiveJevOrigin}` : ''}
            </Badge>
            {canWrite && data?.configuration && !draftRoutes ? (
              <Button
                size="sm"
                className="min-h-11 md:min-h-9"
                onClick={() => {
                  if (data.configuration) setDraftRoutes(toEditableRoutes(data.configuration));
                }}
              >
                {t('routing.editMultiStageChain')}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              className="w-full min-h-11 sm:w-auto md:min-h-9"
              onClick={refresh}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              {t('routing.refreshPublication')}
            </Button>
          </>
        }
      />

      <Alert>
        <Info className="size-4" aria-hidden="true" />
        <AlertDescription>
          <strong>{t('overview.runtimeReadinessUnknown')}.</strong> {t('routing.v4ReadinessNote')}
        </AlertDescription>
      </Alert>

      {notice ? (
        <Alert variant={notice.tone === 'err' ? 'destructive' : 'default'}>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      ) : null}

      {/* Jev Choice Direct Configuration Card */}
      <Card id="jev-config-panel" data-panel="jev-config">
        <CardHeader className="border-b">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="size-4 text-brand" aria-hidden="true" />
                {t('routing.jevConfig.title')}
              </CardTitle>
              <CardDescription>{t('routing.jevConfig.subtitle')}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                variant="outline"
                className={
                  jevActive
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                    : 'border-border bg-muted text-muted-foreground'
                }
              >
                {jevActive ? t('routing.jevBadgeActive') : t('routing.jevBadgeDisabled')}
              </Badge>
              <Badge variant="secondary">
                {jevConfig?.source === 'database'
                  ? t('routing.jevConfig.sourceDatabase')
                  : jevConfig?.source === 'environment'
                    ? t('routing.jevConfig.sourceEnvironment')
                    : t('routing.jevConfig.sourceUnconfigured')}
              </Badge>
              <Badge variant="outline">
                {jevConfig?.tokenConfigured
                  ? t('routing.jevConfig.tokenConfigured')
                  : t('routing.jevConfig.tokenNotConfigured')}
              </Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 pt-4">
          {jevNotice ? (
            <Alert variant={jevNotice.tone === 'err' ? 'destructive' : 'default'}>
              <AlertDescription>{jevNotice.text}</AlertDescription>
            </Alert>
          ) : null}

          {jevTestResult ? (
            <Alert variant={jevTestResult.ok ? 'default' : 'destructive'}>
              <AlertDescription>
                {jevTestResult.ok
                  ? jevTestResult.modelUsed
                    ? t('routing.jevConfig.testOkModel', {
                        ms: jevTestResult.latencyMs,
                        status: jevTestResult.status ?? 200,
                        model: jevTestResult.modelUsed,
                      })
                    : t('routing.jevConfig.testOk', {
                        ms: jevTestResult.latencyMs,
                        status: jevTestResult.status ?? 200,
                      })
                  : t('routing.jevConfig.testError', {
                      error: jevTestResult.error ?? 'error',
                      ms: jevTestResult.latencyMs,
                    })}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
              <div className="min-w-0">
                <Label htmlFor="jev-enabled-switch" className="text-sm font-medium">
                  {t('routing.jevConfig.enableLabel')}
                </Label>
                <p className="m-0 text-xs text-muted-foreground">
                  {t('routing.jevConfig.enableHint')}
                </p>
              </div>
              <Switch
                id="jev-enabled-switch"
                checked={jevEnabled}
                disabled={!jevEditable}
                onCheckedChange={setJevEnabled}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
              <div className="min-w-0">
                <Label htmlFor="jev-share-prompt-switch" className="text-sm font-medium">
                  {t('routing.jevConfig.sharePromptLabel')}
                </Label>
                <p className="m-0 text-xs text-muted-foreground">
                  {t('routing.jevConfig.sharePromptHint')}
                </p>
              </div>
              <Switch
                id="jev-share-prompt-switch"
                checked={jevDefaultSharePrompt}
                disabled={!jevEditable}
                onCheckedChange={setJevDefaultSharePrompt}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="jev-endpoint-url">{t('routing.jevConfig.endpointLabel')}</Label>
              <Input
                id="jev-endpoint-url"
                type="text"
                value={jevEndpointUrl}
                disabled={!jevEditable}
                placeholder={t('routing.jevConfig.endpointPlaceholder')}
                onChange={(e) => setJevEndpointUrl(e.target.value)}
              />
              <p className="m-0 text-xs text-muted-foreground">
                {t('routing.jevConfig.endpointHint')}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="jev-model-input">{t('routing.jevConfig.modelLabel')}</Label>
              <Input
                id="jev-model-input"
                type="text"
                value={jevModel}
                disabled={!jevEditable}
                placeholder={t('routing.jevConfig.modelPlaceholder')}
                onChange={(e) => setJevModel(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="jev-token-input">{t('routing.jevConfig.tokenLabel')}</Label>
              <Input
                id="jev-token-input"
                type="password"
                autoComplete="off"
                value={jevToken}
                disabled={!jevEditable}
                placeholder={
                  jevConfig?.tokenConfigured
                    ? t('routing.jevConfig.tokenKeepPlaceholder')
                    : t('routing.jevConfig.tokenPlaceholder')
                }
                onChange={(e) => {
                  setJevToken(e.target.value);
                  if (e.target.value.trim()) setJevClearToken(false);
                }}
              />
              <p className="m-0 text-xs text-muted-foreground">
                {t('routing.jevConfig.tokenEncryptedNote')}
              </p>
              {jevConfig?.tokenConfigured && jevEditable ? (
                <label className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={jevClearToken}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setJevClearToken(next);
                      if (next) setJevToken('');
                    }}
                  />
                  <span>{t('routing.jevConfig.clearTokenLabel')}</span>
                </label>
              ) : null}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="jev-timeout-input">{t('routing.jevConfig.timeoutLabel')}</Label>
              <Input
                id="jev-timeout-input"
                type="number"
                min={500}
                max={30000}
                value={jevTimeoutMs}
                disabled={!jevEditable}
                onChange={(e) => setJevTimeoutMs(e.target.value)}
              />
              <p className="m-0 text-xs text-muted-foreground">
                {t('routing.jevConfig.timeoutHint')}
              </p>
            </div>
          </div>

          {!jevEditable ? (
            <p className="m-0 text-xs text-muted-foreground">
              {!hasJevWritePerm
                ? t('routing.jevConfig.readOnlyPermissionNote')
                : t('routing.jevConfig.readOnlyStorageNote')}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              disabled={!jevEditable || jevSaving}
              onClick={() => void saveJevConfig()}
            >
              <Save className="size-4" aria-hidden="true" />
              {jevSaving ? t('routing.jevConfig.savingBtn') : t('routing.jevConfig.saveBtn')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!hasJevWritePerm || jevTesting}
              onClick={() => void testJevConnection()}
            >
              <Zap className="size-4" aria-hidden="true" />
              {jevTesting ? t('routing.jevConfig.testingBtn') : t('routing.jevConfig.testBtn')}
            </Button>
            {jevConfig?.source === 'database' && jevEditable ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={jevResetting}
                onClick={() => void resetJevConfig()}
              >
                <RotateCcw className="size-4" aria-hidden="true" />
                {jevResetting
                  ? t('routing.jevConfig.resettingBtn')
                  : t('routing.jevConfig.resetBtn')}
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {/* Cooldown & Circuit Breaker Status Panel */}
      {targetStates.length > 0 ? (
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="text-base">{t('routing.cooldownShadcnTitle')}</CardTitle>
            <CardDescription>{t('routing.cooldownDesc')}</CardDescription>
            {canWrite ? (
              <CardAction>
                <Button variant="outline" size="sm" onClick={() => void resetTargetState()}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  {t('routing.resetAllBtn')}
                </Button>
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent className="pt-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {targetStates.map((st) => (
                <div
                  key={st.targetKey}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="m-0 truncate font-mono font-semibold text-foreground">
                      {st.targetKey}
                    </p>
                    <p className="m-0 text-muted-foreground">
                      {st.latencyEmaMs !== null
                        ? t('routing.emaSamples', { ms: st.latencyEmaMs, samples: st.samples })
                        : t('routing.noLatencySamples')}
                      {st.reason ? ` · ${st.reason}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className={
                        st.circuit === 'closed'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                          : st.circuit === 'half-open'
                            ? 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                            : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                      }
                    >
                      {st.circuit === 'closed'
                        ? t('routing.circuitHealthy')
                        : st.circuit === 'half-open'
                          ? t('routing.circuitProbing')
                          : st.reason === 'rate-limit'
                            ? t('routing.circuitCooldown')
                            : t('routing.circuitOpen')}
                    </Badge>
                    {canWrite && st.circuit !== 'closed' ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t('routing.resetTargetAria', { target: st.targetKey })}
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
        <Card className="border-primary/40 bg-card">
          <CardHeader className="border-b">
            <CardTitle className="text-base">{t('routing.draftEditorTitle')}</CardTitle>
            <CardDescription>{t('routing.draftEditorDesc')}</CardDescription>
            <CardAction className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setDraftRoutes(null)}>
                {t('routing.discardDraft')}
              </Button>
              <Button size="sm" disabled={saving} onClick={() => void saveDraftRevision()}>
                <Save className="size-3.5" aria-hidden="true" />
                {saving ? t('routing.saving') : t('routing.saveRevision')}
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
                  className="flex flex-col gap-4 rounded-xl border border-border bg-background p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Route className="size-4 text-brand" aria-hidden="true" />
                      <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
                        {route.alias}
                      </code>
                      <fieldset
                        aria-label={t('routing.routeStrategyAria')}
                        className="m-0 inline-flex border-0 rounded-lg bg-muted p-0.5"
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
                                  ? 'inline-flex items-center gap-1 rounded-md bg-card px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs'
                                  : 'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground'
                              }
                            >
                              {st.id === 'jev-research' ? (
                                <Sparkles
                                  className="size-3 text-violet-600 dark:text-violet-400"
                                  aria-hidden="true"
                                />
                              ) : null}
                              {t(st.labelKey)}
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
                        {t('routing.dryRunDraft')}
                      </Button>
                    ) : null}
                  </div>

                  {/* Route Policy Controls */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`max-attempts-${route.id}`} className="text-xs">
                        {t('routing.maxAttempts')}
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
                        {t('routing.totalBudgetMs')}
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
                            {t('routing.jevMinProb')}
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
                            {t('routing.jevFallback')}
                          </Label>
                          <select
                            id={`jev-fall-${route.id}`}
                            className="h-9 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                            value={route.onUndecided}
                            onChange={(e) =>
                              updateRoute({
                                onUndecided: e.target.value as 'priority' | 'weighted' | 'latency',
                              })
                            }
                          >
                            <option value="priority">{t('routing.strategyPriority')}</option>
                            <option value="weighted">{t('routing.strategyWeighted')}</option>
                            <option value="latency">{t('routing.strategyLatency')}</option>
                          </select>
                        </div>
                      </>
                    ) : null}
                  </div>

                  {/* Multi-Stage Pipeline Lanes */}
                  <div className="flex gap-3 overflow-x-auto rounded-lg border border-border bg-muted/40 p-3">
                    {stages.map(([stageNum, stageCands], sIdx) => (
                      <div
                        key={stageNum}
                        className="flex min-w-56 flex-col gap-2 rounded-lg border border-border bg-muted/60 p-2.5"
                      >
                        <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                          <span>
                            {t('routing.stageLabel', { index: sIdx + 1, prio: stageNum })}
                          </span>
                          <Badge variant="secondary" className="text-[10px]">
                            {stageCands.length === 1
                              ? t('routing.targetSingular', { count: stageCands.length })
                              : t('routing.targetPlural', { count: stageCands.length })}
                          </Badge>
                        </div>
                        {stageCands.map((cand) => {
                          const st = stateByTarget.get(cand.id);
                          return (
                            <div
                              key={cand.id}
                              className="flex flex-col gap-2 rounded-md border border-border bg-card p-2.5 text-xs"
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate font-mono font-semibold text-foreground">
                                  {cand.id}
                                </span>
                                {st && st.circuit !== 'closed' ? (
                                  <Badge
                                    variant="outline"
                                    className="border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200 text-[10px]"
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
                                  {t('routing.colStagePrioShort')}
                                  <input
                                    type="number"
                                    className="h-7 rounded border border-input bg-background px-1.5 font-mono text-xs text-foreground"
                                    value={cand.priority}
                                    onChange={(e) =>
                                      updateCandidate(cand.id, {
                                        priority: Number.parseInt(e.target.value, 10) || 0,
                                      })
                                    }
                                  />
                                </label>
                                <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
                                  {t('routing.colWeight')}
                                  <input
                                    type="number"
                                    min={1}
                                    max={1000}
                                    className="h-7 rounded border border-input bg-background px-1.5 font-mono text-xs text-foreground"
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
                                  aria-label={t('routing.moveEarlierStageAria', { id: cand.id })}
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
                                  aria-label={t('routing.moveLaterStageAria', { id: cand.id })}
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
              ? t('routing.publishedRevisionColon', {
                  revision: data.publication.revision ?? t('common.none'),
                  generation: data.publication.generation,
                })
              : t('routing.loadingPublication')}
          </CardTitle>
          <CardDescription>{t('routing.shadcnSavedRevisionsDesc')}</CardDescription>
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
                {t('routing.publishRev', { revision: activeRevision })}
              </Button>
            ) : null}
            {data?.publication.revision !== null && data?.publication.revision !== undefined ? (
              <Badge
                variant="outline"
                className="border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
              >
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                {t('routing.revisionPublishedBadge', { revision: data.publication.revision })}
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
              >
                {t('common.unpublished')}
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
                  {t('routing.revisionLabel', { revision: rev.revision })}
                  {data?.publication.revision === rev.revision
                    ? t('routing.revisionPublishedSuffix')
                    : ''}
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
                setLookupError(t('routing.errPositiveIntRevision'));
                return;
              }
              setLookupError(null);
              setSelectedRevision(Number(trimmed));
            }}
          >
            <div className="flex flex-1 min-w-48 flex-col gap-1.5">
              <Label htmlFor="routing-rev-lookup">{t('routing.savedRevisionNumber')}</Label>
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
              {t('routing.readSavedRevision')}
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
              <CardTitle>{t('routing.registeredDestinations')}</CardTitle>
              <CardDescription>
                {t('routing.shadcnDestinationsDesc', {
                  revision: activeRevision ?? t('common.current'),
                })}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.configuration.providers.map((provider) => (
                <div
                  key={provider.id}
                  className="rounded-lg flex flex-col gap-2 border border-border bg-background p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
                      {provider.id}
                    </code>
                    <Badge
                      variant="outline"
                      className={
                        provider.kind === 'openrouter'
                          ? 'border-violet-200 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200'
                          : 'border-info/30 bg-info-soft text-info'
                      }
                    >
                      {provider.kind === 'openrouter'
                        ? 'OpenRouter'
                        : t('routing.directParen', { kind: provider.kind })}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground break-all">{provider.origin}</p>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b">
              <CardTitle>{t('routing.orderedRouteCandidates')}</CardTitle>
              <CardDescription>{t('routing.v4RoutesDesc')}</CardDescription>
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
                            ? 'bg-violet-100 text-violet-900 dark:bg-violet-950/60 dark:text-violet-200'
                            : undefined
                        }
                      >
                        {route.strategy}
                      </Badge>
                      {route.policy?.maxAttempts ? (
                        <Badge variant="outline">
                          {t('routing.maxAttemptsBadge', { count: route.policy.maxAttempts })}
                        </Badge>
                      ) : null}
                      <Badge variant="outline">
                        {route.sharePrompt
                          ? t('routing.promptSharingEnabled')
                          : t('routing.promptSharingDisabled')}
                      </Badge>
                    </div>
                    {onOpenPlayground ? (
                      <Button variant="outline" size="sm" onClick={() => onOpenPlayground(route)}>
                        <FlaskConical className="size-3.5" aria-hidden="true" />
                        {t('routing.testInPlayground')}
                      </Button>
                    ) : null}
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('routing.colStagePrioShort')}</TableHead>
                        <TableHead>{t('routing.colCandidateId')}</TableHead>
                        <TableHead>{t('routing.colWeight')}</TableHead>
                        <TableHead>{t('models.colTransport')}</TableHead>
                        <TableHead>{t('models.colFinalProvider')}</TableHead>
                        <TableHead>{t('models.colUpstreamModel')}</TableHead>
                        <TableHead>{t('routing.colCircuit')}</TableHead>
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
                                    ? 'border-violet-200 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200'
                                    : 'border-info/30 bg-info-soft text-info'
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
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                                    : 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                                }
                              >
                                {!st || st.circuit === 'closed'
                                  ? t('routing.circuitHealthy')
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
