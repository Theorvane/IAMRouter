import type { BuiltinManagementActor } from '../gateway/builtin-management-operations.ts';
import { evaluate, evaluateAnyAllowed } from '../policy/evaluate.ts';
import {
  computeNextResetMs,
  computeQuotaWindowStartMs,
  evaluateQuotaStatus,
  getStoredProviderCatalogEntry,
  isProviderAccountKind,
  isTokenQuotaUnit,
  type ProviderAccountKind,
  type ProviderBillingTier,
  type QuotaResetPolicy,
  type QuotaUnit,
} from '../providers/provider-catalog.ts';
import type { TargetRuntimeSnapshot } from '../routing/target-state.ts';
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

/**
 * Bounded 24-hour request summary derived from the same IAM-scoped record read.
 * `succeeded`/`failed` count attempts; `requests` and `successRatePct` are per request ID.
 * `truncated` is true when the bounded read ended inside the 24-hour window.
 */
export interface OverviewWindow24h {
  readonly requests: number;
  readonly attempts: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly successRatePct: number | null;
  readonly avgLatencyMs: number | null;
  readonly fallbackAttempts: number;
  readonly truncated: boolean;
}

const OVERVIEW_USAGE_READ_LIMIT = 2000;
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

export interface OverviewProviderUsageItem {
  readonly providerId: string;
  readonly displayName: string;
  readonly billingTier: ProviderBillingTier;
  readonly isFreeTier: boolean;
  readonly tokens: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly requests: number;
  readonly colorSlot: number;
}

export interface OverviewFreeCapacityItem {
  readonly providerId: string;
  readonly displayName: string;
  readonly used: number;
  readonly limit: number;
  readonly remaining: number;
  readonly unit: QuotaUnit;
  readonly colorSlot: number;
}

