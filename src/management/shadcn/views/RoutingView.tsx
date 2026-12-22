import { ArrowDown, ArrowUp, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { TranslationKey } from '../../i18n/index.ts';
import {
  type ConfigurationDisplay,
  type Destination,
  type RoutingSettingsChoices,
  type RoutingSettingsRead,
  readRoutingSettings,
  readRoutingSettingsChoices,
  saveRoutingSettings,
} from '../../owned-configuration-client.ts';
import {
  BUILTIN_ROUTER_PRESETS,
  createRouterFromPreset,
  type RouterPresetId,
  rebindCustomRouter,
  routerPresetStatus,
} from '../../router-presets.ts';
import {
  moveRoutingStage,
  renameRoutingModel,
  type SettingsRoute,
} from '../../routing-settings-editor.ts';
import { Badge } from '../ds/badge.tsx';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription } from '../ds/callout.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ds/card.tsx';
import { Label } from '../ds/field.tsx';
import { Input } from '../ds/input.tsx';
import { PageHeader } from '../ds/page-header.tsx';
import { NativeSelect } from '../ds/select.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { BoundaryCard } from './BoundaryCard.tsx';
import { JevSettingsPanel } from './JevSettingsPanel.tsx';
import type { PlaygroundDraftRoute } from './PlaygroundView.tsx';

export type { JevConfigPayload, JevTestResultPayload } from './JevSettingsPanel.tsx';
export interface RoutingViewProps {
  readonly request: CatalogRequest;
  readonly canWrite?: boolean;
  readonly canWriteJev?: boolean;
  readonly jevConfigWritable?: boolean;
  readonly jevChoiceEnabled?: boolean;
  readonly jevChoiceOrigin?: string;
  readonly selectedAlias?: string | undefined;
  readonly onOpenProviders?: () => void;
  readonly onJevStatusChanged?: (next: {
    readonly active: boolean;
    readonly origin: string | null;
  }) => void;
  readonly onOpenPlayground?: (draftRoute: PlaygroundDraftRoute) => void;
  readonly onUnauthenticated: () => void;
}
const targetKey = (target: {
  transportProviderId: string;
  providerId: string;
  upstreamModelId: string;
  providerSlug: string | null;
}) =>
  JSON.stringify([
    target.transportProviderId,
    target.providerId,
    target.upstreamModelId,
    target.providerSlug,
  ]);
