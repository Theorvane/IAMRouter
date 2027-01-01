import { z } from 'zod';
import { createPostgresSsoAuditHistoryAccessStore } from '../audit/postgres-sso-audit-history.ts';
import { createPostgresSsoUsageAuditStore } from '../audit/postgres-sso-usage-history.ts';
import { parseOwnedConfiguration } from '../configuration/owned-configuration.ts';
import {
  type ConfigurationOperation,
  createOwnedConfigurationExecutor,
} from '../configuration/owned-configuration-service.ts';
import { createPostgresIdentitySnapshotStore } from '../identity/postgres-snapshots.ts';
import {
  canReadIam,
  createIamManagementStore,
  type IamStoreResult,
} from '../management/iam-store.ts';
import { readOverviewSummary, resolveOverviewScope } from '../management/overview-summary.ts';
import { evaluate, evaluateAnyAllowed, type Statement } from '../policy/evaluate.ts';
import { type PolicyVersion, resolvePolicyAttachments } from '../policy/evaluate-attachments.ts';
import { type GuardrailScope, validateGuardrailScopes } from '../policy/guardrail-policy.ts';
import { assertExecutableProviderDestination } from '../providers/destination-policy.ts';
import { PROVIDER_CATALOG } from '../providers/provider-catalog.ts';
import type {
  HttpsRequestPort,
  ProviderAddressResolver,
} from '../providers/public-endpoint-network.ts';
import {
  type DryRunRouteInput,
  executeRoutingDryRun,
  resolveDryRunJevPool,
  type SimulatedFailureKind,
  type SimulatedJevInput,
} from '../routing/dry-run.ts';
import {
  createRoutingTraceStore,
  type JevDecisionSummary,
  type RoutingTraceStore,
  redactRoutingTraceForSelf,
} from '../routing/routing-trace.ts';
import { executeJevConnectionTest } from '../routing/sanhouse-choice.ts';
import {
  createRoutingTargetStateStore,
  type RoutingTargetStateStore,
} from '../routing/target-state.ts';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import type { UsageSqlClient } from '../usage/postgres-ledger.ts';
import {
  DEFAULT_JEV_TIMEOUT_MS,
  type JevConfigAuditContext,
  type JevConfigAuditOperation,
  JevOriginChangeRequiresTokenError,
  type ManagementJevConfigStorePort,
  parseJevConfigTestInput,
  parseJevConfigWriteInput,
  type RedactedJevConfig,
  type StoredJevConfigRecord,
} from './builtin-management-jev-config.ts';
import {
  createConfiguredJevChoiceClient,
  type ManagementJevChoiceMetadata,
  type ManagementJevChoicePort,
} from './builtin-management-jev-custody.ts';
import {
  type BuiltinManagementProviderAccountsPort,
  parseProviderAccountWriteAction,
  projectRedactedProviderAccount,
} from './builtin-management-provider-accounts.ts';
import {
  enabledGuardrail,
  type GuardrailEgressPort,
  GuardrailRejected,
  guardrailPolicy,
} from './guardrail-runtime.ts';
import type { JevEvidenceManagementPort } from './jev-evidence-management.ts';
import { createPostgresAuditHistoryAccess } from './postgres-sso-audit-history.ts';
import { createPostgresUsageHistoryAccess } from './postgres-sso-usage-history.ts';
import { createPostgresTokenManagementService } from './postgres-token-management-service.ts';
import type { SelfServiceModels } from './self-service-models.ts';
import type { SelfServiceRuntime } from './self-service-runtime.ts';
import {
  InvalidTokenManagementInput,
  InvalidTokenManagementLifetime,
  TokenManagementDenied,
} from './token-management.ts';

/** Fresh, server-resolved built-in session context; never derived from request data. */
export interface BuiltinManagementActor {
  readonly id: string;
  readonly statements: readonly Statement[];
  readonly policyVersions: readonly PolicyVersion[];
}

interface GuardrailRevision {
  readonly version: number;
  readonly generation: number;
}
/** Separate owner-provisioned writer. Compare-and-set and audit share one transaction. */
export interface GuardrailManagementPort {
  readonly connection: MigrationConnection;
  read(tx: MigrationTransaction): Promise<readonly GuardrailScope[]>;
  compareAndSet(
    tx: MigrationTransaction,
    scope: GuardrailScope,
    expected: GuardrailRevision | null,
  ): Promise<boolean>;
  audit(
    tx: MigrationTransaction,
    event: {
      readonly actorId: string;
      readonly requestId: string;
      readonly operation: 'read' | 'write';
      readonly outcome: 'allowed' | 'conflict' | 'denied' | 'invalid';
    },
  ): Promise<void>;
}

export interface BuiltinManagementWritePorts {
  readonly guardrailManagement?: GuardrailManagementPort;
  readonly guardrailEgress?: GuardrailEgressPort;
  readonly selfService?: {
    readonly models: SelfServiceModels;
    readonly runtime: SelfServiceRuntime;
    readonly evidence?: JevEvidenceManagementPort;
  };
  /** Separate operator-provisioned writer role; never the read-only runtime role. */
  readonly tokenWrites?: { readonly connection: MigrationConnection };
  /** Separate writer role plus the trusted approved-registry loader. */
  readonly routingWrites?: {
    readonly connection: MigrationConnection;
    readonly loadRegistry: (tx: MigrationTransaction) => Promise<unknown>;
  };
  /** Optional pluggable write-only provider accounts & encrypted credential custody port. */
  readonly providerAccounts?: BuiltinManagementProviderAccountsPort;
  /** Opt-in AWS IAM administration writer role for users, groups, roles, policies, and role sessions. */
  readonly iamWrites?: { readonly connection: MigrationConnection };
  /** Opt-in Jev decision API client for management routing dry-run evaluation (env/file fallback). */
  readonly jevChoice?: ManagementJevChoicePort;
  /** Opt-in AES-256-GCM encrypted Jev configuration store for live DB overrides and hot-reload. */
  readonly jevConfig?: ManagementJevConfigStorePort;
  /** Optional custom fetch implementation for DB-configured Jev calls & connection tests. */
  readonly jevFetcher?: typeof fetch;
  /** Optional custom HTTPS request port for pinned-IP Jev calls & connection tests. */
  readonly jevHttpsRequest?: HttpsRequestPort;
  /** Optional custom DNS resolver for SSRF checks on DB-configured Jev calls & connection tests. */
  readonly jevResolveHost?: ProviderAddressResolver;
  /** Optional shared routing target cooldown/circuit state store for dry-run & console inspection. */
  readonly targetStateStore?: RoutingTargetStateStore;
  /** Optional shared non-secret per-attempt routing trace store for console inspection. */
  readonly traceStore?: RoutingTraceStore;
}

export type OperationResult =
  | { readonly kind: 'json'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'error'; readonly status: number }
  | {
      readonly kind: 'csv';
      readonly csv: string;
      readonly filename: string;
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
    };

type GuardrailOperationResult = Exclude<OperationResult, { kind: 'csv' }>;
const routingWriteOperations = new Set<ConfigurationOperation>(['create', 'publish', 'save']);

function historyResult(
  result:
    | { readonly state: 'unauthenticated' | 'forbidden' | 'invalid_query' | 'unavailable' }
    | { readonly state: 'audit_unavailable' }
    | ({
        readonly state: 'ready';
        readonly hasMore: boolean;
        readonly nextCursor: string | null;
      } & (
        | { readonly format: 'json'; readonly data: readonly unknown[] }
        | { readonly format: 'csv'; readonly csv: string }
      )),
  filename: string,
): OperationResult {
  switch (result.state) {
    case 'ready':
      return result.format === 'csv'
        ? {
            kind: 'csv',
            csv: result.csv,
            filename,
            hasMore: result.hasMore,
            nextCursor: result.nextCursor,
          }
        : {
            kind: 'json',
            status: 200,
            body: {
              object: 'list',
              data: result.data,
              has_more: result.hasMore,
              next_cursor: result.nextCursor,
            },
          };
    case 'invalid_query':
      return { kind: 'error', status: 400 };
    case 'forbidden':
      return { kind: 'error', status: 403 };
    case 'unauthenticated':
      return { kind: 'error', status: 401 };
    default:
      return { kind: 'error', status: 503 };
  }
}

function withoutCredentialReferences(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCredentialReferences);
  if (typeof value !== 'object' || value === null) return value;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'credentialRef' || key === 'credentialRefs') continue;
    result[key] = withoutCredentialReferences(entry);
  }
  return result;
}

