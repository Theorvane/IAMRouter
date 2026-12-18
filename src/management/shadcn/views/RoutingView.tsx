import { CheckCircle2, Info, RefreshCw, Route } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { ConfigurationRead } from '../../owned-configuration-client.ts';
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
import { useI18n } from '../lib/preferences.tsx';
import { loadRoutingViewState, type RoutingRevisionSummary } from '../lib/routing-loader.ts';
import { BoundaryCard } from './BoundaryCard.tsx';

export interface RoutingViewProps {
  readonly request: CatalogRequest;
  readonly onUnauthenticated: () => void;
}

export function RoutingView({ request, onUnauthenticated }: RoutingViewProps) {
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

  const refresh = useCallback(() => {
    setLookupError(null);
    setReloadTick((tck) => tck + 1);
  }, []);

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

    return () => {
      active = false;
      abort.abort();
    };
  }, [request, onUnauthenticated, selectedRevision, reloadTick]);

  if (status === 'unauthenticated') return <BoundaryCard kind="unauthenticated" />;
  if (status === 'denied') return <BoundaryCard kind="denied" />;
  if (status === 'unavailable') return <BoundaryCard kind="unavailable" onRetry={refresh} />;

  const activeRevision = selectedRevision ?? data?.publication.revision ?? null;

  return (
    <section aria-label={t('routing.shadcnTitle')} className="flex flex-col gap-4 sm:gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            {t('routing.shadcnTitle')}
          </h1>
          <p className="text-xs text-muted-foreground sm:text-sm">{t('routing.shadcnSubtitle')}</p>
        </div>
        <Button
          variant="outline"
          className="w-full min-h-11 sm:w-auto md:min-h-9"
          onClick={refresh}
        >
          <RefreshCw className="size-4" aria-hidden="true" />
          {t('routing.refreshPublication')}
        </Button>
      </div>

      <Separator />

      <Alert>
        <Info className="size-4" aria-hidden="true" />
        <AlertDescription>
          <strong>{t('overview.runtimeReadinessUnknown')}.</strong>{' '}
          {t('routing.shadcnReadinessNote')}
        </AlertDescription>
      </Alert>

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
          <CardAction>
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
                          ? 'border-violet-200 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200'
                          : 'border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200'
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
              <CardDescription>{t('routing.shadcnRoutesDesc')}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {data.configuration.routes.map((route) => (
                <div key={route.id} className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Route className="size-4 text-muted-foreground" aria-hidden="true" />
                    <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
                      {route.alias}
                    </code>
                    <Badge variant="secondary">{route.strategy}</Badge>
                    <Badge variant="outline">
                      {route.sharePrompt
                        ? t('routing.promptSharingEnabled')
                        : t('routing.promptSharingDisabled')}
                    </Badge>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('models.colPriority')}</TableHead>
                        <TableHead>{t('routing.colCandidateId')}</TableHead>
                        <TableHead>{t('models.colTransport')}</TableHead>
                        <TableHead>{t('models.colFinalProvider')}</TableHead>
                        <TableHead>{t('models.colUpstreamModel')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {route.candidates.map((cand) => (
                        <TableRow key={cand.id}>
                          <TableCell className="font-mono font-semibold">{cand.priority}</TableCell>
                          <TableCell className="font-mono text-xs">{cand.id}</TableCell>
                          <TableCell className="font-mono text-xs">
                            {cand.transportProviderId}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={
                                cand.providerSlug
                                  ? 'border-violet-200 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200'
                                  : 'border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200'
                              }
                            >
                              {cand.providerId}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {cand.upstreamModelId}
                          </TableCell>
                        </TableRow>
                      ))}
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
