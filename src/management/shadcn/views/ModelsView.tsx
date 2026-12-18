import { ArrowLeft, Cpu, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type CatalogModel,
  type CatalogRequest,
  createSsoManagementCatalogClient,
} from '../../catalog-client.ts';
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
import { NativeSelect, NativeSelectOption } from '../components/ui/native-select.tsx';
import { Separator } from '../components/ui/separator.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { BoundaryCard } from './BoundaryCard.tsx';

export interface ModelsViewProps {
  readonly request: CatalogRequest;
  readonly onUnauthenticated: () => void;
}

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly models: readonly CatalogModel[] }
  | { readonly kind: 'denied' | 'unavailable' };

export function ModelsView({ request, onUnauthenticated }: ModelsViewProps) {
  const { t } = useI18n();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<
    | { readonly kind: 'idle' | 'loading' | 'denied' | 'unavailable' }
    | { readonly kind: 'ready'; readonly model: CatalogModel }
  >({ kind: 'idle' });
  const [search, setSearch] = useState('');
  const [inputModality, setInputModality] = useState('');
  const [outputModality, setOutputModality] = useState('');
  const [parameter, setParameter] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const loadList = useCallback(() => {
    setSelectedId(null);
    setDetail({ kind: 'idle' });
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (reloadKey < 0) return;
    let active = true;
    const client = createSsoManagementCatalogClient(request);
    setState({ kind: 'loading' });
    void client.list().then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      if (res.state === 'ready') setState({ kind: 'ready', models: res.data });
      else if (res.state === 'denied') setState({ kind: 'denied' });
      else if (res.state !== 'cancelled') setState({ kind: 'unavailable' });
    });
    return () => {
      active = false;
      client.invalidate();
    };
  }, [request, onUnauthenticated, reloadKey]);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    const client = createSsoManagementCatalogClient(request);
    setDetail({ kind: 'loading' });
    void client.detail(selectedId).then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      if (res.state === 'ready') setDetail({ kind: 'ready', model: res.data });
      else if (res.state === 'denied') setDetail({ kind: 'denied' });
      else if (res.state !== 'cancelled') setDetail({ kind: 'unavailable' });
    });
    return () => {
      active = false;
      client.invalidate();
    };
  }, [request, onUnauthenticated, selectedId]);

  const models = state.kind === 'ready' ? state.models : [];

  const facets = useMemo(() => {
    const inputs = new Set<string>();
    const outputs = new Set<string>();
    const params = new Set<string>();
    for (const model of models) {
      for (const m of model.architecture?.input_modalities ?? []) inputs.add(m);
      for (const m of model.architecture?.output_modalities ?? []) outputs.add(m);
      for (const p of model.supported_parameters ?? []) params.add(p);
    }
    return {
      inputs: [...inputs].sort(),
      outputs: [...outputs].sort(),
      params: [...params].sort(),
    };
  }, [models]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((model) => {
      if (inputModality && !(model.architecture?.input_modalities ?? []).includes(inputModality)) {
        return false;
      }
      if (
        outputModality &&
        !(model.architecture?.output_modalities ?? []).includes(outputModality)
      ) {
        return false;
      }
      if (parameter && !(model.supported_parameters ?? []).includes(parameter)) {
        return false;
      }
      if (!q) return true;
      return [model.id, model.owned_by, model.name, model.description].some((val) =>
        val?.toLowerCase().includes(q),
      );
    });
  }, [models, search, inputModality, outputModality, parameter]);

  if (state.kind === 'denied') return <BoundaryCard kind="denied" />;
  if (state.kind === 'unavailable') return <BoundaryCard kind="unavailable" onRetry={loadList} />;

  if (selectedId) {
    return (
      <section aria-label={t('nav.models.label')} className="flex flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              {t('models.shadcnTitle')}
            </h1>
            <p className="text-sm text-muted-foreground">{t('models.shadcnSubtitle')}</p>
          </div>
          <Button
            variant="outline"
            className="min-h-11 md:min-h-9"
            onClick={() => setSelectedId(null)}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t('models.backToModels')}
          </Button>
        </div>
        <Separator />
        {detail.kind === 'loading' ? (
          <Alert>
            <AlertDescription>{t('models.shadcnLoadingDetail')}</AlertDescription>
          </Alert>
        ) : detail.kind === 'denied' ? (
          <BoundaryCard kind="denied" />
        ) : detail.kind === 'unavailable' ? (
          <BoundaryCard kind="unavailable" onRetry={() => setSelectedId(selectedId)} />
        ) : detail.kind === 'ready' ? (
          <Card>
            <CardHeader className="border-b">
              <CardTitle className="font-mono text-base">{detail.model.id}</CardTitle>
              <CardDescription>
                {detail.model.name ?? t('models.noPublishedDisplayName')}
              </CardDescription>
              <CardAction>
                <Badge variant="secondary">{t('models.publishedMetadataOnlyBadge')}</Badge>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <Alert>
                <AlertDescription>{t('models.shadcnDetailNotice')}</AlertDescription>
              </Alert>
              <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 text-sm">
                {(
                  [
                    [t('models.fieldModelId'), detail.model.id],
                    [t('models.fieldPublishedBy'), detail.model.owned_by],
                    [t('models.fieldCreatedUnix'), String(detail.model.created)],
                    [t('models.fieldName'), detail.model.name ?? t('common.notPublished')],
                    [
                      t('models.fieldDescription'),
                      detail.model.description === undefined
                        ? t('common.notPublished')
                        : detail.model.description === ''
                          ? t('models.emptyDescription')
                          : detail.model.description,
                    ],
                    [
                      t('models.fieldContextLengthTokens'),
                      detail.model.context_length === undefined
                        ? t('common.notPublished')
                        : detail.model.context_length === null
                          ? t('common.unknown')
                          : String(detail.model.context_length),
                    ],
                    [
                      t('models.fieldInputModalities'),
                      detail.model.architecture
                        ? detail.model.architecture.input_modalities.join(', ') || t('common.none')
                        : t('common.notPublished'),
                    ],
                    [
                      t('models.fieldOutputModalities'),
                      detail.model.architecture
                        ? detail.model.architecture.output_modalities.join(', ') || t('common.none')
                        : t('common.notPublished'),
                    ],
                    [
                      t('models.fieldSupportedParameters'),
                      detail.model.supported_parameters
                        ? detail.model.supported_parameters.join(', ') || t('common.none')
                        : t('common.notPublished'),
                    ],
                    [
                      t('models.fieldProviderContextTokens'),
                      detail.model.top_provider?.context_length === undefined
                        ? t('common.notPublished')
                        : detail.model.top_provider.context_length === null
                          ? t('common.unknown')
                          : String(detail.model.top_provider.context_length),
                    ],
                    [
                      t('models.fieldProviderMaxOutputTokens'),
                      detail.model.top_provider?.max_completion_tokens === undefined
                        ? t('common.notPublished')
                        : detail.model.top_provider.max_completion_tokens === null
                          ? t('common.unknown')
                          : String(detail.model.top_provider.max_completion_tokens),
                    ],
                    [
                      t('models.fieldShadcnPromptPrice'),
                      detail.model.pricing?.prompt ?? t('common.notPublished'),
                    ],
                    [
                      t('models.fieldShadcnCompletionPrice'),
                      detail.model.pricing?.completion ?? t('common.notPublished'),
                    ],
                  ] as const
                ).map(([term, val]) => (
                  <div
                    key={term}
                    className="flex flex-col gap-1 rounded-lg border border-border bg-background p-3"
                  >
                    <dt className="text-xs font-semibold text-muted-foreground">{term}</dt>
                    <dd className="m-0 font-medium text-foreground tabular-nums break-words whitespace-pre-wrap">
                      {val}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        ) : null}
      </section>
    );
  }

  return (
    <section aria-label={t('nav.models.label')} className="flex flex-col gap-4 sm:gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            {t('models.shadcnTitle')}
          </h1>
          <p className="text-xs text-muted-foreground sm:text-sm">{t('models.shadcnSubtitle')}</p>
        </div>
        <Button className="w-full min-h-11 sm:w-auto md:min-h-9" onClick={loadList}>
          <RefreshCw className="size-4" aria-hidden="true" />
          {t('models.refreshModels')}
        </Button>
      </div>

      <Separator />

      <Card className="py-4 sm:py-6">
        <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="model-search">{t('models.filterSearchModels')}</Label>
              <Input
                id="model-search"
                className="min-h-11 md:min-h-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('models.shadcnSearchPlaceholder')}
              />
            </div>
            <div className="flex flex-col gap-1.5 [&>[data-slot=native-select-wrapper]]:w-full">
              <Label htmlFor="model-input-mod">{t('models.filterPublishedInput')}</Label>
              <NativeSelect
                id="model-input-mod"
                className="w-full min-h-11 md:min-h-9"
                value={inputModality}
                onChange={(e) => setInputModality(e.target.value)}
              >
                <NativeSelectOption value="">
                  {t('models.anyIncludingUnpublished')}
                </NativeSelectOption>
                {facets.inputs.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {m}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5 [&>[data-slot=native-select-wrapper]]:w-full">
              <Label htmlFor="model-output-mod">{t('models.filterPublishedOutput')}</Label>
              <NativeSelect
                id="model-output-mod"
                className="w-full min-h-11 md:min-h-9"
                value={outputModality}
                onChange={(e) => setOutputModality(e.target.value)}
              >
                <NativeSelectOption value="">
                  {t('models.anyIncludingUnpublished')}
                </NativeSelectOption>
                {facets.outputs.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {m}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5 [&>[data-slot=native-select-wrapper]]:w-full">
              <Label htmlFor="model-param">{t('models.filterPublishedParam')}</Label>
              <NativeSelect
                id="model-param"
                className="w-full min-h-11 md:min-h-9"
                value={parameter}
                onChange={(e) => setParameter(e.target.value)}
              >
                <NativeSelectOption value="">
                  {t('models.anyIncludingUnpublished')}
                </NativeSelectOption>
                {facets.params.map((p) => (
                  <NativeSelectOption key={p} value={p}>
                    {p}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                className="min-h-11 md:min-h-9"
                onClick={() => {
                  setSearch('');
                  setInputModality('');
                  setOutputModality('');
                  setParameter('');
                }}
              >
                {t('models.clearModelFilters')}
              </Button>
              <span role="status" className="text-xs text-muted-foreground tabular-nums">
                {state.kind === 'loading'
                  ? t('models.shadcnLoadingList')
                  : filtered.length === 0
                    ? t('models.shadcnNoMatching')
                    : t('models.shadcnShownCount', { count: filtered.length })}
              </span>
            </div>
            <span className="text-xs text-muted-foreground">{t('models.shadcnFilterNote')}</span>
          </div>
        </CardContent>
      </Card>

      {state.kind === 'loading' ? (
        <Alert>
          <AlertDescription>{t('models.shadcnLoadingPublications')}</AlertDescription>
        </Alert>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-input bg-card p-10 text-center">
          <Search className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">{t('models.shadcnNoMatchTitle')}</p>
          <p className="text-xs text-muted-foreground">{t('models.shadcnNoMatchDetail')}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {filtered.map((model) => (
            <Card key={model.id} className="gap-3 py-4">
              <CardHeader className="flex flex-col gap-2 px-4 sm:grid sm:px-6">
                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="font-mono min-h-11 md:min-h-9"
                    onClick={() => setSelectedId(model.id)}
                  >
                    <Cpu className="size-3.5" aria-hidden="true" />
                    {model.id}
                  </Button>
                  {model.name !== undefined ? (
                    <span className="text-sm font-semibold text-foreground">{model.name}</span>
                  ) : null}
                </div>
                <CardAction className="self-start sm:self-auto">
                  <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <span
                      aria-hidden="true"
                      className="inline-block h-1.5 w-9 rounded-full border border-dashed border-input"
                    />
                    <span>{t('models.liveHealthUnknown')}</span>
                  </div>
                </CardAction>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 px-4 sm:px-6">
                {model.description !== undefined ? (
                  <p className="text-xs text-muted-foreground whitespace-pre-wrap break-words">
                    {model.description === '' ? t('models.emptyDescription') : model.description}
                  </p>
                ) : null}
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 text-sm">
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">
                      {t('models.fieldPublishedBy')}
                    </dt>
                    <dd className="m-0 font-medium text-foreground">{model.owned_by}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">
                      {t('models.fieldContextShort')}
                    </dt>
                    <dd className="m-0 font-medium text-foreground tabular-nums">
                      {model.context_length === undefined
                        ? t('common.notPublished')
                        : model.context_length === null
                          ? t('common.unknown')
                          : String(model.context_length)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">
                      {t('models.colModalities')}
                    </dt>
                    <dd className="m-0 font-medium text-foreground">
                      {model.architecture === undefined
                        ? t('common.notPublished')
                        : `${model.architecture.input_modalities.join(', ') || t('common.none')} → ${model.architecture.output_modalities.join(', ') || t('common.none')}`}
                    </dd>
                  </div>
                </dl>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
