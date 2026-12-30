import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { discoverApprovedConfigurationRegistry } from '../configuration/owned-configuration.ts';
import { ROUTER_MODELS_MAX_BYTES } from '../management/routing-payload-limits.ts';
import { capturePublicEndpointTarget } from '../providers/administrator-endpoint-binding.ts';
import {
  isKnownRetiredDestination,
  isRetiredProviderKind,
} from '../providers/destination-policy.ts';
import { selectDiscoveryCandidates } from '../providers/discovery-policy.ts';
import { isSafePublicHttpsOrigin } from '../providers/free-tier-openai-compat.ts';
import { type CatalogEntry, UPSTREAM_MODEL_ID } from '../providers/model-catalog-response.ts';
import {
  applyProviderChatEvidence,
  type ClassificationSource,
  classifyModelId,
  type InvocationEndpoint,
  isExcludedNonChatLiveModelId,
  isModelChatEligible,
  isModelModality,
  isModelSubModality,
  type ModelClassification,
  type ModelExecutionEligibility,
  modelExecutionEligibility,
  projectHealthModality,
  ROUTER_PURPOSES,
  type RouterPurpose,
  routerPurposeFor,
  sanitizeIoModalityList,
} from '../providers/model-modality.ts';
import {
  getProviderCatalogEntry,
  isClosedProviderKind,
  isFreeCatalogOnlyProviderKind,
  isVerifiedFreeModelPair,
  verifiedFreeModelPath,
  verifiedFreeProviderBasePath,
} from '../providers/provider-catalog.ts';
import {
  REVIEWED_VISION_CATALOG,
  resolveVisionSupport,
} from '../providers/reviewed-vision-catalog.ts';
import { selfServiceDialect, supportsStaticCredential } from '../providers/self-service-dialect.ts';
import type {
  HealthModelModality,
  ModelHealthReasonCode,
  ModelHealthStatus,
} from '../routing/model-health-policy.ts';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import {
  createModelHealthStore,
  type ModelHealthRecord,
  modelHealthKey as modelHealthKeyFor,
} from '../storage/model-health-store.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import {
  PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL,
  type ProviderAccountAuditContext,
} from './builtin-management-provider-accounts.ts';
import {
  DiscoveryPolicyAccountError,
  readDiscoveryPolicy,
  writeDiscoveryPolicy,
} from './discovery-policy-store.ts';
import { optionalModelMetadata } from './optional-model-metadata.ts';

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u);
const displayName = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
export const registeredModelSchema = z.strictObject({
  id,
  accountId: id,
  upstreamModelId: z.string().regex(UPSTREAM_MODEL_ID),
  /** OpenRouter only: the single final inference provider this model may reach (ADR 0009). */
  providerSlug: z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)
    .optional(),
  displayName: displayName.optional(),
  basePath: z
    .string()
    .max(256)
    .regex(/^(?:\/[A-Za-z0-9_-]+)*$/u)
    .default('/v1'),
  enabled: z.boolean().default(true),
  /** Derived only from audited `allowUnclassified` confirmation; never client-supplied. */
  chatOptIn: z.literal(true).optional(),
  capabilities: z
    .array(z.enum(['text', 'tools']))
    .min(1)
    .max(2)
    .default(['text']),
  maxInputTokens: z.number().int().min(1).max(262144).default(32768),
  maxOutputTokens: z.number().int().min(1).max(32768).default(4096),
  liabilityCeilingUsd: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,8})?$/u)
    .refine((v) => /[1-9]/u.test(v))
    .default('1'),
  timeoutMs: z.number().int().min(500).max(120000).default(30000),
});
const routerCandidateSchema = z.strictObject({
  modelId: id,
  priority: z.number().int().min(0).max(8191).default(0),
  weight: z.number().int().min(1).max(1000).default(1),
});
export const routerModelSchema = z.strictObject({
  id,
  displayName: displayName.optional(),
  enabled: z.boolean().default(true),
  purpose: z.enum(ROUTER_PURPOSES).default('chat'),
  strategy: z.enum(['priority', 'weighted', 'latency', 'jev']),
  candidates: z.array(routerCandidateSchema).min(1).max(8192),
  maxAttempts: z.number().int().min(1).max(32).default(4),
  totalTimeoutMs: z.number().int().min(500).max(120000).default(60000),
  sharePrompt: z.boolean().default(false),
});
export type RegisteredModel = z.infer<typeof registeredModelSchema>;
const modelRevisionSchema = z.string().regex(/^[0-9a-f]{64}$/u);
/** Durable incarnation floor above real Unix epoch ms so delete+recreate never reuses a revision. */
const MODEL_VERSION_BASE = 1_000_000_000_000_000n;
const updatedAtMsSchema = z.union([
  z.string().regex(/^[0-9]+$/u),
  z
    .number()
    .int()
    .min(0)
    .transform((value) => String(value)),
]);
function canonicalModelValue(model: RegisteredModel) {
  return {
    id: model.id,
    accountId: model.accountId,
    upstreamModelId: model.upstreamModelId,
    ...(model.providerSlug !== undefined ? { providerSlug: model.providerSlug } : {}),
    ...(model.displayName !== undefined ? { displayName: model.displayName } : {}),
    basePath: model.basePath,
    enabled: model.enabled,
    ...(model.chatOptIn === true ? { chatOptIn: true } : {}),
    capabilities: [...model.capabilities].sort(),
    maxInputTokens: model.maxInputTokens,
    maxOutputTokens: model.maxOutputTokens,
    liabilityCeilingUsd: model.liabilityCeilingUsd,
    timeoutMs: model.timeoutMs,
  };
}
/** Deterministic revision digest over stored canonical definition and strictly monotonic timestamp. */
export function computeModelRevision(model: RegisteredModel, updatedAtMs: string | number): string {
  return createHash('sha256')
    .update(JSON.stringify([String(updatedAtMs), canonicalModelValue(model)]))
    .digest('hex');
}
function sameModelRevision(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
export interface RegisteredModelHealth {
  readonly status: ModelHealthStatus;
  readonly cooldownUntilMs: number | null;
  readonly lastCheckedAtMs: number | null;
  readonly reasonCode: ModelHealthReasonCode | null;
  readonly httpStatus: number | null;
}
export type HealthStorageStatus = 'available' | 'missing' | 'unavailable';
function emptyModelHealth(): RegisteredModelHealth {
  return {
    status: 'unverified',
    cooldownUntilMs: null,
    lastCheckedAtMs: null,
    reasonCode: null,
    httpStatus: null,
  };
}
function projectModelHealth(record: ModelHealthRecord | undefined): RegisteredModelHealth {
  if (!record) return emptyModelHealth();
  return {
    status: record.status,
    cooldownUntilMs: record.cooldownUntilMs,
    lastCheckedAtMs: record.lastCheckedAtMs,
    reasonCode: record.reasonCode,
    httpStatus: record.httpStatus,
  };
}
/** Optional health storage inspection; fail-closed modes reject absent or partial schemas. */
export async function probeModelHealthStorage(
  client: Pick<MigrationTransaction, 'query'>,
  mode: 'read' | 'reset' | 'probe',
): Promise<HealthStorageStatus> {
  try {
    const result = await client.query(
      `SELECT
        to_regclass('model_health_state') IS NOT NULL AS state_present,
        CASE WHEN to_regclass('model_health_state') IS NOT NULL
          THEN has_table_privilege(current_user, 'model_health_state', 'SELECT')
          ELSE false END AS state_can_select,
        CASE WHEN to_regclass('model_health_state') IS NOT NULL
          THEN has_table_privilege(current_user, 'model_health_state', 'INSERT')
          ELSE false END AS state_can_insert,
        CASE WHEN to_regclass('model_health_state') IS NOT NULL
          THEN has_table_privilege(current_user, 'model_health_state', 'UPDATE')
          ELSE false END AS state_can_update,
        CASE WHEN to_regclass('model_health_state') IS NOT NULL
          THEN (
            SELECT (NOT c.relrowsecurity)
              OR (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
              OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
            FROM pg_class c WHERE c.oid = to_regclass('model_health_state')
          )
          ELSE false END AS state_rls_usable,
        CASE WHEN to_regclass('model_health_state') IS NOT NULL
          THEN (
            SELECT count(*)::int = 2
              AND bool_and(a.attname IN ('account_id', 'model_id'))
            FROM pg_index i
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indrelid = to_regclass('model_health_state')
              AND i.indisprimary
              AND i.indisvalid
          )
          ELSE false END AS state_pk_usable,
        CASE WHEN to_regclass('model_health_state') IS NOT NULL
          THEN (
            SELECT count(*)::int FROM pg_attribute
            WHERE attrelid = to_regclass('model_health_state')
              AND attnum > 0 AND NOT attisdropped
              AND (attname, atttypid) IN (
                ('account_id','text'::regtype), ('model_id','text'::regtype),
                ('status','text'::regtype), ('cooldown_kind','text'::regtype),
                ('cooldown_until_ms','bigint'::regtype), ('http_status','integer'::regtype),
                ('reason_code','text'::regtype), ('consecutive_failures','integer'::regtype),
                ('last_checked_at_ms','bigint'::regtype), ('last_ok_at_ms','bigint'::regtype),
                ('last_source','text'::regtype), ('manual_override','boolean'::regtype),
                ('latency_ms','integer'::regtype), ('updated_at_ms','bigint'::regtype)
              )
          )
          ELSE 0 END AS state_col_count,
        to_regclass('model_health_probe_events') IS NOT NULL AS events_present,
        CASE WHEN to_regclass('model_health_probe_events') IS NOT NULL
          THEN has_table_privilege(current_user, 'model_health_probe_events', 'INSERT')
          ELSE false END AS events_can_insert,
        CASE WHEN to_regclass('model_health_probe_events') IS NOT NULL
          THEN (
            SELECT (NOT c.relrowsecurity)
              OR (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
              OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
            FROM pg_class c WHERE c.oid = to_regclass('model_health_probe_events')
          )
          ELSE false END AS events_rls_usable,
        CASE WHEN to_regclass('model_health_probe_events') IS NOT NULL
          THEN (
            SELECT count(*)::int FROM pg_attribute
            WHERE attrelid = to_regclass('model_health_probe_events')
              AND attnum > 0 AND NOT attisdropped
              AND attname IN (
                'event_id','account_id','model_id','probed_at_ms','status','http_status',
                'reason_code','latency_ms','cooldown_kind','cooldown_until_ms'
              )
          )
          ELSE 0 END AS events_col_count,
        to_regclass('model_health_probe_events_event_id_seq') IS NOT NULL AS seq_present,
        CASE WHEN to_regclass('model_health_probe_events_event_id_seq') IS NOT NULL
          THEN has_sequence_privilege(
            current_user, 'model_health_probe_events_event_id_seq', 'USAGE'
          )
          ELSE false END AS seq_usage`,
      [],
    );
    const row = selfServiceRow(result.rows[0] ?? {});
    if (row.state_present !== true) return 'missing';
    if (
      Number(row.state_col_count) !== 14 ||
      row.state_pk_usable !== true ||
      row.state_rls_usable !== true ||
      row.state_can_select !== true
    )
      return 'unavailable';
    if (mode === 'reset' && row.state_can_update !== true) return 'unavailable';
    if (mode === 'probe') {
      if (row.state_can_insert !== true || row.state_can_update !== true) return 'unavailable';
      if (
        row.events_present !== true ||
        row.events_can_insert !== true ||
        row.events_rls_usable !== true ||
        Number(row.events_col_count) !== 10 ||
        row.seq_present !== true ||
        row.seq_usage !== true
      )
        return 'unavailable';
    }
    return 'available';
  } catch {
    return 'unavailable';
  }
}

/** API response projection: classification and revision are never persisted inside the strict definition JSONB. */
export type ProjectedRegisteredModel = RegisteredModel &
  ModelClassification & {
    readonly healthModality: HealthModelModality;
    readonly purpose: RouterPurpose;
    readonly execution: ModelExecutionEligibility;
    readonly health: RegisteredModelHealth;
    readonly revision?: string;
  };
/** What a read returns. Unlike a Save, a stored router may turn out to have no candidate left. */
export type RouterModel = z.infer<typeof routerModelSchema> & {
  /** The stored row could not be read, so the router is closed until it is saved again. */
  readonly unreadable?: true;
  /** The row had no ID of its own. This one exists only to show and repair it, never to call it. */
  readonly repairId?: true;
};
/** Builds of this feature before its release stored an on/off state on each candidate. */
const storedRouterSchema = routerModelSchema.extend({
  candidates: z
    .array(routerCandidateSchema.extend({ enabled: z.boolean().optional() }))
    .min(1)
    .max(8192),
});
/**
 * Reads stored routers separately from Save validation, so one old or damaged row cannot make every
 * model and router unavailable. A candidate stored as off is no longer part of the ranking. A row
 * that cannot be read becomes a closed router without candidates: its ID stays reserved, nothing
 * is called through it, and an administrator still sees it and must repair or delete it.
 */
function readStoredRouters(value: unknown, modelIds: readonly string[]): RouterModel[] {
  const rows = z.array(z.unknown()).parse(value);
  const idOf = (row: unknown) => {
    const parsed = id.safeParse(rowSchema.safeParse(row).data?.id);
    return parsed.success ? parsed.data : undefined;
  };
  const ids = rows.map(idOf);
  const taken = new Set<string | undefined>([...ids, ...modelIds]);
  const used = new Set<string>();
  let next = 1;
  return rows.map((row, index) => {
    const own = ids[index];
    const parsed = storedRouterSchema.safeParse(row);
    if (
      parsed.success &&
      // Two rows with one ID are ambiguous; neither may decide where a request goes.
      ids.indexOf(own) === ids.lastIndexOf(own) &&
      new Set(parsed.data.candidates.map((entry) => entry.modelId)).size ===
        parsed.data.candidates.length
    )
      return {
        ...parsed.data,
        candidates: parsed.data.candidates.flatMap(({ enabled, ...candidate }) =>
          enabled === false ? [] : [candidate],
        ),
      };
    let closedId = own;
    const repairId = closedId === undefined || used.has(closedId);
    if (closedId === undefined || repairId) {
      while (taken.has(`router/unreadable-${next}`)) next++;
      closedId = `router/unreadable-${next++}`;
    }
    used.add(closedId);
    const name = displayName.safeParse(rowSchema.safeParse(row).data?.displayName);
    return {
      id: closedId,
      ...(name.success ? { displayName: name.data } : {}),
      enabled: false,
      purpose: 'chat',
      strategy: 'priority',
      candidates: [],
      maxAttempts: 4,
      totalTimeoutMs: 60000,
      sharePrompt: false,
      unreadable: true,
      ...(repairId ? { repairId } : {}),
    };
  });
}
/** Saved models, on or off; management pages bound the serialized size independently. */
export const MODEL_LIMIT = 8192;
export type SelfServiceErrorCode =
  | 'self_service_unavailable'
  | 'management_audit_unavailable'
  | 'router_payload_too_large'
  | 'model_limit_reached'
  | 'embedding_binding_limit'
  | 'model_in_router'
  | 'model_modality_unsupported'
  | 'model_revision_conflict'
  | 'account_not_found'
  | 'account_provider_retired'
  | 'account_disabled'
  | 'account_credential_missing'
  | 'account_protocol_unsupported'
  | 'account_auth_unsupported'
  | 'account_origin_unsupported'
  | 'account_cooldown'
  | 'final_provider_required'
  | 'discovery_endpoint_unavailable'
  | 'discovery_timeout'
  | 'discovery_dns_failed'
  | 'discovery_address_blocked'
  | 'discovery_tls_failed'
  | 'discovery_connection_failed'
  | 'discovery_unauthorized'
  | 'discovery_not_found'
  | 'discovery_rate_limited'
  | 'discovery_server_error'
  | 'discovery_response_too_large'
  | 'discovery_credential_unavailable'
  | 'discovery_rejected'
  | 'discovery_response_invalid';
export class SelfServiceError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 429 | 503;
  readonly code: SelfServiceErrorCode;
  readonly current?: ProjectedRegisteredModel;
  constructor(
    status: 400 | 403 | 404 | 409 | 429 | 503,
    code: SelfServiceErrorCode = 'self_service_unavailable',
    details?: { readonly current?: ProjectedRegisteredModel },
  ) {
    super('Self-service operation unavailable');
    this.status = status;
    this.code = code;
    if (details?.current !== undefined) this.current = details.current;
  }
}
const rowSchema = z.record(z.string(), z.unknown());
export const selfServiceRow = (value: unknown) => rowSchema.parse(value);
/** A write may omit the path; the account then supplies the one its provider uses. */
const writtenModelSchema = registeredModelSchema.omit({ chatOptIn: true }).extend({
  basePath: registeredModelSchema.shape.basePath.removeDefault().optional(),
});
const savedRouterSchema = routerModelSchema.extend({
  purpose: z.enum(ROUTER_PURPOSES).optional(),
});
type WrittenModel = z.infer<typeof writtenModelSchema>;
const writeSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('discovery-policy'),
    accountId: id,
    policy: z.enum(['auto', 'all', 'reviewed']),
  }),
  z.strictObject({
    action: z.literal('create'),
    model: writtenModelSchema,
    allowUnclassified: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('update'),
    model: writtenModelSchema,
    expectedRevision: modelRevisionSchema.optional(),
    allowUnclassified: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('set-enabled'),
    id,
    enabled: z.boolean(),
    allowUnclassified: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('delete'), id }),
  /** Registers new models and switches on existing ones; existing definitions keep their bounds. */
  z.strictObject({
    action: z.literal('activate'),
    models: z.array(writtenModelSchema).min(1).max(256),
    allowUnclassified: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('deactivate'), ids: z.array(id).min(1).max(256) }),
  z.strictObject({ action: z.literal('remove'), ids: z.array(id).min(1).max(256) }),
]);
const saveSchema = z.strictObject({
  expectedGeneration: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER - 1),
  routers: z.array(savedRouterSchema).max(128),
});
const healthMutationSchema = z.strictObject({
  id,
  expectedRevision: modelRevisionSchema,
});
const chatOptInMutationSchema = z.strictObject({
  id,
  expectedRevision: modelRevisionSchema,
  enabled: z.boolean(),
});
export type SharedMetadataStatus = 'available' | 'missing' | 'unavailable';
export interface SelfServiceModelLogEntry {
  readonly event: 'self_service_model_metadata_unavailable';
  readonly status: 'missing' | 'unavailable';
  readonly reason: string;
}
export interface SelfServiceModelPorts {
  readonly connection: MigrationConnection & MigrationTransaction;
  readonly wrappingKeyFile: string;
  readonly now: () => number;
  readonly loadStaticRegistry?: (tx: MigrationTransaction) => Promise<unknown>;
  readonly log?: (entry: SelfServiceModelLogEntry) => void;
}

