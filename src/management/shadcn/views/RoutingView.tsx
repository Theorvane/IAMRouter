import { CheckCircle2, Info, RefreshCw, Route } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { ConfigurationRead } from '../../owned-configuration-client.ts';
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ds/table.tsx';
import { loadRoutingViewState, type RoutingRevisionSummary } from '../lib/routing-loader.ts';
import { BoundaryCard } from './BoundaryCard.tsx';

export interface RoutingViewProps {
  readonly request: CatalogRequest;
  readonly onUnauthenticated: () => void;
}

export function RoutingView({ request, onUnauthenticated }: RoutingViewProps) {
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
    setReloadTick((t) => t + 1);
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
    <section aria-label="Routing configuration" className="flex flex-col gap-4 sm:gap-6">
      <PageHeader
        eyebrow="Routing & models"
        title="Routing configuration"
        description={
          <>Inspect saved immutable revisions, registered destinations, and publication state.</>
        }
        actions={
          <Button
            variant="outline"
            className="w-full min-h-11 sm:w-auto md:min-h-9"
            onClick={refresh}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            Refresh publication
          </Button>
        }
      />

      <Alert>
        <Info className="size-4" aria-hidden="true" />
        <AlertDescription>
          <strong>Runtime readiness: unknown.</strong> Publication does not activate routing. No
          health or budget guarantee is provided.
        </AlertDescription>
      </Alert>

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
          <CardAction>
            {data?.publication.revision !== null && data?.publication.revision !== undefined ? (
              <Badge variant="outline" className="border-success/30 bg-success-soft text-success">
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                Revision {data.publication.revision} published
              </Badge>
            ) : (
              <Badge variant="outline" className="border-warning/30 bg-warning-soft text-warning">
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
                          ? 'border-violet-200 bg-violet-50 text-violet-950'
                          : 'border-info/30 bg-info-soft text-info'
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
                Administrator-priority routing table with transport and final inference providers.
              </CardDescription>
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
                      Prompt sharing: {route.sharePrompt ? 'enabled' : 'disabled'}
                    </Badge>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Priority</TableHead>
                        <TableHead>Candidate ID</TableHead>
                        <TableHead>Transport</TableHead>
                        <TableHead>Final provider</TableHead>
                        <TableHead>Upstream model</TableHead>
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
                                  ? 'border-violet-200 bg-violet-50 text-violet-950'
                                  : 'border-info/30 bg-info-soft text-info'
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