export function RoutingView(props: RoutingViewProps) {
  const { request, canWrite = false, onUnauthenticated, selectedAlias } = props;
  const { t } = useI18n();
  const [state, setState] = useState<'loading' | 'ready' | 'denied' | 'unavailable'>('loading');
  const [saved, setSaved] = useState<RoutingSettingsRead>();
  const [configuration, setConfiguration] = useState<ConfigurationDisplay>({
    providers: [],
    routes: [],
  });
  const [choices, setChoices] = useState<RoutingSettingsChoices>({ providers: [], mappings: [] });
  const [selected, setSelected] = useState('');
  const [source, setSource] = useState('');
  const [reload, setReload] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  useEffect(() => {
    // An explicit refresh restarts this read without writing settings.
    void reload;
    const controller = new AbortController();
    setState('loading');
    setChoices({ providers: [], mappings: [] });
    setSource('');
    void Promise.all([
      readRoutingSettings(request, controller.signal),
      readRoutingSettingsChoices(request, controller.signal),
    ]).then(([settings, options]) => {
      if (controller.signal.aborted) return;
      if (settings.state === 'unauthenticated' || options.state === 'unauthenticated') {
        onUnauthenticated();
        return;
      }
      if (settings.state !== 'ready') {
        setConfiguration({ providers: [], routes: [] });
        setState(settings.state === 'denied' ? 'denied' : 'unavailable');
        return;
      }
      const draft =
        settings.data.configuration ??
        (settings.data.defaults?.state === 'ready'
          ? settings.data.defaults.configuration
          : { providers: [], routes: [] });
      setSaved(settings.data);
      setConfiguration(structuredClone(draft));
      setDirty(settings.data.configuration === undefined && draft.routes.length > 0);
      setSelected(
        draft.routes.find((route) => route.alias === selectedAlias)?.id ??
          draft.routes[0]?.id ??
          '',
      );
      if (options.state === 'ready') {
        setChoices(options.data);
        setSource(options.data.mappings[0]?.alias ?? '');
      } else setChoices({ providers: [], mappings: [] });
      setState('ready');
    });
    return () => controller.abort();
  }, [request, onUnauthenticated, reload, selectedAlias]);
  const change = (next: ConfigurationDisplay) => {
    setConfiguration(next);
    setDirty(true);
    setNotice(undefined);
  };
  const route =
    configuration.routes.find((route) => route.id === selected) ?? configuration.routes[0];
  const update = (next: SettingsRoute) =>
    change({
      ...configuration,
      providers: [
        ...configuration.providers,
        ...choices.providers.filter(
          (provider) =>
            !configuration.providers.some((existing) => existing.id === provider.id) &&
            next.candidates.some((candidate) => candidate.transportProviderId === provider.id),
        ),
      ],
      routes: configuration.routes.map((route) => (route.id === next.id ? next : route)),
    });
  const createCustom = (preset: RouterPresetId) => {
    try {
      const next = createRouterFromPreset(configuration, choices, source, preset);
      change(next);
      setSelected(next.routes.at(-1)?.id ?? '');
    } catch {
      setNotice({ error: true, text: t('routing.settings.invalid') });
    }
  };
  const updateTarget = (target: Destination) => {
    if (route)
      update({
        ...route,
        candidates: route.candidates.map((candidate) =>
          candidate.id === target.id ? target : candidate,
        ),
      });
  };
  const sources = [...new Set(choices.mappings.map((mapping) => mapping.alias))];
  const targets = choices.mappings.filter(
    (mapping) => mapping.alias === (route?.sourceAlias ?? route?.alias),
  );
  const stages = [...new Set(route?.candidates.map((candidate) => candidate.priority) ?? [])].sort(
    (a, b) => a - b,
  );
  const isJev = route?.strategy === 'jev' || route?.strategy === 'jev-research';
  const numberField = (
    key: TranslationKey,
    value: number,
    run: (value: number) => void,
    min: number,
    max: number,
    step = 1,
  ) => (
    <div className="space-y-2">
      <Label htmlFor={key}>{t(key)}</Label>
      <Input
        id={key}
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={!canWrite || saving}
        onChange={(event) => run(Number(event.target.value))}
      />
    </div>
  );
  const save = async () => {
    if (!saved || saving || !canWrite) return;
    const validId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u.test(id);
    if (
      new Set(configuration.routes.map((route) => route.alias)).size !==
        configuration.routes.length ||
      configuration.routes.some((route) => !validId(route.alias) || !route.candidates.length)
    ) {
      setNotice({ error: true, text: t('routing.settings.invalid') });
      return;
    }
    setSaving(true);
    setNotice(undefined);
    const result = await saveRoutingSettings(
      request,
      configuration,
      saved.publication,
      new AbortController().signal,
    );
    setSaving(false);
    if (result.state === 'unauthenticated') {
      onUnauthenticated();
      return;
    }
    if (result.state === 'ready') {
      setSaved({ publication: result.data, configuration });
      setDirty(false);
      setNotice({ error: false, text: t('routing.settings.saved') });
    } else
      setNotice({
        error: true,
        text: t(
          result.state === 'conflict'
            ? 'routing.settings.conflict'
            : result.state === 'denied'
              ? 'routing.settings.denied'
              : result.state === 'invalid'
                ? 'routing.settings.invalid'
                : 'routing.settings.failed',
        ),
      });
  };
  return (
    <section aria-label={t('routing.settings.title')} className="flex min-w-0 flex-col gap-6">
      <PageHeader
        eyebrow={t('nav.group.routingModels')}
        title={t('routing.settings.title')}
        description={t('routing.settings.subtitle')}
        actions={
          <>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => {
                setNotice(undefined);
                setReload((value) => value + 1);
              }}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              {t('common.refresh')}
            </Button>
            {canWrite ? (
              <Button disabled={state !== 'ready' || saving || !dirty} onClick={() => void save()}>
                <Save className="size-4" aria-hidden="true" />
                {t(saving ? 'routing.settings.saving' : 'routing.settings.save')}
              </Button>
            ) : null}
          </>
        }
      />
      {notice ? (
        <Alert
          variant={notice.error ? 'destructive' : 'default'}
          role={notice.error ? 'alert' : 'status'}
        >
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      ) : null}
      {state === 'ready' ? (
        <section className="space-y-4" aria-label={t('routing.presets.catalog')}>
          <h2 className="text-lg font-semibold">{t('routing.presets.catalog')}</h2>
          <p className="text-sm text-muted-foreground">{t('routing.presets.hint')}</p>
          {canWrite && sources.length ? (
            <div className="max-w-lg space-y-2">
              <Label htmlFor="routing-source">{t('routing.settings.source')}</Label>
              <NativeSelect
                id="routing-source"
                value={source}
                disabled={saving}
                onChange={(event) => setSource(event.target.value)}
              >
                {sources.map((alias) => (
                  <option key={alias} value={alias}>
                    {alias}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            {BUILTIN_ROUTER_PRESETS.map((preset) => (
              <Card key={preset.id} data-router-preset={preset.id}>
                <CardHeader>
                  <CardTitle>{preset.name}</CardTitle>
                  <CardDescription>{t(`routing.presets.${preset.id}`)}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Badge variant="neutral">{t('routing.presets.builtin')}</Badge>
                    <Badge variant="outline">
                      {preset.type === 'jev' ? 'Jev' : t('routing.presets.algorithmic')}
                    </Badge>
                  </div>
                  <p className="text-sm">
                    {t('routing.settings.strategy')}:{' '}
                    {t(
                      `routing.strategy${preset.strategy === 'priority' ? 'Priority' : preset.strategy === 'weighted' ? 'Weighted' : 'Latency'}`,
                    )}
                  </p>
                  <p className="text-sm text-muted-foreground" role="status">
                    {t(
                      `routing.presets.${routerPresetStatus(preset, choices, props.jevChoiceEnabled ?? false)}`,
                    )}
                  </p>
                  <details>
                    <summary className="cursor-pointer text-sm font-medium">
                      {t('routing.presets.inspect')}
                    </summary>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {t(`routing.presets.${preset.id}`)} {t('routing.presets.hint')}
                    </p>
                    {preset.id === 'jev' ? (
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setConnectionOpen(true);
                          document
                            .getElementById('jev-connection')
                            ?.scrollIntoView({ block: 'start' });
                        }}
                      >
                        {t('routing.settings.connection')}
                      </Button>
                    ) : null}
                    {!sources.length ? (
                      <Button variant="ghost" onClick={props.onOpenProviders}>
                        {t('routing.presets.approve')}
                      </Button>
                    ) : null}
                  </details>
                  <Button
                    variant="outline"
                    disabled={
                      !canWrite ||
                      state !== 'ready' ||
                      !source ||
                      saving ||
                      configuration.routes.length >= 128
                    }
                    onClick={() => createCustom(preset.id)}
                  >
                    {t('routing.presets.duplicate')}
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
          <Button
            variant="outline"
            disabled={
              !canWrite ||
              state !== 'ready' ||
              !source ||
              saving ||
              configuration.routes.length >= 128
            }
            onClick={() => createCustom('priority')}
          >
            <Plus className="size-4" aria-hidden="true" />
            {t('routing.settings.addRoute')}
          </Button>
          {!sources.length ? (
            <div className="text-sm text-muted-foreground">
              {t('routing.presets.needsModels')}{' '}
              <Button variant="ghost" onClick={props.onOpenProviders}>
                {t('routing.presets.approve')}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
      {state === 'denied' ? (
        <BoundaryCard kind="denied" />
      ) : state === 'unavailable' ? (
        <BoundaryCard kind="unavailable" onRetry={() => setReload((value) => value + 1)} />
      ) : state === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('routing.settings.loading')}
        </p>
      ) : (
        <>
          {!canWrite ? (
            <Alert>
              <AlertDescription>{t('routing.settings.readOnly')}</AlertDescription>
            </Alert>
          ) : null}
          <h2 className="text-lg font-semibold">{t('routing.settings.routes')}</h2>
          {!route ? (
            <Card>
              <CardHeader>
                <CardTitle>{t('routing.settings.emptyTitle')}</CardTitle>
                <CardDescription>{t('routing.settings.emptyBody')}</CardDescription>
              </CardHeader>
            </Card>
          ) : (
            <div className="grid min-w-0 gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
              <nav aria-label={t('routing.settings.routes')} className="flex flex-col gap-2">
                {configuration.routes.map((item) => (
                  <Button
                    key={item.id}
                    variant={item.id === route.id ? 'secondary' : 'ghost'}
                    className="h-auto justify-start whitespace-normal py-3 text-left"
                    aria-current={item.id === route.id ? 'page' : undefined}
                    onClick={() => setSelected(item.id)}
                  >
                    <span className="min-w-0 break-all">
                      {item.name ?? item.alias}
                      <span className="mt-1 block text-xs font-normal text-muted-foreground">
                        {item.strategy === 'jev' || item.strategy === 'jev-research'
                          ? 'Jev'
                          : t('common.custom')}
                      </span>
                    </span>
                  </Button>
                ))}
              </nav>
              <Card id="route-editor">
                <CardHeader className="border-b">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle>{t('routing.settings.routeSettings')}</CardTitle>
                      <CardDescription>
                        {t('routing.settings.sourceBound', {
                          source: route.sourceAlias ?? route.alias,
                        })}
                      </CardDescription>
                    </div>
                    {canWrite ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={saving}
                        onClick={() => {
                          change({
                            ...configuration,
                            routes: configuration.routes.filter((item) => item.id !== route.id),
                          });
                          setSelected('');
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                        {t('routing.settings.removeRoute')}
                      </Button>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent className="flex min-w-0 flex-col gap-6">
                  <div className="space-y-2">
                    <Label htmlFor="routing-name">{t('routing.presets.name')}</Label>
                    <Input
                      id="routing-name"
                      value={route.name ?? ''}
                      maxLength={256}
                      disabled={!canWrite || saving}
                      onChange={(event) => {
                        const { name: _name, ...rest } = route;
                        update({
                          ...rest,
                          ...(event.target.value.trim() ? { name: event.target.value } : {}),
                        });
                      }}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="routing-model-id">{t('routing.settings.modelId')}</Label>
                    <Input
                      id="routing-model-id"
                      value={route.alias}
                      disabled={!canWrite || saving}
                      onChange={(event) => update(renameRoutingModel(route, event.target.value))}
                    />
                    <p className="text-xs text-muted-foreground">
                      {t('routing.settings.modelHint')}
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="routing-source-binding">{t('routing.settings.source')}</Label>
                    <NativeSelect
                      id="routing-source-binding"
                      value={route.sourceAlias ?? route.alias}
                      disabled={!canWrite || saving}
                      onChange={(event) => {
                        try {
                          update(rebindCustomRouter(route, choices, event.target.value));
                        } catch {
                          setNotice({ error: true, text: t('routing.settings.invalid') });
                        }
                      }}
                    >
                      {!sources.includes(route.sourceAlias ?? route.alias) ? (
                        <option value={route.sourceAlias ?? route.alias}>
                          {route.sourceAlias ?? route.alias}
                        </option>
                      ) : null}
                      {sources.map((alias) => (
                        <option key={alias} value={alias}>
                          {alias}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  <fieldset disabled={!canWrite || saving} className="min-w-0">
                    <legend className="mb-3 text-sm font-medium">
                      {t('routing.settings.mode')}
                    </legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {(['custom', 'jev'] as const).map((mode) => (
                        <label
                          key={mode}
                          className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-4 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                        >
                          <input
                            type="radio"
                            name={`routing-mode-${route.id}`}
                            value={mode}
                            checked={isJev ? mode === 'jev' : mode === 'custom'}
                            onChange={() =>
                              update({
                                ...route,
                                strategy: mode === 'jev' ? 'jev' : 'priority',
                                jevEnabled: mode === 'jev',
                              })
                            }
                          />
                          <span>
                            <span className="block text-sm font-semibold">
                              {mode === 'jev' ? 'Jev Choice' : t('common.custom')}
                            </span>
                            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                              {t(
                                mode === 'jev'
                                  ? 'routing.settings.jevHint'
                                  : 'routing.settings.customHint',
                              )}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  {!isJev ? (
                    <div className="space-y-2">
                      <Label htmlFor="routing-strategy">{t('routing.settings.strategy')}</Label>
                      <NativeSelect
                        id="routing-strategy"
                        value={
                          route.strategy === 'administrator-priority' ? 'priority' : route.strategy
                        }
                        disabled={!canWrite || saving}
                        onChange={(event) =>
                          update({
                            ...route,
                            strategy: event.target.value as 'priority' | 'weighted' | 'latency',
                          })
                        }
                      >
                        <option value="priority">{t('routing.strategyPriority')}</option>
                        <option value="weighted">{t('routing.strategyWeighted')}</option>
                        <option value="latency">{t('routing.strategyLatency')}</option>
                      </NativeSelect>
                    </div>
                  ) : (
                    <fieldset
                      disabled={!canWrite || saving}
                      className="min-w-0 space-y-4 rounded-lg border border-border p-4"
                    >
                      <legend className="px-1 text-sm font-medium">
                        {t('routing.settings.jevSettings')}
                      </legend>
                      <div className="space-y-2">
                        <label className="flex items-start gap-3 text-sm">
                          <input
                            type="checkbox"
                            checked={route.jevEnabled === true}
                            onChange={(event) =>
                              update({ ...route, jevEnabled: event.target.checked })
                            }
                          />
                          <span>{t('routing.settings.enableJev')}</span>
                        </label>
                        <Label htmlFor="routing-question">{t('routing.settings.question')}</Label>
                        <Input
                          id="routing-question"
                          value={route.question ?? ''}
                          maxLength={512}
                          onChange={(event) => {
                            const { question: _question, ...rest } = route;
                            update({
                              ...rest,
                              ...(event.target.value.trim()
                                ? { question: event.target.value }
                                : {}),
                            });
                          }}
                        />
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {numberField(
                          'routing.settings.probability',
                          route.minProbability ?? 0.7,
                          (value) => update({ ...route, minProbability: value }),
                          0,
                          1,
                          0.05,
                        )}
                        {numberField(
                          'routing.settings.margin',
                          route.minMargin ?? 0.2,
                          (value) => update({ ...route, minMargin: value }),
                          0,
                          1,
                          0.05,
                        )}
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {numberField(
                          'routing.settings.jevTimeout',
                          route.timeoutMs ?? 3000,
                          (value) => update({ ...route, timeoutMs: value }),
                          1,
                          3000,
                        )}
                        <div className="space-y-2">
                          <Label htmlFor="jev-fallback">{t('routing.settings.jevFallback')}</Label>
                          <NativeSelect
                            id="jev-fallback"
                            value={route.onUndecided ?? 'priority'}
                            onChange={(event) =>
                              update({
                                ...route,
                                onUndecided: event.target.value as
                                  | 'priority'
                                  | 'weighted'
                                  | 'latency',
                              })
                            }
                          >
                            <option value="priority">{t('routing.strategyPriority')}</option>
                            <option value="weighted">{t('routing.strategyWeighted')}</option>
                            <option value="latency">{t('routing.strategyLatency')}</option>
                          </NativeSelect>
                        </div>
                      </div>
                      <label className="flex items-start gap-3 text-sm">
                        <input
                          type="checkbox"
                          checked={route.sharePrompt}
                          onChange={(event) =>
                            update({ ...route, sharePrompt: event.target.checked })
                          }
                        />
                        <span>
                          {t('routing.settings.sharePrompt')}
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {t('routing.settings.shareHint')}
                          </span>
                        </span>
                      </label>
                    </fieldset>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold">{t('routing.settings.fallbacks')}</h2>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t('routing.settings.fallbackHint')}
                      </p>
                    </div>
                    {canWrite && targets.length ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={saving}
                        onClick={() => {
                          const reset = rebindCustomRouter(
                            route,
                            choices,
                            route.sourceAlias ?? route.alias,
                          );
                          update({
                            ...reset,
                            policy: {
                              maxAttempts: Math.min(4, reset.candidates.length),
                              totalTimeoutMs: 45000,
                            },
                          });
                        }}
                      >
                        {t('routing.settings.resetPreset')}
                      </Button>
                    ) : null}
                  </div>
                  <fieldset disabled={!canWrite || saving} className="min-w-0 space-y-4">
                    {stages.map((stage, index) => (
                      <div key={stage} className="min-w-0 rounded-lg border border-border">
                        <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-2">
                          <span className="text-sm font-semibold">
                            {t('routing.settings.stage', { n: index + 1 })}
                          </span>
                          <div className="flex gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={t('routing.settings.moveUp', { n: index + 1 })}
                              disabled={!canWrite || saving || index === 0}
                              onClick={() => update(moveRoutingStage(route, stage, -1))}
                            >
                              <ArrowUp className="size-4" aria-hidden="true" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={t('routing.settings.moveDown', { n: index + 1 })}
                              disabled={!canWrite || saving || index === stages.length - 1}
                              onClick={() => update(moveRoutingStage(route, stage, 1))}
                            >
                              <ArrowDown className="size-4" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                        <div className="space-y-4 p-3">
                          {route.candidates
                            .filter((candidate) => candidate.priority === stage)
                            .map((candidate) => (
                              <div key={candidate.id} className="min-w-0 space-y-3">
                                <div className="flex flex-wrap items-end gap-2">
                                  <div className="min-w-0 flex-1 space-y-2">
                                    <Label htmlFor={`target-${candidate.id}`}>
                                      {t('routing.settings.target')}
                                    </Label>
                                    <NativeSelect
                                      id={`target-${candidate.id}`}
                                      className="max-w-full"
                                      value={targetKey(candidate)}
                                      onChange={(event) => {
                                        const mapping = targets.find(
                                          (mapping) => targetKey(mapping) === event.target.value,
                                        );
                                        if (mapping)
                                          updateTarget({
                                            ...candidate,
                                            transportProviderId: mapping.transportProviderId,
                                            providerId: mapping.providerId,
                                            upstreamModelId: mapping.upstreamModelId,
                                            providerSlug: mapping.providerSlug,
                                          });
                                      }}
                                    >
                                      {!targets.some(
                                        (mapping) => targetKey(mapping) === targetKey(candidate),
                                      ) ? (
                                        <option value={targetKey(candidate)}>
                                          {candidate.transportProviderId} ·{' '}
                                          {candidate.upstreamModelId}
                                        </option>
                                      ) : null}
                                      {targets.map((mapping) => (
                                        <option key={targetKey(mapping)} value={targetKey(mapping)}>
                                          {mapping.transportProviderId} · {mapping.upstreamModelId}
                                          {mapping.providerSlug ? ` · ${mapping.providerSlug}` : ''}
                                        </option>
                                      ))}
                                    </NativeSelect>
                                  </div>
                                  <div className="space-y-2">
                                    <Label htmlFor={`stage-${candidate.id}`}>
                                      {t('routing.settings.stageLabel')}
                                    </Label>
                                    <NativeSelect
                                      id={`stage-${candidate.id}`}
                                      value={candidate.priority}
                                      onChange={(event) =>
                                        updateTarget({
                                          ...candidate,
                                          priority: Number(event.target.value),
                                        })
                                      }
                                    >
                                      {stages.map((value, index) => (
                                        <option key={value} value={value}>
                                          {index + 1}
                                        </option>
                                      ))}
                                      <option value={(stages.at(-1) ?? -1) + 1}>
                                        {t('routing.settings.newStage')}
                                      </option>
                                    </NativeSelect>
                                  </div>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-label={t('routing.settings.removeTarget')}
                                    disabled={!canWrite || saving || route.candidates.length === 1}
                                    onClick={() =>
                                      update({
                                        ...route,
                                        candidates: route.candidates.filter(
                                          (target) => target.id !== candidate.id,
                                        ),
                                      })
                                    }
                                  >
                                    <Trash2 className="size-4" aria-hidden="true" />
                                  </Button>
                                </div>
                                <div className="space-y-2">
                                  <Label htmlFor={`description-${candidate.id}`}>
                                    {t('routing.settings.targetHint')}
                                  </Label>
                                  <Input
                                    id={`description-${candidate.id}`}
                                    value={candidate.description ?? ''}
                                    maxLength={256}
                                    onChange={(event) => {
                                      const { description: _description, ...rest } = candidate;
                                      updateTarget({
                                        ...rest,
                                        ...(event.target.value.trim()
                                          ? { description: event.target.value }
                                          : {}),
                                      });
                                    }}
                                  />
                                </div>
                                {route.strategy === 'weighted' ||
                                (isJev && route.onUndecided === 'weighted') ? (
                                  <div className="space-y-2">
                                    <Label htmlFor={`weight-${candidate.id}`}>
                                      {t('routing.settings.weight')}
                                    </Label>
                                    <Input
                                      id={`weight-${candidate.id}`}
                                      type="number"
                                      min={1}
                                      max={1000}
                                      value={candidate.weight ?? 1}
                                      onChange={(event) =>
                                        updateTarget({
                                          ...candidate,
                                          weight: Number(event.target.value),
                                        })
                                      }
                                    />
                                  </div>
                                ) : null}
                              </div>
                            ))}
                        </div>
                      </div>
                    ))}
                  </fieldset>
                  {canWrite ? (
                    <Button
                      variant="outline"
                      className="self-start"
                      disabled={
                        saving ||
                        route.candidates.length >= 128 ||
                        !targets.some(
                          (mapping) =>
                            !route.candidates.some(
                              (candidate) => targetKey(candidate) === targetKey(mapping),
                            ),
                        )
                      }
                      onClick={() => {
                        const mapping = targets.find(
                          (mapping) =>
                            !route.candidates.some(
                              (candidate) => targetKey(candidate) === targetKey(mapping),
                            ),
                        );
                        if (!mapping) return;
                        let id = 'target-1';
                        for (
                          let n = 2;
                          route.candidates.some((candidate) => candidate.id === id);
                          n++
                        )
                          id = `target-${n}`;
                        update({
                          ...route,
                          candidates: [
                            ...route.candidates,
                            {
                              id,
                              transportProviderId: mapping.transportProviderId,
                              providerId: mapping.providerId,
                              upstreamModelId: mapping.upstreamModelId,
                              providerSlug: mapping.providerSlug,
                              priority: (stages.at(-1) ?? -1) + 1,
                            },
                          ],
                        });
                      }}
                    >
                      <Plus className="size-4" aria-hidden="true" />
                      {t('routing.settings.addTarget')}
                    </Button>
                  ) : null}
                  <div className="grid gap-4 border-t pt-5 sm:grid-cols-2">
                    {numberField(
                      'routing.settings.attempts',
                      route.policy?.maxAttempts ?? Math.min(4, route.candidates.length),
                      (value) =>
                        update({ ...route, policy: { ...route.policy, maxAttempts: value } }),
                      1,
                      32,
                    )}
                    {numberField(
                      'routing.settings.deadline',
                      route.policy?.totalTimeoutMs ?? 45000,
                      (value) =>
                        update({ ...route, policy: { ...route.policy, totalTimeoutMs: value } }),
                      1000,
                      300000,
                      1000,
                    )}
                  </div>
                  {props.onOpenPlayground ? (
                    <Button
                      variant="ghost"
                      className="self-start"
                      onClick={() => props.onOpenPlayground?.(route)}
                    >
                      {t('routing.settings.preview')}
                    </Button>
                  ) : null}
                </CardContent>
              </Card>
            </div>
          )}
        </>
      )}
      <details
        id="jev-connection"
        open={connectionOpen}
        onToggle={(event) => setConnectionOpen(event.currentTarget.open)}
        className="rounded-xl border border-border bg-card p-4"
      >
        <summary className="cursor-pointer text-sm font-semibold">
          {t('routing.settings.connection')}
        </summary>
        <div className="pt-4">
          <JevSettingsPanel
            request={request}
            canWrite={canWrite}
            canWriteJev={props.canWriteJev}
            jevConfigWritable={props.jevConfigWritable ?? false}
            jevChoiceEnabled={props.jevChoiceEnabled ?? false}
            onJevStatusChanged={props.onJevStatusChanged}
            onUnauthenticated={onUnauthenticated}
          />
        </div>
      </details>
    </section>
  );
}