/** Explicit self-service records, separate from attested owned configuration revisions. */
/** Provider-side units that no request or token count can bound; a limit in them fails closed. */
export function isUnmeasurableQuota(unit: unknown): boolean {
  return unit === 'CREDITS' || unit === 'NEURONS_DAY';
}

/** Closed/custom/non-live identities stay readable but never executable. */
function isClosedProviderIdentity(providerKind: unknown, origin: unknown): boolean {
  if (
    isRetiredProviderKind(providerKind) ||
    isClosedProviderKind(providerKind) ||
    isKnownRetiredDestination(origin)
  )
    return true;
  const catalog = getProviderCatalogEntry(String(providerKind ?? ''));
  return !catalog || typeof origin !== 'string' || origin !== catalog.defaultOrigin;
}

function isAllowedCatalogModel(
  providerKind: string,
  upstreamModelId: string,
  basePath: string,
): boolean {
  if (!isFreeCatalogOnlyProviderKind(providerKind)) return true;
  return isVerifiedFreeModelPair(providerKind, upstreamModelId, basePath, 'chat');
}
// Console and inference services can use different pools in the same process.
// A failed denial must outlive cache eviction and successful reads of older evidence.
const failedVisionDenials = new Map<string, number>();

export function createSelfServiceModels(
  ports: Omit<SelfServiceModelPorts, 'connection'> & {
    readonly connection: MigrationConnection & Pick<MigrationTransaction, 'query'>;
  },
) {
  const { connection, now } = ports;
  const durable = createDurableAuditConnection(connection, ['self_service_management_audit']);
  /** Bounded process-local provider classification cache; backed by optional shared SQL table when installed. */
  const MAX_OBSERVED_CLASSIFICATIONS = 65536;
  const observedClassifications = new Map<
    string,
    { readonly scope: string; readonly classification: ModelClassification }
  >();
  const classificationKey = (accountId: string, upstreamModelId: string) =>
    `${accountId}\0${upstreamModelId}`;
  const denialKey = (accountId: string, id: string) =>
    `${ports.wrappingKeyFile}\0${classificationKey(accountId, id)}`;
  const accountProviderKinds = new Map<string, string>();
  const accountScopes = new Map<string, string>();
  const accountScope = (
    providerKind: string,
    credentialRef: unknown,
    credentialUpdatedAtMs: unknown,
  ) => `${providerKind}\0${credentialRef ?? ''}\0${credentialUpdatedAtMs ?? ''}`;
  function invalidateAccountClassifications(accountId: string) {
    const prefix = `${accountId}\0`;
    for (const key of observedClassifications.keys())
      if (key.startsWith(prefix)) observedClassifications.delete(key);
    accountScopes.delete(accountId);
  }
  function setAccountIdentity(accountId: string, providerKind: string, scope: string) {
    const previous = accountScopes.get(accountId);
    if (previous !== undefined && previous !== scope) invalidateAccountClassifications(accountId);
    accountProviderKinds.set(accountId, providerKind);
    accountScopes.set(accountId, scope);
  }
  async function loadProviderKinds(
    accountIds: readonly string[],
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<Map<string, string>> {
    const unique = [...new Set(accountIds)];
    const found = new Map<string, string>();
    if (unique.length) {
      const result = await client.query(
        `SELECT account_id,provider_kind,credential_ref,
          credential_updated_at_ms::text AS credential_updated_at_ms
         FROM management_provider_accounts WHERE account_id=ANY($1::text[])`,
        [unique],
      );
      const seen = new Set<string>();
      for (const value of result.rows) {
        const row = selfServiceRow(value);
        if (typeof row.account_id !== 'string' || typeof row.provider_kind !== 'string') continue;
        const scope = accountScope(
          row.provider_kind,
          row.credential_ref,
          row.credential_updated_at_ms,
        );
        setAccountIdentity(row.account_id, row.provider_kind, scope);
        found.set(row.account_id, row.provider_kind);
        seen.add(row.account_id);
      }
      for (const accountId of unique) {
        if (seen.has(accountId)) continue;
        if (accountProviderKinds.has(accountId) || accountScopes.has(accountId))
          invalidateAccountClassifications(accountId);
        accountProviderKinds.delete(accountId);
        accountScopes.delete(accountId);
      }
    }
    return found;
  }
  function visibleManagedModality(modality: ModelClassification['modality']): boolean {
    return modality === 'chat' || modality === 'embeddings';
  }
  const metadataFailures = new Map<'read' | 'write', string>();
  const metadataRetryAt = new Map<'read' | 'write', number>();
  let lastWriteDegraded = false;
  function noteMetadataStatus(
    status: SharedMetadataStatus,
    reason?: string,
    mode: 'read' | 'write' = 'read',
  ) {
    if (status === 'available') {
      metadataFailures.delete(mode);
      metadataRetryAt.delete(mode);
      return;
    }
    const key = `${status}:${reason ?? 'unknown'}`;
    if (metadataFailures.get(mode) === key) return;
    const alreadyLogged = [...metadataFailures.values()].includes(key);
    metadataFailures.set(mode, key);
    if (alreadyLogged) return;
    try {
      ports.log?.({
        event: 'self_service_model_metadata_unavailable',
        status,
        reason: reason ?? 'unknown',
      });
    } catch {
      /* Optional monitoring cannot abort a save. */
    }
  }
  function cacheClassification(
    accountId: string,
    upstreamModelId: string,
    classification: ModelClassification,
  ) {
    const key = classificationKey(accountId, upstreamModelId);
    if (
      !observedClassifications.has(key) &&
      observedClassifications.size >= MAX_OBSERVED_CLASSIFICATIONS
    ) {
      const oldest = observedClassifications.keys().next().value;
      if (oldest !== undefined) observedClassifications.delete(oldest);
    }
    observedClassifications.set(key, {
      scope: accountScopes.get(accountId) ?? '',
      classification,
    });
  }
  const EXPECTED_METADATA_COLUMNS = 9;
  async function probeMetadataTable(
    mode: 'read' | 'write',
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<SharedMetadataStatus> {
    try {
      const result = await client.query(
        `SELECT
          to_regclass('self_service_model_metadata') IS NOT NULL AS present,
          CASE WHEN to_regclass('self_service_model_metadata') IS NOT NULL
            THEN has_table_privilege(current_user, 'self_service_model_metadata', 'SELECT')
            ELSE false END AS can_select,
          CASE WHEN to_regclass('self_service_model_metadata') IS NOT NULL
            THEN has_table_privilege(current_user, 'self_service_model_metadata', 'INSERT')
            ELSE false END AS can_insert,
          CASE WHEN to_regclass('self_service_model_metadata') IS NOT NULL
            THEN has_table_privilege(current_user, 'self_service_model_metadata', 'UPDATE')
            ELSE false END AS can_update,
          CASE WHEN to_regclass('self_service_model_metadata') IS NOT NULL
            THEN (
              SELECT (NOT c.relrowsecurity)
                OR (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
                OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
              FROM pg_class c WHERE c.oid = to_regclass('self_service_model_metadata')
            )
            ELSE false END AS rls_usable,
          CASE WHEN to_regclass('self_service_model_metadata') IS NOT NULL
            THEN (
              SELECT count(*)::int FROM pg_attribute
              WHERE attrelid = to_regclass('self_service_model_metadata')
                AND attnum > 0 AND NOT attisdropped
                AND (attname, atttypid) IN (
                  ('account_id','text'::regtype), ('upstream_model_id','text'::regtype),
                  ('primary_modality','text'::regtype), ('sub_modality','text'::regtype),
                  ('input_modalities','jsonb'::regtype), ('output_modalities','jsonb'::regtype),
                  ('supported_endpoints','jsonb'::regtype), ('classification_source','text'::regtype),
                  ('observed_at_ms','bigint'::regtype)
                )
            )
            ELSE 0 END AS col_count`,
        [],
      );
      const row = selfServiceRow(result.rows[0] ?? {});
      if (row.present !== true) {
        noteMetadataStatus('missing', 'table_missing', mode);
        return 'missing';
      }
      if (Number(row.col_count) !== EXPECTED_METADATA_COLUMNS) {
        noteMetadataStatus('unavailable', 'schema_mismatch', mode);
        return 'unavailable';
      }
      if (row.rls_usable !== true) {
        noteMetadataStatus('unavailable', 'rls_no_policy', mode);
        return 'unavailable';
      }
      if (mode === 'read' && row.can_select !== true) {
        noteMetadataStatus('unavailable', 'missing_select_privilege', mode);
        return 'unavailable';
      }
      if (
        mode === 'write' &&
        (row.can_select !== true || row.can_insert !== true || row.can_update !== true)
      ) {
        noteMetadataStatus('unavailable', 'missing_write_privilege', mode);
        return 'unavailable';
      }
      return 'available';
    } catch {
      throw new Error('Optional metadata probe unavailable');
    }
  }
  async function sharedMetadataStatus(
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<SharedMetadataStatus> {
    if (now() < (metadataRetryAt.get('read') ?? 0)) return 'unavailable';
    const status = await optionalModelMetadata(
      connection,
      client === connection ? undefined : client,
      async (tx) => {
        const status = await probeMetadataTable('read', tx);
        if (status === 'available')
          await tx.query('SELECT account_id FROM self_service_model_metadata LIMIT 1', []);
        return status;
      },
    );
    if (status === undefined) {
      noteMetadataStatus('unavailable', 'read_failed');
      metadataRetryAt.set('read', now() + 1000);
      return 'unavailable';
    }
    if (status !== 'available') return status;
    noteMetadataStatus('available');
    return lastWriteDegraded ? 'unavailable' : 'available';
  }
  function parseMetadataRow(row: Record<string, unknown>): ModelClassification | undefined {
    const modality = row.primary_modality;
    if (!isModelModality(modality)) return undefined;
    const rawSub = row.sub_modality;
    const subModality = isModelSubModality(rawSub) ? rawSub : undefined;
    // Earlier writers stored only nonempty sanitized lists or NULL. Reserve [] for
    // confirmed Google omissions and restore the synthesized text default on read.
    const omitted = Array.isArray(row.input_modalities) && row.input_modalities.length === 0;
    const inputModalities = omitted
      ? Object.freeze(['text'] as const)
      : sanitizeIoModalityList(row.input_modalities);
    const outputModalities = sanitizeIoModalityList(row.output_modalities);
    const rawSource = row.classification_source;
    const classificationSource: ClassificationSource =
      rawSource === 'provider' || rawSource === 'heuristic' || rawSource === 'unknown'
        ? rawSource
        : 'unknown';
    const supportedEndpoints: readonly InvocationEndpoint[] =
      modality === 'chat' ? Object.freeze(['/v1/chat/completions'] as const) : Object.freeze([]);
    return Object.freeze({
      modality,
      ...(omitted ? { googleInputOmitted: true as const } : {}),
      ...(subModality !== undefined ? { subModality } : {}),
      ...(inputModalities !== undefined ? { inputModalities } : {}),
      ...(outputModalities !== undefined ? { outputModalities } : {}),
      supportedEndpoints,
      classificationSource,
    });
  }
  async function recordClassifications(
    accountId: string,
    entries: readonly (CatalogEntry | { readonly id: string; readonly chat?: boolean })[],
    client: Pick<MigrationTransaction, 'query'> = connection,
    inTransaction = false,
    binding?: { readonly origin: string; readonly basePath: string },
  ): Promise<void> {
    const observedAtMs = now();
    const providerKind = (await loadProviderKinds([accountId], client)).get(accountId);
    const provider = getProviderCatalogEntry(providerKind ?? '');
    const dialect = selfServiceDialect(providerKind ?? '');
    const observation = {
      origin: binding?.origin ?? provider?.defaultOrigin ?? '',
      basePath:
        binding?.basePath ?? (dialect === 'openai' && provider ? provider.apiBasePath : '/v1'),
      providerKind: providerKind ?? '',
      dialect: dialect ?? '',
      nowMs: observedAtMs,
    };
    const deniedIds: string[] = [];
    const unboundIds = new Set<string>();
    const persistable: {
      upstreamModelId: string;
      modality: string;
      subModality?: string;
      inputModalities?: readonly string[];
      outputModalities?: readonly string[];
      supportedEndpoints: readonly InvocationEndpoint[];
      classificationSource: ClassificationSource;
    }[] = [];
    for (const entry of entries) {
      if (!('modality' in entry)) continue;
      if (!UPSTREAM_MODEL_ID.test(entry.id)) continue;
      const inputModalities = sanitizeIoModalityList(entry.inputModalities);
      const outputModalities = sanitizeIoModalityList(entry.outputModalities);
      const rawClassification: ModelClassification = Object.freeze({
        modality: entry.modality,
        ...(entry.subModality !== undefined ? { subModality: entry.subModality } : {}),
        ...(inputModalities !== undefined ? { inputModalities } : {}),
        ...(outputModalities !== undefined ? { outputModalities } : {}),
        supportedEndpoints: Object.freeze([]),
        classificationSource: entry.classificationSource,
      });
      const excluded = isExcludedNonChatLiveModelId(entry.id);
      const preserveProviderObservation =
        rawClassification.classificationSource === 'provider' &&
        rawClassification.modality !== 'chat';
      const normalizedBase = excluded
        ? preserveProviderObservation
          ? rawClassification
          : classifyModelId(entry.id, providerKind)
        : applyProviderChatEvidence(rawClassification, providerKind, entry.id);
      const normalized: ModelClassification = Object.freeze({
        ...normalizedBase,
        supportedEndpoints:
          normalizedBase.modality === 'chat'
            ? Object.freeze(['/v1/chat/completions'] as const)
            : Object.freeze([]),
      });
      cacheClassification(accountId, entry.id, normalized);
      // Resolve before encoding Google omissions. Validate citations only for matching IDs.
      const reviewed = REVIEWED_VISION_CATALOG.filter((row) => row.upstreamModelId === entry.id);
      const support = resolveVisionSupport(
        {
          ...observation,
          upstreamModelId: entry.id,
          classification: entry.googleInputOmitted
            ? { ...normalized, googleInputOmitted: true }
            : normalized,
        },
        reviewed,
      );
      if (!support) {
        deniedIds.push(entry.id);
        // The shared key omits origin and path. A bare row that failed review here
        // cannot attest a chat endpoint for image use on a different binding.
        if (
          reviewed.length &&
          normalized.modality === 'chat' &&
          (normalized.classificationSource !== 'provider' || entry.googleInputOmitted)
        )
          unboundIds.add(entry.id);
      }
      persistable.push({
        upstreamModelId: entry.id,
        modality: normalized.modality,
        ...(normalized.subModality !== undefined ? { subModality: normalized.subModality } : {}),
        ...(normalized.inputModalities !== undefined
          ? {
              inputModalities:
                providerKind === 'google' && entry.googleInputOmitted
                  ? []
                  : normalized.inputModalities,
            }
          : {}),
        ...(normalized.outputModalities !== undefined
          ? { outputModalities: normalized.outputModalities }
          : {}),
        supportedEndpoints: unboundIds.has(entry.id) ? [] : normalized.supportedEndpoints,
        classificationSource: normalized.classificationSource,
      });
    }
    if (!persistable.length) return;
    const rememberDenials = () => {
      for (const id of deniedIds) {
        const key = denialKey(accountId, id);
        failedVisionDenials.set(key, Math.max(observedAtMs, failedVisionDenials.get(key) ?? 0));
      }
    };
    if (now() < (metadataRetryAt.get('write') ?? 0)) return rememberDenials();
    // Canonical PK ordering prevents deadlocks under concurrent reverse-order upserts.
    persistable.sort((a, b) =>
      a.upstreamModelId < b.upstreamModelId ? -1 : a.upstreamModelId > b.upstreamModelId ? 1 : 0,
    );
    const written = await optionalModelMetadata(
      connection,
      client === connection && !inTransaction ? undefined : client,
      async (client) => {
        const status = await probeMetadataTable('write', client);
        if (status !== 'available') return status;
        return client.query(
          `INSERT INTO self_service_model_metadata(
          account_id, upstream_model_id, primary_modality, sub_modality,
          input_modalities, output_modalities, supported_endpoints,
          classification_source, observed_at_ms
        )
        SELECT
          $1,
          item->>'upstreamModelId',
          item->>'modality',
          item->>'subModality',
          CASE WHEN jsonb_typeof(item->'inputModalities') = 'array' THEN item->'inputModalities' ELSE NULL END,
          CASE WHEN jsonb_typeof(item->'outputModalities') = 'array' THEN item->'outputModalities' ELSE NULL END,
          COALESCE(item->'supportedEndpoints', '[]'::jsonb),
          item->>'classificationSource',
          $2
        FROM jsonb_array_elements($3::jsonb) AS item
        ON CONFLICT (account_id, upstream_model_id) DO UPDATE SET
          primary_modality = EXCLUDED.primary_modality,
          sub_modality = EXCLUDED.sub_modality,
          input_modalities = EXCLUDED.input_modalities,
          output_modalities = EXCLUDED.output_modalities,
          supported_endpoints = EXCLUDED.supported_endpoints,
          classification_source = EXCLUDED.classification_source,
          observed_at_ms = EXCLUDED.observed_at_ms
        WHERE self_service_model_metadata.observed_at_ms < EXCLUDED.observed_at_ms
           OR (self_service_model_metadata.observed_at_ms = EXCLUDED.observed_at_ms
               AND EXCLUDED.upstream_model_id = ANY($4::text[])
               AND (EXCLUDED.upstream_model_id <> ALL($5::text[])
                    OR self_service_model_metadata.classification_source <> 'provider'
                    OR self_service_model_metadata.input_modalities @> '["image"]'::jsonb
                    OR self_service_model_metadata.input_modalities = '[]'::jsonb))
        RETURNING upstream_model_id`,
          [accountId, observedAtMs, JSON.stringify(persistable), deniedIds, [...unboundIds]],
        );
      },
    );
    if (written === undefined || typeof written === 'string') rememberDenials();
    if (written === undefined) {
      lastWriteDegraded = true;
      noteMetadataStatus('unavailable', 'write_failed', 'write');
      metadataRetryAt.set('write', now() + 1000);
    } else if (typeof written === 'string') {
      lastWriteDegraded = written === 'unavailable';
    } else {
      // Only a committed upsert can supersede a failed denial. Skipped conflicts return no ID.
      if (client === connection && !inTransaction && failedVisionDenials.size) {
        for (const raw of written.rows) {
          const id = selfServiceRow(raw).upstream_model_id;
          if (typeof id !== 'string' || unboundIds.has(id)) continue;
          const key = denialKey(accountId, id);
          const failedAt = failedVisionDenials.get(key);
          if (failedAt !== undefined && observedAtMs > failedAt) failedVisionDenials.delete(key);
        }
      }
      lastWriteDegraded = false;
      noteMetadataStatus('available', undefined, 'write');
    }
  }
  async function loadClassifications(
    pairs: readonly { readonly accountId: string; readonly upstreamModelId: string }[],
    client: Pick<MigrationTransaction, 'query'> = connection,
    inTransaction = false,
  ): Promise<void> {
    if (!pairs.length) return;
    const providerKinds = await loadProviderKinds(
      pairs.map((pair) => pair.accountId),
      client,
    );
    if (now() < (metadataRetryAt.get('read') ?? 0)) return;
    const seen = new Set<string>();
    const accountIds: string[] = [];
    const upstreamIds: string[] = [];
    for (const pair of pairs) {
      const key = classificationKey(pair.accountId, pair.upstreamModelId);
      if (seen.has(key)) continue;
      seen.add(key);
      accountIds.push(pair.accountId);
      upstreamIds.push(pair.upstreamModelId);
    }
    const result = await optionalModelMetadata(
      connection,
      client === connection && !inTransaction ? undefined : client,
      async (client) => {
        const status = await probeMetadataTable('read', client);
        if (status !== 'available') return status;
        return client.query(
          `SELECT m.account_id, m.upstream_model_id, m.primary_modality, m.sub_modality,
                m.input_modalities, m.output_modalities, m.supported_endpoints,
                m.classification_source
         FROM self_service_model_metadata m
         JOIN unnest($1::text[], $2::text[]) AS k(account_id, upstream_model_id)
           ON m.account_id = k.account_id AND m.upstream_model_id = k.upstream_model_id`,
          [accountIds, upstreamIds],
        );
      },
    );
    if (!result) {
      noteMetadataStatus('unavailable', 'read_failed');
      metadataRetryAt.set('read', now() + 1000);
      return;
    }
    if (typeof result === 'string') {
      return;
    }
    noteMetadataStatus('available');
    for (const raw of result.rows) {
      const row = selfServiceRow(raw);
      const accountId = row.account_id;
      const upstreamModelId = row.upstream_model_id;
      if (typeof accountId !== 'string' || typeof upstreamModelId !== 'string') continue;
      const parsed = parseMetadataRow(row);
      if (parsed) {
        // Stored heuristic/unknown rows may predate newer ID heuristics; keep provider
        // declarations authoritative except that excluded IDs cannot claim chat.
        const providerKind = providerKinds.get(accountId);
        const excluded = isExcludedNonChatLiveModelId(upstreamModelId);
        cacheClassification(
          accountId,
          upstreamModelId,
          parsed.classificationSource === 'provider' && (!excluded || parsed.modality !== 'chat')
            ? parsed
            : classifyModelId(upstreamModelId, providerKind),
        );
      }
    }
  }
  /**
   * Reads current provider-declared classifications from the optional metadata table without
   * falling back to the process-local cache. Missing/denied/malformed storage returns an empty map
   * so callers that require positive provider evidence fail closed.
   */
  async function readFreshClassifications(
    pairs: readonly { readonly accountId: string; readonly upstreamModelId: string }[],
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<ReadonlyMap<string, ModelClassification>> {
    const fresh = new Map<string, ModelClassification>();
    if (!pairs.length) return fresh;
    const seen = new Set<string>();
    const accountIds: string[] = [];
    const upstreamIds: string[] = [];
    for (const pair of pairs) {
      const key = classificationKey(pair.accountId, pair.upstreamModelId);
      if (seen.has(key)) continue;
      seen.add(key);
      accountIds.push(pair.accountId);
      upstreamIds.push(pair.upstreamModelId);
    }
    try {
      const result = await optionalModelMetadata(
        connection,
        client === connection ? undefined : client,
        async (optionalClient) => {
          const status = await probeMetadataTable('read', optionalClient);
          if (status !== 'available') return undefined;
          return optionalClient.query(
            `SELECT m.account_id, m.upstream_model_id, m.primary_modality, m.sub_modality,
                    m.input_modalities, m.output_modalities, m.supported_endpoints,
                    m.classification_source, m.observed_at_ms
             FROM self_service_model_metadata m
             JOIN unnest($1::text[], $2::text[]) AS k(account_id, upstream_model_id)
               ON m.account_id = k.account_id AND m.upstream_model_id = k.upstream_model_id`,
            [accountIds, upstreamIds],
          );
        },
      );
      if (!result || typeof result === 'string') return fresh;
      for (const raw of result.rows) {
        const row = selfServiceRow(raw);
        if (typeof row.account_id !== 'string' || typeof row.upstream_model_id !== 'string')
          continue;
        const parsed = parseMetadataRow(row);
        if (!parsed) continue;
        // Keep unbound chat metadata available for text classification only.
        if (
          parsed.modality === 'chat' &&
          (parsed.classificationSource !== 'provider' || parsed.googleInputOmitted) &&
          Array.isArray(row.supported_endpoints) &&
          !row.supported_endpoints.length
        )
          continue;
        const key = denialKey(row.account_id, row.upstream_model_id);
        const failedAt = failedVisionDenials.get(key);
        if (failedAt !== undefined) {
          if (!(Number(row.observed_at_ms) > failedAt)) continue;
          failedVisionDenials.delete(key);
        }
        const excluded = isExcludedNonChatLiveModelId(row.upstream_model_id);
        const keepParsed =
          !excluded || (parsed.classificationSource === 'provider' && parsed.modality !== 'chat');
        fresh.set(
          classificationKey(row.account_id, row.upstream_model_id),
          keepParsed ? parsed : classifyModelId(row.upstream_model_id),
        );
      }
    } catch {
      // Optional metadata failure degrades callers that require positive provider evidence.
    }
    return fresh;
  }

  function classifyModel(accountId: string, upstreamModelId: string): ModelClassification {
    const key = classificationKey(accountId, upstreamModelId);
    const cached = observedClassifications.get(key);
    const scope = accountScopes.get(accountId) ?? '';
    if (cached && cached.scope === scope) {
      const excluded = isExcludedNonChatLiveModelId(upstreamModelId);
      if (
        !excluded ||
        (cached.classification.classificationSource === 'provider' &&
          cached.classification.modality !== 'chat')
      ) {
        return cached.classification;
      }
    }
    if (cached) observedClassifications.delete(key);
    return classifyModelId(upstreamModelId, accountProviderKinds.get(accountId));
  }
  function projectModel(
    model: RegisteredModel,
    revision?: string,
    health?: RegisteredModelHealth,
  ): ProjectedRegisteredModel {
    const classification = classifyModel(model.accountId, model.upstreamModelId);
    const healthModality = projectHealthModality(classification, model.upstreamModelId);
    return {
      ...model,
      ...classification,
      healthModality,
      purpose: routerPurposeFor(healthModality),
      execution: modelExecutionEligibility(classification, model.enabled, model.upstreamModelId),
      health: health ?? emptyModelHealth(),
      ...(revision !== undefined ? { revision } : {}),
    };
  }
  /**
   * Strict chat write gate: only positively classified chat models can be stored,
   * activated or rebound. Legacy `allowUnclassified` confirmation cannot bypass it.
   */
  function requireWriteModality(
    accountId: string,
    upstreamModelId: string,
    _allowUnclassified?: boolean,
  ): boolean {
    const classification = classifyModel(accountId, upstreamModelId);
    if (!isModelChatEligible(classification, upstreamModelId))
      throw new SelfServiceError(400, 'model_modality_unsupported');
    return false;
  }
  async function audit(
    tx: MigrationTransaction,
    context: ProviderAccountAuditContext,
    operation: string,
    resource: string | null,
    outcome: string,
  ): Promise<bigint> {
    const result = await tx.query(
      'INSERT INTO self_service_management_audit(occurred_at_ms,request_id,actor_id,policy_versions,operation,resource_id,outcome) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING event_id::text AS event_id',
      [
        now(),
        context.requestId,
        context.actorId,
        JSON.stringify(context.policyVersions),
        operation,
        resource,
        outcome,
      ],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(503);
    return BigInt(updatedAtMsSchema.parse(selfServiceRow(result.rows[0]).event_id));
  }
  function versionStamp(eventId: bigint): string {
    const wall = BigInt(Math.max(0, Math.trunc(now())));
    const seqStamp = MODEL_VERSION_BASE + eventId;
    return (wall > seqStamp ? wall : seqStamp).toString();
  }
  async function listModels(
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<RegisteredModel[]> {
    const result = await client.query(
      'SELECT definition FROM self_service_registered_models ORDER BY model_id',
      [],
    );
    return result.rows.map((row) => registeredModelSchema.parse(selfServiceRow(row).definition));
  }
  async function readRegisteredModel(
    modelId: string,
    client: Pick<MigrationTransaction, 'query'> = connection,
    forUpdate = false,
  ) {
    const result = await client.query(
      `SELECT definition, updated_at_ms::text AS updated_at_ms FROM self_service_registered_models WHERE model_id=$1${forUpdate ? ' FOR UPDATE' : ''}`,
      [modelId],
    );
    if (result.rows.length === 0) return undefined;
    if (result.rows.length !== 1) throw new SelfServiceError(503);
    const parsed = selfServiceRow(result.rows[0]);
    const model = registeredModelSchema.parse(parsed.definition);
    const updatedAtMs = updatedAtMsSchema.parse(parsed.updated_at_ms);
    return {
      model,
      revision: computeModelRevision(model, updatedAtMs),
      rawDefinition: parsed.definition,
      updatedAtMs,
    };
  }
  async function healthMapFor(
    models: readonly RegisteredModel[],
    client: Pick<MigrationTransaction, 'query'> = connection,
  ) {
    const status = await probeModelHealthStorage(client, 'read');
    if (status !== 'available') return { status, map: undefined };
    const accountIds = [...new Set(models.map((model) => model.accountId))];
    if (!accountIds.length) return { status, map: new Map<string, ModelHealthRecord>() };
    try {
      return { status, map: await createModelHealthStore(client).getHealthMap(accountIds) };
    } catch {
      return { status: 'unavailable' as const, map: undefined };
    }
  }
  async function healthForModel(
    model: RegisteredModel,
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<RegisteredModelHealth> {
    const { map } = await healthMapFor([model], client);
    return projectModelHealth(map?.get(modelHealthKeyFor(model.accountId, model.upstreamModelId)));
  }
  async function listProjectedModelsWithHealth(
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<{
    readonly data: ProjectedRegisteredModel[];
    readonly healthStorage: HealthStorageStatus;
  }> {
    const result = await client.query(
      'SELECT definition, updated_at_ms::text AS updated_at_ms FROM self_service_registered_models ORDER BY model_id',
      [],
    );
    const entries = result.rows.map((row) => {
      const parsed = selfServiceRow(row);
      const model = registeredModelSchema.parse(parsed.definition);
      const updatedAtMs = updatedAtMsSchema.parse(parsed.updated_at_ms);
      return { model, revision: computeModelRevision(model, updatedAtMs) };
    });
    await loadClassifications(
      entries.map((entry) => entry.model),
      client,
    );
    const health = await healthMapFor(
      entries.map((entry) => entry.model),
      client,
    );
    return {
      data: entries.map(({ model, revision }) =>
        projectModel(
          model,
          revision,
          health.map
            ? projectModelHealth(
                health.map.get(modelHealthKeyFor(model.accountId, model.upstreamModelId)),
              )
            : undefined,
        ),
      ),
      healthStorage: health.status,
    };
  }
  async function listProjectedModels(
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<ProjectedRegisteredModel[]> {
    return (await listProjectedModelsWithHealth(client)).data;
  }
  /** Keyset pages keep even maximum-width definitions comfortably below 1 MiB. */
  async function listModelPage(search: URLSearchParams) {
    const allowed = new Set(['pageSize', 'after', 'search', 'accountId', 'enabled', 'modality']);
    if ([...search.keys()].some((key) => !allowed.has(key) || search.getAll(key).length !== 1))
      throw new SelfServiceError(400);
    const size = search.get('pageSize') ?? '100';
    const after = search.get('after') ?? '';
    const term = search.get('search') ?? '';
    const accountId = search.get('accountId') ?? '';
    const enabled = search.get('enabled');
    const modality = search.get('modality');
    if (
      !/^(?:[1-9]|[1-9][0-9]|100)$/u.test(size) ||
      (after !== '' && !id.safeParse(after).success) ||
      term.length > 256 ||
      /[\p{Cc}\p{Cf}]/u.test(term) ||
      (accountId !== '' && !id.safeParse(accountId).success) ||
      (enabled !== null && enabled !== 'true' && enabled !== 'false') ||
      (modality !== null && (!isModelModality(modality) || !visibleManagedModality(modality)))
    )
      throw new SelfServiceError(400);
    const inventory = await connection.query(
      'SELECT count(*)::int AS total FROM self_service_registered_models',
      [],
    );
    const inventoryCount = z
      .number()
      .int()
      .nonnegative()
      .parse(selfServiceRow(inventory.rows[0]).total);
    const pageLimit = Number(size);
    const sqlLimit = MODEL_LIMIT;
    const result = await connection.query(
      `SELECT definition, updated_at_ms::text AS updated_at_ms FROM self_service_registered_models
       WHERE model_id > $1 AND ($2 = '' OR account_id = $2)
       AND ($3 = '' OR strpos(lower(model_id || ' ' || coalesce(definition->>'displayName','') || ' ' || coalesce(definition->>'upstreamModelId','')),lower($3)) > 0)
       AND ($4::boolean IS NULL OR (definition->>'enabled')::boolean = $4::boolean)
       ORDER BY model_id LIMIT $5`,
      [after, accountId, term, enabled, sqlLimit],
    );
    const parsedRows = result.rows.map((row) => {
      const parsed = selfServiceRow(row);
      const model = registeredModelSchema.parse(parsed.definition);
      const updatedAtMs = updatedAtMsSchema.parse(parsed.updated_at_ms);
      return { model, revision: computeModelRevision(model, updatedAtMs) };
    });
    await loadClassifications(
      parsedRows.map((entry) => entry.model),
      connection,
    );
    const matched: typeof parsedRows = [];
    const suppressedModelIds: string[] = [];
    for (const entry of parsedRows) {
      const classification = classifyModel(entry.model.accountId, entry.model.upstreamModelId);
      const globallyVisible =
        classification.modality === 'embeddings' ||
        isModelChatEligible(classification, entry.model.upstreamModelId);
      if (!globallyVisible) suppressedModelIds.push(entry.model.id);
      // Suppressed legacy non-chat/unknown rows never consume paged slots or counts.
      if (modality === 'embeddings') {
        if (classification.modality !== 'embeddings') continue;
      } else if (modality === 'chat') {
        if (!isModelChatEligible(classification, entry.model.upstreamModelId)) continue;
      } else if (!globallyVisible) {
        continue;
      }
      matched.push(entry);
      if (matched.length > pageLimit) break;
    }
    const entries = matched.slice(0, pageLimit);
    const health = await healthMapFor(
      entries.map((entry) => entry.model),
      connection,
    );
    const data = entries.map(({ model, revision }) =>
      projectModel(
        model,
        revision,
        health.map
          ? projectModelHealth(
              health.map.get(modelHealthKeyFor(model.accountId, model.upstreamModelId)),
            )
          : undefined,
      ),
    );
    return {
      object: 'list',
      data,
      ...(matched.length > data.length ? { next: data.at(-1)?.id } : {}),
      limit: MODEL_LIMIT,
      inventoryCount,
      suppressedModelIds,
      healthStorage: health.status,
    };
  }
  async function listRouters(client: Pick<MigrationTransaction, 'query'> = connection) {
    const result = await client.query(
      'SELECT generation::text,routers,ARRAY(SELECT model_id FROM self_service_registered_models) AS model_ids FROM self_service_router_configuration WHERE singleton=true',
      [],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(503);
    const row = selfServiceRow(result.rows[0]);
    return {
      generation: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(row.generation),
      routers: readStoredRouters(row.routers, z.array(z.string()).parse(row.model_ids)),
    };
  }
  async function lock(tx: MigrationTransaction) {
    await tx.query(PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL, []);
    await tx.query(
      'SELECT singleton FROM self_service_router_configuration WHERE singleton=true FOR UPDATE',
      [],
    );
  }
  async function isClosedStoredAccount(
    accountId: string,
    client: Pick<MigrationTransaction, 'query'>,
  ): Promise<boolean> {
    const result = await client.query(
      'SELECT provider_kind,origin FROM management_provider_accounts WHERE account_id=$1',
      [accountId],
    );
    if (result.rows.length === 0) return false;
    if (result.rows.length !== 1) throw new SelfServiceError(503);
    const row = selfServiceRow(result.rows[0]);
    return isClosedProviderIdentity(row.provider_kind, row.origin);
  }
  async function requireAccount(
    accountId: string,
    client: Pick<MigrationTransaction, 'query'> = connection,
  ) {
    const result = await client.query(
      `SELECT account_id,provider_kind,auth_mechanism,origin,enabled,credential_ref,
        credential_configured,cooldown_until_ms,quota_unit,quota_limit,quota_reset_policy,
        credential_updated_at_ms::text AS credential_updated_at_ms,
        updated_at_ms::text AS updated_at_ms
       FROM management_provider_accounts WHERE account_id=$1`,
      [accountId],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(404, 'account_not_found');
    const row = selfServiceRow(result.rows[0]);
    if (
      isRetiredProviderKind(row.provider_kind) ||
      isClosedProviderKind(row.provider_kind) ||
      isKnownRetiredDestination(row.origin)
    )
      throw new SelfServiceError(400, 'account_provider_retired');
    if (row.enabled !== true) throw new SelfServiceError(400, 'account_disabled');
    if (typeof row.origin !== 'string' || !isSafePublicHttpsOrigin(row.origin))
      throw new SelfServiceError(400, 'account_origin_unsupported');
    if (typeof row.credential_ref !== 'string' || !row.credential_ref)
      throw new SelfServiceError(400, 'account_credential_missing');
    const providerKind = String(row.provider_kind);
    setAccountIdentity(
      accountId,
      providerKind,
      accountScope(providerKind, row.credential_ref, row.credential_updated_at_ms),
    );
    const catalog = getProviderCatalogEntry(providerKind);
    const dialect = selfServiceDialect(providerKind);
    if (!catalog) throw new SelfServiceError(400, 'account_provider_retired');
    if (!dialect) throw new SelfServiceError(400, 'account_protocol_unsupported');
    if (row.origin !== catalog.defaultOrigin)
      throw new SelfServiceError(400, 'account_origin_unsupported');
    if (
      row.credential_configured !== true &&
      (row.credential_configured !== false || !catalog.keylessAllowed)
    )
      throw new SelfServiceError(400, 'account_credential_missing');
    if (!supportsStaticCredential(dialect, catalog.authMechanism, String(row.auth_mechanism)))
      throw new SelfServiceError(400, 'account_auth_unsupported');
    try {
      capturePublicEndpointTarget({ origin: row.origin, path: '/v1/chat/completions' });
    } catch {
      throw new SelfServiceError(400, 'account_origin_unsupported');
    }
    if (
      row.cooldown_until_ms !== null &&
      row.cooldown_until_ms !== undefined &&
      Number(row.cooldown_until_ms) > now()
    )
      throw new SelfServiceError(400, 'account_cooldown');
    const credentialUpdatedAtMs =
      row.credential_updated_at_ms === null || row.credential_updated_at_ms === undefined
        ? null
        : Number(row.credential_updated_at_ms);
    const updatedAtMs = Number(row.updated_at_ms);
    if (
      (credentialUpdatedAtMs !== null &&
        (!Number.isSafeInteger(credentialUpdatedAtMs) || credentialUpdatedAtMs < 0)) ||
      !Number.isSafeInteger(updatedAtMs) ||
      updatedAtMs < 0
    )
      throw new SelfServiceError(503);
    return {
      id: accountId,
      providerKind,
      dialect,
      defaultBasePath: dialect === 'openai' ? catalog.apiBasePath : '/v1',
      origin: String(row.origin),
      credentialRef: row.credential_ref,
      credentialUpdatedAtMs,
      updatedAtMs,
      keyless: row.credential_configured === false,
      quotaUnit: row.quota_unit as string | null,
      quotaLimit: row.quota_limit === null ? null : Number(row.quota_limit),
      quotaResetPolicy: row.quota_reset_policy as string | null,
    };
  }
  async function account(
    accountId: string,
    client: Pick<MigrationTransaction, 'query'> = connection,
  ) {
    try {
      return await requireAccount(accountId, client);
    } catch (error) {
      if (error instanceof SelfServiceError && error.status !== 503) return undefined;
      throw error;
    }
  }
  async function listAccountEligibility() {
    const result = await connection.query(
      'SELECT account_id FROM management_provider_accounts ORDER BY account_id',
      [],
    );
    return Promise.all(
      result.rows.map(async (value) => {
        const accountId = z.string().parse(selfServiceRow(value).account_id);
        try {
          const found = await requireAccount(accountId);
          return {
            accountId,
            eligible: true as const,
            // Other protocols have one fixed path that no definition can change.
            ...(found.dialect === 'openai'
              ? {
                  basePath: isFreeCatalogOnlyProviderKind(found.providerKind)
                    ? (verifiedFreeProviderBasePath(found.providerKind) ?? found.defaultBasePath)
                    : found.defaultBasePath,
                }
              : {}),
            // Calls stay refused until the administrator sets a limit that can be enforced.
            ...(found.quotaLimit !== null && isUnmeasurableQuota(found.quotaUnit)
              ? { notice: 'account_quota_unmeasurable' as const }
              : {}),
          };
        } catch (error) {
          if (!(error instanceof SelfServiceError) || error.status === 503) throw error;
          return { accountId, eligible: false as const, reason: error.code };
        }
      }),
    );
  }
  async function collision(tx: MigrationTransaction, aliases: string[]) {
    if (!aliases.length) return;
    const result = await tx.query(
      'SELECT alias FROM catalog_models WHERE alias=ANY($1::text[]) LIMIT 1',
      [aliases],
    );
    const owned = await tx.query(
      'SELECT r.configuration FROM owned_configuration_publication p JOIN owned_configuration_revisions r ON r.revision_id=p.revision_id WHERE p.singleton=true',
      [],
    );
    const staticRegistry = ports.loadStaticRegistry
      ? discoverApprovedConfigurationRegistry(await ports.loadStaticRegistry(tx))
      : undefined;
    if (
      result.rows.length ||
      staticRegistry?.mappings.some((m) => aliases.includes(m.alias)) ||
      owned.rows.some((r) => {
        const config = selfServiceRow(selfServiceRow(r).configuration);
        return (
          Array.isArray(config.routes) &&
          config.routes.some((route) => aliases.includes(String(selfServiceRow(route).alias)))
        );
      })
    )
      throw new SelfServiceError(409);
  }
  function requireFinalProvider(model: WrittenModel, account: { readonly dialect: string }) {
    if ((account.dialect === 'openrouter') !== (model.providerSlug !== undefined))
      throw new SelfServiceError(400, 'final_provider_required');
  }
  async function putModel(
    tx: MigrationTransaction,
    model: RegisteredModel,
    eventId: bigint,
  ): Promise<string> {
    const stored = registeredModelSchema.parse(model);
    const result = await tx.query(
      `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
       VALUES($1,$2,$3::jsonb,$4::bigint)
       ON CONFLICT(model_id) DO UPDATE SET
         account_id=EXCLUDED.account_id,
         definition=EXCLUDED.definition,
         updated_at_ms=GREATEST(EXCLUDED.updated_at_ms, self_service_registered_models.updated_at_ms + 1)
       RETURNING updated_at_ms::text AS updated_at_ms`,
      [stored.id, stored.accountId, JSON.stringify(stored), versionStamp(eventId)],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(503);
    const updatedAtMs = updatedAtMsSchema.parse(selfServiceRow(result.rows[0]).updated_at_ms);
    return computeModelRevision(stored, updatedAtMs);
  }
  /** Read-only recommendations over raw inventory; preferences do not rewrite observations. */
  async function readDiscoveryPreference(accountId: string) {
    if (!id.safeParse(accountId).success) throw new SelfServiceError(400);
    // Preferences describe an existing account, not its present execution readiness. In particular,
    // recovery must work during cooldown without resolving credentials or admitting discovery.
    const result = await connection.query(
      'SELECT provider_kind, origin FROM management_provider_accounts WHERE account_id=$1',
      [accountId],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(404, 'account_not_found');
    const row = selfServiceRow(result.rows[0]);
    if (typeof row.provider_kind !== 'string' || typeof row.origin !== 'string')
      throw new SelfServiceError(503);
    return {
      policy: await readDiscoveryPolicy(connection, {
        id: accountId,
        providerKind: row.provider_kind,
        origin: row.origin,
      }),
    };
  }
  async function discoveryCandidates(
    accountId: string,
    entries: readonly (CatalogEntry | { readonly id: string })[],
  ) {
    const account = await requireAccount(accountId);
    const policy = await readDiscoveryPolicy(connection, account);
    const freeOnly = isFreeCatalogOnlyProviderKind(account.providerKind);
    const classifiedEntries = entries.flatMap((entry) => {
      if (!('modality' in entry)) return [];
      const withEvidence = applyProviderChatEvidence(
        entry as unknown as ModelClassification,
        account.providerKind,
        entry.id,
      );
      const { chat: _oldChat, modality: _oldModality, ...rest } = entry;
      const modality = withEvidence.modality;
      const normalized: CatalogEntry = {
        ...(rest as Omit<
          CatalogEntry,
          'modality' | 'subModality' | 'supportedEndpoints' | 'classificationSource'
        >),
        id: entry.id,
        ...(modality === 'chat' ? {} : { chat: false as const }),
        modality,
        ...(withEvidence.subModality !== undefined
          ? { subModality: withEvidence.subModality }
          : {}),
        ...(withEvidence.inputModalities !== undefined
          ? { inputModalities: withEvidence.inputModalities }
          : {}),
        ...(withEvidence.outputModalities !== undefined
          ? { outputModalities: withEvidence.outputModalities }
          : {}),
        supportedEndpoints: withEvidence.supportedEndpoints,
        classificationSource: withEvidence.classificationSource,
      };
      // Chat-scoped discovery: non-chat/unknown entries are filtered before recommendation and cap.
      if (!isModelChatEligible(normalized, entry.id)) return [];
      return [normalized];
    });
    const eligibleEntries = freeOnly
      ? classifiedEntries.filter(
          (entry) =>
            verifiedFreeModelPath(account.providerKind, entry.id, entry.modality) !== undefined,
        )
      : classifiedEntries;
    const selected = new Set(
      selectDiscoveryCandidates(policy.effective, eligibleEntries).map((entry) => entry.id),
    );
    return {
      policy,
      data: classifiedEntries.map((entry) => {
        const basePath = freeOnly
          ? verifiedFreeModelPath(account.providerKind, entry.id, entry.modality)
          : undefined;
        return {
          ...entry,
          recommended: selected.has(entry.id),
          ...(basePath === undefined ? {} : { basePath }),
        };
      }),
    };
  }
  /** Add-only chat inventory refresh: discovery grants neither enablement nor router membership. */
  async function synchronizeModels(
    context: ProviderAccountAuditContext,
    accountId: string,
    entries: readonly (CatalogEntry | { readonly id: string; readonly chat?: boolean })[],
  ) {
    if (
      !id.safeParse(accountId).success ||
      entries.length > MODEL_LIMIT ||
      entries.some((entry) => !UPSTREAM_MODEL_ID.test(entry.id))
    )
      throw new SelfServiceError(400);
    await requireAccount(accountId);
    // Only a fresh provider fetch records evidence. Inventory may come from a stale cache.
    return durable.transaction(async (tx) => {
      await lock(tx);
      const account = await requireAccount(accountId, tx);
      const policy = await readDiscoveryPolicy(connection, account, tx);
      const freeOnly = isFreeCatalogOnlyProviderKind(account.providerKind);
      const eligibleEntries = entries.filter((entry) => {
        const classification =
          'modality' in entry
            ? applyProviderChatEvidence(entry, account.providerKind, entry.id)
            : classifyModel(accountId, entry.id);
        if (!isModelChatEligible(classification, entry.id)) return false;
        if (!freeOnly) return true;
        const modality = 'modality' in entry ? entry.modality : classification.modality;
        return verifiedFreeModelPath(account.providerKind, entry.id, modality) !== undefined;
      });
      const policyEntries =
        policy.effective === 'all'
          ? eligibleEntries
          : selectDiscoveryCandidates(
              policy.effective,
              eligibleEntries.filter((entry): entry is CatalogEntry => 'modality' in entry),
            );
      const selected = new Set(policyEntries.map((entry) => entry.id));
      const existing = await listModels(tx);
      const known = new Set(
        existing
          .filter((model) => model.accountId === accountId)
          .map((model) => model.upstreamModelId),
      );
      const added: RegisteredModel[] = [];
      for (const entry of entries) {
        if (!selected.has(entry.id)) continue;
        if (known.has(entry.id)) continue;
        const basePath = freeOnly
          ? verifiedFreeModelPath(account.providerKind, entry.id, 'chat')
          : account.defaultBasePath;
        if (basePath === undefined) continue;
        known.add(entry.id);
        const natural = `model/${accountId}/${entry.id.replace(/^@/u, '')}`;
        const modelId =
          natural.length <= 256
            ? natural
            : `model/discovered-${createHash('sha256')
                .update(JSON.stringify([accountId, entry.id]))
                .digest('hex')}`;
        added.push(
          registeredModelSchema.parse({
            id: modelId,
            accountId,
            upstreamModelId: entry.id,
            enabled: false,
            basePath,
          }),
        );
      }
      if (existing.length + added.length > MODEL_LIMIT)
        throw new SelfServiceError(409, 'model_limit_reached');
      const aliases = added.map((model) => model.id);
      const occupied = new Set([
        ...existing.map((model) => model.id),
        ...(await listRouters(tx)).routers.map((router) => router.id),
      ]);
      if (aliases.some((alias) => occupied.has(alias)) || new Set(aliases).size !== aliases.length)
        throw new SelfServiceError(409);
      await collision(tx, aliases);
      if (added.length) {
        const eventId = await audit(tx, context, 'models:discover', accountId, 'allowed');
        await tx.query(
          `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
           SELECT value->>'id',value->>'accountId',value,$2::bigint FROM jsonb_array_elements($1::jsonb)`,
          [JSON.stringify(added), versionStamp(eventId)],
        );
      }
      return { added: added.length };
    });
  }
  /** All or nothing: one invalid account, collision or binding leaves every model unchanged. */
  async function activate(
    context: ProviderAccountAuditContext,
    requested: WrittenModel[],
    allowUnclassified?: boolean,
  ) {
    const ids = requested.map((model) => model.id);
    if (new Set(ids).size !== ids.length) throw new SelfServiceError(400);
    return durable.transaction(async (tx) => {
      await lock(tx);
      await collision(tx, ids);
      const { routers } = await listRouters(tx);
      if (routers.some((router) => ids.includes(router.id))) throw new SelfServiceError(409);
      const existing = new Map((await listModels(tx)).map((model) => [model.id, model]));
      if (existing.size + ids.filter((modelId) => !existing.has(modelId)).length > MODEL_LIMIT)
        throw new SelfServiceError(409, 'model_limit_reached');
      await loadClassifications(
        requested.map((model) => ({
          accountId: model.accountId,
          upstreamModelId: model.upstreamModelId,
        })),
        tx,
        true,
      );
      const accounts = new Map<string, Awaited<ReturnType<typeof requireAccount>>>();
      for (const model of requested) {
        const saved = existing.get(model.id);
        if (
          saved &&
          (saved.accountId !== model.accountId || saved.upstreamModelId !== model.upstreamModelId)
        )
          throw new SelfServiceError(409);
        const next = {
          ...(saved ?? model),
          ...(!saved?.providerSlug && model.providerSlug
            ? { providerSlug: model.providerSlug }
            : {}),
          enabled: true,
        };
        const account = accounts.get(next.accountId) ?? (await requireAccount(next.accountId, tx));
        accounts.set(next.accountId, account);
        if (
          saved &&
          isFreeCatalogOnlyProviderKind(account.providerKind) &&
          model.basePath !== undefined &&
          model.basePath !== saved.basePath
        )
          throw new SelfServiceError(400);
        if (
          !isAllowedCatalogModel(
            account.providerKind,
            next.upstreamModelId,
            next.basePath ?? account.defaultBasePath,
          )
        )
          throw new SelfServiceError(400);
        requireFinalProvider(next, account);
        const confirmed = requireWriteModality(
          next.accountId,
          next.upstreamModelId,
          allowUnclassified,
        );
        const chatOptIn = confirmed ? true : saved?.chatOptIn === true ? true : undefined;
        const eventId = await audit(
          tx,
          context,
          confirmed ? 'model:unclassified:activate' : 'model:activate',
          next.id,
          'allowed',
        );
        await putModel(
          tx,
          {
            ...next,
            basePath: next.basePath ?? account.defaultBasePath,
            ...(chatOptIn ? { chatOptIn: true as const } : {}),
          },
          eventId,
        );
      }
      return { ids };
    });
  }
  async function deactivate(context: ProviderAccountAuditContext, ids: string[]) {
    if (new Set(ids).size !== ids.length) throw new SelfServiceError(400);
    return durable.transaction(async (tx) => {
      await lock(tx);
      const existing = new Map((await listModels(tx)).map((model) => [model.id, model]));
      for (const modelId of ids) {
        const model = existing.get(modelId);
        if (!model) throw new SelfServiceError(404);
        const eventId = await audit(tx, context, 'model:deactivate', modelId, 'allowed');
        const { chatOptIn: _chatOptIn, ...withoutOptIn } = model;
        await putModel(tx, { ...withoutOptIn, enabled: false }, eventId);
      }
      return { ids };
    });
  }
  /** A ranked model stays: removing it would leave a router that can no longer be saved. */
  function requireUnranked(routers: readonly RouterModel[], ids: readonly string[]) {
    if (routers.some((router) => router.candidates.some((entry) => ids.includes(entry.modelId))))
      throw new SelfServiceError(409, 'model_in_router');
  }
  async function remove(context: ProviderAccountAuditContext, ids: string[]) {
    if (new Set(ids).size !== ids.length) throw new SelfServiceError(400);
    return durable.transaction(async (tx) => {
      // Router saves take the same lock, so no model can be ranked while it is being removed.
      await lock(tx);
      requireUnranked((await listRouters(tx)).routers, ids);
      const removed = await tx.query(
        'DELETE FROM self_service_registered_models WHERE model_id=ANY($1::text[]) RETURNING model_id',
        [ids],
      );
      if (removed.rows.length !== ids.length) throw new SelfServiceError(404);
      for (const modelId of ids) await audit(tx, context, 'model:remove', modelId, 'allowed');
      return { ids };
    });
  }
  async function writeModel(context: ProviderAccountAuditContext, input: unknown) {
    const parsed = writeSchema.safeParse(input);
    if (!parsed.success) throw new SelfServiceError(400);
    const mutation = parsed.data;
    if (mutation.action === 'discovery-policy') {
      return durable.transaction(async (tx) => {
        await lock(tx);
        try {
          await writeDiscoveryPolicy(tx, mutation.accountId, mutation.policy, now());
        } catch (error) {
          if (error instanceof DiscoveryPolicyAccountError) {
            if (error.reason === 'not_found') throw new SelfServiceError(404, 'account_not_found');
            if (error.reason === 'origin_unsupported')
              throw new SelfServiceError(400, 'account_origin_unsupported');
            throw new SelfServiceError(400, 'account_provider_retired');
          }
          throw error;
        }
        await audit(tx, context, 'discovery-policy:write', mutation.accountId, 'allowed');
        return { accountId: mutation.accountId, policy: mutation.policy };
      });
    }
    if (mutation.action === 'activate')
      return activate(context, mutation.models, mutation.allowUnclassified);
    if (mutation.action === 'deactivate') return deactivate(context, mutation.ids);
    if (mutation.action === 'remove') return remove(context, mutation.ids);
    const modelId = 'model' in mutation ? mutation.model.id : mutation.id;
    return durable.transaction(async (tx) => {
      await lock(tx);
      const revoking =
        mutation.action === 'delete' || (mutation.action === 'set-enabled' && !mutation.enabled);
      if (!revoking) await collision(tx, [modelId]);
      const routers = await listRouters(tx);
      if (!revoking && routers.routers.some((r) => r.id === modelId))
        throw new SelfServiceError(409);
      const models = await listModels(tx);
      const existing = models.find((m) => m.id === modelId);
      if (mutation.action === 'create' && existing) throw new SelfServiceError(409);
      if (mutation.action === 'create' && models.length >= MODEL_LIMIT)
        throw new SelfServiceError(409, 'model_limit_reached');
      if (mutation.action !== 'create' && !existing) throw new SelfServiceError(404);
      let lockedRow:
        | {
            readonly model: RegisteredModel;
            readonly rawDefinition: unknown;
            readonly updatedAtMs: string;
            readonly revision: string;
          }
        | undefined;
      if (mutation.action === 'update') {
        const currentRow = await tx.query(
          'SELECT definition, updated_at_ms::text AS updated_at_ms FROM self_service_registered_models WHERE model_id=$1 FOR UPDATE',
          [modelId],
        );
        if (currentRow.rows.length === 0) throw new SelfServiceError(404);
        if (currentRow.rows.length !== 1) throw new SelfServiceError(503);
        const raw = selfServiceRow(currentRow.rows[0]);
        const parsedModel = registeredModelSchema.parse(raw.definition);
        const updatedAtMs = updatedAtMsSchema.parse(raw.updated_at_ms);
        lockedRow = {
          model: parsedModel,
          rawDefinition: raw.definition,
          updatedAtMs,
          revision: computeModelRevision(parsedModel, updatedAtMs),
        };
        if (
          mutation.expectedRevision !== undefined &&
          !sameModelRevision(lockedRow.revision, mutation.expectedRevision)
        ) {
          await loadClassifications(
            [
              {
                accountId: lockedRow.model.accountId,
                upstreamModelId: lockedRow.model.upstreamModelId,
              },
            ],
            tx,
            true,
          );
          throw new SelfServiceError(409, 'model_revision_conflict', {
            current: projectModel(lockedRow.model, lockedRow.revision),
          });
        }
      }
      const pairsToLoad = [
        ...('model' in mutation
          ? [
              {
                accountId: mutation.model.accountId,
                upstreamModelId: mutation.model.upstreamModelId,
              },
            ]
          : []),
        ...(existing
          ? [{ accountId: existing.accountId, upstreamModelId: existing.upstreamModelId }]
          : []),
      ];
      await loadClassifications(pairsToLoad, tx, true);
      let written: RegisteredModel | undefined;
      let confirmedUnclassified = false;
      if ('model' in mutation) {
        const editingClosed =
          mutation.action === 'update' &&
          existing !== undefined &&
          (await isClosedStoredAccount(existing.accountId, tx));
        if (editingClosed && existing) {
          const basePath = mutation.model.basePath ?? existing.basePath;
          const sameBinding =
            basePath === existing.basePath &&
            (['accountId', 'upstreamModelId', 'providerSlug'] as const).every(
              (key) => existing[key] === mutation.model[key],
            );
          const sameCapabilities =
            new Set(existing.capabilities).size === new Set(mutation.model.capabilities).size &&
            existing.capabilities.every((capability) =>
              mutation.model.capabilities.includes(capability),
            );
          if (!sameBinding || !sameCapabilities || (!existing.enabled && mutation.model.enabled))
            throw new SelfServiceError(400, 'account_provider_retired');
          // Stored settings are not runtime authority; execution still uses requireAccount.
          written = {
            ...mutation.model,
            basePath,
            ...(mutation.model.enabled && existing.chatOptIn === true
              ? { chatOptIn: true as const }
              : {}),
          };
        } else {
          const account = await requireAccount(mutation.model.accountId, tx);
          requireFinalProvider(mutation.model, account);
          const rebinding =
            mutation.action === 'update' &&
            (mutation.model.accountId !== existing?.accountId ||
              mutation.model.upstreamModelId !== existing?.upstreamModelId);
          const sameBindingUpdate =
            mutation.action === 'update' && existing !== undefined && !rebinding;
          const enablingTransition =
            mutation.action === 'update' && existing?.enabled === false && mutation.model.enabled;
          const effectiveBasePath = mutation.model.basePath ?? account.defaultBasePath;
          const pathChanged =
            mutation.action === 'update' &&
            existing !== undefined &&
            effectiveBasePath !== existing.basePath;
          if (mutation.action === 'create' || rebinding || enablingTransition) {
            if (
              !isAllowedCatalogModel(
                account.providerKind,
                mutation.model.upstreamModelId,
                effectiveBasePath,
              )
            )
              throw new SelfServiceError(400);
            confirmedUnclassified = requireWriteModality(
              mutation.model.accountId,
              mutation.model.upstreamModelId,
              mutation.allowUnclassified,
            );
          } else if (pathChanged) {
            if (
              !isAllowedCatalogModel(
                account.providerKind,
                mutation.model.upstreamModelId,
                effectiveBasePath,
              )
            )
              throw new SelfServiceError(400);
            if (
              mutation.model.enabled &&
              !isModelChatEligible(
                classifyModel(mutation.model.accountId, mutation.model.upstreamModelId),
                mutation.model.upstreamModelId,
              )
            )
              throw new SelfServiceError(400, 'model_modality_unsupported');
          } else if (mutation.model.enabled) {
            // Strict gate also applies to settings edits on already-enabled legacy rows.
            if (
              !isModelChatEligible(
                classifyModel(mutation.model.accountId, mutation.model.upstreamModelId),
                mutation.model.upstreamModelId,
              )
            )
              throw new SelfServiceError(400, 'model_modality_unsupported');
          }
          const chatOptIn =
            mutation.model.enabled &&
            (confirmedUnclassified || (sameBindingUpdate && existing.chatOptIn === true));
          written = {
            ...mutation.model,
            basePath: effectiveBasePath,
            ...(chatOptIn ? { chatOptIn: true as const } : {}),
          };
        }
      }
      let nextRevision: string | undefined;
      if (mutation.action === 'delete') {
        requireUnranked(routers.routers, [modelId]);
        await tx.query('DELETE FROM self_service_registered_models WHERE model_id=$1', [modelId]);
        await audit(
          tx,
          context,
          confirmedUnclassified
            ? `model:unclassified:${mutation.action}`
            : `model:${mutation.action}`,
          modelId,
          'allowed',
        );
      } else {
        let model =
          written ??
          registeredModelSchema.parse({
            ...existing,
            ...('enabled' in mutation ? { enabled: mutation.enabled } : {}),
          });
        if (mutation.action === 'set-enabled') {
          const { chatOptIn: _existingOptIn, ...withoutOptIn } = model;
          if (!mutation.enabled) {
            model = { ...withoutOptIn, enabled: false };
          } else {
            const unchangedClosed =
              existing?.enabled === true && (await isClosedStoredAccount(existing.accountId, tx));
            let chatOptIn = existing?.chatOptIn === true;
            if (!unchangedClosed) {
              const account = await requireAccount(model.accountId, tx);
              if (
                !isAllowedCatalogModel(account.providerKind, model.upstreamModelId, model.basePath)
              )
                throw new SelfServiceError(400);
              requireFinalProvider(model, account);
              confirmedUnclassified = requireWriteModality(
                model.accountId,
                model.upstreamModelId,
                mutation.allowUnclassified,
              );
              chatOptIn = confirmedUnclassified || chatOptIn;
            }
            model = {
              ...withoutOptIn,
              enabled: true,
              ...(chatOptIn ? { chatOptIn: true as const } : {}),
            };
          }
        } else if (model.enabled && mutation.action !== 'update') {
          const account = await requireAccount(model.accountId, tx);
          if (!isAllowedCatalogModel(account.providerKind, model.upstreamModelId, model.basePath))
            throw new SelfServiceError(400);
          requireFinalProvider(model, account);
        }
        const eventId = await audit(
          tx,
          context,
          confirmedUnclassified
            ? `model:unclassified:${mutation.action}`
            : `model:${mutation.action}`,
          modelId,
          'allowed',
        );
        if (mutation.action === 'update' && lockedRow) {
          const stored = registeredModelSchema.parse(model);
          const updated = await tx.query(
            `UPDATE self_service_registered_models
             SET account_id=$2,
                 definition=$3::jsonb,
                 updated_at_ms=GREATEST($4::bigint, updated_at_ms + 1)
             WHERE model_id=$1
               AND updated_at_ms=$5::bigint
               AND definition=$6::jsonb
             RETURNING updated_at_ms::text AS updated_at_ms`,
            [
              stored.id,
              stored.accountId,
              JSON.stringify(stored),
              versionStamp(eventId),
              lockedRow.updatedAtMs,
              JSON.stringify(lockedRow.rawDefinition),
            ],
          );
          if (updated.rows.length !== 1) {
            const reread = await tx.query(
              'SELECT definition, updated_at_ms::text AS updated_at_ms FROM self_service_registered_models WHERE model_id=$1',
              [modelId],
            );
            if (reread.rows.length !== 1) throw new SelfServiceError(404);
            const raw = selfServiceRow(reread.rows[0]);
            const parsedModel = registeredModelSchema.parse(raw.definition);
            const updatedAtMs = updatedAtMsSchema.parse(raw.updated_at_ms);
            const revision = computeModelRevision(parsedModel, updatedAtMs);
            await loadClassifications(
              [{ accountId: parsedModel.accountId, upstreamModelId: parsedModel.upstreamModelId }],
              tx,
              true,
            );
            throw new SelfServiceError(409, 'model_revision_conflict', {
              current: projectModel(parsedModel, revision),
            });
          }
          const updatedAtMs = updatedAtMsSchema.parse(
            selfServiceRow(updated.rows[0]).updated_at_ms,
          );
          nextRevision = computeModelRevision(stored, updatedAtMs);
        } else {
          nextRevision = await putModel(tx, model, eventId);
        }
      }
      return nextRevision !== undefined ? { id: modelId, revision: nextRevision } : { id: modelId };
    });
  }
  async function conflictCurrent(
    current: { readonly model: RegisteredModel; readonly revision: string },
    tx: MigrationTransaction,
  ) {
    await loadClassifications([current.model], tx, true);
    return projectModel(current.model, current.revision, await healthForModel(current.model, tx));
  }
  async function resetModelHealth(context: ProviderAccountAuditContext, input: unknown) {
    const parsed = healthMutationSchema.safeParse(input);
    if (!parsed.success) throw new SelfServiceError(400);
    if ((await probeModelHealthStorage(connection, 'reset')) !== 'available')
      throw new SelfServiceError(503);
    return durable.transaction(async (tx) => {
      const current = await readRegisteredModel(parsed.data.id, tx, true);
      if (!current) throw new SelfServiceError(404);
      if (!sameModelRevision(current.revision, parsed.data.expectedRevision)) {
        throw new SelfServiceError(409, 'model_revision_conflict', {
          current: await conflictCurrent(current, tx),
        });
      }
      const record = await createModelHealthStore(tx).resetHealth(
        current.model.accountId,
        current.model.upstreamModelId,
        now(),
      );
      await audit(tx, context, 'registered-models-reset-health', parsed.data.id, 'allowed');
      return { id: parsed.data.id, health: projectModelHealth(record) };
    });
  }
  async function setModelChatOptIn(_context: ProviderAccountAuditContext, input: unknown) {
    const parsed = chatOptInMutationSchema.safeParse(input);
    if (!parsed.success) throw new SelfServiceError(400);
    // Strict chat gate: legacy chat-opt-in confirmation is closed and cannot bypass classification.
    throw new SelfServiceError(400, 'model_modality_unsupported');
  }
  async function saveRouters(
    context: ProviderAccountAuditContext,
    input: unknown,
  ): Promise<{ readonly generation: number; readonly routers: RouterModel[] }> {
    const parsed = saveSchema.safeParse(input);
    if (!parsed.success) throw new SelfServiceError(400);
    const { expectedGeneration } = parsed.data;
    return durable.transaction(async (tx) => {
      await lock(tx);
      const current = await listRouters(tx);
      if (current.generation !== expectedGeneration) throw new SelfServiceError(409);
      const previousById = new Map(current.routers.map((router) => [router.id, router]));
      // Old editors omit purpose: preserve a stored non-chat router purpose rather than
      // silently rewriting it to chat. New routers default to chat.
      const routers = parsed.data.routers.map((router) =>
        routerModelSchema.parse({
          ...router,
          purpose: router.purpose ?? previousById.get(router.id)?.purpose ?? 'chat',
        }),
      );
      // Editors include defaults and regenerate ranked priorities. Reserve their widest legal
      // priority and generation spellings so every accepted set remains editable on reread.
      const editable = {
        expectedGeneration: Number.MAX_SAFE_INTEGER,
        routers: routers.map((router) => ({
          ...router,
          candidates: router.candidates.map((candidate) => ({ ...candidate, priority: 8191 })),
        })),
      };
      if (Buffer.byteLength(JSON.stringify(editable)) > ROUTER_MODELS_MAX_BYTES)
        throw new SelfServiceError(400, 'router_payload_too_large');
      const models = await listModels(tx);
      const modelById = new Map<string, RegisteredModel>();
      for (const model of models) if (!modelById.has(model.id)) modelById.set(model.id, model);
      if (
        new Set(routers.map((r) => r.id)).size !== routers.length ||
        routers.some(
          (r) =>
            modelById.has(r.id) ||
            new Set(r.candidates.map((c) => c.modelId)).size !== r.candidates.length ||
            r.candidates.some((c) => !modelById.has(c.modelId)),
        )
      )
        throw new SelfServiceError(400);
      const validations: { readonly router: RouterModel; readonly target: RegisteredModel }[] = [];
      for (const router of routers) {
        const previous = previousById.get(router.id);
        const purposeChanged = previous?.purpose !== router.purpose;
        const previousCandidates = new Set(previous?.candidates.map((c) => c.modelId) ?? []);
        for (const candidate of router.candidates) {
          if (!purposeChanged && previousCandidates.has(candidate.modelId)) continue;
          const target = modelById.get(candidate.modelId);
          if (target) validations.push({ router, target });
        }
      }
      const validationTargets = [
        ...new Map(validations.map((entry) => [entry.target.id, entry.target])).values(),
      ];
      if (validationTargets.length) {
        const accounts = await tx.query(
          'SELECT account_id,provider_kind,origin FROM management_provider_accounts WHERE account_id=ANY($1::text[])',
          [[...new Set(validationTargets.map((target) => target.accountId))]],
        );
        const accountById = new Map<string, Record<string, unknown>>();
        for (const value of accounts.rows) {
          const account = selfServiceRow(value);
          if (typeof account.account_id !== 'string') continue;
          accountById.set(account.account_id, account);
        }
        for (const target of validationTargets) {
          const account = accountById.get(target.accountId);
          if (!account) throw new SelfServiceError(400, 'account_provider_retired');
          if (isClosedProviderIdentity(account.provider_kind, account.origin))
            throw new SelfServiceError(400, 'account_provider_retired');
          if (
            !isAllowedCatalogModel(
              String(account.provider_kind),
              target.upstreamModelId,
              target.basePath,
            )
          )
            throw new SelfServiceError(400);
        }
      }
      await loadClassifications(validationTargets, tx, true);
      // Validate additions and purpose changes per router. Existing same-purpose legacy
      // mismatches remain saveable/removable and are skipped at runtime.
      for (const { router, target } of validations) {
        const classification = classifyModel(target.accountId, target.upstreamModelId);
        if (router.purpose === 'chat') {
          if (!isModelChatEligible(classification, target.upstreamModelId))
            throw new SelfServiceError(400, 'model_modality_unsupported');
        } else {
          const purpose = routerPurposeFor(
            projectHealthModality(classification, target.upstreamModelId),
          );
          if (purpose !== router.purpose)
            throw new SelfServiceError(400, 'model_modality_unsupported');
        }
      }
      await collision(
        tx,
        routers.map((r) => r.id),
      );
      const updated = await tx.query(
        `UPDATE self_service_router_configuration
         SET generation=generation+1,routers=$1::jsonb
         WHERE singleton=true AND generation=$2::bigint
         RETURNING generation`,
        [JSON.stringify(routers), expectedGeneration],
      );
      if (updated.rows.length !== 1) throw new SelfServiceError(409);
      await audit(tx, context, 'routers:save', null, 'allowed');
      return { generation: expectedGeneration + 1, routers };
    });
  }
  async function registry(client: Pick<MigrationTransaction, 'query'> = connection) {
    const models = await listModels(client);
    await loadClassifications(models, client, client !== connection);
    const providers = new Map<
      string,
      { id: string; kind: 'openai'; origin: string; credentialRef: string }
    >();
    const mappings = [];
    for (const model of models) {
      if (!model.enabled) continue;
      if (
        !isModelChatEligible(
          classifyModel(model.accountId, model.upstreamModelId),
          model.upstreamModelId,
        )
      )
        continue;
      const provider = await account(model.accountId, client);
      // Attested route editing understands direct OpenAI-compatible destinations only.
      if (provider?.dialect !== 'openai') continue;
      if (!isAllowedCatalogModel(provider.providerKind, model.upstreamModelId, model.basePath))
        continue;
      providers.set(provider.id, {
        id: provider.id,
        origin: provider.origin,
        credentialRef: provider.credentialRef,
        kind: 'openai',
      });
      mappings.push({
        alias: model.id,
        transportProviderId: provider.id,
        providerId: provider.id,
        upstreamModelId: model.upstreamModelId,
        providerSlug: null,
        verified: true as const,
      });
    }
    return discoverApprovedConfigurationRegistry({
      version: 'self-service-v1',
      providers: [...providers.values()],
      mappings,
    });
  }
  async function mergeRegistry(staticInput: unknown, tx: MigrationTransaction) {
    const approved = discoverApprovedConfigurationRegistry(staticInput);
    const registered = await registry(tx);
    if (
      approved.providers.some((a) => registered.providers.some((b) => a.id === b.id)) ||
      approved.mappings.some((a) => registered.mappings.some((b) => a.alias === b.alias))
    )
      throw new SelfServiceError(409);
    return discoverApprovedConfigurationRegistry({
      ...approved,
      providers: [...approved.providers, ...registered.providers],
      mappings: [...approved.mappings, ...registered.mappings],
    });
  }
  return {
    listModels,
    listProjectedModels,
    listProjectedModelsWithHealth,
    readRegisteredModel,
    listModelPage,
    sharedMetadataStatus,
    recordClassifications,
    loadClassifications,
    readFreshClassifications,
    classifyModel,
    projectModel,
    synchronizeModels,
    discoveryCandidates,
    readDiscoveryPreference,
    listRouters,
    writeModel,
    resetModelHealth,
    setModelChatOptIn,
    saveRouters,
    registry,
    mergeRegistry,
    account,
    requireAccount,
    listAccountEligibility,
    audit: async (context: ProviderAccountAuditContext, operation: string, outcome: string) => {
      await durable.transaction((tx) => audit(tx, context, operation, null, outcome));
    },
  };
}
export type SelfServiceModels = ReturnType<typeof createSelfServiceModels>;
