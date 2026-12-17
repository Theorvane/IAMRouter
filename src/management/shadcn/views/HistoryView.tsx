import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AuditHistoryEvent } from '../../../shared/audit/history-types.ts';
import type { UsageRecord } from '../../../usage/record-usage.ts';
import { createSsoAuditClient } from '../../audit-client.ts';
import type { CatalogRequest } from '../../catalog-client.ts';
import { createSsoUsageClient } from '../../usage-client.ts';
import { summarizeUsageOutcomes } from '../../usage-page-summary.ts';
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
import { BoundaryCard } from './BoundaryCard.tsx';

export interface HistoryViewProps {
  readonly request: CatalogRequest;
  readonly initialPrincipalId?: string;
  readonly onUnauthenticated: () => void;
}

function sumCosts(
  records: readonly UsageRecord[],
  key: 'estimatedCost' | 'upstreamBilledCost',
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
      .join('; ') || 'Unknown'
  );
}

export function HistoryView({
  request,
  initialPrincipalId = '',
  onUnauthenticated,
}: HistoryViewProps) {
  const [tab, setTab] = useState<'usage' | 'audit'>('usage');
  const [principalInput, setPrincipalInput] = useState(initialPrincipalId);
  const [modelInput, setModelInput] = useState('');
  const [requestIdInput, setRequestIdInput] = useState('');
  const [applied, setApplied] = useState({
    principalId: initialPrincipalId,
    model: '',
    requestId: '',
  });
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied' | 'unavailable'>('loading');
  const [usageRows, setUsageRows] = useState<readonly UsageRecord[]>([]);
  const [auditRows, setAuditRows] = useState<readonly AuditHistoryEvent[]>([]);
  const [reloadTick, setReloadTick] = useState(0);

  const reload = useCallback(() => setReloadTick((t) => t + 1), []);

  useEffect(() => {
    if (reloadTick < 0) return;
    let active = true;
    setStatus('loading');
    const filters = {
      ...(applied.principalId ? { principalId: applied.principalId } : {}),
      ...(applied.model ? { model: applied.model } : {}),
      ...(applied.requestId ? { requestId: applied.requestId } : {}),
    };
    if (tab === 'usage') {
      const client = createSsoUsageClient(request);
      void client.read(filters).then((res) => {
        if (!active) return;
        if (res.state === 'unauthenticated') {
          active = false;
          onUnauthenticated();
          return;
        }
        if (res.state === 'ready') {
          setUsageRows(res.data);
          setStatus('ready');
        } else if (res.state === 'denied') {
          setStatus('denied');
        } else if (res.state !== 'cancelled') {
          setStatus('unavailable');
        }
      });
      return () => {
        active = false;
        client.invalidate();
      };
    }
    const client = createSsoAuditClient(request);
    void client.read(filters).then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      if (res.state === 'ready') {
        setAuditRows(res.data);
        setStatus('ready');
      } else if (res.state === 'denied') {
        setStatus('denied');
      } else if (res.state !== 'cancelled') {
        setStatus('unavailable');
      }
    });
    return () => {
      active = false;
      client.invalidate();
    };
  }, [request, tab, applied, reloadTick, onUnauthenticated]);

  if (status === 'denied') return <BoundaryCard kind="denied" />;

  const outcomes = summarizeUsageOutcomes(usageRows);
  const estimatedCoverage = usageRows.filter((r) => r.estimatedCost !== null).length;
  const reportedCoverage = usageRows.filter((r) => r.upstreamBilledCost !== null).length;

  return (
    <section aria-label="Usage and audit history" className="flex flex-col gap-4 sm:gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Usage and audit history
          </h1>
          <p className="text-xs text-muted-foreground sm:text-sm">
            Paginated authorized records from GET /management/v1/usage and /management/v1/audit with
            explicit applied-scope filters.
          </p>
        </div>
        <div
          role="tablist"
          aria-label="History mode"
          className="grid w-full grid-cols-2 items-center gap-1 rounded-lg border border-border bg-muted p-1 sm:inline-flex sm:w-auto"
        >
          <Button
            role="tab"
            aria-selected={tab === 'usage'}
            variant={tab === 'usage' ? 'default' : 'ghost'}
            size="sm"
            className="w-full min-h-11 sm:w-auto md:min-h-9 px-4"
            onClick={() => setTab('usage')}
          >
            Usage
          </Button>
          <Button
            role="tab"
            aria-selected={tab === 'audit'}
            variant={tab === 'audit' ? 'default' : 'ghost'}
            size="sm"
            className="w-full min-h-11 sm:w-auto md:min-h-9 px-4"
            onClick={() => setTab('audit')}
          >
            Audit
          </Button>
        </div>
      </div>

      <Separator />

      <Card className="gap-4 py-4 sm:gap-6 sm:py-6">
        <CardHeader className="flex flex-col gap-2.5 border-b px-4 pb-4 sm:grid sm:px-6 sm:pb-6">
          <CardTitle>{tab === 'usage' ? 'Usage filters' : 'Audit filters'}</CardTitle>
          <CardAction className="w-full sm:w-auto">
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-center min-h-11 sm:w-auto md:min-h-9"
              onClick={reload}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Refresh current page
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="px-4 sm:px-6">
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              setApplied({
                principalId: principalInput.trim(),
                model: modelInput.trim(),
                requestId: requestIdInput.trim(),
              });
            }}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="hist-principal">Principal</Label>
                <Input
                  id="hist-principal"
                  className="min-h-11 md:min-h-9"
                  value={principalInput}
                  onChange={(e) => setPrincipalInput(e.target.value)}
                  placeholder="Signed-in principal (self)"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="hist-model">Model</Label>
                <Input
                  id="hist-model"
                  className="min-h-11 md:min-h-9"
                  value={modelInput}
                  onChange={(e) => setModelInput(e.target.value)}
                  placeholder="e.g. chat/primary"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="hist-req-id">Request ID</Label>
                <Input
                  id="hist-req-id"
                  className="min-h-11 md:min-h-9"
                  value={requestIdInput}
                  onChange={(e) => setRequestIdInput(e.target.value)}
                  placeholder="req-sample-0001"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <Button type="submit" className="w-full min-h-11 sm:w-auto md:min-h-9">
                Apply filters
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-full min-h-11 sm:w-auto md:min-h-9"
                onClick={() => {
                  setPrincipalInput('');
                  setModelInput('');
                  setRequestIdInput('');
                  setApplied({ principalId: '', model: '', requestId: '' });
                }}
              >
                Clear filters
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {status === 'unavailable' ? (
        <Alert variant="destructive">
          <AlertDescription>History unavailable. Try again.</AlertDescription>
        </Alert>
      ) : status === 'loading' ? (
        <Alert>
          <AlertDescription>Loading {tab} history…</AlertDescription>
        </Alert>
      ) : tab === 'usage' ? (
        <>
          <Card>
            <CardHeader className="border-b">
              <CardTitle>Current page only — not an invoice or all-pages total</CardTitle>
              <CardDescription>
                Estimated cost is distinct from provider-billed cost. Possible duplicates remain
                included and are not deduplicated.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-border bg-background p-4 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Estimated cost</p>
                <p className="text-base font-semibold tabular-nums">
                  {sumCosts(usageRows, 'estimatedCost')}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Coverage: {estimatedCoverage} of {usageRows.length} records
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background p-4 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Reported cost</p>
                <p className="text-base font-semibold tabular-nums">
                  {sumCosts(usageRows, 'upstreamBilledCost')}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Coverage: {reportedCoverage} of {usageRows.length} records
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background p-4 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Usage availability</p>
                <p className="text-xs text-foreground tabular-nums">
                  Reported: {usageRows.filter((r) => r.usage.status === 'reported').length} ·
                  Partial: {usageRows.filter((r) => r.usage.status === 'partial').length}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Missing: {usageRows.filter((r) => r.usage.status === 'missing').length} · Invalid:{' '}
                  {usageRows.filter((r) => r.usage.status === 'invalid').length}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background p-4 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Recorded outcomes</p>
                <p className="text-xs text-foreground tabular-nums">
                  Distinct requests: {outcomes.requests}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Attempts succeeded: {outcomes.succeeded} · Failed: {outcomes.failed} · Unknown:{' '}
                  {outcomes.unknown}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background p-4 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Accounting flags</p>
                <p className="text-xs text-foreground tabular-nums">
                  Possibly billed: {usageRows.filter((r) => r.possiblyBilled).length}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Possible duplicates: {usageRows.filter((r) => r.possibleDuplicate).length}
                </p>
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-col gap-3">
            {usageRows.length === 0 ? (
              <Alert>
                <AlertDescription>No history matches these filters.</AlertDescription>
              </Alert>
            ) : (
              usageRows.map((row) => (
                <Card key={`${row.requestId}-${row.attemptId}`} className="gap-3 py-4">
                  <CardHeader>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold">
                        {row.modelAlias}
                      </code>
                      <Badge
                        variant="outline"
                        className={
                          row.outcome === 'succeeded'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                            : 'border-amber-300 bg-amber-50 text-amber-950'
                        }
                      >
                        {row.outcome}
                      </Badge>
                      {row.possiblyBilled ? (
                        <Badge
                          variant="outline"
                          className="border-amber-300 bg-amber-50 text-amber-950"
                        >
                          Possibly billed
                        </Badge>
                      ) : null}
                      {row.possibleDuplicate ? (
                        <Badge variant="destructive">Possible duplicate</Badge>
                      ) : null}
                    </div>
                    <CardAction>
                      <span className="font-mono text-xs text-muted-foreground tabular-nums">
                        {new Date(row.occurredAt).toISOString()}
                      </span>
                    </CardAction>
                  </CardHeader>
                  <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
                    <div>
                      <span className="text-muted-foreground block">Request ID</span>
                      <span className="font-mono font-medium">{row.requestId}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Principal</span>
                      <span className="font-mono font-medium">{row.principalId}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Usage status</span>
                      <span className="font-medium tabular-nums">
                        {row.usage.status}
                        {row.usage.totalTokens !== null ? ` (${row.usage.totalTokens} tok)` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Estimated / Reported</span>
                      <span className="font-medium tabular-nums">
                        {row.estimatedCost
                          ? `${row.estimatedCost.amountDecimal} ${row.estimatedCost.currency}`
                          : 'Unknown'}{' '}
                        /{' '}
                        {row.upstreamBilledCost
                          ? `${row.upstreamBilledCost.amountDecimal} ${row.upstreamBilledCost.currency}`
                          : 'Unknown'}
                      </span>
                    </div>
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-3">
          {auditRows.length === 0 ? (
            <Alert>
              <AlertDescription>No audit records match these filters.</AlertDescription>
            </Alert>
          ) : (
            auditRows.map((ev) => (
              <Card key={ev.eventId} className="gap-2 py-4">
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{ev.kind}</Badge>
                    <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs">
                      {ev.requestId ?? 'no-request-id'}
                    </code>
                  </div>
                  <CardAction>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      {new Date(ev.occurredAt).toISOString()}
                    </span>
                  </CardAction>
                </CardHeader>
                <CardContent className="text-xs text-muted-foreground">
                  Principal:{' '}
                  <span className="font-mono font-medium text-foreground">
                    {ev.principalId ?? 'none'}
                  </span>{' '}
                  · Event ID: <span className="font-mono">{ev.eventId}</span>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      )}
    </section>
  );
}
