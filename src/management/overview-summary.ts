import type { BuiltinManagementActor } from '../gateway/builtin-management-operations.ts';
import { evaluateAnyAllowed } from '../policy/evaluate.ts';
import type { UsageSqlClient } from '../usage/postgres-ledger.ts';
import { parseStoredUsageRecord } from '../usage/stored-record.ts';

export interface OverviewBudgetSummary {
  readonly currency: string;
  readonly limit: string;
  readonly used: string;
  readonly remaining: string;
  readonly utilizationPct: number;
}

export interface OverviewTopModel {
  readonly modelAlias: string;
  readonly requests: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly totalTokens: number;
  readonly avgLatencyMs: number | null;
}

export interface OverviewRecentActivity {
  readonly requestId: string;
  readonly occurredAt: number;
  readonly modelAlias: string;
  readonly outcome: 'succeeded' | 'failed' | 'unknown';
  readonly latencyMs: number | null;
  readonly totalTokens: number | null;
  readonly estimatedCost: { readonly amountDecimal: string; readonly currency: string } | null;
  readonly principalId?: string;
}

export interface OverviewSummaryPayload {
  readonly scope: 'admin' | 'self';
  readonly principalId: string;
  readonly observedAt: number;
  readonly kpis: {
    readonly totalRequests: number;
    readonly succeededRequests: number;
    readonly failedRequests: number;
    readonly unknownRequests: number;
    readonly successRatePct: number | null;
    readonly errorRatePct: number | null;
    readonly avgLatencyMs: number | null;
    readonly p95LatencyMs: number | null;
    readonly totalTokens: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly reportedUsageCount: number;
    readonly missingUsageCount: number;
    readonly estimatedCostByCurrency: Readonly<Record<string, string>>;
    readonly billedCostByCurrency: Readonly<Record<string, string>>;
  };
  readonly quota: {
    readonly mode: 'configured' | 'unlimited';
    readonly configuredPrincipals: number;
    readonly requestsLimit: number | null;
    readonly requestsUsed: number;
    readonly requestsRemaining: number | null;
    readonly requestsUtilizationPct: number | null;
    readonly tokensLimit: number | null;
    readonly tokensUsed: number;
    readonly budgetByCurrency: readonly OverviewBudgetSummary[];
    readonly blocked: boolean;
  };
  readonly topModels: readonly OverviewTopModel[];
  readonly recentActivity: readonly OverviewRecentActivity[];
}

export type OverviewReadResult =
  | { readonly status: 'ok'; readonly body: OverviewSummaryPayload }
  | { readonly status: 'denied' }
  | { readonly status: 'unavailable' };

const MONEY_SCALE = 8;
const SCALE_FACTOR = 10n ** BigInt(MONEY_SCALE);

function decimalToMicros(raw: string): bigint {
  const trimmed = raw.trim();
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(trimmed)) return 0n;
  const [whole = '0', frac = ''] = trimmed.split('.');
  const padded = frac.slice(0, MONEY_SCALE).padEnd(MONEY_SCALE, '0');
  return BigInt(whole) * SCALE_FACTOR + BigInt(padded);
}

function microsToDecimal(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / SCALE_FACTOR;
  const frac = (abs % SCALE_FACTOR).toString().padStart(MONEY_SCALE, '0').replace(/0+$/u, '');
  const formatted = frac.length > 0 ? `${whole}.${frac}` : whole.toString();
  return negative ? `-${formatted}` : formatted;
}

function addCostMap(
  map: Map<string, bigint>,
  cost: { readonly amountDecimal: string; readonly currency: string } | null | undefined,
): void {
  if (!cost) return;
  map.set(cost.currency, (map.get(cost.currency) ?? 0n) + decimalToMicros(cost.amountDecimal));
}

function formatCostMap(map: Map<string, bigint>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [currency, amount] of [...map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out[currency] = microsToDecimal(amount);
  }
  return out;
}

