import { ArrowLeft, Cpu, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type CatalogModel,
  type CatalogRequest,
  createSsoManagementCatalogClient,
} from '../../catalog-client.ts';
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
import { NativeSelect, NativeSelectOption } from '../ds/select.tsx';
import { Separator } from '../ds/separator.tsx';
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
      <section aria-label="Model detail" className="flex flex-col gap-6">
        <PageHeader
          eyebrow="Routing & models"
          title="Models available to your identity"
          description={
            <>
              Authorized model publication metadata. Informational only; not live provider
              capability, health, or permission to execute.
            </>
          }
          actions={
            <Button
              variant="outline"
              className="min-h-11 md:min-h-9"
              onClick={() => setSelectedId(null)}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back to models
            </Button>
          }
        />
        <Separator />
        {detail.kind === 'loading' ? (
          <Alert>
            <AlertDescription>Loading model publication detail…</AlertDescription>
          </Alert>
        ) : detail.kind === 'denied' ? (
          <BoundaryCard kind="denied" />
        ) : detail.kind === 'unavailable' ? (
          <BoundaryCard kind="unavailable" onRetry={() => setSelectedId(selectedId)} />
        ) : detail.kind === 'ready' ? (
          <Card>
            <CardHeader className="border-b">
              <CardTitle className="font-mono text-base">{detail.model.id}</CardTitle>
              <CardDescription>{detail.model.name ?? 'No published display name'}</CardDescription>
              <CardAction>
                <Badge variant="secondary">Published metadata only</Badge>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <Alert>
                <AlertDescription>
                  Published metadata only; not effective routing limits or guaranteed capabilities.
                  Published base prices only; not estimated or billed request costs.
                </AlertDescription>
              </Alert>
              <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 text-sm">
                {(
                  [
                    ['Model ID', detail.model.id],
                    ['Published by', detail.model.owned_by],
                    ['Created (Unix seconds)', String(detail.model.created)],
                    ['Name', detail.model.name ?? 'Not published'],
                    [
                      'Description',
                      detail.model.description === undefined
                        ? 'Not published'
                        : detail.model.description === ''
                          ? 'Empty description'
                          : detail.model.description,
                    ],
                    [
                      'Context length (tokens)',
                      detail.model.context_length === undefined
                        ? 'Not published'
                        : detail.model.context_length === null
                          ? 'Unknown'
                          : String(detail.model.context_length),
                    ],
                    [
                      'Input modalities',
                      detail.model.architecture
                        ? detail.model.architecture.input_modalities.join(', ') || 'None'
                        : 'Not published',
                    ],
                    [
                      'Output modalities',
                      detail.model.architecture
                        ? detail.model.architecture.output_modalities.join(', ') || 'None'
                        : 'Not published',
                    ],
                    [
                      'Supported parameters',
                      detail.model.supported_parameters
                        ? detail.model.supported_parameters.join(', ') || 'None'
                        : 'Not published',
                    ],
                    [
                      'Provider context length (tokens)',
                      detail.model.top_provider?.context_length === undefined
                        ? 'Not published'
                        : detail.model.top_provider.context_length === null
                          ? 'Unknown'
                          : String(detail.model.top_provider.context_length),
                    ],
                    [
                      'Provider maximum output (tokens)',
                      detail.model.top_provider?.max_completion_tokens === undefined
                        ? 'Not published'
                        : detail.model.top_provider.max_completion_tokens === null
                          ? 'Unknown'
                          : String(detail.model.top_provider.max_completion_tokens),
                    ],
                    [
                      'Prompt base price (USD/token)',
                      detail.model.pricing?.prompt ?? 'Not published',
                    ],
                    [
                      'Completion base price (USD/token)',
                      detail.model.pricing?.completion ?? 'Not published',
                    ],
                  ] as const
                ).map(([term, val]) => (
                  <div
                    key={term}
                    className="rounded-lg flex flex-col gap-1 border border-border bg-background p-3"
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
    <section aria-label="Models" className="flex flex-col gap-4 sm:gap-6">
      <PageHeader
        eyebrow="Routing & models"
        title="Models available to your identity"
        description={
          <>
            Authorized model publication metadata. Informational only; not live provider capability,
            health, or permission to execute.
          </>
        }
        actions={
          <Button
            variant="outline"
            className="w-full min-h-11 sm:w-auto md:min-h-9"
            onClick={loadList}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            Refresh models
          </Button>
        }
      />

      <Card className="py-4 sm:py-6">
        <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="model-search">Search models</Label>
              <Input
                id="model-search"
                className="min-h-11 md:min-h-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID, name, or publisher…"
              />
            </div>
            <div className="flex flex-col gap-1.5 [&>[data-slot=native-select-wrapper]]:w-full">
              <Label htmlFor="model-input-mod">Published input modality</Label>
              <NativeSelect
                id="model-input-mod"
                className="w-full min-h-11 md:min-h-9"
                value={inputModality}
                onChange={(e) => setInputModality(e.target.value)}
              >
                <NativeSelectOption value="">Any (including unpublished)</NativeSelectOption>
                {facets.inputs.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {m}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5 [&>[data-slot=native-select-wrapper]]:w-full">
              <Label htmlFor="model-output-mod">Published output modality</Label>
              <NativeSelect
                id="model-output-mod"
                className="w-full min-h-11 md:min-h-9"
                value={outputModality}
                onChange={(e) => setOutputModality(e.target.value)}
              >
                <NativeSelectOption value="">Any (including unpublished)</NativeSelectOption>
                {facets.outputs.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {m}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5 [&>[data-slot=native-select-wrapper]]:w-full">
              <Label htmlFor="model-param">Published supported parameter</Label>
              <NativeSelect
                id="model-param"
                className="w-full min-h-11 md:min-h-9"
                value={parameter}
                onChange={(e) => setParameter(e.target.value)}
              >
                <NativeSelectOption value="">Any (including unpublished)</NativeSelectOption>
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
                Clear model filters
              </Button>
              <span role="status" className="text-xs text-muted-foreground tabular-nums">
                {state.kind === 'loading'
                  ? 'Loading models…'
                  : filtered.length === 0
                    ? 'No matching models.'
                    : `${filtered.length} models shown.`}
              </span>
            </div>
            <span className="text-xs text-muted-foreground">
              Filters inspect this authorized publication only, not live provider capability.
            </span>
          </div>
        </CardContent>
      </Card>

      {state.kind === 'loading' ? (
        <Alert>
          <AlertDescription>Loading authorized model publications…</AlertDescription>
        </Alert>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl flex flex-col items-center justify-center gap-2 border border-dashed border-input bg-card p-10 text-center">
          <Search className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">No models match the active filters.</p>
          <p className="text-xs text-muted-foreground">
            Clear filters or refresh to inspect authorized model publications.
          </p>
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
                    <span>Live health: unknown</span>
                  </div>
                </CardAction>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 px-4 sm:px-6">
                {model.description !== undefined ? (
                  <p className="text-xs text-muted-foreground whitespace-pre-wrap break-words">
                    {model.description === '' ? 'Empty description' : model.description}
                  </p>
                ) : null}
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 text-sm">
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Published by</dt>
                    <dd className="m-0 font-medium text-foreground">{model.owned_by}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Context (tokens)</dt>
                    <dd className="m-0 font-medium text-foreground tabular-nums">
                      {model.context_length === undefined
                        ? 'Not published'
                        : model.context_length === null
                          ? 'Unknown'
                          : String(model.context_length)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Modalities</dt>
                    <dd className="m-0 font-medium text-foreground">
                      {model.architecture === undefined
                        ? 'Not published'
                        : `${model.architecture.input_modalities.join(', ') || 'None'} → ${model.architecture.output_modalities.join(', ') || 'None'}`}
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