function opaque(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.includes('\0')
  );
}

function timestampText(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/u.test(value)) return;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function exactRecord(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== fields.length || fields.some((field) => !Object.hasOwn(value, field)))
    return undefined;
  return value as Record<string, unknown>;
}

/** Session-authorized adapters over existing management services.
 * Authentication, provenance and CSRF are the caller's responsibility; every adapter
 * re-evaluates IAM through its existing service and awaits its dedicated durable audit.
 */
export function createBuiltinManagementOperations(
  ports: BuiltinManagementWritePorts & {
    readonly client: UsageSqlClient;
    readonly now: () => number;
    readonly connection?: MigrationConnection;
  },
) {
  const guardrail =
    enabledGuardrail(ports.guardrailEgress) ?? ports.selfService?.runtime.guardrailEgress;
  async function jevAllowed(
    principalId: string,
    routerId: string,
    accounts: readonly string[] = [],
  ) {
    if (!guardrail) return true;
    const context = { orgId: guardrail.orgId, principalId, keyId: 'management-session', routerId };
    for (const accountId of new Set(['jev', ...accounts])) {
      const policy = await guardrailPolicy(guardrail, { ...context, accountId }, ports.now());
      if (policy.effectiveZdrRequired) return false;
    }
    return true;
  }
  const usageAudit = ports.connection
    ? createPostgresSsoUsageAuditStore(
        createDurableAuditConnection(ports.connection, ['sso_usage_audit_events']),
        ports.now,
      )
    : undefined;
  const historyAudit = ports.connection
    ? createPostgresSsoAuditHistoryAccessStore(
        createDurableAuditConnection(ports.connection, ['sso_audit_history_access_events']),
        ports.now,
      )
    : undefined;
  const usage = usageAudit
    ? createPostgresUsageHistoryAccess({ client: ports.client, writeAudit: usageAudit.append })
    : undefined;
  const history = historyAudit
    ? createPostgresAuditHistoryAccess({ client: ports.client, writeAudit: historyAudit.append })
    : undefined;
  const unavailableRegistry = async (): Promise<unknown> => {
    throw new Error('Approved routing registry unavailable');
  };
  const configurationReader = ports.connection
    ? createOwnedConfigurationExecutor({
        connection: createDurableAuditConnection(ports.connection, ['owned_configuration_audit']),
        now: ports.now,
        loadRegistry: ports.selfService
          ? async (tx) =>
              ports.selfService?.models.mergeRegistry(
                ports.routingWrites
                  ? await ports.routingWrites.loadRegistry(tx)
                  : { version: 'self-service-v1', providers: [], mappings: [] },
                tx,
              )
          : (ports.routingWrites?.loadRegistry ?? unavailableRegistry),
      })
    : undefined;
  const configurationWriter = ports.routingWrites
    ? createOwnedConfigurationExecutor({
        connection: createDurableAuditConnection(ports.routingWrites.connection, [
          'owned_configuration_audit',
        ]),
        now: ports.now,
        loadRegistry: ports.routingWrites.loadRegistry,
        hydrateProviderCredentialsFromRegistry: true,
      })
    : undefined;
  const tokens = ports.tokenWrites
    ? createPostgresTokenManagementService({
        client: createDurableAuditConnection(ports.tokenWrites.connection, [
          'token_management_decisions',
          'proxy_credential_events',
        ]),
        now: ports.now,
      })
    : undefined;
  const iam = ports.connection
    ? createIamManagementStore({
        reader: ports.connection,
        ...(ports.iamWrites ? { writer: ports.iamWrites.connection } : {}),
        now: ports.now,
      })
    : undefined;
  const targetStateStore = ports.targetStateStore ?? createRoutingTargetStateStore();
  const traceStore = ports.traceStore ?? createRoutingTraceStore();
  const identitySnapshots = createPostgresIdentitySnapshotStore(ports.client);
  const dryRunCandidateSchema = z.strictObject({
    id: z.string().min(1).max(256),
    transportProviderId: z.string().min(1).max(256),
    providerId: z.string().min(1).max(256),
    upstreamModelId: z.string().min(1).max(256),
    providerSlug: z.string().min(1).max(256).nullable().optional(),
    priority: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
    weight: z.number().int().min(1).max(1000).optional(),
    description: z.string().max(256).optional(),
    disabled: z.boolean().optional(),
    stateKey: z.string().min(1).max(256).optional(),
  });
  const dryRunRouteSchema = z.strictObject({
    id: z.string().min(1).max(256),
    alias: z.string().min(1).max(256),
    sourceAlias: z.string().min(1).max(256).optional(),
    strategy: z.enum([
      'administrator-priority',
      'priority',
      'weighted',
      'latency',
      'jev-research',
      'jev',
    ]),
    candidates: z.array(dryRunCandidateSchema).min(1).max(1024),
    policy: z
      .strictObject({
        maxAttempts: z.number().int().min(1).max(32).optional(),
        totalTimeoutMs: z.number().int().min(1000).max(300_000).optional(),
        firstTokenTimeoutMs: z.number().int().min(500).max(120_000).optional(),
      })
      .optional(),
    research: z
      .strictObject({
        enabled: z.boolean().optional(),
        sharePrompt: z.boolean().optional(),
        minProbability: z.number().min(0).max(1).optional(),
        minMargin: z.number().min(0).max(1).optional(),
        timeoutMs: z.number().int().min(1).max(3000).optional(),
        question: z.string().max(512).optional(),
        onUndecided: z.enum(['priority', 'weighted', 'latency']).optional(),
      })
      .optional(),
  });
  const dryRunRequestSchema = z.strictObject({
    alias: z.string().min(1).max(256).optional(),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
    draftRoute: dryRunRouteSchema.optional(),
    principalId: z.string().min(1).max(256).optional(),
    seed: z.number().int().min(0).max(2_147_483_647).optional(),
    simulatedFailures: z
      .record(
        z.string().min(1).max(256),
        z.enum([
          'ok',
          '429',
          '500',
          '502',
          '503',
          '504',
          'timeout',
          '400',
          '401',
          '403',
          '404',
          '422',
          'content-cut',
        ]),
      )
      .optional(),
    simulatedJev: z
      .strictObject({
        mode: z.enum(['ok', 'low-confidence', 'timeout', 'error', 'disabled']),
        choice: z.string().min(1).max(256).optional(),
        probabilities: z.record(z.string().min(1).max(256), z.number().min(0).max(1)).optional(),
      })
      .optional(),
    liveJev: z.boolean().optional(),
    promptText: z.string().max(4000).optional(),
  });
  const resetStateSchema = z.strictObject({
    targetKey: z.string().min(1).max(256).optional(),
  });
  const iamResultToOperation = (result: IamStoreResult): OperationResult => {
    if (result.status === 'ok') {
      return { kind: 'json', status: result.httpStatus ?? 200, body: result.body };
    }
    if (result.status === 'invalid') {
      return {
        kind: 'json',
        status: 400,
        body: { error: 'invalid_request', ...(result.errors ? { details: result.errors } : {}) },
      };
    }
    if (result.status === 'denied') return { kind: 'error', status: 403 };
    if (result.status === 'not_found') return { kind: 'error', status: 404 };
    if (result.status === 'conflict') {
      return {
        kind: 'json',
        status: 409,
        body: { error: result.code ?? 'conflict' },
      };
    }
    return { kind: 'error', status: 503 };
  };
  const context = (actor: BuiltinManagementActor) => async () => ({
    id: actor.id,
    active: true as const,
    statements: actor.statements,
    policyVersions: actor.policyVersions,
  });

  const jevChoiceMetadata: ManagementJevChoiceMetadata | undefined = ports.jevChoice
    ? Object.freeze({
        configured: true as const,
        origin: ports.jevChoice.origin,
      })
    : undefined;

  function projectRedactedJevConfig(stored: StoredJevConfigRecord | undefined): {
    readonly config: RedactedJevConfig;
    readonly active: boolean;
    readonly metadata: ManagementJevChoiceMetadata | undefined;
    readonly stored?: StoredJevConfigRecord;
  } {
    const writable = ports.jevConfig !== undefined;
    const envFallbackAvailable = ports.jevChoice !== undefined;
    if (stored !== undefined) {
      const active = stored.enabled && stored.tokenConfigured;
      const config: RedactedJevConfig = {
        enabled: stored.enabled,
        endpointUrl: stored.endpointUrl,
        origin: stored.origin,
        model: stored.model,
        timeoutMs: stored.timeoutMs,
        defaultSharePrompt: stored.defaultSharePrompt,
        tokenConfigured: stored.tokenConfigured,
        tokenUpdatedAt: stored.tokenUpdatedAt,
        updatedAt: stored.updatedAt,
        source: 'database',
        writable,
        envFallbackAvailable,
      };
      const metadata: ManagementJevChoiceMetadata | undefined = active
        ? Object.freeze({
            configured: true as const,
            origin: stored.origin,
            source: 'database' as const,
            ...(stored.model ? { model: stored.model } : {}),
          })
        : undefined;
      return { config, active, metadata, stored };
    }
    if (ports.jevChoice !== undefined) {
      const config: RedactedJevConfig = {
        enabled: true,
        endpointUrl: `${ports.jevChoice.origin}/v1/decisions`,
        origin: ports.jevChoice.origin,
        model: null,
        timeoutMs: DEFAULT_JEV_TIMEOUT_MS,
        defaultSharePrompt: false,
        tokenConfigured: true,
        tokenUpdatedAt: null,
        updatedAt: null,
        source: 'environment',
        writable,
        envFallbackAvailable,
      };
      return {
        config,
        active: true,
        metadata: writable
          ? Object.freeze({
              configured: true as const,
              origin: ports.jevChoice.origin,
              source: 'environment' as const,
            })
          : jevChoiceMetadata,
      };
    }
    return {
      config: {
        enabled: false,
        endpointUrl: null,
        origin: null,
        model: null,
        timeoutMs: DEFAULT_JEV_TIMEOUT_MS,
        defaultSharePrompt: false,
        tokenConfigured: false,
        tokenUpdatedAt: null,
        updatedAt: null,
        source: 'unconfigured',
        writable,
        envFallbackAvailable,
      },
      active: false,
      metadata: undefined,
    };
  }

  function failClosedJevConfigState() {
    return {
      config: {
        enabled: false,
        endpointUrl: null,
        origin: null,
        model: null,
        timeoutMs: DEFAULT_JEV_TIMEOUT_MS,
        defaultSharePrompt: false,
        tokenConfigured: false,
        tokenUpdatedAt: null,
        updatedAt: null,
        source: 'unconfigured' as const,
        writable: ports.jevConfig !== undefined,
        envFallbackAvailable: ports.jevChoice !== undefined,
      },
      active: false,
      metadata: undefined,
      stored: undefined as StoredJevConfigRecord | undefined,
      dbError: true as const,
    };
  }

  async function resolveEffectiveJevState(auditCtx?: JevConfigAuditContext) {
    let stored: StoredJevConfigRecord | undefined;
    if (ports.jevConfig) {
      stored = await ports.jevConfig.get(auditCtx);
    }
    return projectRedactedJevConfig(stored);
  }

  // Bounded concurrency & sliding-window rate guard for live Jev dry-run evaluations.
  const maxLiveJevGlobalInFlight = 4;
  const maxLiveJevPerPrincipalInFlight = 2;
  const maxLiveJevPerPrincipalPerMinute = 20;
  const liveJevWindowMs = 60_000;
  const maxLiveJevTrackedPrincipals = 1024;
  let liveJevGlobalInFlight = 0;
  const liveJevPrincipalInFlight = new Map<string, number>();
  const liveJevPrincipalWindow = new Map<string, number[]>();

  function acquireLiveJevSlot(
    principalId: string,
    nowMs: number,
  ):
    | { readonly ok: true; readonly release: () => void }
    | { readonly ok: false; readonly reason: 'concurrency-limited' | 'rate-limited' } {
    const currentPrincipalInFlight = liveJevPrincipalInFlight.get(principalId) ?? 0;
    if (
      liveJevGlobalInFlight >= maxLiveJevGlobalInFlight ||
      currentPrincipalInFlight >= maxLiveJevPerPrincipalInFlight
    ) {
      return { ok: false, reason: 'concurrency-limited' };
    }
    const cutoff = nowMs - liveJevWindowMs;
    for (const [pid, stamps] of liveJevPrincipalWindow) {
      const active = stamps.filter((ts) => ts > cutoff && ts <= nowMs);
      if (active.length === 0) liveJevPrincipalWindow.delete(pid);
      else if (active.length !== stamps.length) liveJevPrincipalWindow.set(pid, active);
    }
    const existing = liveJevPrincipalWindow.get(principalId) ?? [];
    if (existing.length >= maxLiveJevPerPrincipalPerMinute) {
      return { ok: false, reason: 'rate-limited' };
    }
    if (
      !liveJevPrincipalWindow.has(principalId) &&
      liveJevPrincipalWindow.size >= maxLiveJevTrackedPrincipals
    ) {
      return { ok: false, reason: 'rate-limited' };
    }
    existing.push(nowMs);
    liveJevPrincipalWindow.set(principalId, existing);
    liveJevGlobalInFlight++;
    liveJevPrincipalInFlight.set(principalId, currentPrincipalInFlight + 1);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        liveJevGlobalInFlight = Math.max(0, liveJevGlobalInFlight - 1);
        const nextCount = (liveJevPrincipalInFlight.get(principalId) ?? 1) - 1;
        if (nextCount <= 0) liveJevPrincipalInFlight.delete(principalId);
        else liveJevPrincipalInFlight.set(principalId, nextCount);
      },
    };
  }

  return {
    jevChoiceMetadata,
    /** Lane D calls this after session and CSRF checks. No public endpoint is installed. */
    async guardrailPolicy(
      actor: BuiltinManagementActor,
      requestId: string,
      change?: unknown,
    ): Promise<GuardrailOperationResult> {
      const store = ports.guardrailManagement;
      if (!guardrail || !store) return { kind: 'error', status: 404 };
      const operation = change === undefined ? 'read' : 'write';
      const permitted =
        evaluate({
          principalId: actor.id,
          principalActive: true,
          statements: actor.statements,
          action: operation === 'read' ? 'routing:ReadConfiguration' : 'routing:WriteConfiguration',
          resource: 'routing-configuration:organization',
        }).effect === 'Allow';
      try {
        return await store.connection.transaction<GuardrailOperationResult>(async (tx) => {
          const audit = (outcome: 'allowed' | 'denied' | 'invalid' | 'conflict') =>
            store.audit(tx, { actorId: actor.id, requestId, operation, outcome });
          if (!permitted) {
            await audit('denied');
            return { kind: 'error', status: 403 };
          }
          const read = async () => {
            const scopes = validateGuardrailScopes(await store.read(tx));
            if (scopes.some((s) => s.scopeKind === 'org' && s.scopeId !== guardrail.orgId))
              throw new Error('Invalid organization');
            return scopes;
          };
          if (change === undefined) {
            const scopes = await read();
            await audit('allowed');
            return { kind: 'json', status: 200, body: { scopes } };
          }
          const revision = z.number().int().positive();
          const parsed = z
            .strictObject({
              scope: z.unknown(),
              expected: z.strictObject({ version: revision, generation: revision }).nullable(),
            })
            .safeParse(change);
          let scope: GuardrailScope | undefined;
          if (parsed.success) {
            try {
              [scope] = validateGuardrailScopes([parsed.data.scope]);
            } catch {
              /* fixed invalid result below */
            }
          }
          if (
            !parsed.success ||
            !scope ||
            (scope.scopeKind === 'org' && scope.scopeId !== guardrail.orgId) ||
            (parsed.data.expected &&
              (scope.version <= parsed.data.expected.version ||
                scope.generation <= parsed.data.expected.generation))
          ) {
            await audit('invalid');
            return { kind: 'error', status: 400 };
          }
          await read();
          if (!(await store.compareAndSet(tx, scope, parsed.data.expected))) {
            await audit('conflict');
            return { kind: 'error', status: 409 };
          }
          const next = scope;
          const saved = (await read()).find(
            (s) => s.scopeKind === next.scopeKind && s.scopeId === next.scopeId,
          );
          if (JSON.stringify(saved) !== JSON.stringify(next))
            throw new Error('Guardrail readback mismatch');
          await audit('allowed');
          return { kind: 'json', status: 200, body: { scope: saved } };
        });
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    async resolveJevSessionState(): Promise<{
      readonly active: boolean;
      readonly metadata: ManagementJevChoiceMetadata | undefined;
    }> {
      if (!ports.jevConfig) {
        return { active: ports.jevChoice !== undefined, metadata: jevChoiceMetadata };
      }
      try {
        const effective = await resolveEffectiveJevState();
        return { active: effective.active, metadata: effective.metadata };
      } catch {
        // Fail closed when a wired DB config store errors; never silently fall back to env Jev.
        return { active: false, metadata: undefined };
      }
    },
    capabilities: Object.freeze({
      usage: usage !== undefined,
      audit: history !== undefined,
      routingConfiguration: configurationReader !== undefined,
      approvedRegistry:
        configurationReader !== undefined &&
        (ports.routingWrites !== undefined || ports.selfService !== undefined),
      tokenWrites: tokens !== undefined,
      routingWrites: configurationWriter !== undefined,
      providerAccounts: ports.providerAccounts !== undefined,
      iam: iam !== undefined,
      iamWrites: iam?.writesEnabled === true,
      overview: ports.connection !== undefined,
      accountSessions: true,
      passwordChange: iam?.writesEnabled === true,
      routingDryRun: ports.connection !== undefined,
      routingState: ports.connection !== undefined,
      routingTraces: ports.connection !== undefined,
      jevChoice: ports.jevChoice !== undefined,
      jevConfigWrites: ports.jevConfig !== undefined,
    }),
    wired(
      domain:
        | 'usage'
        | 'audit'
        | 'configuration'
        | 'tokens'
        | 'provider-accounts'
        | 'iam'
        | 'iam-writes'
        | 'overview'
        | 'password-change'
        | 'routing-runtime',
      operation?: string,
    ): boolean {
      if (domain === 'usage') return usage !== undefined;
      if (domain === 'audit') return history !== undefined;
      if (domain === 'tokens') return tokens !== undefined;
      if (domain === 'provider-accounts') return ports.providerAccounts !== undefined;
      if (domain === 'iam') return iam !== undefined;
      if (domain === 'iam-writes' || domain === 'password-change')
        return iam?.writesEnabled === true;
      if (domain === 'overview' || domain === 'routing-runtime')
        return ports.connection !== undefined;
      return routingWriteOperations.has(operation as ConfigurationOperation)
        ? configurationWriter !== undefined
        : configurationReader !== undefined;
    },
    async usage(
      actor: BuiltinManagementActor,
      requestId: string,
      search: string,
    ): Promise<OperationResult> {
      if (!usage) return { kind: 'error', status: 404 };
      return historyResult(await usage.read(context(actor), requestId, search), 'usage.csv');
    },
    async audit(
      actor: BuiltinManagementActor,
      requestId: string,
      search: string,
    ): Promise<OperationResult> {
      if (!history) return { kind: 'error', status: 404 };
      return historyResult(await history.read(context(actor), requestId, search), 'audit.csv');
    },
    async configuration(
      operation: 'read' | 'create' | 'publish' | 'save',
      requestId: string,
      authenticate: (tx: MigrationTransaction) => Promise<string>,
      readInput: () => Promise<unknown>,
    ): Promise<OperationResult> {
      const executor = operation === 'read' ? configurationReader : configurationWriter;
      if (!executor) return { kind: 'error', status: 404 };
      const result = await executor.execute({ operation, requestId, authenticate, readInput });
      if (result.status >= 400) return { kind: 'error', status: result.status };
      return {
        kind: 'json',
        status: result.status,
        body: withoutCredentialReferences(result.body),
      };
    },
    async issue(actorId: string, requestId: string, input: unknown): Promise<OperationResult> {
      if (!tokens) return { kind: 'error', status: 404 };
      const body = exactRecord(input, ['principalId', 'expiresAt']);
      const expiresAt =
        body?.expiresAt === 'never'
          ? 'never'
          : typeof body?.expiresAt === 'number' &&
              Number.isSafeInteger(body.expiresAt) &&
              body.expiresAt >= 0
            ? body.expiresAt
            : undefined;
      if (!body || !opaque(body.principalId) || expiresAt === undefined)
        return { kind: 'error', status: 400 };
      const principalId = body.principalId;
      try {
        const { credentialId, token } = await tokens.issue({
          authenticatedActorId: actorId,
          requestId,
          principalId,
          expiresAt,
        });
        return { kind: 'json', status: 201, body: { credentialId, token } };
      } catch (error) {
        if (error instanceof TokenManagementDenied) return { kind: 'error', status: 403 };
        if (
          error instanceof InvalidTokenManagementLifetime ||
          error instanceof InvalidTokenManagementInput
        )
          return { kind: 'error', status: 400 };
        return { kind: 'error', status: 503 };
      }
    },
    async revoke(actorId: string, requestId: string, input: unknown): Promise<OperationResult> {
      if (!tokens) return { kind: 'error', status: 404 };
      const body = exactRecord(input, ['credentialId']);
      if (!body || !opaque(body.credentialId)) return { kind: 'error', status: 400 };
      try {
        const revoked = await tokens.revoke({
          authenticatedActorId: actorId,
          requestId,
          credentialId: body.credentialId,
        });
        return { kind: 'json', status: 200, body: { revoked } };
      } catch (error) {
        if (error instanceof TokenManagementDenied) return { kind: 'error', status: 403 };
        if (error instanceof InvalidTokenManagementInput) return { kind: 'error', status: 400 };
        return { kind: 'error', status: 503 };
      }
    },
    authorizeProviderCatalog(actor: BuiltinManagementActor): boolean {
      const decision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'routing:ReadConfiguration',
        resource: 'routing-configuration:organization',
      });
      return decision.effect === 'Allow';
    },
    authorizeProviderAccounts(actor: BuiltinManagementActor, operation: 'list' | 'write'): boolean {
      const decision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: operation === 'list' ? 'routing:ReadConfiguration' : 'routing:WriteConfiguration',
        resource: 'routing-configuration:organization',
      });
      return decision.effect === 'Allow';
    },
    async auditProviderAccountDenied(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: 'list' | 'write',
    ): Promise<boolean> {
      if (!ports.providerAccounts?.auditDenied) return true;
      try {
        await ports.providerAccounts.auditDenied(
          { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
          operation,
        );
        return true;
      } catch {
        return false;
      }
    },
    async listProviderAccounts(
      actor: BuiltinManagementActor,
      requestId: string,
    ): Promise<OperationResult> {
      if (!ports.providerAccounts) return { kind: 'error', status: 404 };
      const decision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'routing:ReadConfiguration',
        resource: 'routing-configuration:organization',
      });
      if (decision.effect !== 'Allow') {
        if (ports.providerAccounts.auditDenied) {
          try {
            await ports.providerAccounts.auditDenied(
              { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
              'list',
            );
          } catch {
            return { kind: 'error', status: 503 };
          }
        }
        return { kind: 'error', status: 403 };
      }
      try {
        const rows = await ports.providerAccounts.list({
          actorId: actor.id,
          requestId,
          policyVersions: actor.policyVersions,
        });
        if (!Array.isArray(rows) || rows.length > 256) return { kind: 'error', status: 503 };
        return {
          kind: 'json',
          status: 200,
          body: { object: 'list', data: rows.map(projectRedactedProviderAccount) },
        };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    async writeProviderAccount(
      actor: BuiltinManagementActor,
      requestId: string,
      input: unknown,
    ): Promise<OperationResult> {
      if (!ports.providerAccounts) return { kind: 'error', status: 404 };
      const decision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'routing:WriteConfiguration',
        resource: 'routing-configuration:organization',
      });
      if (decision.effect !== 'Allow') {
        if (ports.providerAccounts.auditDenied) {
          try {
            await ports.providerAccounts.auditDenied(
              { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
              'write',
            );
          } catch {
            return { kind: 'error', status: 503 };
          }
        }
        return { kind: 'error', status: 403 };
      }
      const mutation = parseProviderAccountWriteAction(input);
      if (!mutation) return { kind: 'error', status: 400 };
      try {
        const result = await ports.providerAccounts.write(
          { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
          mutation,
        );
        if (result.status === 'ok') {
          return {
            kind: 'json',
            status: mutation.action === 'create' ? 201 : 200,
            body: { account: projectRedactedProviderAccount(result.account) },
          };
        }
        if (result.status === 'conflict') return { kind: 'error', status: 409 };
        if (result.status === 'not_found') return { kind: 'error', status: 404 };
        return { kind: 'error', status: 400 };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    authorizeOverview(actor: BuiltinManagementActor): boolean {
      if (!ports.connection) return true;
      return resolveOverviewScope(actor) !== 'none';
    },
    authorizeListTokens(actor: BuiltinManagementActor): {
      readonly allowed: boolean;
      readonly canManageAll: boolean;
    } {
      if (!ports.connection) return { allowed: true, canManageAll: false };
      const adminDecision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'iam:Manage',
        resource: 'principal:*',
      });
      if (adminDecision.effect === 'Allow') {
        return { allowed: true, canManageAll: true };
      }
      if (adminDecision.reason === 'explicit-deny') {
        return { allowed: false, canManageAll: false };
      }
      const selfDecision = evaluateAnyAllowed({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        checks: [
          { action: 'token:ManageSelf', resource: `arn:iamrouter::user/${actor.id}` },
          { action: 'token:ManageSelf', resource: `principal:${actor.id}` },
        ],
      });
      return { allowed: selfDecision.effect === 'Allow', canManageAll: false };
    },
    async auditDomainDenial(
      actor: BuiltinManagementActor,
      requestId: string,
      operation:
        | 'overview:read'
        | 'token:list'
        | 'providers:catalog:read'
        | 'routing:dry-run'
        | 'routing:state:read'
        | 'routing:state:reset'
        | 'routing:traces:read'
        | 'routing:jev:read'
        | 'routing:jev:write'
        | 'routing:jev:delete'
        | 'routing:jev:test',
      targetId = actor.id,
    ): Promise<boolean> {
      if (!iam) return true;
      return iam.recordDomainDenial(actor, requestId, operation, targetId);
    },
    async auditAccountEvent(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: 'account:password-change' | 'account:session-revoke',
      outcome: 'allowed' | 'denied' | 'invalid',
      summary?: Record<string, unknown>,
    ): Promise<boolean> {
      if (!iam?.writesEnabled) return true;
      return iam.recordAccountAudit(actor, requestId, operation, outcome, summary);
    },
    async changeOwnPassword(input: {
      readonly actor: BuiltinManagementActor;
      readonly requestId: string;
      readonly account: string;
      readonly expectedPasswordRecord: string;
      readonly expectedRevision: string;
      readonly nextPasswordRecord: string;
      readonly nextRevision: string;
      readonly revokedOtherSessions: number;
    }): Promise<IamStoreResult> {
      if (!iam?.writesEnabled) return { status: 'not_found' };
      return iam.changeOwnPassword(input);
    },
    async listProviderCatalog(
      actor: BuiltinManagementActor,
      requestId: string,
    ): Promise<OperationResult> {
      const decision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'routing:ReadConfiguration',
        resource: 'routing-configuration:organization',
      });
      if (decision.effect !== 'Allow') {
        let audited = true;
        if (iam) {
          audited = await iam.recordDomainDenial(
            actor,
            requestId,
            'providers:catalog:read',
            'routing-configuration:organization',
          );
        } else if (ports.providerAccounts?.auditDenied) {
          try {
            await ports.providerAccounts.auditDenied(
              { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
              'list',
            );
          } catch {
            audited = false;
          }
        }
        return { kind: 'error', status: audited ? 403 : 503 };
      }
      return {
        kind: 'json',
        status: 200,
        body: { object: 'list', data: PROVIDER_CATALOG },
      };
    },
    async overview(actor: BuiltinManagementActor, requestId: string): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      const now = ports.now();
      const res = await readOverviewSummary(
        ports.client,
        actor,
        now,
        targetStateStore.snapshot(now),
      );
      if (res.status === 'ok') return { kind: 'json', status: 200, body: res.body };
      if (res.status === 'denied') {
        const audited = iam
          ? await iam.recordDomainDenial(actor, requestId, 'overview:read', actor.id)
          : true;
        return { kind: 'error', status: audited ? 403 : 503 };
      }
      return { kind: 'error', status: 503 };
    },
    async listTokens(actor: BuiltinManagementActor, requestId: string): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      const adminDecision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'iam:Manage',
        resource: 'principal:*',
      });
      let canManageAll = false;
      let canManageSelf = false;
      if (adminDecision.effect === 'Allow') {
        canManageAll = true;
        canManageSelf = true;
      } else if (adminDecision.reason !== 'explicit-deny') {
        canManageSelf =
          evaluateAnyAllowed({
            principalActive: true,
            principalId: actor.id,
            statements: actor.statements,
            checks: [
              { action: 'token:ManageSelf', resource: `arn:iamrouter::user/${actor.id}` },
              { action: 'token:ManageSelf', resource: `principal:${actor.id}` },
            ],
          }).effect === 'Allow';
      }
      if (!canManageSelf) {
        const audited = iam
          ? await iam.recordDomainDenial(actor, requestId, 'token:list', actor.id)
          : true;
        return { kind: 'error', status: audited ? 403 : 503 };
      }
      try {
        const now = ports.now();
        if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid clock');
        const res = canManageAll
          ? await ports.client.query(
              `SELECT credential_id, principal_id, created_at_ms::text, expires_at_ms::text, never_expires, revoked_at_ms::text
               FROM proxy_credentials ORDER BY created_at_ms DESC LIMIT 200`,
              [],
            )
          : await ports.client.query(
              `SELECT credential_id, principal_id, created_at_ms::text, expires_at_ms::text, never_expires, revoked_at_ms::text
               FROM proxy_credentials WHERE principal_id = $1 ORDER BY created_at_ms DESC LIMIT 200`,
              [actor.id],
            );
        if (!Array.isArray(res.rows) || res.rows.length > 200) throw new Error('Invalid rows');
        const rows = res.rows.map((value) => {
          const row = exactRecord(value, [
            'credential_id',
            'principal_id',
            'created_at_ms',
            'expires_at_ms',
            'never_expires',
            'revoked_at_ms',
          ]);
          if (!row) throw new Error('Invalid row');
          const credentialId = row.credential_id;
          const principalId = row.principal_id;
          const createdAt = timestampText(row.created_at_ms);
          const expiresAt = row.expires_at_ms === null ? null : timestampText(row.expires_at_ms);
          const neverExpires = row.never_expires;
          const revokedAt = row.revoked_at_ms === null ? null : timestampText(row.revoked_at_ms);
          if (
            !opaque(credentialId) ||
            !opaque(principalId) ||
            createdAt === undefined ||
            typeof neverExpires !== 'boolean' ||
            expiresAt === undefined ||
            (neverExpires ? expiresAt !== null : expiresAt === null || expiresAt <= createdAt) ||
            revokedAt === undefined ||
            (revokedAt !== null && revokedAt < createdAt)
          )
            throw new Error('Invalid row');
          const status =
            revokedAt !== null
              ? 'revoked'
              : expiresAt !== null && expiresAt <= now
                ? 'expired'
                : 'active';
          return {
            credentialId,
            principalId,
            createdAt,
            expiresAt,
            revokedAt,
            status,
          };
        });
        return {
          kind: 'json',
          status: 200,
          body: { object: 'list', scope: canManageAll ? 'all' : 'self', data: rows },
        };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    async iamList(
      kind: 'users' | 'groups' | 'roles' | 'policies',
      actor: BuiltinManagementActor,
      requestId: string,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      const res =
        kind === 'users'
          ? await iam.listUsers(actor, requestId)
          : kind === 'groups'
            ? await iam.listGroups(actor, requestId)
            : kind === 'roles'
              ? await iam.listRoles(actor, requestId)
              : await iam.listPolicies(actor, requestId);
      return iamResultToOperation(res);
    },
    async iamWrite(
      kind: 'users' | 'groups' | 'roles' | 'policies',
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      const res =
        kind === 'users'
          ? await iam.writeUser(actor, requestId, input)
          : kind === 'groups'
            ? await iam.writeGroup(actor, requestId, input)
            : kind === 'roles'
              ? await iam.writeRole(actor, requestId, input)
              : await iam.writePolicy(actor, requestId, input);
      return iamResultToOperation(res);
    },
    async iamAssumeRole(
      actor: BuiltinManagementActor,
      authMethod: 'standard' | 'sso',
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      return iamResultToOperation(await iam.assumeRole(actor, authMethod, requestId, input));
    },
    async iamCatalog(actor: BuiltinManagementActor, requestId: string): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      return iamResultToOperation(await iam.getCatalog(actor, requestId));
    },
    async iamSimulate(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      return iamResultToOperation(await iam.simulate(actor, requestId, input));
    },
    authorizeRoutingState(actor: BuiltinManagementActor): boolean {
      if (!ports.connection) return true;
      return (
        evaluateAnyAllowed({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          checks: [
            { action: 'routing:ReadConfiguration', resource: 'routing-configuration:organization' },
            { action: 'health:Read', resource: 'health:organization' },
          ],
        }).effect === 'Allow'
      );
    },
    authorizeRoutingStateReset(actor: BuiltinManagementActor): boolean {
      if (!ports.connection) return true;
      return (
        evaluate({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          action: 'routing:WriteConfiguration',
          resource: 'routing-configuration:organization',
        }).effect === 'Allow'
      );
    },
    authorizeJevConfigRead(actor: BuiltinManagementActor): boolean {
      if (!ports.connection) return true;
      return (
        evaluate({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          action: 'routing:ReadConfiguration',
          resource: 'routing-configuration:organization',
        }).effect === 'Allow'
      );
    },
    authorizeJevConfigWrite(actor: BuiltinManagementActor): boolean {
      if (!ports.connection) return true;
      return (
        evaluate({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          action: 'routing:WriteConfiguration',
          resource: 'routing-configuration:organization',
        }).effect === 'Allow'
      );
    },
    async auditJevConfigDenied(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: JevConfigAuditOperation,
    ): Promise<boolean> {
      const ctx: JevConfigAuditContext = {
        actorId: actor.id,
        requestId,
        policyVersions: actor.policyVersions,
      };
      if (ports.jevConfig?.auditEvent) {
        try {
          await ports.jevConfig.auditEvent(ctx, operation, 'denied');
          return true;
        } catch {
          return false;
        }
      }
      return await this.auditDomainDenial(actor, requestId, `routing:jev:${operation}`);
    },
    async readJevConfig(
      actor: BuiltinManagementActor,
      requestId: string,
    ): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      if (!this.authorizeJevConfigRead(actor)) {
        const ok = await this.auditJevConfigDenied(actor, requestId, 'read');
        return { kind: 'error', status: ok ? 403 : 503 };
      }
      try {
        const effective = await resolveEffectiveJevState({
          actorId: actor.id,
          requestId,
          policyVersions: actor.policyVersions,
        });
        return { kind: 'json', status: 200, body: effective.config };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    async writeJevConfig(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      if (!this.authorizeJevConfigWrite(actor)) {
        const ok = await this.auditJevConfigDenied(actor, requestId, 'write');
        return { kind: 'error', status: ok ? 403 : 503 };
      }
      if (!ports.jevConfig) {
        return { kind: 'json', status: 503, body: { error: 'jev_config_storage_unavailable' } };
      }
      const ctx: JevConfigAuditContext = {
        actorId: actor.id,
        requestId,
        policyVersions: actor.policyVersions,
      };
      const parsed = parseJevConfigWriteInput(input);
      if (!parsed.ok) {
        if (ports.jevConfig.auditEvent) {
          try {
            await ports.jevConfig.auditEvent(ctx, 'write', 'invalid');
          } catch {
            return { kind: 'error', status: 503 };
          }
        }
        return {
          kind: 'json',
          status: 400,
          body: { error: 'invalid_request', message: parsed.message },
        };
      }
      try {
        const saved = await ports.jevConfig.put(ctx, parsed.data);
        return { kind: 'json', status: 200, body: projectRedactedJevConfig(saved).config };
      } catch (error) {
        if (error instanceof JevOriginChangeRequiresTokenError) {
          return {
            kind: 'json',
            status: 400,
            body: {
              error: 'invalid_request',
              message:
                'Changing endpoint origin requires providing a new API token or explicitly clearing the stored token',
            },
          };
        }
        return { kind: 'error', status: 503 };
      }
    },
    async deleteJevConfig(
      actor: BuiltinManagementActor,
      requestId: string,
    ): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      if (!this.authorizeJevConfigWrite(actor)) {
        const ok = await this.auditJevConfigDenied(actor, requestId, 'delete');
        return { kind: 'error', status: ok ? 403 : 503 };
      }
      if (!ports.jevConfig) {
        return { kind: 'json', status: 503, body: { error: 'jev_config_storage_unavailable' } };
      }
      const ctx: JevConfigAuditContext = {
        actorId: actor.id,
        requestId,
        policyVersions: actor.policyVersions,
      };
      try {
        const removed = await ports.jevConfig.remove(ctx);
        const fallback = projectRedactedJevConfig(undefined).config;
        return {
          kind: 'json',
          status: 200,
          body: { ...fallback, deleted: removed.deleted },
        };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    async testJevConfig(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      if (!this.authorizeJevConfigWrite(actor)) {
        const ok = await this.auditJevConfigDenied(actor, requestId, 'test');
        return { kind: 'error', status: ok ? 403 : 503 };
      }
      const ctx: JevConfigAuditContext = {
        actorId: actor.id,
        requestId,
        policyVersions: actor.policyVersions,
      };
      const parsed = parseJevConfigTestInput(input);
      if (!parsed.ok) {
        if (ports.jevConfig?.auditEvent) {
          try {
            await ports.jevConfig.auditEvent(ctx, 'test', 'invalid');
          } catch {
            return { kind: 'error', status: 503 };
          }
        }
        return {
          kind: 'json',
          status: 400,
          body: { error: 'invalid_request', message: parsed.message },
        };
      }
      if (guardrail) {
        try {
          if (!(await jevAllowed(actor.id, 'jev'))) {
            const ok = await this.auditJevConfigDenied(actor, requestId, 'test');
            return { kind: 'error', status: ok ? 403 : 503 };
          }
        } catch {
          return { kind: 'error', status: 503 };
        }
      }
      const nowMs = ports.now();
      const slot = acquireLiveJevSlot(actor.id, nowMs);
      if (!slot.ok) {
        if (ports.jevConfig?.auditEvent) {
          try {
            await ports.jevConfig.auditEvent(ctx, 'test', 'unavailable');
          } catch {
            return { kind: 'error', status: 503 };
          }
        }
        return {
          kind: 'json',
          status: 429,
          body: {
            ok: false,
            latencyMs: 0,
            status: 429,
            modelUsed: null,
            error: slot.reason === 'rate-limited' ? 'rate_limited' : 'concurrency_limited',
          },
        };
      }
      try {
        const effective = await resolveEffectiveJevState();
        const endpointUrl = parsed.data.endpointUrl ?? effective.config.endpointUrl;
        if (!endpointUrl) {
          if (ports.jevConfig?.auditEvent) {
            await ports.jevConfig.auditEvent(ctx, 'test', 'invalid');
          }
          return {
            kind: 'json',
            status: 200,
            body: {
              ok: false,
              latencyMs: 0,
              status: null,
              modelUsed: null,
              error: 'endpoint_not_configured',
            },
          };
        }
        const targetOrigin = new URL(endpointUrl).origin;
        assertExecutableProviderDestination(undefined, targetOrigin);
        const originMatchesEffective =
          effective.config.origin !== null && targetOrigin === effective.config.origin;
        const model = parsed.data.model !== undefined ? parsed.data.model : effective.config.model;
        const timeoutMs = parsed.data.timeoutMs ?? effective.config.timeoutMs;
        let token: string | undefined = parsed.data.token;
        if (token === undefined && parsed.data.clearToken !== true) {
          if (!originMatchesEffective) {
            if (ports.jevConfig?.auditEvent) {
              await ports.jevConfig.auditEvent(ctx, 'test', 'invalid');
            }
            return {
              kind: 'json',
              status: 200,
              body: {
                ok: false,
                latencyMs: 0,
                status: null,
                modelUsed: null,
                error: 'token_required_for_origin_change',
              },
            };
          }
          if (guardrail && !(await jevAllowed(actor.id, 'jev')))
            return { kind: 'error', status: 403 };
          if (effective.config.source === 'database' && ports.jevConfig) {
            token = await ports.jevConfig.resolveToken().catch(() => undefined);
          } else if (effective.config.source === 'environment' && ports.jevChoice?.resolveToken) {
            token = await ports.jevChoice.resolveToken().catch(() => undefined);
          }
        }
        if (!token) {
          if (ports.jevConfig?.auditEvent) {
            await ports.jevConfig.auditEvent(ctx, 'test', 'error');
          }
          return {
            kind: 'json',
            status: 200,
            body: {
              ok: false,
              latencyMs: 0,
              status: null,
              modelUsed: null,
              error: 'token_not_configured',
            },
          };
        }
        if (guardrail && !(await jevAllowed(actor.id, 'jev')))
          return { kind: 'error', status: 403 };
        const testResult = await executeJevConnectionTest({
          endpointUrl,
          token,
          model,
          timeoutMs,
          ...(ports.jevFetcher ? { fetcher: ports.jevFetcher } : {}),
          ...(ports.jevHttpsRequest ? { httpsRequest: ports.jevHttpsRequest } : {}),
          ...(ports.jevResolveHost ? { resolveHost: ports.jevResolveHost } : {}),
          ...(signal ? { signal } : {}),
          now: ports.now,
        });
        if (ports.jevConfig?.auditEvent) {
          await ports.jevConfig.auditEvent(ctx, 'test', testResult.ok ? 'allowed' : 'error');
        }
        return { kind: 'json', status: 200, body: testResult };
      } catch {
        return { kind: 'error', status: 503 };
      } finally {
        slot.release();
      }
    },
    authorizeRoutingTraces(actor: BuiltinManagementActor): {
      readonly allowed: boolean;
      readonly canReadAll: boolean;
      readonly canReadConfig: boolean;
    } {
      if (!ports.connection) {
        return { allowed: true, canReadAll: false, canReadConfig: false };
      }
      const canReadConfig =
        evaluate({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          action: 'routing:ReadConfiguration',
          resource: 'routing-configuration:organization',
        }).effect === 'Allow';
      const canReadAll =
        evaluateAnyAllowed({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          checks: [
            { action: 'routing:ReadConfiguration', resource: 'routing-configuration:organization' },
            { action: 'usage:ReadAll', resource: 'principal:*' },
          ],
        }).effect === 'Allow';
      const canReadSelf =
        canReadAll ||
        evaluate({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          action: 'usage:ReadSelf',
          resource: `principal:${actor.id}`,
        }).effect === 'Allow';
      return { allowed: canReadSelf, canReadAll, canReadConfig };
    },
    authorizeRoutingDryRun(
      actor: BuiltinManagementActor,
      input: Record<string, unknown>,
    ):
      | { readonly status: 'invalid' }
      | { readonly status: 'denied'; readonly targetPrincipalId: string }
      | {
          readonly status: 'allowed';
          readonly req: z.infer<typeof dryRunRequestSchema>;
          readonly canReadConfig: boolean;
          readonly crossPrincipal: boolean;
          readonly targetPrincipalId: string;
        } {
      const parsed = dryRunRequestSchema.safeParse(input);
      if (!parsed.success) return { status: 'invalid' };
      const req = parsed.data;
      if (!req.draftRoute && !req.alias) return { status: 'invalid' };
      if (req.liveJev === true && req.simulatedJev !== undefined) {
        return { status: 'invalid' };
      }

      const canReadConfig =
        evaluate({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          action: 'routing:ReadConfiguration',
          resource: 'routing-configuration:organization',
        }).effect === 'Allow';

      const targetAlias = req.draftRoute?.alias ?? req.alias ?? '';
      const hasRevision = req.revision !== undefined && req.revision !== null;
      const crossPrincipal = Boolean(req.principalId && req.principalId !== actor.id);
      const targetPrincipalId = req.principalId ?? actor.id;

      if ((req.draftRoute || hasRevision || crossPrincipal) && !canReadConfig) {
        return { status: 'denied', targetPrincipalId };
      }
      const draftForcesPromptOrRubric =
        req.draftRoute !== undefined &&
        (req.draftRoute.research?.sharePrompt === true ||
          ((req.draftRoute.strategy === 'jev' || req.draftRoute.strategy === 'jev-research') &&
            req.draftRoute.research?.enabled === true &&
            req.simulatedJev === undefined &&
            req.liveJev !== false &&
            typeof req.draftRoute.research.question === 'string' &&
            req.draftRoute.research.question.trim().length > 0));
      if (draftForcesPromptOrRubric) {
        const canWriteConfig =
          evaluate({
            principalActive: true,
            principalId: actor.id,
            statements: actor.statements,
            action: 'routing:WriteConfiguration',
            resource: 'routing-configuration:organization',
          }).effect === 'Allow';
        if (!canWriteConfig) {
          return { status: 'denied', targetPrincipalId };
        }
      }
      if (crossPrincipal && !canReadIam(actor)) {
        return { status: 'denied', targetPrincipalId };
      }
      if (!canReadConfig) {
        const canInvoke =
          evaluate({
            principalActive: true,
            principalId: actor.id,
            statements: actor.statements,
            action: 'llm:InvokeModel',
            resource: `model:${targetAlias}`,
          }).effect === 'Allow';
        if (!canInvoke) return { status: 'denied', targetPrincipalId: actor.id };
      }
      return { status: 'allowed', req, canReadConfig, crossPrincipal, targetPrincipalId };
    },
    async routingDryRun(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      const auth = this.authorizeRoutingDryRun(actor, input);
      if (auth.status === 'invalid') return { kind: 'error', status: 400 };
      if (auth.status === 'denied') {
        const auditOk = await this.auditDomainDenial(
          actor,
          requestId,
          'routing:dry-run',
          auth.targetPrincipalId,
        );
        return { kind: 'error', status: auditOk ? 403 : 503 };
      }
      const { req, canReadConfig, crossPrincipal } = auth;

      let routeToRun: DryRunRouteInput | undefined = req.draftRoute;
      let routeVersion = 'draft';
      if (!routeToRun) {
        try {
          const revRow =
            req.revision !== undefined && req.revision !== null
              ? await ports.client.query(
                  'SELECT revision_id::text, configuration FROM owned_configuration_revisions WHERE revision_id = $1',
                  [req.revision],
                )
              : await ports.client.query(
                  `SELECT p.revision_id::text, r.configuration
                   FROM owned_configuration_publication p
                   LEFT JOIN owned_configuration_revisions r ON r.revision_id = p.revision_id
                   WHERE p.singleton = true`,
                  [],
                );
          const row = revRow.rows[0] as
            | { revision_id?: string | null; configuration?: unknown }
            | undefined;
          if (!row || row.revision_id === null || row.configuration === undefined) {
            return { kind: 'error', status: 404 };
          }
          const parsedConfig = parseOwnedConfiguration(row.configuration);
          const found = parsedConfig.routes.find((r) => r.alias === req.alias);
          if (!found) return { kind: 'error', status: 404 };
          routeToRun = found;
          routeVersion = `owned/v1/${row.revision_id}`;
        } catch {
          return { kind: 'error', status: 503 };
        }
      }

      let effectivePrincipalId = actor.id;
      let effectiveActive = true;
      let effectiveStatements: readonly Statement[] = actor.statements;
      if (crossPrincipal && req.principalId) {
        try {
          const snapshot = await identitySnapshots.loadSnapshot(req.principalId);
          if (!snapshot) return { kind: 'error', status: 404 };
          const resolved = resolvePolicyAttachments(snapshot);
          if (!resolved) return { kind: 'error', status: 503 };
          effectivePrincipalId = snapshot.principal.id;
          effectiveActive = snapshot.principal.active;
          effectiveStatements = resolved.statements;
        } catch {
          return { kind: 'error', status: 503 };
        }
      }

      if (!routeToRun) return { kind: 'error', status: 404 };
      const now = ports.now();
      const targetStatesMap = targetStateStore.snapshotMap(now);
      let liveJevDecision: JevDecisionSummary | undefined;
      const isJevRoute = routeToRun.strategy === 'jev' || routeToRun.strategy === 'jev-research';
      let effectiveJev:
        | Awaited<ReturnType<typeof resolveEffectiveJevState>>
        | ReturnType<typeof failClosedJevConfigState>
        | undefined;
      if (isJevRoute && routeToRun.research?.enabled === true) {
        try {
          effectiveJev = await resolveEffectiveJevState();
        } catch {
          // Fail closed when a wired DB config store errors; never silently fall back to env Jev.
          effectiveJev = failClosedJevConfigState();
        }
      }
      const shouldRunLiveJev =
        isJevRoute &&
        routeToRun.research?.enabled === true &&
        (req.liveJev === true ||
          (effectiveJev?.active === true &&
            req.simulatedJev === undefined &&
            req.liveJev !== false));
      if (shouldRunLiveJev) {
        const routerId = routeToRun.id;
        const accounts = routeToRun.candidates.map((candidate) => candidate.transportProviderId);
        const allowEgress = async () =>
          (await jevAllowed(effectivePrincipalId, routerId, accounts)) &&
          (actor.id === effectivePrincipalId || (await jevAllowed(actor.id, routerId, accounts)));
        if (guardrail) {
          try {
            if (!(await allowEgress())) {
              const ok = await this.auditDomainDenial(
                actor,
                requestId,
                'routing:dry-run',
                effectivePrincipalId,
              );
              return { kind: 'error', status: ok ? 403 : 503 };
            }
          } catch (error) {
            return {
              kind: 'error',
              status: error instanceof GuardrailRejected ? error.status : 503,
            };
          }
        }
        const pool = resolveDryRunJevPool({
          principalId: effectivePrincipalId,
          principalActive: effectiveActive,
          statements: effectiveStatements,
          route: routeToRun,
          targetStates: targetStatesMap,
          now,
          ...(req.seed === undefined ? {} : { seed: req.seed }),
        });
        const thresholds = {
          minProbability: routeToRun.research?.minProbability ?? 0.7,
          minMargin: routeToRun.research?.minMargin ?? 0.2,
        };
        const jevConfigDbErrored = Boolean(
          effectiveJev && 'dbError' in effectiveJev && effectiveJev.dbError === true,
        );
        const jevConfigStore = ports.jevConfig;
        const activeJevClient: ManagementJevChoicePort | undefined = jevConfigDbErrored
          ? undefined
          : effectiveJev?.config.source === 'database'
            ? effectiveJev.active && effectiveJev.stored && jevConfigStore
              ? createConfiguredJevChoiceClient({
                  endpointUrl: effectiveJev.stored.endpointUrl,
                  resolveToken: () => jevConfigStore.resolveToken(),
                  model: effectiveJev.stored.model,
                  timeoutMs: effectiveJev.stored.timeoutMs,
                  defaultSharePrompt: effectiveJev.stored.defaultSharePrompt,
                  ...(ports.jevFetcher ? { fetcher: ports.jevFetcher } : {}),
                  ...(ports.jevHttpsRequest ? { httpsRequest: ports.jevHttpsRequest } : {}),
                  ...(ports.jevResolveHost ? { resolveHost: ports.jevResolveHost } : {}),
                })
              : undefined
            : ports.jevChoice;
        if (!pool.routeAllowed || pool.candidates.length <= 1) {
          liveJevDecision = {
            outcome: 'single-candidate',
            choice: null,
            thresholds,
            fallbackStrategy: pool.fallbackStrategy,
            fallbackReason: 'single-candidate',
            mode: 'live',
          };
        } else if (!activeJevClient) {
          const disabledReason = jevConfigDbErrored
            ? 'jev-config-unavailable'
            : effectiveJev?.config.source === 'database'
              ? effectiveJev.config.enabled
                ? 'jev-token-missing'
                : 'disabled'
              : 'jev-not-configured';
          liveJevDecision = {
            outcome: jevConfigDbErrored ? 'error' : 'disabled',
            choice: null,
            thresholds,
            fallbackStrategy: pool.fallbackStrategy,
            fallbackReason: disabledReason,
            mode: 'live',
          };
        } else {
          const slot = acquireLiveJevSlot(actor.id, now);
          if (!slot.ok) {
            liveJevDecision = {
              outcome: 'circuit-open',
              choice: null,
              thresholds,
              fallbackStrategy: pool.fallbackStrategy,
              fallbackReason: slot.reason,
              mode: 'live',
            };
          } else {
            try {
              liveJevDecision = await activeJevClient.decide({
                ...(guardrail ? { allowEgress } : {}),
                route: routeToRun,
                candidates: pool.candidates,
                ...(req.promptText !== undefined ? { promptText: req.promptText } : {}),
                ...(signal ? { signal } : {}),
                now: ports.now,
              });
            } catch {
              liveJevDecision = {
                outcome: 'error',
                choice: null,
                thresholds,
                fallbackStrategy: pool.fallbackStrategy,
                fallbackReason: 'jev-error',
                mode: 'live',
              };
            } finally {
              slot.release();
            }
          }
        }
      }
      const result = executeRoutingDryRun({
        requestId,
        principalId: effectivePrincipalId,
        principalActive: effectiveActive,
        statements: effectiveStatements,
        route: routeToRun,
        routeVersion,
        targetStates: targetStatesMap,
        now,
        ...(req.seed === undefined ? {} : { seed: req.seed }),
        ...(req.simulatedFailures === undefined
          ? {}
          : {
              simulatedFailures: req.simulatedFailures as Readonly<
                Record<string, SimulatedFailureKind>
              >,
            }),
        ...(req.simulatedJev === undefined
          ? {}
          : { simulatedJev: req.simulatedJev as SimulatedJevInput }),
        ...(liveJevDecision === undefined ? {} : { jevDecision: liveJevDecision }),
        redactForSelf: !canReadConfig,
      });
      if (crossPrincipal && iam) {
        const auditOk = await iam.recordDomainAudit(
          actor,
          requestId,
          'routing:dry-run',
          'simulation',
          effectivePrincipalId,
          'allowed',
          {
            alias: routeToRun.alias,
            routeVersion,
            crossPrincipal: true,
            routeAllowed: result.routeAllowed,
          },
        );
        if (!auditOk) return { kind: 'error', status: 503 };
      }
      return { kind: 'json', status: 200, body: withoutCredentialReferences(result) };
    },
    async routingState(actor: BuiltinManagementActor, requestId = ''): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      if (!this.authorizeRoutingState(actor)) {
        const auditOk = await this.auditDomainDenial(actor, requestId, 'routing:state:read');
        return { kind: 'error', status: auditOk ? 403 : 503 };
      }
      const now = ports.now();
      const effectiveJev = await resolveEffectiveJevState().catch(() => failClosedJevConfigState());
      return {
        kind: 'json',
        status: 200,
        body: {
          now,
          targets: targetStateStore.snapshot(now),
          capabilities: { jevChoice: effectiveJev.active },
          jev:
            effectiveJev.metadata ??
            (ports.jevConfig
              ? { configured: false, source: effectiveJev.config.source }
              : { configured: false }),
        },
      };
    },
    async routingStateReset(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      if (!this.authorizeRoutingStateReset(actor)) {
        const auditOk = await this.auditDomainDenial(actor, requestId, 'routing:state:reset');
        return { kind: 'error', status: auditOk ? 403 : 503 };
      }
      const parsed = resetStateSchema.safeParse(input);
      if (!parsed.success) return { kind: 'error', status: 400 };
      const targetKey = parsed.data.targetKey;
      if (iam) {
        const auditOk = await iam.recordDomainAudit(
          actor,
          requestId,
          'routing:state:reset',
          'policy',
          targetKey ?? '*',
          'allowed',
          {
            scope: targetKey ? 'target' : 'all',
            ...(targetKey ? { targetKey } : {}),
          },
        );
        if (!auditOk) return { kind: 'error', status: 503 };
      }
      const now = ports.now();
      if (targetKey) {
        targetStateStore.reset(targetKey, now);
      } else {
        targetStateStore.resetAll(now);
      }
      const effectiveJev = await resolveEffectiveJevState().catch(() => failClosedJevConfigState());
      return {
        kind: 'json',
        status: 200,
        body: {
          now,
          targets: targetStateStore.snapshot(now),
          capabilities: { jevChoice: effectiveJev.active },
          jev:
            effectiveJev.metadata ??
            (ports.jevConfig
              ? { configured: false, source: effectiveJev.config.source }
              : { configured: false }),
        },
      };
    },
    async routingTraces(
      actor: BuiltinManagementActor,
      search: string,
      requestId = '',
    ): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      const auth = this.authorizeRoutingTraces(actor);
      if (!auth.allowed) {
        const auditOk = await this.auditDomainDenial(actor, requestId, 'routing:traces:read');
        return { kind: 'error', status: auditOk ? 403 : 503 };
      }

      const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
      const alias = params.get('alias') ?? undefined;
      const limitRaw = params.get('limit');
      let limit = 50;
      if (limitRaw !== null) {
        if (!/^[1-9][0-9]{0,2}$/u.test(limitRaw)) return { kind: 'error', status: 400 };
        limit = Math.min(100, Number(limitRaw));
      }
      const rawData = traceStore.list({
        ...(auth.canReadAll ? {} : { principalId: actor.id }),
        ...(alias ? { modelAlias: alias } : {}),
        limit,
      });
      const data = auth.canReadConfig ? rawData : rawData.map(redactRoutingTraceForSelf);
      return {
        kind: 'json',
        status: 200,
        body: {
          object: 'list',
          scope: auth.canReadAll ? 'all' : 'self',
          coverage: 'process-local',
          data,
        },
      };
    },
  };
}