function percentile95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return Math.round(sorted[index] ?? 0);
}

export interface OverviewPermissions {
  readonly scope: 'admin' | 'self' | 'none';
  readonly canReadUsage: boolean;
  readonly canReadQuota: boolean;
}

export function resolveOverviewPermissions(actor: BuiltinManagementActor): OverviewPermissions {
  const readAllDecision = evaluateAnyAllowed({
    principalActive: true,
    principalId: actor.id,
    statements: actor.statements,
    checks: [
      { action: 'usage:ReadAll', resource: 'principal:*' },
      { action: 'usage:ReadAll', resource: 'arn:iamrouter::user/*' },
    ],
  });
  if (readAllDecision.effect === 'Allow') {
    return { scope: 'admin', canReadUsage: true, canReadQuota: true };
  }

  const readSelfUsage = evaluateAnyAllowed({
    principalActive: true,
    principalId: actor.id,
    statements: actor.statements,
    checks: [
      { action: 'usage:ReadSelf', resource: `principal:${actor.id}` },
      { action: 'usage:ReadSelf', resource: `arn:iamrouter::user/${actor.id}` },
    ],
  });
  const readSelfQuota = evaluateAnyAllowed({
    principalActive: true,
    principalId: actor.id,
    statements: actor.statements,
    checks: [
      { action: 'reservations:ReadSelf', resource: `principal:${actor.id}` },
      { action: 'reservations:ReadSelf', resource: `arn:iamrouter::user/${actor.id}` },
    ],
  });
  const canReadUsage = readSelfUsage.effect === 'Allow';
  const canReadQuota =
    readSelfQuota.reason !== 'explicit-deny' && (readSelfQuota.effect === 'Allow' || canReadUsage);
  if (canReadUsage || readSelfQuota.effect === 'Allow') {
    return { scope: 'self', canReadUsage, canReadQuota };
  }
  return { scope: 'none', canReadUsage: false, canReadQuota: false };
}

export function resolveOverviewScope(actor: BuiltinManagementActor): 'admin' | 'self' | 'none' {
  return resolveOverviewPermissions(actor).scope;
}

/**
 * Read strictly IAM-scoped Overview summary (global aggregate for Admin, strictly user-scoped for Regular User).
 */
