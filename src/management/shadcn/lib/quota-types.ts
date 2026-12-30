import type {
  ProviderAccountKind,
  ProviderAuthMechanism,
  ProviderBillingTier,
  QuotaResetPolicy,
  QuotaUnit,
} from '../../../providers/provider-catalog.ts';
import type { CacheTokenMetrics } from '../../../shared/usage/record-usage.ts';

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

export interface OverviewProviderUsagePayload {
  readonly totalTokens: number;
  readonly totalRequests: number;
  readonly providers: readonly OverviewProviderUsageItem[];
  readonly cache?: CacheTokenMetrics;
  readonly freePool: {
    readonly unit: QuotaUnit;
    readonly totalCapacity: number;
    readonly totalUsed: number;
    readonly usedPct: number;
    readonly otherUnitCount?: number;
    readonly providers: readonly OverviewFreeCapacityItem[];
  };
}

export interface OverviewWindow24hView {
  readonly requests: number;
  readonly attempts: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly successRatePct: number | null;
  readonly avgLatencyMs: number | null;
  readonly fallbackAttempts: number;
  readonly truncated: boolean;
}

export interface OverviewRecentActivityView {
  readonly requestId: string;
  readonly occurredAt: number;
  readonly modelAlias: string;
  readonly outcome: 'succeeded' | 'failed' | 'unknown';
  readonly latencyMs: number | null;
}

export interface OverviewSummaryViewPayload {
  readonly scope: 'admin' | 'self';
  readonly principalId: string;
  readonly observedAt: number;
  readonly kpis: {
    readonly totalRequests: number;
    readonly succeededRequests: number;
    readonly failedRequests: number;
    readonly successRatePct: number | null;
    readonly errorRatePct: number | null;
    readonly avgLatencyMs: number | null;
    readonly p95LatencyMs: number | null;
    readonly totalTokens: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly window24h?: OverviewWindow24hView;
  };
  readonly quota: {
    readonly mode: 'configured' | 'unlimited';
    readonly configuredPrincipals: number;
    readonly requestsLimit: number | null;
    readonly requestsUsed: number;
    readonly requestsRemaining: number | null;
    readonly requestsUtilizationPct: number | null;
    readonly tokensUsed: number;
    readonly budgetByCurrency: readonly {
      readonly currency: string;
      readonly limit: string;
      readonly used: string;
      readonly remaining: string;
      readonly utilizationPct: number;
    }[];
  };
  readonly providerUsage?: OverviewProviderUsagePayload;
  readonly providerQuotas?: readonly OverviewProviderQuotaRow[];
  readonly recentActivity?: readonly OverviewRecentActivityView[];
  readonly topModels: readonly {
    readonly modelAlias: string;
    readonly requests: number;
    readonly succeeded: number;
    readonly failed: number;
    readonly totalTokens: number;
    readonly avgLatencyMs: number | null;
  }[];
}

export interface RedactedProviderAccountView {
  readonly accountId: string;
  readonly providerKind: ProviderAccountKind;
  readonly label: string;
  readonly origin: string;
  readonly enabled: boolean;
  readonly authMechanism?: ProviderAuthMechanism;
  readonly billingTier?: ProviderBillingTier;
  readonly quotaUnit?: QuotaUnit | null;
  readonly quotaLimit?: number | null;
  readonly quotaResetPolicy?: QuotaResetPolicy | null;
  readonly cooldownUntilMs?: number | null;
  readonly credentialConfigured: boolean;
  readonly credentialKeyVersion: string | null;
  readonly credentialUpdatedAtMs: number | null;
  readonly updatedAtMs: number;
}