export interface OverviewProviderQuotaRow {
  readonly accountId: string;
  readonly providerKind: ProviderAccountKind;
  readonly displayName: string;
  readonly label: string;
  readonly kind: 'free' | 'account' | 'capped';
  readonly used: number;
  readonly remaining: number;
  readonly limit: number;
  readonly remainingPct: number;
  readonly unit: QuotaUnit;
  readonly resetPolicy: QuotaResetPolicy;
  readonly resetAtMs: number;
  readonly cooldownUntilMs: number | null;
  readonly status: 'ok' | 'warn' | 'out';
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
    readonly window24h: OverviewWindow24h;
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
  readonly providerUsage: {
    readonly totalTokens: number;
    readonly totalRequests: number;
    readonly providers: readonly OverviewProviderUsageItem[];
    readonly freePool: {
      readonly unit: QuotaUnit;
      readonly totalCapacity: number;
      readonly totalUsed: number;
      readonly usedPct: number;
      readonly otherUnitCount: number;
      readonly providers: readonly OverviewFreeCapacityItem[];
    };
  };
  readonly providerQuotas: readonly OverviewProviderQuotaRow[];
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

function safeInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed =
    typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/u.test(value) ? Number(value) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeProviderKey(raw: string | null | undefined): string {
  if (!raw || raw.trim().length === 0) return 'unattributed';
  const trimmed = raw.trim().toLowerCase();
  const catalog = getStoredProviderCatalogEntry(trimmed);
  if (catalog) return catalog.kind;
  const prefix = trimmed.split(/[-:/]/u)[0] ?? trimmed;
  return getStoredProviderCatalogEntry(prefix)?.kind ?? trimmed;
}

function fallbackColorSlot(providerId: string): number {
  let hash = 0;
  for (let i = 0; i < providerId.length; i += 1) {
    hash = (hash * 31 + providerId.charCodeAt(i)) >>> 0;
  }
  return (hash % 8) + 1;
}

function combineUsageTiers(tiers: readonly ProviderBillingTier[]): ProviderBillingTier {
  const first = tiers[0];
  if (first === undefined) return 'payg';
  const unique = new Set(tiers);
  if (unique.size === 1) return first;
  if ([...unique].every((tier) => tier === 'free' || tier === 'account')) {
    return unique.has('free') ? 'free' : 'account';
  }
  return 'payg';
}

export interface OverviewPermissions {
  readonly scope: 'admin' | 'self' | 'none';
  readonly canReadUsage: boolean;
  readonly canReadQuota: boolean;
  readonly canReadProviderQuotas: boolean;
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
  const readRoutingDecision = evaluate({
    principalActive: true,
    principalId: actor.id,
    statements: actor.statements,
    action: 'routing:ReadConfiguration',
    resource: 'routing-configuration:organization',
  });
  if (readAllDecision.effect === 'Allow') {
    return {
      scope: 'admin',
      canReadUsage: true,
      canReadQuota: true,
      canReadProviderQuotas: readRoutingDecision.reason !== 'explicit-deny',
    };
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
  // Org-wide providerQuotas must not be evaluated against self-scoped personal usage.
  const canReadProviderQuotas = false;
  if (canReadUsage || readSelfQuota.effect === 'Allow') {
    return { scope: 'self', canReadUsage, canReadQuota, canReadProviderQuotas };
  }
  return {
    scope: 'none',
    canReadUsage: false,
    canReadQuota: false,
    canReadProviderQuotas: false,
  };
}

export function resolveOverviewScope(actor: BuiltinManagementActor): 'admin' | 'self' | 'none' {
  return resolveOverviewPermissions(actor).scope;
}

interface ProviderAccountQuotaRowDb {
  readonly account_id?: unknown;
  readonly provider_kind?: unknown;
  readonly label?: unknown;
  readonly enabled?: unknown;
  readonly billing_tier?: unknown;
  readonly quota_unit?: unknown;
  readonly quota_limit?: unknown;
  readonly quota_reset_policy?: unknown;
  readonly cooldown_until_ms?: unknown;
}

/**
 * Read strictly IAM-scoped Overview summary (global aggregate for Admin, strictly user-scoped for Regular User).
 */
export async function readOverviewSummary(
  client: UsageSqlClient,
  actor: BuiltinManagementActor,
  now: number,
  targetStates: readonly TargetRuntimeSnapshot[] = [],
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
            `SELECT record FROM usage_records ORDER BY occurred_at_ms DESC, attempt_id DESC LIMIT ${OVERVIEW_USAGE_READ_LIMIT}`,
            [],
          )
        : await client.query(
            `SELECT record FROM usage_records WHERE principal_id = $1 ORDER BY occurred_at_ms DESC, attempt_id DESC LIMIT ${OVERVIEW_USAGE_READ_LIMIT}`,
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
    const providerBuckets = new Map<
      string,
      {
        providerId: string;
        tokens: number;
        promptTokens: number;
        completionTokens: number;
        requests: number;
      }
    >();
    const parsedUsageRows: {
      readonly occurredAt: number;
      readonly providerKey: string;
      readonly candidateId: string | null;
      readonly actualProviderId: string | null;
      readonly totalTokens: number;
    }[] = [];
    const recentActivity: OverviewRecentActivity[] = [];
    const windowStart24h = now - WINDOW_24H_MS;
    const window24hRequests = new Map<string, boolean>();
    let window24hAttempts = 0;
    let window24hSucceeded = 0;
    let window24hFailed = 0;
    let window24hLatencySum = 0;
    let window24hLatencyCount = 0;
    let oldestOccurredAt: number | null = null;

    for (const rawRow of usageRes.rows as { record?: unknown }[]) {
      const rec = parseStoredUsageRecord(rawRow.record);
      if (scope === 'self' && rec.principalId !== actor.id) continue;
      if (oldestOccurredAt === null || rec.occurredAt < oldestOccurredAt) {
        oldestOccurredAt = rec.occurredAt;
      }
      if (rec.occurredAt >= windowStart24h && rec.occurredAt <= now) {
        window24hAttempts++;
        if (rec.outcome === 'succeeded') window24hSucceeded++;
        else if (rec.outcome === 'failed') window24hFailed++;
        window24hRequests.set(
          rec.requestId,
          (window24hRequests.get(rec.requestId) ?? false) || rec.outcome === 'succeeded',
        );
        if (rec.latencyMs !== null && Number.isFinite(rec.latencyMs)) {
          window24hLatencySum += rec.latencyMs;
          window24hLatencyCount++;
        }
      }
      totalRequests++;
      if (rec.outcome === 'succeeded') succeededRequests++;
      else if (rec.outcome === 'failed') failedRequests++;
      else unknownRequests++;

      if (rec.latencyMs !== null && Number.isFinite(rec.latencyMs)) {
        latencies.push(rec.latencyMs);
      }

      const rowTokens =
        rec.usage.status === 'reported' || rec.usage.status === 'partial'
          ? (rec.usage.totalTokens ?? 0)
          : 0;
      const rowPrompt =
        rec.usage.status === 'reported' || rec.usage.status === 'partial'
          ? (rec.usage.promptTokens ?? 0)
          : 0;
      const rowCompletion =
        rec.usage.status === 'reported' || rec.usage.status === 'partial'
          ? (rec.usage.completionTokens ?? 0)
          : 0;

      if (rec.usage.status === 'reported' || rec.usage.status === 'partial') {
        reportedUsageCount++;
        totalTokens += rowTokens;
        promptTokens += rowPrompt;
        completionTokens += rowCompletion;
      } else {
        missingUsageCount++;
      }

      addCostMap(estimatedCosts, rec.estimatedCost);
      addCostMap(billedCosts, rec.upstreamBilledCost);

      const providerKey = normalizeProviderKey(rec.actualInferenceProviderId);
      const pBucket = providerBuckets.get(providerKey) ?? {
        providerId: providerKey,
        tokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        requests: 0,
      };
      pBucket.tokens += rowTokens;
      pBucket.promptTokens += rowPrompt;
      pBucket.completionTokens += rowCompletion;
      pBucket.requests += 1;
      providerBuckets.set(providerKey, pBucket);

      parsedUsageRows.push({
        occurredAt: rec.occurredAt,
        providerKey,
        candidateId: rec.selectedCandidateId,
        actualProviderId: rec.actualInferenceProviderId,
        totalTokens: rowTokens,
      });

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
      m.totalTokens += rowTokens;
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
    const window24hSucceededRequests = [...window24hRequests.values()].filter(Boolean).length;
    const window24h: OverviewWindow24h = {
      requests: window24hRequests.size,
      attempts: window24hAttempts,
      succeeded: window24hSucceeded,
      failed: window24hFailed,
      successRatePct:
        window24hRequests.size === 0
          ? null
          : Math.round((window24hSucceededRequests / window24hRequests.size) * 1000) / 10,
      avgLatencyMs:
        window24hLatencyCount === 0
          ? null
          : Math.round(window24hLatencySum / window24hLatencyCount),
      fallbackAttempts: Math.max(0, window24hAttempts - window24hRequests.size),
      truncated:
        usageRes.rows.length >= OVERVIEW_USAGE_READ_LIMIT &&
        oldestOccurredAt !== null &&
        oldestOccurredAt >= windowStart24h,
    };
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

    // 3. Read opt-in quota-limited provider accounts (strictly redacted metadata, IAM-gated).
    const providerQuotas: OverviewProviderQuotaRow[] = [];
    const usageTierByProvider = new Map<string, ProviderBillingTier>();

    if (perms.canReadProviderQuotas) {
      const tableCheck = await client.query(
        "SELECT to_regclass('management_provider_accounts') IS NOT NULL AS exists",
        [],
      );
      const hasAccountsTable =
        (tableCheck.rows[0] as { readonly exists?: unknown } | undefined)?.exists === true;

      if (hasAccountsTable) {
        const colCheck = await client.query(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = 'management_provider_accounts' AND column_name = 'quota_limit'`,
          [],
        );
        const hasQuotaCols = colCheck.rows.length > 0;
        const acctRes = await client.query(
          hasQuotaCols
            ? `SELECT account_id, provider_kind, label, enabled, billing_tier,
                      quota_unit, quota_limit, quota_reset_policy, cooldown_until_ms
               FROM management_provider_accounts
               WHERE enabled = true
               ORDER BY account_id ASC LIMIT 256`
            : `SELECT account_id, provider_kind, label, enabled
               FROM management_provider_accounts
               WHERE enabled = true
               ORDER BY account_id ASC LIMIT 256`,
          [],
        );

        const accounts = (acctRes.rows as ProviderAccountQuotaRowDb[]).filter(
          (row) => row.enabled === true && isProviderAccountKind(row.provider_kind),
        );

        const runtimeCooldownByProvider = new Map<string, number>();
        for (const snap of targetStates) {
          if (
            snap.circuit === 'open' &&
            snap.blockedUntilMs !== null &&
            snap.blockedUntilMs > now
          ) {
            const key = normalizeProviderKey(snap.targetKey);
            const prev = runtimeCooldownByProvider.get(key) ?? 0;
            if (snap.blockedUntilMs > prev) {
              runtimeCooldownByProvider.set(key, snap.blockedUntilMs);
            }
          }
        }

        const countPerKind = new Map<string, number>();
        for (const row of accounts) {
          const kind = row.provider_kind as ProviderAccountKind;
          countPerKind.set(kind, (countPerKind.get(kind) ?? 0) + 1);
        }
        const accountTierById = new Map<string, ProviderBillingTier>();
        const kindTiersByProvider = new Map<string, Set<ProviderBillingTier>>();

        for (const row of accounts) {
          const accountId = String(row.account_id ?? '');
          const providerKind = row.provider_kind as ProviderAccountKind;
          const label = String(row.label ?? accountId);
          const catalog = getStoredProviderCatalogEntry(providerKind);
          const tier =
            row.billing_tier === 'free' ||
            row.billing_tier === 'account' ||
            row.billing_tier === 'payg' ||
            row.billing_tier === 'capped'
              ? row.billing_tier
              : (catalog?.billingTier ?? 'payg');
          accountTierById.set(accountId, tier);
          const kindTiers = kindTiersByProvider.get(providerKind) ?? new Set<ProviderBillingTier>();
          kindTiers.add(tier);
          kindTiersByProvider.set(providerKind, kindTiers);

          const quotaLimit =
            hasQuotaCols && row.quota_limit !== undefined
              ? safeInt(row.quota_limit)
              : (catalog?.defaultQuota?.limit ?? null);
          const quotaUnit =
            (hasQuotaCols && typeof row.quota_unit === 'string'
              ? (row.quota_unit as QuotaUnit)
              : catalog?.defaultQuota?.unit) ?? 'RPD';
          const resetPolicy =
            (hasQuotaCols && typeof row.quota_reset_policy === 'string'
              ? (row.quota_reset_policy as QuotaResetPolicy)
              : catalog?.defaultQuota?.resetPolicy) ?? 'midnight_utc';

          // Exclude unlimited pay-as-you-go accounts from Remaining Quota list.
          if (quotaLimit === null || quotaLimit <= 0 || tier === 'payg') {
            continue;
          }

          const windowStartMs = computeQuotaWindowStartMs(resetPolicy, now);
          const resetAtMs = computeNextResetMs(resetPolicy, now);
          const sameKindCount = countPerKind.get(providerKind) ?? 1;
          const isTokenUnit = isTokenQuotaUnit(quotaUnit);
          const isRequestUnit =
            quotaUnit === 'RPD' ||
            quotaUnit === 'RPM' ||
            quotaUnit === 'RPH' ||
            quotaUnit === 'REQ_5H';

          let used = 0;
          if (isTokenUnit || isRequestUnit) {
            for (const u of parsedUsageRows) {
              if (u.occurredAt < windowStartMs) continue;
              const exactAccountMatch = u.candidateId === accountId;
              const kindMatch = sameKindCount === 1 && u.providerKey === providerKind;
              if (!exactAccountMatch && !kindMatch) continue;
              used += isTokenUnit ? u.totalTokens : 1;
            }
          }

          const dbCooldown = hasQuotaCols ? safeInt(row.cooldown_until_ms) : null;
          const runtimeCooldown = runtimeCooldownByProvider.get(providerKind) ?? null;
          const effectiveCooldown =
            dbCooldown !== null && runtimeCooldown !== null
              ? Math.max(dbCooldown, runtimeCooldown)
              : (dbCooldown ?? runtimeCooldown);
          const activeCooldown =
            effectiveCooldown !== null && effectiveCooldown > now ? effectiveCooldown : null;

          const statusEval = evaluateQuotaStatus({
            used,
            limit: quotaLimit,
            cooldownUntilMs: activeCooldown,
            nowMs: now,
          });

          providerQuotas.push({
            accountId,
            providerKind,
            displayName: catalog?.name ?? providerKind,
            label,
            kind: tier,
            used,
            remaining: statusEval.remaining,
            limit: quotaLimit,
            remainingPct: statusEval.remainingPct,
            unit: quotaUnit,
            resetPolicy,
            resetAtMs,
            cooldownUntilMs: activeCooldown,
            status: statusEval.status,
          });
        }

        const tiersByProvider = new Map<string, ProviderBillingTier[]>();
        for (const row of parsedUsageRows) {
          const actualIdentity = row.actualProviderId?.trim();
          const candidateIdentity = row.candidateId?.trim();
          const accountTier =
            (actualIdentity ? accountTierById.get(actualIdentity) : undefined) ??
            (candidateIdentity ? accountTierById.get(candidateIdentity) : undefined);
          let rowTier: ProviderBillingTier;
          if (accountTier !== undefined) {
            rowTier = accountTier;
          } else {
            const kindTiers = kindTiersByProvider.get(row.providerKey);
            if (kindTiers === undefined || kindTiers.size === 0) {
              rowTier = getStoredProviderCatalogEntry(row.providerKey)?.billingTier ?? 'payg';
            } else if (kindTiers.size === 1) {
              rowTier = [...kindTiers][0] ?? 'payg';
            } else if ([...kindTiers].every((tier) => tier === 'free' || tier === 'account')) {
              rowTier = kindTiers.has('free') ? 'free' : 'account';
            } else {
              rowTier = 'payg';
            }
          }
          const tiers = tiersByProvider.get(row.providerKey) ?? [];
          tiers.push(rowTier);
          tiersByProvider.set(row.providerKey, tiers);
        }
        for (const [providerKey, tiers] of tiersByProvider) {
          usageTierByProvider.set(providerKey, combineUsageTiers(tiers));
        }
      }
    }

    // 4. Build per-provider usage breakdown (All usage mode) & free capacity pool (Free only mode).
    const providerUsageList: OverviewProviderUsageItem[] = [...providerBuckets.values()]
      .sort((a, b) => b.tokens - a.tokens || a.providerId.localeCompare(b.providerId))
      .map((bucket) => {
        const catalog = getStoredProviderCatalogEntry(bucket.providerId);
        const tier: ProviderBillingTier =
          usageTierByProvider.get(bucket.providerId) ?? catalog?.billingTier ?? 'payg';
        return {
          providerId: bucket.providerId,
          displayName:
            catalog?.name ??
            (bucket.providerId === 'unattributed' ? 'Unattributed' : bucket.providerId),
          billingTier: tier,
          isFreeTier: tier === 'free' || tier === 'account',
          tokens: bucket.tokens,
          promptTokens: bucket.promptTokens,
          completionTokens: bucket.completionTokens,
          requests: bucket.requests,
          colorSlot: catalog?.colorSlot ?? fallbackColorSlot(bucket.providerId),
        };
      });

    // Aggregate free-tier capacity pool (RPD primary pool, or fallback to first available free unit).
    const freeQuotaRows = providerQuotas.filter((q) => q.kind === 'free' || q.kind === 'account');
    const rpdFreeRows = freeQuotaRows.filter((q) => q.unit === 'RPD');
    const poolRows = rpdFreeRows.length > 0 ? rpdFreeRows : freeQuotaRows;
    const poolUnit: QuotaUnit = poolRows[0]?.unit ?? 'RPD';
    const matchingPoolRows = poolRows.filter((q) => q.unit === poolUnit);
    const otherUnitCount = Math.max(0, freeQuotaRows.length - matchingPoolRows.length);

    const freePoolMap = new Map<
      string,
      {
        providerId: string;
        displayName: string;
        used: number;
        limit: number;
        remaining: number;
        unit: QuotaUnit;
        colorSlot: number;
      }
    >();
    let freePoolTotalCapacity = 0;
    let freePoolTotalUsed = 0;

    for (const row of matchingPoolRows) {
      freePoolTotalCapacity += row.limit;
      freePoolTotalUsed += Math.min(row.limit, row.used);
      const catalog = getStoredProviderCatalogEntry(row.providerKind);
      const existing = freePoolMap.get(row.providerKind);
      if (existing) {
        existing.used += Math.min(row.limit, row.used);
        existing.limit += row.limit;
        existing.remaining += row.remaining;
      } else {
        freePoolMap.set(row.providerKind, {
          providerId: row.providerKind,
          displayName: row.displayName,
          used: Math.min(row.limit, row.used),
          limit: row.limit,
          remaining: row.remaining,
          unit: poolUnit,
          colorSlot: catalog?.colorSlot ?? fallbackColorSlot(row.providerKind),
        });
      }
    }

    const freePoolProviders: OverviewFreeCapacityItem[] = [...freePoolMap.values()].sort(
      (a, b) => b.used - a.used || b.limit - a.limit || a.providerId.localeCompare(b.providerId),
    );
    const freePoolUsedPct =
      freePoolTotalCapacity > 0
        ? Math.min(100, Math.round((freePoolTotalUsed / freePoolTotalCapacity) * 100))
        : 0;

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
          window24h,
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
        providerUsage: {
          totalTokens,
          totalRequests,
          providers: providerUsageList,
          freePool: {
            unit: poolUnit,
            totalCapacity: freePoolTotalCapacity,
            totalUsed: freePoolTotalUsed,
            usedPct: freePoolUsedPct,
            otherUnitCount,
            providers: freePoolProviders,
          },
        },
        providerQuotas,
        topModels,
        recentActivity,
      },
    };
  } catch {
    return { status: 'unavailable' };
  }
}