export async function readOverviewSummary(
  client: UsageSqlClient,
  actor: BuiltinManagementActor,
  now: number,
): Promise<OverviewReadResult> {
  const perms = resolveOverviewPermissions(actor);
  if (perms.scope === 'none') return { status: 'denied' };
  const scope = perms.scope;

  try {
    // 1. Read bounded recent usage records only when usage read is actually permitted.
    const usageRes = !perms.canReadUsage
      ? { rows: [] }
      : scope === 'admin'
        ? await client.query(
            `SELECT record FROM usage_records ORDER BY occurred_at_ms DESC, attempt_id DESC LIMIT 2000`,
            [],
          )
        : await client.query(
            `SELECT record FROM usage_records WHERE principal_id = $1 ORDER BY occurred_at_ms DESC, attempt_id DESC LIMIT 2000`,
            [actor.id],
          );

    let totalRequests = 0;
    let succeededRequests = 0;
    let failedRequests = 0;
    let unknownRequests = 0;
    let totalTokens = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let reportedUsageCount = 0;
    let missingUsageCount = 0;
    const latencies: number[] = [];
    const estimatedCosts = new Map<string, bigint>();
    const billedCosts = new Map<string, bigint>();
    const modelStats = new Map<
      string,
      {
        requests: number;
        succeeded: number;
        failed: number;
        totalTokens: number;
        latencySum: number;
        latencyCount: number;
      }
    >();
    const recentActivity: OverviewRecentActivity[] = [];

    for (const rawRow of usageRes.rows as { record?: unknown }[]) {
      const rec = parseStoredUsageRecord(rawRow.record);
      if (scope === 'self' && rec.principalId !== actor.id) continue;
      totalRequests++;
      if (rec.outcome === 'succeeded') succeededRequests++;
      else if (rec.outcome === 'failed') failedRequests++;
      else unknownRequests++;

      if (rec.latencyMs !== null && Number.isFinite(rec.latencyMs)) {
        latencies.push(rec.latencyMs);
      }

      if (rec.usage.status === 'reported' || rec.usage.status === 'partial') {
        reportedUsageCount++;
        totalTokens += rec.usage.totalTokens ?? 0;
        promptTokens += rec.usage.promptTokens ?? 0;
        completionTokens += rec.usage.completionTokens ?? 0;
      } else {
        missingUsageCount++;
      }

      addCostMap(estimatedCosts, rec.estimatedCost);
      addCostMap(billedCosts, rec.upstreamBilledCost);

      const m = modelStats.get(rec.modelAlias) ?? {
        requests: 0,
        succeeded: 0,
        failed: 0,
        totalTokens: 0,
        latencySum: 0,
        latencyCount: 0,
      };
      m.requests++;
      if (rec.outcome === 'succeeded') m.succeeded++;
      if (rec.outcome === 'failed') m.failed++;
      m.totalTokens += rec.usage.totalTokens ?? 0;
      if (rec.latencyMs !== null && Number.isFinite(rec.latencyMs)) {
        m.latencySum += rec.latencyMs;
        m.latencyCount++;
      }
      modelStats.set(rec.modelAlias, m);

      if (recentActivity.length < 8) {
        recentActivity.push({
          requestId: rec.requestId,
          occurredAt: rec.occurredAt,
          modelAlias: rec.modelAlias,
          outcome: rec.outcome,
          latencyMs: rec.latencyMs,
          totalTokens: rec.usage.totalTokens,
          estimatedCost: rec.estimatedCost ?? null,
          ...(scope === 'admin' ? { principalId: rec.principalId } : {}),
        });
      }
    }

    const avgLatencyMs =
      latencies.length === 0
        ? null
        : Math.round(latencies.reduce((sum, v) => sum + v, 0) / latencies.length);
    const p95LatencyMs = percentile95(latencies);
    const successRatePct =
      totalRequests === 0 ? null : Math.round((succeededRequests / totalRequests) * 1000) / 10;
    const errorRatePct =
      totalRequests === 0 ? null : Math.round((failedRequests / totalRequests) * 1000) / 10;

    const topModels: OverviewTopModel[] = [...modelStats.entries()]
      .sort((a, b) => b[1].requests - a[1].requests || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([modelAlias, stats]) => ({
        modelAlias,
        requests: stats.requests,
        succeeded: stats.succeeded,
        failed: stats.failed,
        totalTokens: stats.totalTokens,
        avgLatencyMs:
          stats.latencyCount === 0 ? null : Math.round(stats.latencySum / stats.latencyCount),
      }));

    // 2. Read configured quota & current window exposure from reservation_principals.
    const quotaSql =
      scope === 'admin'
        ? `SELECT
             p.principal_id,
             p.currency,
             p.request_limit::text,
             p.budget::text,
             p.blocked,
             (SELECT count(*)::text FROM routing_reservations r
              WHERE r.principal_id = p.principal_id
                AND r.window_start_ms = ($1::bigint / p.window_ms) * p.window_ms) AS admitted,
             (SELECT COALESCE(sum(CASE WHEN a.debit IS NULL THEN a.liability
                                       WHEN r.window_start_ms = ($1::bigint / p.window_ms) * p.window_ms THEN a.debit
                                       ELSE 0 END), 0)::text
              FROM routing_reservation_attempts a
              JOIN routing_reservations r USING (request_id)
              WHERE r.principal_id = p.principal_id) AS exposure
           FROM reservation_principals p
           WHERE p.valid_until_ms > $1`
        : `SELECT
             p.principal_id,
             p.currency,
             p.request_limit::text,
             p.budget::text,
             p.blocked,
             (SELECT count(*)::text FROM routing_reservations r
              WHERE r.principal_id = p.principal_id
                AND r.window_start_ms = ($1::bigint / p.window_ms) * p.window_ms) AS admitted,
             (SELECT COALESCE(sum(CASE WHEN a.debit IS NULL THEN a.liability
                                       WHEN r.window_start_ms = ($1::bigint / p.window_ms) * p.window_ms THEN a.debit
                                       ELSE 0 END), 0)::text
              FROM routing_reservation_attempts a
              JOIN routing_reservations r USING (request_id)
              WHERE r.principal_id = p.principal_id) AS exposure
           FROM reservation_principals p
           WHERE p.principal_id = $2 AND p.valid_until_ms > $1`;

    const quotaRes = !perms.canReadQuota
      ? { rows: [] }
      : await client.query(quotaSql, scope === 'admin' ? [now] : [now, actor.id]);

    const configuredRows = quotaRes.rows as {
      currency: string;
      request_limit: string;
      budget: string;
      blocked: boolean;
      admitted: string;
      exposure: string;
    }[];

    let requestsLimit: number | null = null;
    let requestsUsed = 0;
    let blocked = false;
    const budgetTotals = new Map<string, { limit: bigint; used: bigint }>();

    if (configuredRows.length > 0) {
      let sumLimit = 0;
      for (const row of configuredRows) {
        sumLimit += Number(row.request_limit);
        requestsUsed += Number(row.admitted);
        if (row.blocked) blocked = true;
        const curr = budgetTotals.get(row.currency) ?? { limit: 0n, used: 0n };
        curr.limit += decimalToMicros(row.budget);
        curr.used += decimalToMicros(row.exposure);
        budgetTotals.set(row.currency, curr);
      }
      requestsLimit = sumLimit;
    }

    // Current-window reservation counts and exposure are kept strictly separate from all-time usage history.
    const effectiveRequestsUsed = configuredRows.length > 0 ? requestsUsed : totalRequests;
    const requestsRemaining =
      requestsLimit === null ? null : Math.max(0, requestsLimit - effectiveRequestsUsed);
    const requestsUtilizationPct =
      requestsLimit === null || requestsLimit === 0
        ? null
        : Math.min(100, Math.round((effectiveRequestsUsed / requestsLimit) * 1000) / 10);

    const budgetByCurrency: OverviewBudgetSummary[] = [...budgetTotals.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, totals]) => {
        const effectiveUsed = totals.used;
        const remaining = totals.limit > effectiveUsed ? totals.limit - effectiveUsed : 0n;
        const utilizationPct =
          totals.limit === 0n
            ? 0
            : Math.min(100, Number((effectiveUsed * 1000n) / totals.limit) / 10);
        return {
          currency,
          limit: microsToDecimal(totals.limit),
          used: microsToDecimal(effectiveUsed),
          remaining: microsToDecimal(remaining),
          utilizationPct,
        };
      });

    return {
      status: 'ok',
      body: {
        scope,
        principalId: actor.id,
        observedAt: now,
        kpis: {
          totalRequests,
          succeededRequests,
          failedRequests,
          unknownRequests,
          successRatePct,
          errorRatePct,
          avgLatencyMs,
          p95LatencyMs,
          totalTokens,
          promptTokens,
          completionTokens,
          reportedUsageCount,
          missingUsageCount,
          estimatedCostByCurrency: formatCostMap(estimatedCosts),
          billedCostByCurrency: formatCostMap(billedCosts),
        },
        quota: {
          mode: configuredRows.length > 0 ? 'configured' : 'unlimited',
          configuredPrincipals: configuredRows.length,
          requestsLimit,
          requestsUsed: effectiveRequestsUsed,
          requestsRemaining,
          requestsUtilizationPct,
          tokensLimit: null,
          tokensUsed: totalTokens,
          budgetByCurrency,
          blocked,
        },
        topModels,
        recentActivity,
      },
    };
  } catch {
    return { status: 'unavailable' };
  }
}
