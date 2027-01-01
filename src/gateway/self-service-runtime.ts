import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createPostgresGatewayAuditStore } from '../audit/postgres-gateway-audit.ts';
import { createPostgresIdentitySnapshotStore } from '../identity/postgres-snapshots.ts';
import { evaluate } from '../policy/evaluate.ts';
import { resolvePolicyAttachments } from '../policy/evaluate-attachments.ts';
import {
  assertExecutableProviderDestination,
  isExecutableProviderDestination,
} from '../providers/destination-policy.ts';
import {
  buildGoogleCacheCreateBody,
  type ChatCompletion,
  createDirectChatInvoker,
  type DirectProviderRegistration,
  googleCacheContinuationRequest,
  isDirectRequestCompatible,
  isExplicitHardQuotaOrPaymentBody,
} from '../providers/direct-chat.ts';
import { parseDiscoveryJson } from '../providers/discovery-policy.ts';
import {
  DEFAULT_GOOGLE_CACHED_CONTENT_TTL_SECONDS,
  GOOGLE_CACHED_CONTENT_ORIGIN,
  GOOGLE_CACHED_CONTENT_PATH,
  MAX_GOOGLE_CACHED_CONTENT_SCOPES,
  snapshotGoogleCacheOptions,
  validGoogleCachedContentHandle,
} from '../providers/google-cached-content.ts';
import {
  type CatalogEntry,
  parseModelCatalog,
  UPSTREAM_MODEL_ID,
} from '../providers/model-catalog-response.ts';
import {
  chatFallbackTier,
  isModelChatEligible,
  type ModelClassification,
} from '../providers/model-modality.ts';
import { EMBEDDING_ALIAS } from '../providers/openai-embeddings.ts';
import { OpenRouterChatFailure } from '../providers/openrouter-chat.ts';
import {
  isFreeCatalogOnlyProviderKind,
  isVerifiedFreeModelPair,
} from '../providers/provider-catalog.ts';
import {
  bindAdapterRequest,
  type HttpsRequestPort,
  MAX_CATALOG_BYTES,
  type ProviderAddressResolver,
  PublicEndpointUnavailable,
  resolvePublicEndpoint,
  sendPinnedJson,
} from '../providers/public-endpoint-network.ts';
import { parseQuotaObservations } from '../providers/quota-observation.ts';
import { resolveVisionSupport } from '../providers/reviewed-vision-catalog.ts';
import { chatRequest, listRequest } from '../providers/self-service-dialect.ts';
import {
  type CacheWarmHandleScope,
  type CacheWarmScope,
  createCacheWarmStore,
} from '../routing/cache-affinity.ts';
import { classifyRoutingFailure } from '../routing/failure-disposition.ts';
import {
  type AttemptAbortCause,
  DirectProviderFailure,
  type SoftCooldownObservation,
} from '../routing/invoke-jev-managed-route.ts';
import {
  buildJevRequestState,
  isToolContinuationRequest,
  type JevOptionEvidence,
} from '../routing/jev-request-state.ts';
import {
  appendRollingAttempt,
  bucketContextDemand,
  bucketOutputDemand,
  bucketVisionSupport,
  buildJevSelectionRow,
  classifyRoutingPrompt,
  compareJevSelectionRows,
  compareJevSelectionRowsWithRolling,
  evaluateCandidateTierAndLanguage,
  type JevSelectionRow,
  type RollingAttemptOutcome,
  type RollingAttemptSample,
  type RollingReliabilitySummary,
  type RoutingPromptClassification,
  requestUsesReasoning,
  selectJevTask,
  summarizeRollingReliability,
} from '../routing/jev-selection-evidence.ts';
import {
  classifyModelHealthFailure,
  isCooldownActive,
  isHealthSelectable,
} from '../routing/model-health-policy.ts';
import { invokeOwnedRoute } from '../routing/owned-route.ts';
import type {
  RoutingStrategy,
  StrategyCandidate,
  StrategySelectionResult,
} from '../routing/owned-strategy.ts';
import { mapJevReplyDescriptors } from '../routing/owned-strategy.ts';
import {
  normalizeReviewedRoutingExclusions,
  REVIEWED_ROUTING_EXCLUSIONS,
  type ReviewedRoutingExclusionSeed,
  resolveReviewedRoutingExclusion,
} from '../routing/reviewed-routing-exclusions.ts';
import {
  compileReviewedRoutingQualityManifest,
  REVIEWED_ROUTING_QUALITY_CATALOG,
  type ReviewedRoutingQualitySeed,
  resolveReviewedRoutingQualityCandidate,
} from '../routing/reviewed-routing-quality.ts';
import {
  cancelledJevFailureDecision,
  createRoutingTraceStore,
  type JevDecisionSummary,
  type JevJudgmentSummary,
  type RoutingTraceStore,
  redactRoutingTraceForSelf,
} from '../routing/routing-trace.ts';
import {
  createRoutingTargetStateStore,
  type RoutingTargetStateStore,
} from '../routing/target-state.ts';
import {
  type AUDIT_HTTP404_BODY_SHAPES,
  type AUDIT_HTTP404_CONTENT_TYPE_CLASSES,
  AUDIT_HTTP404_DIAGNOSTIC_REASONS,
  type AUDIT_HTTP404_RETRY_BLOCKED_BY,
  type JevFailureStage,
} from '../shared/audit/event-projection.ts';
import {
  createJevSelectionEvidenceStore,
  type JevRuntimeSelectionEvidence,
  jevRuntimeEvidenceKey,
} from '../storage/jev-selection-evidence.ts';
import { createModelHealthStore, modelHealthKey } from '../storage/model-health-store.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import {
  createDurableReservations,
  type ReservationHandle,
} from '../usage/durable-reservations.ts';
import { createPostgresUsageLedger } from '../usage/postgres-ledger.ts';
import {
  createConfiguredJevChoiceClient,
  type ManagementJevChoicePort,
} from './builtin-management-jev-custody.ts';
import {
  type AuthenticatedPrincipal,
  type ChatHandlerPorts,
  type ChatRequest,
  createChatHandler,
  type OwnedChatRoute,
  OwnedRequestUnsupported,
  type PublishedModel,
} from './chat-handler.ts';
import { snapshotSessionId } from './chat-parameters.ts';
import { createEmbeddingConfiguration } from './embedding-configuration.ts';
import { createEmbeddingRuntime } from './embedding-runtime.ts';
import { createEncryptedProviderSecretResolver } from './encrypted-provider-secret-resolver.ts';
import {
  createGuardrailRequest,
  enabledGuardrail,
  type GuardrailBinding,
  type GuardrailEgressPort,
  GuardrailRejected,
  type ReserveAttempt,
} from './guardrail-runtime.ts';
import { hasInlineImages } from './inline-image-parts.ts';
import { isStrictChatPublishedModel } from './model-discovery-metadata.ts';
import {
  createModelHealthProber,
  type ModelHealthProbeOutcome,
  type ModelHealthProbeRequest,
  type ModelHealthProbeTransportResult,
} from './model-health-prober.ts';
import { canonical, digest } from './owned-runtime-approval.ts';
import { createPostgresBuiltinJevConfigStore } from './postgres-builtin-jev-config.ts';
import { createPostgresProxyCredentialStore } from './postgres-proxy-credentials.ts';
import {
  isUnmeasurableQuota,
  probeModelHealthStorage,
  type RegisteredModel,
  type RegisteredModelHealth,
  type RouterModel,
  SelfServiceError,
  type SelfServiceErrorCode,
  type SelfServiceModels,
} from './self-service-models.ts';

type Principal = Pick<AuthenticatedPrincipal, 'id' | 'active' | 'statements'>;
interface Resolved {
  readonly router: RouterModel;
  readonly models: readonly RegisteredModel[];
  readonly modalityUnsupported: boolean;
  readonly fingerprint: string;
}

export interface SelfServiceRuntimePorts {
  readonly guardrailEgress?: GuardrailEgressPort;
  readonly embeddingsEnabled?: boolean;
  readonly connection: MigrationConnection & Pick<MigrationTransaction, 'query'>;
  readonly models: SelfServiceModels;
  readonly wrappingKeyFile: string;
  readonly now: () => number;
  readonly httpsRequest?: HttpsRequestPort;
  readonly resolveHost?: ProviderAddressResolver;
  readonly loadJevChoice?: (
    signal: AbortSignal,
    onFailureStage?: (stage: JevFailureStage) => void,
  ) => Promise<ManagementJevChoicePort | undefined>;
  readonly random?: () => number;
  readonly targetStateStore?: RoutingTargetStateStore;
  readonly traceStore?: RoutingTraceStore;
  readonly jevChoice?: ManagementJevChoicePort;
  /** Explicit owner opt-in (default false) for retrying a judged service-error 200 under unverified liability. */
  readonly allowSemanticNonAnswerRetry?: boolean;
  /** Explicit owner opt-in (default false) for reviewed routing-quality gate and quarantine enforcement. */
  readonly routingQualityEnforcementEnabled?: boolean;
  /** Immutable reviewed routing-quality seed manifest injection; defaults to the empty catalog. */
  readonly reviewedRoutingQuality?: readonly ReviewedRoutingQualitySeed[];
  /** Immutable reviewed exact-binding exclusion manifest injection; defaults to the server catalog. */
  readonly reviewedRoutingExclusions?: readonly ReviewedRoutingExclusionSeed[];
  /** Operational diagnostics: closed codes only, never credentials, URLs or upstream text. */
  readonly log?: (entry: ModelDiscoveryFailure) => void;
  readonly discoveryTimeoutMs?: number;
}
type SelfServiceAccount = NonNullable<Awaited<ReturnType<SelfServiceModels['account']>>>;
const QUOTA_WINDOWS: Readonly<Record<string, number>> = {
  RPD: 86400000,
  TPD: 86400000,
  RPM: 60000,
  TPM: 60000,
  RPH: 3600000,
  REQ_5H: 18000000,
  TPM_MONTH: 2678400000,
};
const QUOTA_RESETS: Readonly<Record<string, number>> = {
  midnight_utc: 86400000,
  midnight_pt: 90000000,
  rolling_24h: 86400000,
  rolling_5h: 18000000,
  rolling_1h: 3600000,
  rolling_1m: 60000,
  weekly_utc: 604800000,
  monthly_utc: 2678400000,
};
function visionSupportedByEvidence(
  classification: ModelClassification | undefined,
  model: RegisteredModel,
  account: SelfServiceAccount | undefined,
  nowMs: number,
): boolean {
  return (
    resolveVisionSupport({
      ...(account === undefined
        ? {}
        : {
            origin: account.origin,
            providerKind: account.providerKind,
            dialect: account.dialect,
          }),
      basePath: model.basePath,
      upstreamModelId: model.upstreamModelId,
      nowMs,
      classification,
    }) !== undefined
  );
}
function parseSafeIntegerText(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
      ? value
      : undefined;
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,15})$/u.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= Number.MAX_SAFE_INTEGER
    ? parsed
    : undefined;
}
function canonicalOriginOf(origin: string | undefined): string | undefined {
  if (!origin) return undefined;
  try {
    return new URL(origin).origin;
  } catch {
    return undefined;
  }
}
const ROUTING_PROMPT_INSPECTION_CODE_POINTS = 4096;
function routingPromptText(request: ChatRequest): {
  readonly text: string;
  readonly truncated: boolean;
} {
  const chunks: string[] = [];
  for (const message of request.messages) {
    if (typeof message.content === 'string') chunks.push(message.content);
    else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (
          part !== null &&
          typeof part === 'object' &&
          (part as { readonly type?: unknown }).type === 'text' &&
          typeof (part as { readonly text?: unknown }).text === 'string'
        )
          chunks.push((part as { readonly text: string }).text);
      }
    }
  }
  const text = chunks.join('\n');
  let codePoints = 0;
  let truncated = false;
  for (const _ of text) {
    codePoints++;
    if (codePoints > ROUTING_PROMPT_INSPECTION_CODE_POINTS) {
      truncated = true;
      break;
    }
  }
  return { text, truncated };
}
function active402BlockedAccounts(
  health:
    | ReadonlyMap<
        string,
        {
          readonly accountId: string;
          readonly httpStatus: number | null;
          readonly cooldownUntilMs: number | null;
        }
      >
    | undefined,
  nowMs: number,
): Set<string> {
  const blocked = new Set<string>();
  if (!health) return blocked;
  for (const record of health.values()) {
    if (record.httpStatus === 402 && isCooldownActive(record, nowMs)) blocked.add(record.accountId);
  }
  return blocked;
}
export interface ModelDiscoveryFailure {
  readonly event: 'model_discovery_failed';
  readonly accountId: string;
  readonly providerKind: string;
  readonly reason: SelfServiceErrorCode;
  readonly httpStatus?: number;
}
export interface DiscoveredModels {
  readonly object: 'list';
  readonly data: readonly (CatalogEntry | { readonly id: string })[];
  readonly skipped?: number;
  readonly policy?: Awaited<ReturnType<SelfServiceModels['discoveryCandidates']>>['policy'];
}
class DiscoveryRejected extends SelfServiceError {
  readonly httpStatus: number;
  constructor(httpStatus: number) {
    super(503, discoveryStatusCode(httpStatus));
    this.httpStatus = httpStatus;
  }
}
const MAX_DISCOVERIES_PER_MINUTE = 240;
const JUDGMENT_DEADLINE_HEADROOM_MS = 100;
const MAX_CONCURRENT_DISCOVERIES = 6;
const DISCOVERY_CACHE_MS = 600_000;
const DISCOVERY_FAILURE_CACHE_MS = 60_000;

function discoveryStatusCode(status: number): SelfServiceErrorCode {
  if (status === 401 || status === 403) return 'discovery_unauthorized';
  if (status === 404) return 'discovery_not_found';
  if (status === 429) return 'discovery_rate_limited';
  return status >= 500 ? 'discovery_server_error' : 'discovery_rejected';
}
function discoveryTransportCode(error: unknown): SelfServiceErrorCode {
  const reason = error instanceof PublicEndpointUnavailable ? error.reason : 'invalid';
  return (
    {
      aborted: 'discovery_timeout',
      dns: 'discovery_dns_failed',
      blocked: 'discovery_address_blocked',
      tls: 'discovery_tls_failed',
      connection: 'discovery_connection_failed',
      'too-large': 'discovery_response_too_large',
      invalid: 'discovery_endpoint_unavailable',
    } as const
  )[reason];
}
const permitted = (principal: Principal, action: string, resource: string) =>
  evaluate({
    principalId: principal.id,
    principalActive: principal.active,
    statements: principal.statements,
    action,
    resource,
  }).effect === 'Allow';

type HealthMode = 'unavailable' | 'read-only' | 'read-write';
type DiagnosticReason = (typeof AUDIT_HTTP404_DIAGNOSTIC_REASONS)[number];
type DiagnosticBodyShape = (typeof AUDIT_HTTP404_BODY_SHAPES)[number];
type DiagnosticContentTypeClass = (typeof AUDIT_HTTP404_CONTENT_TYPE_CLASSES)[number];
type DiagnosticRetryBlockedBy = (typeof AUDIT_HTTP404_RETRY_BLOCKED_BY)[number];
interface Attempt404Diagnostics {
  readonly diagnosticReason: DiagnosticReason;
  readonly bodyShape: DiagnosticBodyShape;
  readonly contentTypeClass: DiagnosticContentTypeClass;
  readonly retryBlockedBy: DiagnosticRetryBlockedBy;
}

function contentTypeClassOf(contentType: string | undefined): DiagnosticContentTypeClass {
  const value = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  if (!value) return 'missing';
  if (value === 'application/json' || value.endsWith('+json')) return 'json';
  if (value === 'text/event-stream') return 'event_stream';
  if (value.startsWith('text/')) return 'text';
  return 'other';
}

function bodyShapeOf(
  body: Uint8Array | undefined,
  complete: boolean,
  contentType: string | undefined,
  diagnosticReason: DiagnosticReason,
): DiagnosticBodyShape {
  if (!complete) return 'incomplete';
  if (diagnosticReason === 'oversized-body') return 'oversized';
  if (
    diagnosticReason === 'stream-data-present' ||
    contentTypeClassOf(contentType) === 'event_stream'
  )
    return 'event_stream';
  if (!body || body.byteLength === 0) return 'empty';
  if (diagnosticReason === 'duplicate-json-key') return 'duplicate_json_key';
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return 'other';
  }
  const trimmed = text.trim();
  if (!trimmed) return 'empty';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return 'json_array';
    if (parsed !== null && typeof parsed === 'object') return 'json_object';
    return 'json_scalar';
  } catch {
    return trimmed.startsWith('{') || trimmed.startsWith('[') ? 'invalid_json' : 'plain_text';
  }
}

function retryBlockedByOf(
  retryable: boolean,
  diagnosticReason: DiagnosticReason,
): DiagnosticRetryBlockedBy {
  if (retryable) return 'none';
  if (diagnosticReason === 'usage-present' || diagnosticReason === 'billing-or-quota-error')
    return 'usage';
  if (
    diagnosticReason === 'content-present' ||
    diagnosticReason === 'choices-present' ||
    diagnosticReason === 'stream-data-present'
  )
    return 'content';
  if (
    diagnosticReason === 'unrecognized-envelope' ||
    diagnosticReason === 'non-json' ||
    diagnosticReason === 'invalid-json' ||
    diagnosticReason === 'duplicate-json-key' ||
    diagnosticReason === 'empty-body'
  )
    return 'envelope';
  if (
    diagnosticReason === 'aborted' ||
    diagnosticReason === 'read-error' ||
    diagnosticReason === 'oversized-body'
  )
    return 'read_fault';
  if (
    diagnosticReason === 'non-openai-host' ||
    diagnosticReason === 'missing-model-not-found-code' ||
    diagnosticReason === 'unexpected-error-type'
  )
    return 'host';
  if (
    diagnosticReason === 'openai-model-not-found' ||
    diagnosticReason === 'non-openai-no-usage-404'
  )
    return 'provider_contract';
  return 'other';
}

function compactShapeOf(shape: DiagnosticBodyShape): string {
  switch (shape) {
    case 'empty':
      return 'empty';
    case 'json_object':
      return 'obj';
    case 'json_array':
      return 'arr';
    case 'json_scalar':
      return 'scalar';
    case 'plain_text':
      return 'text';
    case 'event_stream':
      return 'sse';
    case 'invalid_json':
      return 'invalid';
    case 'duplicate_json_key':
      return 'dup';
    case 'oversized':
      return 'big';
    case 'incomplete':
      return 'partial';
    default:
      return 'other';
  }
}

function compactMimeOf(value: DiagnosticContentTypeClass): string {
  switch (value) {
    case 'json':
      return 'json';
    case 'text':
      return 'text';
    case 'event_stream':
      return 'sse';
    case 'missing':
      return 'missing';
    default:
      return 'other';
  }
}

function compactFinishOf(finish: unknown): string {
  return finish === 'stop' ||
    finish === 'length' ||
    finish === 'content_filter' ||
    finish === 'tool_calls'
    ? finish
    : 'other';
}

function extractBounded400ErrorMessage(body: Uint8Array): string | undefined {
  if (body.byteLength === 0 || body.byteLength > 16384) return undefined;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const error = (parsed as Record<string, unknown>).error;
    if (error === null || typeof error !== 'object' || Array.isArray(error)) return undefined;
    const message = (error as Record<string, unknown>).message;
    return typeof message === 'string' && message.length > 0 && message.length <= 4096
      ? message
      : undefined;
  } catch {
    return undefined;
  }
}

/** Shared executor for external HTTP and session-authenticated Playground; no legacy downgrade. */
interface ProbeCapture {
  upstream?: ModelHealthProbeTransportResult;
  localDenial?: SelfServiceError;
}
export const PLAYGROUND_DEADLINE_MS = 24_000;
export const PLAYGROUND_RESPONSE_GUARD_MS = PLAYGROUND_DEADLINE_MS + 1_000;
export function playgroundTimeout(requestId: string, trace?: ReturnType<RoutingTraceStore['get']>) {
  return {
    error: {
      code: 'playground_timeout',
      message: 'The Playground request exceeded its time limit.',
    },
    request_id: requestId,
    ...(trace ? { trace } : {}),
  };
}
export const PLAYGROUND_ATTEMPT_TIMEOUT_MS = 7_000;
export const MAX_SOFT_COOLDOWNS = 1024;
export const SOFT_COOLDOWN_404_MS = 300_000;
export const SOFT_COOLDOWN_TIMEOUT_MS = 30_000;
export const SOFT_COOLDOWN_402_MS = 30_000;
export interface SoftCooldownEntry {
  readonly observedAt: number;
  readonly until: number;
}
export interface SoftCooldownStore {
  /** Order health observations before any asynchronous persistence or handoff. */
  observe(): number;
  isCooled(accountId: string, upstreamModelId: string, nowMs: number): boolean;
  record(
    accountId: string,
    upstreamModelId: string,
    durationMs: number,
    nowMs: number,
    observationSequence?: number,
  ): void;
  clear(
    accountId: string,
    upstreamModelId: string,
    observationSequence?: number,
    runtimeOkAtMs?: number,
  ): void;
  reconcileDurable(
    accountId: string,
    upstreamModelId: string,
    record:
      | { readonly status: string; readonly lastSource: string; readonly lastCheckedAtMs: number }
      | undefined,
  ): void;
  isAccountCooled(accountId: string, nowMs: number): boolean;
  recordAccount(
    accountId: string,
    durationMs: number,
    nowMs: number,
    observationSequence?: number,
  ): void;
  clearAccount(accountId: string, observationSequence?: number, runtimeOkAtMs?: number): void;
  reconcileDurableAccount(
    accountId: string,
    record:
      | { readonly status: string; readonly lastSource: string; readonly lastCheckedAtMs: number }
      | undefined,
  ): void;
  awaitDurableTakeover(accountId: string, upstreamModelId: string | undefined, seq: number): void;
  takeOver(accountId: string, upstreamModelId?: string): void;
  clearAll(): void;
  size(): number;
}
interface SoftCooldownOrder {
  readonly highestSeq: number;
  readonly pendingTakeoverSeq?: number;
  readonly runtimeOkAtMs?: number;
  // DB reads only supersede failures at or before the durable check time.
  readonly dbClear?: { readonly seq: number; readonly atMs: number };
}
/** Process-local bounded soft cooldown; keys are digests and no raw bodies or secrets are retained. */
export function createSoftCooldownStore(): SoftCooldownStore {
  const entries = new Map<string, SoftCooldownEntry & { readonly awaitingTakeover: boolean }>();
  const ordering = new Map<string, SoftCooldownOrder>();
  let sequence = 0;
  let evictedFloor = 0;
  const keyOf = (accountId: string, upstreamModelId: string) =>
    digest([accountId, upstreamModelId]);
  const accountKeyOf = (accountId: string) => digest({ scope: 'account-402', accountId });
  const scopedKey = (accountId: string, upstreamModelId: string | undefined) =>
    upstreamModelId === undefined ? accountKeyOf(accountId) : keyOf(accountId, upstreamModelId);
  const stale = (seq: number, previous: SoftCooldownOrder | undefined) =>
    seq <= evictedFloor || seq <= (previous?.highestSeq ?? 0);
  const keepOrder = (key: string, guard: SoftCooldownOrder) => {
    ordering.delete(key);
    ordering.set(key, guard);
    while (ordering.size > MAX_SOFT_COOLDOWNS) {
      const oldest = ordering.entries().next().value;
      if (!oldest) break;
      ordering.delete(oldest[0]);
      evictedFloor = Math.max(
        evictedFloor,
        oldest[1].highestSeq,
        oldest[1].dbClear?.seq ?? 0,
        oldest[1].pendingTakeoverSeq ?? 0,
      );
    }
  };
  const lookupKey = (key: string, nowMs: number) => {
    const value = entries.get(key);
    if (!value) return undefined;
    if (nowMs >= value.until) {
      entries.delete(key);
      return undefined;
    }
    return value;
  };
  const recordKey = (
    key: string,
    durationMs: number,
    nowMs: number,
    observationSequence?: number,
  ) => {
    if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(nowMs)) return;
    const seq = observationSequence ?? ++sequence;
    const previous = ordering.get(key);
    if (stale(seq, previous)) return;
    const clear = previous?.dbClear;
    if (clear && seq <= clear.seq && nowMs <= clear.atMs) return;
    keepOrder(key, { ...previous, highestSeq: seq });
    entries.delete(key);
    entries.set(key, {
      observedAt: nowMs,
      until: nowMs + durationMs,
      awaitingTakeover: previous?.pendingTakeoverSeq === seq,
    });
    while (entries.size > MAX_SOFT_COOLDOWNS) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };
  const clearKey = (key: string, observationSequence?: number, runtimeOkAtMs?: number) => {
    const seq = observationSequence ?? ++sequence;
    const previous = ordering.get(key);
    if (stale(seq, previous)) return;
    entries.delete(key);
    keepOrder(key, {
      ...previous,
      highestSeq: seq,
      ...(runtimeOkAtMs !== undefined ? { runtimeOkAtMs } : {}),
    });
  };
  const reconcileDurableKey = (
    key: string,
    record:
      | { readonly status: string; readonly lastSource: string; readonly lastCheckedAtMs: number }
      | undefined,
  ) => {
    if (!record) return;
    if (record.status !== 'ok' && record.lastSource !== 'manual_reset') return;
    const entry = entries.get(key);
    if (entry && record.lastCheckedAtMs < entry.observedAt) return;
    const previous = ordering.get(key);
    // Reading our own 200 is not a new success, even when a later failure shares its clock tick.
    if (record.lastSource === 'runtime' && record.lastCheckedAtMs === previous?.runtimeOkAtMs)
      return;
    if (previous?.dbClear && record.lastCheckedAtMs < previous.dbClear.atMs) return;
    entries.delete(key);
    keepOrder(key, {
      ...previous,
      highestSeq: previous?.highestSeq ?? 0,
      dbClear: { seq: ++sequence, atMs: record.lastCheckedAtMs },
    });
  };
  return {
    observe() {
      return ++sequence;
    },
    isCooled(accountId, upstreamModelId, nowMs) {
      return lookupKey(keyOf(accountId, upstreamModelId), nowMs) !== undefined;
    },
    record(accountId, upstreamModelId, durationMs, nowMs, observationSequence) {
      recordKey(keyOf(accountId, upstreamModelId), durationMs, nowMs, observationSequence);
    },
    clear(accountId, upstreamModelId, observationSequence, runtimeOkAtMs) {
      clearKey(keyOf(accountId, upstreamModelId), observationSequence, runtimeOkAtMs);
    },
    reconcileDurable(accountId, upstreamModelId, record) {
      reconcileDurableKey(keyOf(accountId, upstreamModelId), record);
    },
    isAccountCooled(accountId, nowMs) {
      return lookupKey(accountKeyOf(accountId), nowMs) !== undefined;
    },
    recordAccount(accountId, durationMs, nowMs, observationSequence) {
      recordKey(accountKeyOf(accountId), durationMs, nowMs, observationSequence);
    },
    clearAccount(accountId, observationSequence, runtimeOkAtMs) {
      clearKey(accountKeyOf(accountId), observationSequence, runtimeOkAtMs);
    },
    reconcileDurableAccount(accountId, record) {
      reconcileDurableKey(accountKeyOf(accountId), record);
    },
    awaitDurableTakeover(accountId, upstreamModelId, seq) {
      const key = scopedKey(accountId, upstreamModelId);
      const previous = ordering.get(key);
      if (stale(seq, previous) || seq <= (previous?.pendingTakeoverSeq ?? 0)) return;
      keepOrder(key, { highestSeq: 0, ...previous, pendingTakeoverSeq: seq });
    },
    takeOver(accountId, upstreamModelId) {
      const key = scopedKey(accountId, upstreamModelId);
      const guard = ordering.get(key);
      // Fence an in-flight handoff too. Active entries can outlive their ordering guard.
      if (
        entries.get(key)?.awaitingTakeover ||
        (guard?.pendingTakeoverSeq ?? 0) > (guard?.highestSeq ?? 0)
      )
        clearKey(key);
    },
    clearAll() {
      entries.clear();
      ordering.clear();
      evictedFloor = Math.max(evictedFloor, ++sequence);
    },
    size() {
      return entries.size;
    },
  };
}
interface PlaygroundDeadline {
  readonly deadlineAtMs: number;
  readonly signal: AbortSignal;
  readonly expired: () => boolean;
  deadlineReached: boolean;
  firstAbort?: 'client-abort' | 'deadline';
}
function abortedAttemptFailure(cause: AttemptAbortCause): DirectProviderFailure {
  const failure = new DirectProviderFailure(
    cause === 'client-abort' ? 'other' : 'timeout',
    false,
    false,
  );
  failure.abortCause = cause;
  return failure;
}
type ProbeScope = {
  resolved: Resolved;
  principal: AuthenticatedPrincipal;
  probe?: ProbeCapture;
  playground?: PlaygroundDeadline;
};
type ProbeRun = {
  readonly accountId: string;
  readonly modelId: string;
  readonly origin: string;
  readonly denial: { current?: SelfServiceError };
  readonly run: (
    request: ModelHealthProbeRequest,
    signal: AbortSignal,
  ) => Promise<ModelHealthProbeTransportResult>;
};
export interface ProbeModelInput {
  readonly guardrailEgress?: GuardrailEgressPort;
  readonly principal: AuthenticatedPrincipal;
  readonly id: string;
  readonly expectedRevision: string;
  readonly confirmBillingRisk: true;
  readonly signal: AbortSignal;
  readonly requestId: string;
}
export interface ModelProbeResult {
  readonly id: string;
  readonly cancelled: boolean;
  readonly health: RegisteredModelHealth;
  readonly outcome?: ModelHealthProbeOutcome;
}
export function createSelfServiceRuntime(ports: SelfServiceRuntimePorts) {
  const { connection, models, now } = ports;
  const routingQualityEnforcementEnabled = ports.routingQualityEnforcementEnabled === true;
  const reviewedRoutingQualityManifest =
    ports.reviewedRoutingQuality ?? REVIEWED_ROUTING_QUALITY_CATALOG;
  const reviewedRoutingExclusions = ports.reviewedRoutingExclusions ?? REVIEWED_ROUTING_EXCLUSIONS;
  function compileRoutingExclusions(atMs: number) {
    return normalizeReviewedRoutingExclusions(reviewedRoutingExclusions, atMs);
  }
  function isBindingExcludedAt(
    compiled: ReturnType<typeof compileRoutingExclusions>,
    model: RegisteredModel,
    account: SelfServiceAccount,
  ): boolean {
    const canonicalOrigin = canonicalOriginOf(account.origin);
    if (canonicalOrigin === undefined) return false;
    return resolveReviewedRoutingExclusion(compiled, {
      canonicalOrigin,
      basePath: model.basePath,
      upstreamModelId: model.upstreamModelId,
    }).excluded;
  }
  const scopes = new WeakMap<object, ProbeScope>();
  const cacheWarm = createCacheWarmStore({ now });
  const googleCacheScopes = new Map<
    string,
    {
      readonly principalId: string;
      readonly accountId: string;
      readonly modelId: string;
      readonly expiresAtMs: number;
      readonly hasFunctions: boolean;
    }
  >();
  function pruneGoogleCacheScopes(atMs: number): void {
    for (const [name, entry] of googleCacheScopes)
      if (entry.expiresAtMs <= atMs) {
        googleCacheScopes.delete(name);
        cacheWarm.invalidate({
          principalId: entry.principalId,
          handle: name,
          handleKind: 'google-cache',
        });
      }
  }
  function rememberGoogleCacheScope(
    name: string,
    scope: {
      readonly principalId: string;
      readonly accountId: string;
      readonly modelId: string;
      readonly expiresAtMs: number;
      readonly hasFunctions: boolean;
    },
    atMs: number,
  ): void {
    pruneGoogleCacheScopes(atMs);
    while (googleCacheScopes.size >= MAX_GOOGLE_CACHED_CONTENT_SCOPES) {
      const oldest = googleCacheScopes.entries().next().value;
      if (oldest === undefined) break;
      const [oldestName, oldestEntry] = oldest;
      googleCacheScopes.delete(oldestName);
      cacheWarm.invalidate({
        principalId: oldestEntry.principalId,
        handle: oldestName,
        handleKind: 'google-cache',
      });
    }
    const previous = googleCacheScopes.get(name);
    if (previous) {
      cacheWarm.invalidate({
        principalId: previous.principalId,
        handle: name,
        handleKind: 'google-cache',
      });
    }
    googleCacheScopes.set(name, scope);
  }
  function directRegistrationForAccount(
    account: NonNullable<Awaited<ReturnType<SelfServiceModels['account']>>>,
  ): DirectProviderRegistration {
    const kind = account.dialect === 'google' ? 'google' : 'openai';
    return {
      providerId: account.id,
      kind,
      credentialRef: account.credentialRef,
      origin: account.origin,
      providerKind: account.providerKind,
      ...(kind === 'openai' &&
      account.providerKind === 'openai' &&
      account.origin === 'https://api.openai.com'
        ? { authoritativeModelNotFoundContract: 'openai-direct' as const }
        : {}),
    };
  }
  const traces = ports.traceStore ?? createRoutingTraceStore();
  const targets = ports.targetStateStore ?? createRoutingTargetStateStore();
  const resolveSecret = createEncryptedProviderSecretResolver(connection, {
    enabled: true,
    wrappingKeyFile: ports.wrappingKeyFile,
  });
  const ledger = createPostgresUsageLedger(connection);
  const evidenceStore = createJevSelectionEvidenceStore({ connection, now });
  const audit = createPostgresGatewayAuditStore(connection, now);
  const healthStore = createModelHealthStore(connection);
  async function probeHealthMode(): Promise<HealthMode> {
    try {
      const result = await connection.query(
        `SELECT
           to_regclass('model_health_state') IS NOT NULL AS present,
           CASE WHEN to_regclass('model_health_state') IS NOT NULL
             THEN has_table_privilege(current_user, 'model_health_state', 'SELECT')
             ELSE false END AS can_select,
           CASE WHEN to_regclass('model_health_state') IS NOT NULL
             THEN has_table_privilege(current_user, 'model_health_state', 'INSERT')
             ELSE false END AS can_insert,
           CASE WHEN to_regclass('model_health_state') IS NOT NULL
             THEN has_table_privilege(current_user, 'model_health_state', 'UPDATE')
             ELSE false END AS can_update,
           CASE WHEN to_regclass('model_health_state') IS NOT NULL
             THEN (
               SELECT (NOT c.relrowsecurity)
                 OR (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
                 OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
               FROM pg_class c WHERE c.oid = to_regclass('model_health_state')
             )
             ELSE false END AS rls_usable,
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
             ELSE false END AS pk_usable,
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
             ELSE 0 END AS col_count`,
        [],
      );
      const row = (result.rows[0] ?? {}) as Record<string, unknown>;
      if (
        row.present !== true ||
        Number(row.col_count) !== 14 ||
        row.pk_usable !== true ||
        row.rls_usable !== true ||
        row.can_select !== true
      )
        return 'unavailable';
      return row.can_insert === true && row.can_update === true ? 'read-write' : 'read-only';
    } catch {
      return 'unavailable';
    }
  }
  async function auditVerificationAvailable(): Promise<boolean> {
    try {
      const result = await connection.query(
        `SELECT
           to_regclass('gateway_audit_events') IS NOT NULL AS present,
           to_regclass('gateway_audit_succeeded_time_idx') IS NOT NULL AS indexed,
           CASE WHEN to_regclass('gateway_audit_events') IS NOT NULL
             THEN has_table_privilege(current_user, 'gateway_audit_events', 'SELECT')
             ELSE false END AS can_select`,
        [],
      );
      const row = (result.rows[0] ?? {}) as Record<string, unknown>;
      return row.present === true && row.indexed === true && row.can_select === true;
    } catch {
      return false;
    }
  }
  const reservations = createDurableReservations({
    connection,
    now,
    resolveEvidence: async () => undefined,
  });
  const active = new Map<string, number>();
  interface RecentOutcome {
    readonly at: number;
    readonly status?: number;
    readonly shape?: string;
    readonly mime?: string;
    readonly finish?: string;
    readonly usage?: boolean;
    readonly ok200: boolean;
    readonly failed: boolean;
    readonly latencyMs?: number;
  }
  const recentOutcomes = new Map<string, readonly RecentOutcome[]>();
  const rollingAttempts = new Map<string, readonly RollingAttemptSample[]>();
  const softCooldowns = createSoftCooldownStore();
  const softObservationSequences = new WeakMap<SoftCooldownObservation, number>();
  const recordRecentOutcome = (key: string, outcome: RecentOutcome) => {
    const existing = recentOutcomes.get(key) ?? [];
    const next = [...existing, outcome].slice(-5);
    recentOutcomes.delete(key);
    recentOutcomes.set(key, next);
    while (recentOutcomes.size > 1024) {
      const oldest = recentOutcomes.keys().next().value;
      if (oldest === undefined) break;
      recentOutcomes.delete(oldest);
    }
  };
  const recordRollingAttempt = (key: string, sample: RollingAttemptSample, nowMs: number) => {
    const existing = rollingAttempts.get(key) ?? [];
    const next = appendRollingAttempt(existing, sample, nowMs);
    rollingAttempts.delete(key);
    rollingAttempts.set(key, next);
    while (rollingAttempts.size > 1024) {
      const oldest = rollingAttempts.keys().next().value;
      if (oldest === undefined) break;
      rollingAttempts.delete(oldest);
    }
  };
  /** Independent per-principal windows: catalogue loading and live tests never share capacity. */
  function admissionWindow(limit: number) {
    const windows = new Map<string, { start: number; count: number }>();
    return (principalId: string) => {
      const time = now();
      for (const [id, window] of windows) if (time - window.start >= 60000) windows.delete(id);
      const window = windows.get(principalId);
      if ((window?.count ?? 0) >= limit || (!window && windows.size >= 1024))
        throw new SelfServiceError(429);
      windows.set(principalId, { start: window?.start ?? time, count: (window?.count ?? 0) + 1 });
    };
  }
  const admitManagement = admissionWindow(12);
  const admitDiscovery = admissionWindow(MAX_DISCOVERIES_PER_MINUTE);
  async function assertPrincipal(
    principal: AuthenticatedPrincipal,
    client: Pick<MigrationTransaction, 'query'> = connection,
  ) {
    const snapshot = await createPostgresIdentitySnapshotStore(client).loadSnapshot(principal.id);
    const resolved = snapshot && resolvePolicyAttachments(snapshot);
    if (
      !snapshot?.principal.active ||
      !resolved ||
      canonical({ statements: resolved.statements, policyVersions: resolved.policyVersions }) !==
        canonical({ statements: principal.statements, policyVersions: principal.policyVersions })
    )
      throw new SelfServiceError(503);
    if (principal.credentialId !== 'management-session') {
      const credential = await createPostgresProxyCredentialStore(client).findById(
        principal.credentialId,
      );
      if (
        !credential ||
        credential.principalId !== principal.id ||
        credential.revokedAt !== null ||
        credential.neverExpires !== (credential.expiresAt === null)
      )
        throw new SelfServiceError(503);
      const currentTime = now();
      if (!Number.isSafeInteger(currentTime) || currentTime < 0) throw new SelfServiceError(503);
      const expired = credential.neverExpires
        ? false
        : credential.expiresAt === null || credential.expiresAt <= currentTime;
      if (expired) throw new SelfServiceError(503);
    }
  }
  /** Catalog and published aliases; a self-service entry with the same name must stay closed. */
  async function reservedAliases(aliases: readonly string[]) {
    const legacy = await connection.query(
      'SELECT alias FROM catalog_models WHERE alias=ANY($1::text[])',
      [aliases],
    );
    const owned = await connection.query(
      'SELECT r.configuration FROM owned_configuration_publication p JOIN owned_configuration_revisions r ON r.revision_id=p.revision_id WHERE p.singleton=true',
      [],
    );
    return new Set([
      EMBEDDING_ALIAS,
      ...legacy.rows.map((row) => (row as { alias: string }).alias),
      ...owned.rows.flatMap((row) => {
        const { configuration } = row as { configuration: { routes?: { alias: string }[] } };
        return configuration.routes?.map((route) => route.alias) ?? [];
      }),
    ]);
  }
  async function loadDefinitions() {
    const all = await models.listModels();
    const stored = await models.listRouters();
    // A generated repair ID is for administrators only, so it can never hide a callable alias.
    const configuration = {
      ...stored,
      routers: stored.routers.filter((router) => !router.repairId),
    };
    const loaded = new Map<string, ReturnType<SelfServiceModels['account']>>();
    // Preserve Array.find first-match behavior if damaged definitions repeat an ID.
    const modelById = new Map<string, RegisteredModel>();
    for (const model of all) if (!modelById.has(model.id)) modelById.set(model.id, model);
    return {
      all,
      modelById,
      routerById: new Map(configuration.routers.map((router) => [router.id, router])),
      configuration,
      account: (accountId: string) => {
        const known = loaded.get(accountId) ?? models.account(accountId);
        loaded.set(accountId, known);
        return known;
      },
    };
  }
  /** Listing passes one snapshot for every alias; execution always loads current definitions. */
  async function resolve(
    alias: string,
    principal: Principal,
    definitions?: Awaited<ReturnType<typeof loadDefinitions>> & {
      readonly reserved: ReadonlySet<string>;
      readonly metadataLoaded?: boolean;
    },
    playground?: PlaygroundDeadline,
  ): Promise<Resolved | undefined> {
    if (playground?.expired()) throw new SelfServiceError(503);
    const {
      modelById,
      routerById,
      configuration,
      account: loadAccount,
    } = definitions ?? (await loadDefinitions());
    if (playground?.expired()) throw new SelfServiceError(503);
    const direct = modelById.get(alias);
    const router =
      routerById.get(alias) ??
      (direct
        ? {
            id: alias,
            enabled: direct.enabled,
            purpose: 'chat' as const,
            strategy: 'priority' as const,
            candidates: [{ modelId: direct.id, priority: 0, weight: 1 }],
            maxAttempts: 1,
            totalTimeoutMs: direct.timeoutMs,
            sharePrompt: false,
          }
        : undefined);
    if (!router) return undefined;
    // Catalog/owned aliases introduced after registration cannot shadow either authority path.
    if ((definitions?.reserved ?? (await reservedAliases([alias]))).has(alias))
      throw new SelfServiceError(503);
    const eligible: RegisteredModel[] = [];
    const accounts = [];
    let skippedNonChat = 0;
    if (router.enabled && permitted(principal, 'llm:InvokeModel', `model:${alias}`)) {
      if (router.purpose !== 'chat' && router.candidates.length > 0) skippedNonChat++;
      if (!definitions?.metadataLoaded) {
        const routeModels: RegisteredModel[] = [];
        for (const candidate of router.candidates) {
          const model = modelById.get(candidate.modelId);
          if (model?.enabled) routeModels.push(model);
        }
        await models.loadClassifications(routeModels);
      }
      if (playground?.expired()) throw new SelfServiceError(503);
      for (const candidate of router.candidates) {
        const model = modelById.get(candidate.modelId);
        if (
          !model?.enabled ||
          !permitted(principal, 'llm:InvokeModel', `model:${model.id}`) ||
          !permitted(principal, 'llm:UseProvider', `provider:${model.accountId}`) ||
          (model.providerSlug !== undefined &&
            !permitted(principal, 'llm:UseProvider', `provider:${model.providerSlug}`))
        )
          continue;
        const account = await loadAccount(model.accountId);
        if (playground?.expired()) throw new SelfServiceError(503);
        if (
          account &&
          isExecutableProviderDestination(account.providerKind, account.origin) &&
          model.providerSlug === undefined
        ) {
          if (
            isFreeCatalogOnlyProviderKind(account.providerKind) &&
            !isVerifiedFreeModelPair(
              account.providerKind,
              model.upstreamModelId,
              model.basePath,
              'chat',
            )
          )
            continue;
          if (
            router.purpose !== 'chat' ||
            !isModelChatEligible(
              models.classifyModel(model.accountId, model.upstreamModelId),
              model.upstreamModelId,
              model.chatOptIn === true,
            )
          ) {
            skippedNonChat++;
            continue;
          }
          eligible.push(model);
          accounts.push(account);
        }
      }
    }
    const modalityUnsupported = eligible.length === 0 && skippedNonChat > 0;
    return {
      router,
      models: eligible,
      modalityUnsupported,
      fingerprint: digest({
        router,
        models: eligible,
        accounts,
        modalityUnsupported,
        generation: configuration.generation,
      }),
    };
  }
  async function listPublishedModels(principal?: Principal): Promise<PublishedModel[]> {
    if (!principal) return [];
    const loaded = await loadDefinitions();
    await models.loadClassifications(loaded.all.filter((m) => m.enabled));
    const aliases = [
      ...loaded.all.map((m) => m.id),
      ...loaded.configuration.routers.map((r) => r.id),
    ];
    const definitions = {
      ...loaded,
      reserved: aliases.length ? await reservedAliases(aliases) : new Set<string>(),
      metadataLoaded: true,
    };
    const result: PublishedModel[] = [];
    for (const alias of aliases) {
      const entry = await resolve(alias, principal, definitions);
      if (entry?.models.length) {
        const inputs = new Set<string>(['text']);
        for (const m of entry.models) {
          for (const input of models.classifyModel(m.accountId, m.upstreamModelId)
            .inputModalities ?? [])
            inputs.add(input);
        }
        const published: PublishedModel = {
          alias,
          enabled: true,
          created: 0,
          modalities: { input: Object.freeze([...inputs]), output: Object.freeze(['text']) },
          routes: [
            {
              kind: 'managed',
              candidates: entry.models.map((m) => ({
                id: m.id,
                kind: 'managed',
                providerId: m.providerSlug ?? m.accountId,
                upstreamModelId: m.upstreamModelId,
              })),
            },
          ],
        };
        if (isStrictChatPublishedModel(published)) result.push(published);
      }
    }
    return result;
  }
  async function resolveRoute(
    alias: string,
    principal?: AuthenticatedPrincipal,
    playground?: PlaygroundDeadline,
  ): Promise<OwnedChatRoute | undefined> {
    if (!principal) return undefined;
    const resolved = await resolve(alias, principal, undefined, playground);
    if (!resolved) return undefined;
    const reference = Object.freeze({});
    scopes.set(reference, {
      resolved,
      principal: structuredClone(principal),
      ...(playground ? { playground } : {}),
    });
    return { kind: 'owned', reference, version: `self-service/${resolved.fingerprint}` };
  }
  const invokeOwned: NonNullable<ChatHandlerPorts<ChatCompletion>['invokeOwned']> = async (
    input,
  ) => {
    const scope = scopes.get(input.route.reference);
    scopes.delete(input.route.reference);
    if (
      !scope ||
      input.request.model !== scope.resolved.router.id ||
      input.route.version !== `self-service/${scope.resolved.fingerprint}` ||
      canonical(input.principal) !== canonical(scope.principal)
    )
      throw new SelfServiceError(503);
    const requestScope = scope;
    const { principal, requestId, request: rawRequest } = input;
    let sessionHandle: string | undefined;
    try {
      sessionHandle = snapshotSessionId(rawRequest.session_id);
    } catch {
      throw new OwnedRequestUnsupported('invalid_request');
    }
    let request = rawRequest;
    if (sessionHandle !== undefined) {
      // Explicit validated session_id is consumed locally as an opaque cache-warm handle only.
      const { session_id: _sessionId, ...withoutSession } = rawRequest;
      request = withoutSession;
    }
    const { router } = requestScope.resolved;
    const playground = requestScope.playground;
    const probing = scope.probe !== undefined;
    const probeCapture = scope.probe;
    const denial = async (reason: 'no-candidates' | 'limit') => {
      await audit.append({
        principalId: principal.id,
        credentialId: principal.credentialId,
        policyVersions: principal.policyVersions,
        requestId,
        routeVersion: input.route.version,
        modelAlias: router.id,
        kind: 'owned-denied',
        reason: reason === 'limit' ? 'reservation' : reason,
      });
      return { status: 'denied' as const, reason };
    };
    const vetoDenied = async () => {
      await denial('no-candidates');
      return { status: 'denied' as const, reason: 'no-eligible-model' as const };
    };
    if (!scope.resolved.models.length) {
      if (sessionHandle !== undefined)
        cacheWarm.invalidate({
          principalId: principal.id,
          handle: sessionHandle,
          handleKind: 'session',
        });
      if (scope.resolved.modalityUnsupported)
        throw new OwnedRequestUnsupported('model_modality_unsupported');
      return denial('no-candidates');
    }
    let googleCacheOptions: ReturnType<typeof snapshotGoogleCacheOptions>;
    try {
      googleCacheOptions = snapshotGoogleCacheOptions(request.google_cache);
    } catch {
      if (sessionHandle !== undefined)
        cacheWarm.invalidate({
          principalId: principal.id,
          handle: sessionHandle,
          handleKind: 'session',
        });
      throw new OwnedRequestUnsupported('invalid_request');
    }
    const guardrail =
      enabledGuardrail(input.guardrailEgress) ?? enabledGuardrail(ports.guardrailEgress);
    const guard = createGuardrailRequest(
      guardrail,
      principal,
      router.id,
      requestId,
      now,
      input,
      googleCacheOptions
        ? { cacheKind: 'google_cache', operation: googleCacheOptions.mode }
        : undefined,
    );
    if (guard) await guard.checkCache(request);
    function binding(model: RegisteredModel, account: SelfServiceAccount): GuardrailBinding {
      const path = chatRequest(account.dialect, model.basePath, model.upstreamModelId, '')?.path;
      return {
        accountId: model.accountId,
        providerKind: account.providerKind,
        origin: account.origin,
        path: path ?? '/unverified',
        credentialRevision: path
          ? (account.credentialUpdatedAtMs ?? (account.keyless ? account.updatedAtMs : null))
          : null,
        upstreamModelId: model.upstreamModelId,
        operation: 'chat_completions',
      };
    }
    const explicitHandle =
      sessionHandle !== undefined
        ? { handleKind: 'session' as const, handle: sessionHandle }
        : googleCacheOptions?.mode === 'reference' && googleCacheOptions.name !== undefined
          ? { handleKind: 'google-cache' as const, handle: googleCacheOptions.name }
          : undefined;
    const handleScope =
      explicitHandle === undefined ? undefined : { principalId: principal.id, ...explicitHandle };
    let guardedHandleScope: (CacheWarmHandleScope & { readonly tenantId: string }) | undefined;
    let pendingCacheWarm: CacheWarmScope | undefined;
    let pendingGuardedWarm: CacheWarmScope | undefined;
    let cacheWarmInvalidated = false;
    let guardedCacheWarmInvalidated = false;
    const invalidateGuardedCacheWarm = () => {
      pendingGuardedWarm = undefined;
      if (!guardedHandleScope) return;
      cacheWarm.invalidate(guardedHandleScope);
      guardedCacheWarmInvalidated = true;
    };
    const invalidateCacheWarm = () => {
      pendingCacheWarm = undefined;
      invalidateGuardedCacheWarm();
      if (!handleScope) return;
      cacheWarm.invalidate(handleScope);
      cacheWarmInvalidated = true;
    };
    const outputTokens =
      request.max_completion_tokens ??
      request.max_tokens ??
      Math.min(...scope.resolved.models.map((m) => m.maxOutputTokens));
    const bounded: ChatRequest = Object.freeze({ ...request, max_tokens: outputTokens });
    // Include schema/metadata and reserve room for a longer upstream model ID and wire fields.
    const inputTokens = Buffer.byteLength(JSON.stringify(bounded)) + 512;
    const resolvedById = new Map<string, RegisteredModel>();
    // Preserve the previous find-first behavior even for damaged duplicate definitions.
    for (const model of scope.resolved.models)
      if (!resolvedById.has(model.id)) resolvedById.set(model.id, model);
    let capable = scope.resolved.models.filter(
      (m) =>
        inputTokens <= m.maxInputTokens &&
        outputTokens <= m.maxOutputTokens &&
        (!(
          request.tools !== undefined ||
          request.tool_choice !== undefined ||
          request.parallel_tool_calls !== undefined ||
          request.messages.some((message) => message.role === 'tool' || 'tool_calls' in message)
        ) ||
          m.capabilities.includes('tools')),
    );
    if (request.modalities?.some((v) => v !== 'text') || !capable.length) {
      invalidateCacheWarm();
      throw new OwnedRequestUnsupported();
    }
    const referencedCache =
      googleCacheOptions?.mode === 'reference' ? googleCacheOptions.name : undefined;
    const cacheScope = referencedCache ? googleCacheScopes.get(referencedCache) : undefined;
    if (referencedCache !== undefined) {
      if (!cacheScope || cacheScope.expiresAtMs <= now()) {
        if (cacheScope) {
          cacheWarm.invalidate({
            principalId: cacheScope.principalId,
            handle: referencedCache,
            handleKind: 'google-cache',
          });
          googleCacheScopes.delete(referencedCache);
        }
        invalidateCacheWarm();
        throw new OwnedRequestUnsupported('invalid_request');
      }
      if (cacheScope.principalId !== principal.id) {
        invalidateCacheWarm();
        throw new OwnedRequestUnsupported('invalid_request');
      }
    }
    const accountsById = new Map<string, SelfServiceAccount>();
    const missingAccountIds = new Set<string>();
    const compatible: RegisteredModel[] = [];
    const admissionExclusions = compileRoutingExclusions(now());
    let explicitlyExcluded = 0;
    for (const model of capable) {
      if (cacheScope?.hasFunctions === true && !model.capabilities.includes('tools')) continue;
      let account = accountsById.get(model.accountId);
      if (account === undefined && !missingAccountIds.has(model.accountId)) {
        try {
          account = await models.account(model.accountId);
        } catch (error) {
          invalidateCacheWarm();
          throw error;
        }
        if (account) accountsById.set(model.accountId, account);
        else missingAccountIds.add(model.accountId);
      }
      if (!account) continue;
      if (isBindingExcludedAt(admissionExclusions, model, account)) {
        explicitlyExcluded++;
        continue;
      }
      if (
        cacheScope &&
        (cacheScope.accountId !== model.accountId ||
          cacheScope.modelId !== model.upstreamModelId ||
          account.providerKind !== 'google' ||
          account.dialect !== 'google' ||
          account.origin !== GOOGLE_CACHED_CONTENT_ORIGIN)
      )
        continue;
      if (
        isDirectRequestCompatible(
          directRegistrationForAccount(account),
          {
            id: model.id,
            kind: 'managed',
            providerId: model.providerSlug ?? model.accountId,
            upstreamModelId: model.upstreamModelId,
          },
          bounded,
          false,
          cacheScope?.hasFunctions === true,
        )
      )
        compatible.push(model);
    }
    if (!compatible.length) {
      invalidateCacheWarm();
      if (explicitlyExcluded > 0) return vetoDenied();
      throw new OwnedRequestUnsupported('invalid_request');
    }
    capable = guard
      ? await guard.screen(compatible, (model) => {
          const account = accountsById.get(model.accountId);
          if (!account) throw new SelfServiceError(503);
          return binding(model, account);
        })
      : compatible;
    if (
      handleScope === undefined &&
      !probing &&
      guard?.sessionDigest !== undefined &&
      guard.sessionDigest.length > 0 &&
      guardrail?.orgId !== undefined
    ) {
      guardedHandleScope = {
        tenantId: JSON.stringify([guardrail.orgId, router.id]),
        principalId: principal.id,
        handle: guard.sessionDigest,
        handleKind: 'guarded-session',
      };
    }
    const visionRequired = hasInlineImages(bounded.messages);
    if (visionRequired) {
      const fresh = await models.readFreshClassifications(
        capable.map((model) => ({
          accountId: model.accountId,
          upstreamModelId: model.upstreamModelId,
        })),
      );
      capable = capable.filter((model) =>
        visionSupportedByEvidence(
          fresh.get(`${model.accountId}\0${model.upstreamModelId}`),
          model,
          accountsById.get(model.accountId),
          now(),
        ),
      );
      if (!capable.length) {
        invalidateCacheWarm();
        throw new OwnedRequestUnsupported();
      }
    }
    const visionSupported = async (
      model: RegisteredModel,
      account: SelfServiceAccount,
    ): Promise<boolean> => {
      if (!visionRequired) return true;
      const fresh = await models.readFreshClassifications([
        { accountId: model.accountId, upstreamModelId: model.upstreamModelId },
      ]);
      return visionSupportedByEvidence(
        fresh.get(`${model.accountId}\0${model.upstreamModelId}`),
        model,
        account,
        now(),
      );
    };
    const cacheWarmScopeFor = (
      model: RegisteredModel,
      account: SelfServiceAccount,
    ): CacheWarmScope | undefined =>
      handleScope === undefined
        ? undefined
        : {
            principalId: principal.id,
            handle: handleScope.handle,
            handleKind: handleScope.handleKind,
            origin: account.origin,
            accountId: model.accountId,
            modelId: model.upstreamModelId,
            candidateId: model.id,
            providerKind: account.providerKind,
            credentialRevision: account.credentialUpdatedAtMs,
            accountRevision: account.updatedAtMs,
          };
    const guardedCacheWarmScopeFor = (
      model: RegisteredModel,
      account: SelfServiceAccount,
    ): CacheWarmScope | undefined => {
      if (!guardedHandleScope) return undefined;
      const credentialRevision =
        account.credentialUpdatedAtMs ?? (account.keyless ? account.updatedAtMs : null);
      if (
        typeof credentialRevision !== 'number' ||
        !Number.isFinite(credentialRevision) ||
        typeof account.updatedAtMs !== 'number' ||
        !Number.isFinite(account.updatedAtMs)
      )
        return undefined;
      return {
        tenantId: guardedHandleScope.tenantId,
        principalId: guardedHandleScope.principalId,
        handle: guardedHandleScope.handle,
        handleKind: 'guarded-session',
        origin: account.origin,
        accountId: model.accountId,
        modelId: model.upstreamModelId,
        candidateId: model.id,
        providerKind: account.providerKind,
        credentialRevision,
        accountRevision: account.updatedAtMs,
        pathRevision: model.basePath,
        routeRevision: requestScope.resolved.fingerprint,
      };
    };
    async function cacheWarmQuotaAvailable(account: SelfServiceAccount): Promise<boolean> {
      if (account.quotaLimit === null) return true;
      if (
        !Number.isSafeInteger(account.quotaLimit) ||
        account.quotaLimit < 1 ||
        isUnmeasurableQuota(account.quotaUnit)
      )
        return false;
      const tokens = ['TPD', 'TPM', 'TPM_MONTH'].includes(account.quotaUnit ?? '');
      const quotaUnits = tokens ? inputTokens + outputTokens : 1;
      const windowMs = Math.max(
        QUOTA_WINDOWS[account.quotaUnit ?? ''] ?? 0,
        QUOTA_RESETS[account.quotaResetPolicy ?? ''] ?? 0,
      );
      if (!windowMs) return false;
      try {
        const used = await connection.query(
          'SELECT count(*)::text AS requests,COALESCE(sum(quota_units),0)::text AS tokens FROM self_service_attempt_liabilities WHERE provider_id=$1 AND occurred_at_ms >= $2',
          [account.id, Math.max(0, now() - windowMs)],
        );
        const row = used.rows[0] as { requests?: unknown; tokens?: unknown } | undefined;
        const units = Number(tokens ? row?.tokens : row?.requests);
        return Number.isSafeInteger(units) && units + quotaUnits <= account.quotaLimit;
      } catch {
        return false;
      }
    }
    const running = active.get(principal.id) ?? 0;
    if (running >= 4) {
      invalidateCacheWarm();
      return denial('limit');
    }
    active.set(principal.id, running + 1);
    const routeDeadlineAt = now() + router.totalTimeoutMs;
    const routeTimeout = AbortSignal.timeout(router.totalTimeoutMs);
    const signal = AbortSignal.any([
      input.signal,
      routeTimeout,
      ...(playground ? [playground.signal] : []),
    ]);
    const effectiveDeadlineAt = playground
      ? Math.min(routeDeadlineAt, playground.deadlineAtMs)
      : routeDeadlineAt;
    const deadlineExpired = () => {
      const expired =
        routeTimeout.aborted || now() >= routeDeadlineAt || playground?.expired() === true;
      if (expired && playground) {
        playground.deadlineReached = true;
        playground.firstAbort ??= 'deadline';
      }
      return expired;
    };
    if (playground) routeTimeout.addEventListener('abort', deadlineExpired, { once: true });
    let handle: ReservationHandle | undefined;
    const attempts = new Map<string, { id: string; retryable: boolean; uncertain: boolean }>();
    let remainingCandidateIds: ReadonlySet<string> = new Set();
    // A locked observation supersedes the selection snapshot for every model on
    // that account. Each attempt has the same bounded request demand.
    const lockedQuotaEligibleByAccount = new Map<string, boolean>();
    const paymentRejectedAccountIds = new Set<string>();
    const admissionPaymentUntil = new Map<string, number>();
    const observedHttpStatus = new Map<string, number>();
    const attempt404Diagnostics = new Map<string, Attempt404Diagnostics>();
    const judgments = new Map<string, JevJudgmentSummary>();
    let replyJudgmentUsed = false;
    let attemptNumber = 0;
    let googleCacheCreateAttempted = false;
    let createdGoogleCache: { readonly name: string; readonly expiresAtMs: number } | undefined;
    let healthMode: HealthMode = 'unavailable';
    let healthMap: Awaited<ReturnType<typeof healthStore.getHealthMap>> | undefined;
    let durableHealth = false;
    let healthMapUnreadable = false;
    let auditAvailable = false;
    const auditSuccessAt = new Map<string, number>();
    const verifiedModelKeys = new Set<string>();
    async function fresh(allowExpired = false) {
      if (input.signal.aborted) throw new SelfServiceError(503);
      if (!allowExpired && deadlineExpired()) throw new SelfServiceError(503);
      await assertPrincipal(principal);
      if ((await resolve(router.id, principal))?.fingerprint !== scope?.resolved.fingerprint)
        throw new SelfServiceError(503);
      if (handle) await reservations.assertCurrent(handle);
    }
    async function persistHealth(
      model: RegisteredModel,
      stamp: number,
      observedSeq: number,
      classification: ReturnType<typeof classifyModelHealthFailure>,
      httpStatus: number | null,
    ): Promise<void> {
      if (probing || healthMode !== 'read-write') return;
      try {
        await healthStore.recordHealthResult({
          accountId: model.accountId,
          modelId: model.upstreamModelId,
          status: classification.status,
          cooldownKind: classification.cooldownKind,
          cooldownUntilMs:
            classification.cooldownKind === 'none' ? null : stamp + classification.cooldownMs,
          httpStatus,
          reasonCode: classification.reasonCode,
          checkedAtMs: stamp,
          source: 'runtime',
        });
        softCooldowns.clear(model.accountId, model.upstreamModelId, observedSeq);
      } catch {
        durableHealth = false;
      }
    }
    let selectionRowsById = new Map<string, JevSelectionRow>();
    let selectionRankById = new Map<string, number>();
    let selectionTieRankById = new Map<string, number>();
    let rollingKeyByModelId = new Map<string, string>();
    let qualityEligibleByModelId = new Map<string, boolean>();
    let localQuotaEligibleByModelId = new Map<string, boolean>();
    let accountUpdatedAtById = new Map<string, number>();
    function buildEvidenceFor(
      candidateId: string,
      responseOverride?: NonNullable<JevOptionEvidence['response']>,
    ): JevOptionEvidence {
      const model = resolvedById.get(candidateId);
      if (!model) {
        return {
          quota: { status: 'unk' },
          ages: {},
          ...(responseOverride ? { response: responseOverride } : {}),
        };
      }
      const routeFingerprint = requestScope.resolved.fingerprint;
      const recentKey = `${routeFingerprint}\0${model.id}`;
      const memory = recentOutcomes.get(recentKey) ?? [];
      const stateKey = `self-service/${digest([model.id, routeFingerprint])}`;
      const target = targets.getState(stateKey, now());
      const health = healthMap?.get(modelHealthKey(model.accountId, model.upstreamModelId));
      const auditLast = auditSuccessAt.get(modelHealthKey(model.accountId, model.upstreamModelId));
      const currentTime = now();
      const okOutcomes = memory.filter((entry) => entry.ok200);
      const failedOutcomes = memory.filter((entry) => entry.failed);
      let streak = 0;
      for (let index = memory.length - 1; index >= 0; index--) {
        if (memory[index]?.failed === true) streak++;
        else break;
      }
      const latencies = memory
        .map((entry) => entry.latencyMs)
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      const latencyMs =
        target.latencyEmaMs !== null
          ? target.latencyEmaMs
          : latencies.length > 0
            ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length)
            : null;
      const lastMemory = memory.at(-1);
      const usedAt = lastMemory?.at ?? health?.lastCheckedAtMs ?? null;
      const okCandidates: number[] = [];
      for (const entry of memory) if (entry.ok200) okCandidates.push(entry.at);
      if (health?.lastOkAtMs != null) okCandidates.push(health.lastOkAtMs);
      if (auditLast !== undefined) okCandidates.push(auditLast);
      const okAt = okCandidates.length > 0 ? Math.max(...okCandidates) : undefined;
      const badCandidates: number[] = [];
      for (const entry of memory) if (entry.failed) badCandidates.push(entry.at);
      if (
        health &&
        health.status !== 'ok' &&
        health.status !== 'unverified' &&
        health.lastCheckedAtMs !== null
      )
        badCandidates.push(health.lastCheckedAtMs);
      const badAt = badCandidates.length > 0 ? Math.max(...badCandidates) : undefined;
      const lastStatus = lastMemory?.status ?? health?.httpStatus ?? undefined;
      let quotaStatus: 'ok' | 'lim' | 'unk' = 'unk';
      if (
        health?.status === 'rate_limited' ||
        (target.circuit === 'open' && target.reason === 'rate-limit') ||
        lastStatus === 429
      )
        quotaStatus = 'lim';
      else if (health?.status === 'ok' || lastMemory?.ok200 === true) quotaStatus = 'ok';
      const cooldownUntil =
        target.circuit === 'open' && target.blockedUntilMs !== null
          ? target.blockedUntilMs
          : (health?.cooldownUntilMs ?? null);
      const cooldownMs =
        cooldownUntil !== null
          ? Math.max(0, cooldownUntil - currentTime)
          : health !== undefined || memory.length > 0
            ? 0
            : undefined;
      const previousResponse: JevOptionEvidence['response'] | undefined = lastMemory
        ? {
            ...(lastMemory.status !== undefined ? { status: lastMemory.status } : {}),
            ...(lastMemory.shape !== undefined ? { shape: lastMemory.shape } : {}),
            ...(lastMemory.mime !== undefined ? { mime: lastMemory.mime } : {}),
            ...(lastMemory.finish !== undefined ? { finish: lastMemory.finish } : {}),
            ...(lastMemory.usage !== undefined ? { usage: lastMemory.usage } : {}),
          }
        : health?.httpStatus != null
          ? { status: health.httpStatus }
          : undefined;
      const response = responseOverride ?? previousResponse;
      return {
        ...(latencyMs !== null ? { latencyMs } : {}),
        ok200: okOutcomes.length,
        tries: memory.length,
        streak,
        failures: failedOutcomes.length,
        quota: {
          status: quotaStatus,
          ...(cooldownMs !== undefined ? { cooldownMs } : {}),
        },
        ages: {
          ...(usedAt !== null ? { usedMs: Math.max(0, currentTime - usedAt) } : {}),
          usedKnown: usedAt !== null,
          ...(okAt !== undefined ? { okMs: Math.max(0, currentTime - okAt) } : {}),
          okKnown: okAt !== undefined,
          okNever: okAt === undefined && auditAvailable && health?.status !== 'ok',
          ...(badAt !== undefined ? { badMs: Math.max(0, currentTime - badAt) } : {}),
          badKnown: badAt !== undefined,
        },
        ...(response ? { response } : {}),
        ...(() => {
          const selection = selectionRowsById.get(candidateId);
          return selection === undefined ? {} : { selection };
        })(),
      };
    }

    async function loadResearchJevClient(
      decisionSignal: AbortSignal,
      onFailureStage?: (stage: JevFailureStage) => void,
    ): Promise<ManagementJevChoicePort | undefined> {
      if (guard && !(await guard.allowJev())) return undefined;
      if (ports.loadJevChoice) {
        try {
          return await waitForStreamOperation(
            ports.loadJevChoice(decisionSignal, onFailureStage),
            decisionSignal,
          );
        } catch (error) {
          onFailureStage?.(
            decisionSignal.aborted ? (signal.aborted ? 'abort' : 'timeout') : 'unknown',
          );
          throw error;
        }
      }
      let stage: JevFailureStage = 'config-read';
      try {
        if (decisionSignal.aborted) {
          stage = signal.aborted ? 'abort' : 'timeout';
          throw new SelfServiceError(503);
        }
        const store = createPostgresBuiltinJevConfigStore({
          connection,
          wrappingKeyFile: ports.wrappingKeyFile,
          now,
        });
        const schema = await connection.query(
          "SELECT to_regclass('management_jev_config') IS NOT NULL AS exists",
          [],
        );
        if (decisionSignal.aborted) {
          stage = signal.aborted ? 'abort' : 'timeout';
          throw new SelfServiceError(503);
        }
        const config = (schema.rows[0] as { exists?: boolean } | undefined)?.exists
          ? await waitForStreamOperation(store.get(), decisionSignal)
          : undefined;
        if (decisionSignal.aborted) {
          stage = signal.aborted ? 'abort' : 'timeout';
          throw new SelfServiceError(503);
        }
        if (!config) return ports.jevChoice;
        if (config.enabled && config.tokenConfigured) {
          stage = 'endpoint';
          return createConfiguredJevChoiceClient({
            ...config,
            resolveToken: async () => {
              let tokenStage: JevFailureStage = 'credential-snapshot';
              try {
                if (decisionSignal.aborted) {
                  tokenStage = signal.aborted ? 'abort' : 'timeout';
                  throw new SelfServiceError(503);
                }
                return await connection.transaction(async (tx) => {
                  await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
                  const bound = createPostgresBuiltinJevConfigStore({
                    connection: { transaction: (callback) => callback(tx) },
                    wrappingKeyFile: ports.wrappingKeyFile,
                    now,
                  });
                  const current = await bound.get();
                  if (decisionSignal.aborted) {
                    tokenStage = signal.aborted ? 'abort' : 'timeout';
                    throw new SelfServiceError(503);
                  }
                  if (canonical(current) !== canonical(config)) {
                    onFailureStage?.('credential-snapshot');
                    throw new SelfServiceError(503);
                  }
                  tokenStage = 'credential-read';
                  const token = await bound.resolveToken();
                  if (decisionSignal.aborted) {
                    tokenStage = signal.aborted ? 'abort' : 'timeout';
                    throw new SelfServiceError(503);
                  }
                  if (token === undefined) onFailureStage?.('credential-read');
                  return token;
                });
              } catch (error) {
                onFailureStage?.(tokenStage);
                throw error;
              }
            },
            ...(ports.httpsRequest ? { httpsRequest: ports.httpsRequest } : {}),
            ...(ports.resolveHost ? { resolveHost: ports.resolveHost } : {}),
          });
        }
        return undefined;
      } catch (error) {
        onFailureStage?.(stage);
        throw error;
      }
    }

    // Read the unconsumed plan in one batch. A 402 on any model covers only
    // its own account. A failed refresh leaves the last known expiry intact.
    async function refreshPaymentHealth(currentAccountId?: string) {
      const accountIds = new Set<string>();
      if (currentAccountId !== undefined) accountIds.add(currentAccountId);
      if (currentAccountId === undefined || routingQualityEnforcementEnabled) {
        for (const id of remainingCandidateIds) {
          const candidate = resolvedById.get(id);
          if (candidate) accountIds.add(candidate.accountId);
        }
      }
      let covered = [...accountIds];
      let latest: Awaited<ReturnType<typeof healthStore.getHealthMap>>;
      try {
        latest = await healthStore.getHealthMap(covered);
      } catch (error) {
        if (currentAccountId === undefined || covered.length === 1) throw error;
        // A malformed alternate must not suppress the current account's own
        // admission check. Only reconcile the scope we could actually read.
        healthMapUnreadable = true;
        covered = [currentAccountId];
        latest = await healthStore.getHealthMap(covered);
      }
      for (const id of covered) admissionPaymentUntil.delete(id);
      for (const record of latest.values()) {
        softCooldowns.reconcileDurableAccount(record.accountId, record);
        if (record.httpStatus === 402 && record.cooldownUntilMs !== null) {
          admissionPaymentUntil.set(
            record.accountId,
            Math.max(admissionPaymentUntil.get(record.accountId) ?? 0, record.cooldownUntilMs),
          );
        }
      }
      return latest;
    }

    async function tryJudgeBufferedReply(
      model: RegisteredModel,
      completion: ChatCompletion,
      observedStatus: number | undefined,
      responseEvidence: NonNullable<JevOptionEvidence['response']>,
    ): Promise<void> {
      if (probing || router.strategy !== 'jev' || replyJudgmentUsed || guard?.skipJev) return;
      if (isToolContinuationRequest(request)) return;
      if ((request as { readonly stream?: unknown }).stream === true) return;
      if (attemptNumber >= router.maxAttempts) return;
      const hasUnattemptedAlternate = (health = healthMap) => {
        const stamp = now();
        const exclusions = compileRoutingExclusions(stamp);
        for (const id of remainingCandidateIds) {
          const candidate = resolvedById.get(id);
          if (!candidate) continue;
          const account = accountsById.get(candidate.accountId);
          if (
            account &&
            !isBindingExcludedAt(exclusions, candidate, account) &&
            !paymentRejectedAccountIds.has(candidate.accountId) &&
            !softCooldowns.isAccountCooled(candidate.accountId, stamp) &&
            (admissionPaymentUntil.get(candidate.accountId) ?? 0) <= stamp &&
            isHealthSelectable(
              health?.get(modelHealthKey(candidate.accountId, candidate.upstreamModelId)),
              stamp,
            ) &&
            (lockedQuotaEligibleByAccount.get(candidate.accountId) ??
              localQuotaEligibleByModelId.get(id) ??
              true)
          )
            return true;
        }
        return false;
      };
      if (!hasUnattemptedAlternate()) return;
      if (observedStatus !== 200) return;
      if (completion.choices[0]?.finish_reason !== 'stop') return;
      if (completion.usage !== undefined) return;
      const message = completion.choices[0].message;
      if (message.tool_calls !== undefined && message.tool_calls.length > 0) return;
      if (typeof message.refusal === 'string' && message.refusal.trim().length > 0) return;
      if (typeof message.reasoning === 'string' && message.reasoning.trim().length > 0) return;
      if (message.reasoning_details !== undefined && message.reasoning_details.length > 0) return;
      if (typeof message.content !== 'string') return;
      const trimmed = message.content.trim();
      if (trimmed.length === 0 || [...trimmed].length > 160) return;
      const descriptors = mapJevReplyDescriptors(trimmed);
      if (!descriptors || descriptors.length === 0) return;
      const lowerReply = trimmed.toLowerCase();
      if (lowerReply.length >= 4) {
        const echoed = request.messages.some((message) => {
          if (typeof message.content === 'string')
            return message.content.toLowerCase().includes(lowerReply);
          if (Array.isArray(message.content)) {
            return message.content.some(
              (part) =>
                typeof part === 'object' &&
                part !== null &&
                typeof (part as { text?: unknown }).text === 'string' &&
                (part as { text: string }).text.toLowerCase().includes(lowerReply),
            );
          }
          return false;
        });
        if (echoed) return;
      }
      const remainingMs = effectiveDeadlineAt - now();
      if (remainingMs <= JUDGMENT_DEADLINE_HEADROOM_MS || input.signal.aborted || deadlineExpired())
        return;
      replyJudgmentUsed = true;
      const judgmentStartedAt = now();
      const judgmentStartedPerf = performance.now();
      const judgeBudgetMs = Math.max(1, Math.min(250, remainingMs - JUDGMENT_DEADLINE_HEADROOM_MS));
      const judgeSignal = AbortSignal.any([
        signal,
        input.signal,
        AbortSignal.timeout(judgeBudgetMs),
      ]);
      let client: ManagementJevChoicePort | undefined;
      try {
        client = await waitForStreamOperation(loadResearchJevClient(judgeSignal), judgeSignal);
      } catch {
        client = undefined;
      }
      if (!client || typeof client.judgeReply !== 'function') return;
      const baseState = buildJevRequestState({ request, sharePrompt: false });
      const judgmentRequestState = {
        signals: baseState.signals,
        evidence: {
          [model.id]: buildEvidenceFor(model.id, responseEvidence),
        },
      };
      let summary: JevJudgmentSummary;
      try {
        summary = await waitForStreamOperation(
          client.judgeReply({
            ...(guard ? { allowEgress: guard.allowJev } : {}),
            route: {
              id: router.id,
              alias: router.id,
              strategy: 'jev',
              candidates: [],
              research: { enabled: true, sharePrompt: false },
            },
            requestState: judgmentRequestState,
            selectedCandidateId: model.id,
            replyDescriptors: descriptors,
            signal: judgeSignal,
            now,
          }),
          judgeSignal,
        );
      } catch {
        summary = {
          outcome: 'unknown',
          reason: judgeSignal.aborted ? 'timeout' : 'jev-error',
          latencyMs: 0,
          minProbability: 0.9,
          minMargin: 0.8,
          descriptorCount: descriptors.length,
        };
      }
      const safeSummary: JevJudgmentSummary =
        summary && typeof summary === 'object'
          ? summary
          : { outcome: 'unknown', reason: 'jev-error' };
      const retryEnabled = ports.allowSemanticNonAnswerRetry === true;
      const confidence =
        typeof safeSummary.selectedProbability === 'number'
          ? safeSummary.selectedProbability
          : safeSummary.topProbability;
      const confident =
        safeSummary.outcome === 'service_error_only' &&
        typeof confidence === 'number' &&
        confidence >= 0.9 &&
        typeof safeSummary.margin === 'number' &&
        safeSummary.margin >= 0.8;
      const judgmentElapsedMs = Math.max(
        0,
        now() - judgmentStartedAt,
        Math.round(performance.now() - judgmentStartedPerf),
      );
      const aborted = () =>
        input.signal.aborted ||
        deadlineExpired() ||
        effectiveDeadlineAt - now() <= JUDGMENT_DEADLINE_HEADROOM_MS;
      let retryHealth = healthMap;
      let retryRefreshFailed = false;
      // A durable payment rejection may have appeared while Jev was judging.
      // Only a prospective semantic failure needs another health read.
      if (retryEnabled && confident && !aborted() && healthMode !== 'unavailable') {
        try {
          retryHealth = await refreshPaymentHealth();
        } catch {
          healthMapUnreadable = true;
          // Keep the buffered success when the alternate cannot be confirmed.
          retryRefreshFailed = true;
        }
      }
      const retryTriggered =
        !retryRefreshFailed &&
        retryEnabled &&
        confident &&
        !aborted() &&
        hasUnattemptedAlternate(retryHealth);
      const boundedProbability = (value: unknown): number | undefined =>
        typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
          ? value
          : undefined;
      const boundedMargin = (value: unknown): number | undefined =>
        typeof value === 'number' && Number.isFinite(value) && value >= -1 && value <= 1
          ? value
          : undefined;
      const topProbability = boundedProbability(safeSummary.topProbability);
      const selectedProbability = boundedProbability(safeSummary.selectedProbability);
      const margin = boundedMargin(safeSummary.margin);
      const minProbability = boundedProbability(safeSummary.minProbability);
      const minMargin = boundedProbability(safeSummary.minMargin);
      const recorded: JevJudgmentSummary = {
        outcome:
          safeSummary.outcome === 'answered' || safeSummary.outcome === 'service_error_only'
            ? safeSummary.outcome
            : 'unknown',
        ...(typeof safeSummary.reason === 'string' &&
        safeSummary.reason.length > 0 &&
        safeSummary.reason.length <= 64 &&
        !/[\p{Cc}]/u.test(safeSummary.reason)
          ? { reason: safeSummary.reason }
          : {}),
        ...(topProbability !== undefined ? { topProbability } : {}),
        ...(selectedProbability !== undefined ? { selectedProbability } : {}),
        ...(margin !== undefined ? { margin } : {}),
        ...(minProbability !== undefined ? { minProbability } : {}),
        ...(minMargin !== undefined ? { minMargin } : {}),
        latencyMs: judgmentElapsedMs,
        ...(typeof safeSummary.httpStatus === 'number' &&
        Number.isSafeInteger(safeSummary.httpStatus) &&
        safeSummary.httpStatus >= 100 &&
        safeSummary.httpStatus <= 599
          ? { httpStatus: safeSummary.httpStatus }
          : {}),
        ...(safeSummary.budgetCap === 'state-chars' ||
        safeSummary.budgetCap === 'head' ||
        safeSummary.budgetCap === 'rendered' ||
        safeSummary.budgetCap === 'options'
          ? { budgetCap: safeSummary.budgetCap }
          : {}),
        descriptorCount: descriptors.length,
        retryEnabled,
        retryTriggered,
      };
      judgments.set(model.id, recorded);
      if (retryTriggered) {
        throw new DirectProviderFailure(
          'other',
          true,
          true,
          undefined,
          observedStatus,
          false,
          false,
          false,
          false,
          undefined,
          true,
        );
      }
    }

    /** One pinned upstream exchange, shared by every adapter so custody and classification agree. */
    async function invokeModel(
      modelId: string,
      send: (
        model: RegisteredModel,
        account: NonNullable<Awaited<ReturnType<SelfServiceModels['account']>>>,
        transport: {
          readonly resolveSecret: (reference: string) => Promise<string | undefined>;
          readonly fetch: typeof fetch;
          readonly timeoutMs: number;
          readonly signal: AbortSignal;
        },
      ) => Promise<ChatCompletion>,
    ): Promise<ChatCompletion> {
      if (guard?.failure) throw new DirectProviderFailure('other', false, false);
      await fresh();
      const model = scope?.resolved.models.find((m) => m.id === modelId);
      if (!model) throw new SelfServiceError(503);
      const account = await models.account(model.accountId);
      const state = attempts.get(model.id);
      if (!account || !state) throw new SelfServiceError(503);
      if (
        isFreeCatalogOnlyProviderKind(account.providerKind) &&
        !isVerifiedFreeModelPair(
          account.providerKind,
          model.upstreamModelId,
          model.basePath,
          'chat',
        )
      )
        throw new SelfServiceError(503);
      let pin: Awaited<ReturnType<typeof resolvePublicEndpoint>> | undefined;
      let stored: string | undefined;
      let key: string | undefined;
      let observed404OnErrorRead = false;
      let errorBody404Incomplete = false;
      let observedStatus: number | undefined;
      let observedContentType: string | undefined;
      let observedBody: Uint8Array | undefined;
      let observedBodyComplete = true;
      let captured400Message: string | undefined;
      let started = false;
      const attemptStartedAt = now();
      const attemptTimeoutMs = playground
        ? Math.max(
            1,
            Math.floor(
              Math.min(
                PLAYGROUND_ATTEMPT_TIMEOUT_MS,
                model.timeoutMs,
                effectiveDeadlineAt - attemptStartedAt,
              ),
            ),
          )
        : Math.min(model.timeoutMs, router.totalTimeoutMs);
      const attemptTimeout = AbortSignal.timeout(attemptTimeoutMs);
      const attemptSignal = AbortSignal.any([signal, attemptTimeout]);
      // Record the winning signal synchronously. A disconnect can follow before the catch runs.
      let firstAbort: AttemptAbortCause | undefined;
      const recordAbort = () => {
        if (firstAbort) return;
        if (playground?.firstAbort) firstAbort = playground.firstAbort;
        else if (input.signal.aborted) firstAbort = 'client-abort';
        else if (deadlineExpired()) firstAbort = 'deadline';
        else if (attemptTimeout.aborted || now() - attemptStartedAt >= attemptTimeoutMs)
          firstAbort = 'attempt-timeout';
      };
      attemptSignal.addEventListener('abort', recordAbort, { once: true });
      const assertAttemptLive = () => {
        recordAbort();
        if (firstAbort) throw abortedAttemptFailure(firstAbort);
      };
      try {
        assertAttemptLive();
        const completion = await send(model, account, {
          timeoutMs: attemptTimeoutMs,
          signal: attemptSignal,
          resolveSecret: async (reference) => {
            await fresh();
            assertAttemptLive();
            const origin = await resolvePublicEndpoint(
              { origin: account.origin, path: '/v1/chat/completions' },
              attemptSignal,
              ports.resolveHost,
            );
            assertAttemptLive();
            if (guard) await guard.recheck(state.id, binding(model, account));
            assertAttemptLive();
            stored = await waitForStreamOperation(resolveSecret(reference), attemptSignal);
            const request =
              stored && chatRequest(account.dialect, model.basePath, model.upstreamModelId, stored);
            if (!request) throw new SelfServiceError(503);
            pin = bindAdapterRequest(origin, { ...request, method: 'POST' });
            key = request.key;
            await fresh();
            assertAttemptLive();
            return key;
          },
          // The adapter's own URL is ignored: only the pinned host and dialect path are contacted.
          fetch: async (_url, init) => {
            if (!pin || !key || typeof init?.body !== 'string') throw new SelfServiceError(503);
            await fresh();
            assertAttemptLive();
            if (visionRequired && !(await visionSupported(model, account)))
              throw new DirectProviderFailure('other', false, false);
            if (guard) {
              await guard.recheck(state.id, binding(model, account));
              assertAttemptLive();
              guard.contact(state.id);
            }
            started = true;
            const captureQuota = !probing && playground === undefined;
            const response = await sendPinnedJson(
              pin,
              Buffer.from(init.body),
              key,
              AbortSignal.any([attemptSignal, ...(init.signal ? [init.signal] : [])]),
              {
                maxResponseBytes: 1048576,
                maxErrorBodyBytes: 16384,
                onHttpStatus: (status) => {
                  observedStatus = status;
                  if (status === 404) observed404OnErrorRead = true;
                },
                ...(captureQuota
                  ? {
                      onQuotaObservation: (
                        headersDistinct: Parameters<typeof parseQuotaObservations>[0],
                      ) => {
                        const accountUpdatedAtMs = accountUpdatedAtById.get(account.id);
                        if (accountUpdatedAtMs === undefined) return;
                        const observations = parseQuotaObservations(headersDistinct, now(), {
                          providerKind: account.providerKind,
                          upstreamModelId: model.upstreamModelId,
                        });
                        for (const observation of observations) {
                          evidenceStore.recordQuota({
                            accountId: account.id,
                            providerKind: account.providerKind,
                            origin: account.origin,
                            basePath: model.basePath,
                            upstreamModelId: observation.upstreamModelId,
                            scope: observation.scope,
                            unit: observation.unit,
                            enabled: true,
                            updatedAtMs: accountUpdatedAtMs,
                            accountUpdatedAtMs,
                            remaining: observation.remaining,
                            limitUnits: observation.limitUnits,
                            resetAtMs: observation.resetAtMs,
                            observedAtMs: observation.observedAtMs,
                            expiresAtMs: observation.expiresAtMs,
                          });
                        }
                      },
                    }
                  : {}),
                onResponseStarted: () => {},
                ...(ports.httpsRequest ? { request: ports.httpsRequest } : {}),
              },
            );
            observedStatus = response.status;
            observedContentType = response.contentType;
            observedBody = response.body;
            observedBodyComplete = response.errorBodyComplete !== false;
            if (
              (response.status === 400 || response.status === 422) &&
              response.errorBodyComplete !== false &&
              response.body.byteLength > 0
            )
              captured400Message = extractBounded400ErrorMessage(response.body);
            if (response.status === 404 && response.errorBodyComplete === false) {
              errorBody404Incomplete = true;
              throw new DirectProviderFailure(
                'other',
                true,
                true,
                undefined,
                404,
                false,
                false,
                false,
                false,
                attemptSignal.aborted ? 'aborted' : 'read-error',
              );
            }
            return new Response(
              [204, 205, 304].includes(response.status) ? null : Buffer.from(response.body),
              {
                status: response.status,
                headers: {
                  ...(response.retryAfter === undefined
                    ? {}
                    : { 'retry-after': response.retryAfter }),
                  ...(response.contentType === undefined
                    ? {}
                    : { 'content-type': response.contentType }),
                },
              },
            );
          },
        });
        const text = JSON.stringify(completion);
        if (
          (!account.keyless && [stored, key].some((value) => text.includes(value ?? '\0'))) ||
          text.includes(account.credentialRef)
        )
          throw new DirectProviderFailure('other', true, true);
        const responseEvidence: NonNullable<JevOptionEvidence['response']> = {
          status: observedStatus ?? 200,
          shape: 'obj',
          mime: observedContentType
            ? compactMimeOf(contentTypeClassOf(observedContentType))
            : 'json',
          finish: compactFinishOf(completion.choices[0]?.finish_reason),
          usage: completion.usage !== undefined,
        };
        await tryJudgeBufferedReply(model, completion, observedStatus, responseEvidence);
        await fresh(playground !== undefined);
        const successStatus = observedStatus ?? 200;
        if (probeCapture) probeCapture.upstream = { httpStatus: successStatus };
        if (observedStatus !== undefined) observedHttpStatus.set(model.id, observedStatus);
        recordRecentOutcome(`${requestScope.resolved.fingerprint}\0${model.id}`, {
          at: now(),
          ...(observedStatus !== undefined ? { status: observedStatus } : {}),
          shape: 'obj',
          mime: observedContentType
            ? compactMimeOf(contentTypeClassOf(observedContentType))
            : 'json',
          finish: compactFinishOf(completion.choices[0]?.finish_reason),
          usage: completion.usage !== undefined,
          ok200: observedStatus === 200,
          failed: false,
          latencyMs: Math.max(0, now() - attemptStartedAt),
        });
        if (routingQualityEnforcementEnabled && !probing) {
          const rollingKey = rollingKeyByModelId.get(model.id);
          const rollingAt = now();
          const excluded =
            firstAbort !== undefined ||
            input.signal.aborted ||
            deadlineExpired() ||
            rollingAt - attemptStartedAt >= attemptTimeoutMs;
          if (rollingKey !== undefined && !excluded) {
            recordRollingAttempt(
              rollingKey,
              {
                at: rollingAt,
                outcome: 'ok',
                durationMs: Math.max(0, rollingAt - attemptStartedAt),
              },
              rollingAt,
            );
          }
        }
        const completionHealth = classifyModelHealthFailure({ httpStatus: successStatus });
        if (!probing && completionHealth.status === 'ok') {
          const observedAt = now();
          const observedSeq = softCooldowns.observe();
          softCooldowns.clear(model.accountId, model.upstreamModelId, observedSeq, observedAt);
          softCooldowns.clearAccount(model.accountId, observedSeq, observedAt);
          await persistHealth(model, observedAt, observedSeq, completionHealth, 200);
        }
        const responseCompletion =
          bounded.google_cache?.mode === 'create' && createdGoogleCache
            ? {
                ...completion,
                google_cache: {
                  name: createdGoogleCache.name,
                  expires_at_ms: createdGoogleCache.expiresAtMs,
                },
              }
            : completion;
        return responseCompletion;
      } catch (error) {
        if (error instanceof GuardrailRejected) {
          if (probeCapture) probeCapture.localDenial ??= new SelfServiceError(503);
          throw new DirectProviderFailure('other', false, false);
        }
        if (
          typeof observedStatus === 'number' &&
          Number.isSafeInteger(observedStatus) &&
          observedStatus >= 100 &&
          observedStatus <= 599
        )
          observedHttpStatus.set(model.id, observedStatus);
        let effectiveError: unknown =
          (observed404OnErrorRead || errorBody404Incomplete) &&
          error instanceof DirectProviderFailure &&
          (error.httpStatus ?? error.upstreamStatus) !== 404
            ? new DirectProviderFailure(
                'other',
                true,
                true,
                undefined,
                404,
                false,
                false,
                false,
                false,
                attemptSignal.aborted ? 'aborted' : 'read-error',
              )
            : error;
        const deadlineHit = deadlineExpired();
        recordAbort();
        const abortCause = firstAbort;
        // The adapter may time out before the buffered fetch settles. Keep observed headers
        // authoritative for both the reservation handoff and managed retry decision.
        const incomplete = observedBody === undefined || !observedBodyComplete;
        if (
          observedStatus !== undefined &&
          observedStatus >= 200 &&
          observedStatus < 300 &&
          incomplete
        ) {
          effectiveError = new DirectProviderFailure(
            abortCause === 'attempt-timeout' || abortCause === 'deadline' ? 'timeout' : 'other',
            true,
            true,
            undefined,
            observedStatus,
            true,
          );
        } else if (
          observedStatus === 429 &&
          (incomplete || isExplicitHardQuotaOrPaymentBody(observedBody, true))
        ) {
          // A truncated body cannot rule out exhausted credits or a payment requirement.
          effectiveError = new DirectProviderFailure(
            'other',
            true,
            true,
            undefined,
            429,
            false,
            false,
            false,
            false,
            undefined,
            false,
            true,
          );
        }
        if (abortCause && effectiveError instanceof DirectProviderFailure) {
          if (
            abortCause === 'client-abort' ||
            incomplete ||
            effectiveError.category === 'timeout' ||
            effectiveError.networkError ||
            !started
          )
            effectiveError.abortCause = abortCause;
        } else if (abortCause && !started && !(effectiveError instanceof OpenRouterChatFailure)) {
          effectiveError = abortedAttemptFailure(abortCause);
        }
        if (effectiveError instanceof DirectProviderFailure)
          effectiveError.requestStarted = started;
        if (started || observedStatus !== undefined) {
          const failureShape = observedBody
            ? compactShapeOf(
                bodyShapeOf(observedBody, observedBodyComplete, observedContentType, 'read-error'),
              )
            : undefined;
          recordRecentOutcome(`${requestScope.resolved.fingerprint}\0${model.id}`, {
            at: now(),
            ...(observedStatus !== undefined ? { status: observedStatus } : {}),
            ...(failureShape !== undefined ? { shape: failureShape } : {}),
            mime: compactMimeOf(contentTypeClassOf(observedContentType)),
            usage: false,
            failed: true,
            ok200: false,
            latencyMs: Math.max(0, now() - attemptStartedAt),
          });
          if (routingQualityEnforcementEnabled && !probing) {
            const rollingKey = rollingKeyByModelId.get(model.id);
            const excluded =
              abortCause === 'client-abort' ||
              abortCause === 'deadline' ||
              input.signal.aborted ||
              deadlineHit ||
              (effectiveError instanceof DirectProviderFailure && effectiveError.clientAborted);
            if (rollingKey !== undefined && !excluded) {
              const status =
                observedStatus ??
                (effectiveError instanceof DirectProviderFailure
                  ? effectiveError.httpStatus
                  : effectiveError instanceof OpenRouterChatFailure
                    ? (effectiveError.httpStatus ?? effectiveError.upstreamStatus)
                    : undefined);
              const category =
                effectiveError instanceof DirectProviderFailure
                  ? effectiveError.classificationCategory
                  : effectiveError instanceof OpenRouterChatFailure
                    ? effectiveError.category
                    : 'other';
              let outcome: RollingAttemptOutcome;
              if (status === 429 || category === 'rate-limit') outcome = 'rate_limited_429';
              else if (
                (typeof status === 'number' && status >= 500 && status <= 599) ||
                category === 'server-error'
              )
                outcome = 'server_5xx';
              else if (category === 'timeout' || abortCause === 'attempt-timeout')
                outcome = 'timeout';
              else outcome = 'other_failure';
              const rollingAt = now();
              recordRollingAttempt(
                rollingKey,
                {
                  at: rollingAt,
                  outcome,
                  durationMs: Math.max(0, rollingAt - attemptStartedAt),
                },
                rollingAt,
              );
            }
          }
        }
        if (probeCapture) {
          if (!started) {
            probeCapture.localDenial ??=
              effectiveError instanceof SelfServiceError
                ? effectiveError
                : new SelfServiceError(503);
          } else if (
            effectiveError instanceof DirectProviderFailure ||
            effectiveError instanceof OpenRouterChatFailure
          ) {
            const observedErrorStatus =
              observedStatus ?? effectiveError.httpStatus ?? effectiveError.upstreamStatus;
            if (
              observedErrorStatus === 200 &&
              effectiveError.category !== 'timeout' &&
              !effectiveError.networkError
            ) {
              probeCapture.localDenial ??= new SelfServiceError(503);
            } else {
              probeCapture.upstream = {
                ...(observedErrorStatus !== undefined ? { httpStatus: observedErrorStatus } : {}),
                ...(effectiveError.category === 'timeout' ? { timeout: true } : {}),
                ...(effectiveError instanceof DirectProviderFailure && effectiveError.networkError
                  ? { networkError: true }
                  : {}),
                ...(effectiveError.retryAfterSeconds !== undefined
                  ? { retryAfterSeconds: effectiveError.retryAfterSeconds }
                  : {}),
                ...(captured400Message !== undefined ? { errorMessage: captured400Message } : {}),
              };
            }
          } else if (effectiveError instanceof SelfServiceError) {
            probeCapture.localDenial ??= effectiveError;
          } else {
            probeCapture.localDenial ??= new SelfServiceError(503);
          }
        }
        if (
          effectiveError instanceof DirectProviderFailure ||
          effectiveError instanceof OpenRouterChatFailure
        ) {
          const classificationCategory =
            effectiveError instanceof DirectProviderFailure
              ? effectiveError.classificationCategory
              : effectiveError.category === 'rate-limit' ||
                  effectiveError.category === 'server-error' ||
                  effectiveError.category === 'timeout'
                ? effectiveError.category
                : 'other';
          const verifiedNonbillableModelMissing =
            effectiveError instanceof DirectProviderFailure &&
            effectiveError.verifiedNonbillableModelMissing === true &&
            effectiveError.possiblyBilled === false;
          const nonUsageHttp404Fallback =
            effectiveError instanceof DirectProviderFailure &&
            effectiveError.nonUsageHttp404Fallback === true &&
            !errorBody404Incomplete;
          const nonAnswer =
            effectiveError instanceof DirectProviderFailure && effectiveError.nonAnswer === true;
          const hardQuotaOrPayment =
            effectiveError instanceof DirectProviderFailure &&
            effectiveError.hardQuotaOrPayment === true;
          state.retryable =
            classifyRoutingFailure({
              category: classificationCategory,
              httpStatus: effectiveError.httpStatus ?? effectiveError.upstreamStatus,
              networkError: effectiveError.networkError,
              contentDelivered: effectiveError.contentDelivered,
              retryAfterSeconds: effectiveError.retryAfterSeconds,
              clientAborted: abortCause === 'client-abort',
              possiblyBilled: effectiveError.possiblyBilled,
              verifiedNonbillableModelMissing,
              nonUsageHttp404Fallback,
              nonAnswer,
              hardQuotaOrPayment,
              allowPaymentFailover: true,
              ...(effectiveError instanceof DirectProviderFailure &&
              effectiveError.diagnosticReason !== undefined
                ? { diagnosticReason: effectiveError.diagnosticReason }
                : {}),
            }).disposition === 'failover' &&
            !deadlineHit &&
            !input.signal.aborted;
          state.uncertain = effectiveError.possiblyBilled;
          const observedErrorStatus =
            observedStatus ?? effectiveError.httpStatus ?? effectiveError.upstreamStatus;
          const paymentRejected =
            !probing &&
            started &&
            observedErrorStatus === 402 &&
            effectiveError instanceof DirectProviderFailure &&
            effectiveError.contentDelivered !== true &&
            state.retryable === true &&
            !deadlineHit &&
            !input.signal.aborted &&
            abortCause !== 'client-abort' &&
            abortCause !== 'deadline' &&
            !hardQuotaOrPayment &&
            !errorBody404Incomplete;
          if (paymentRejected) paymentRejectedAccountIds.add(model.accountId);
          if (observedStatus === 404 && effectiveError instanceof DirectProviderFailure) {
            const rawReason = effectiveError.diagnosticReason ?? 'read-error';
            const diagnosticReason = (
              AUDIT_HTTP404_DIAGNOSTIC_REASONS as readonly string[]
            ).includes(rawReason)
              ? (rawReason as DiagnosticReason)
              : 'read-error';
            attempt404Diagnostics.set(model.id, {
              diagnosticReason,
              bodyShape: bodyShapeOf(
                observedBody,
                observedBodyComplete,
                observedContentType,
                diagnosticReason,
              ),
              contentTypeClass: contentTypeClassOf(observedContentType),
              retryBlockedBy: retryBlockedByOf(state.retryable === true, diagnosticReason),
            });
          }
          const successlikeErrorStatus =
            observedStatus !== undefined && observedStatus >= 200 && observedStatus < 300;
          if (
            !probing &&
            started &&
            !signal.aborted &&
            !input.signal.aborted &&
            !successlikeErrorStatus
          ) {
            const prior = healthMap?.get(modelHealthKey(model.accountId, model.upstreamModelId));
            const priorStreak = prior?.cooldownKind === 'short' ? prior.consecutiveFailures : 0;
            const failureHealth = classifyModelHealthFailure({
              ...(observedErrorStatus !== undefined ? { httpStatus: observedErrorStatus } : {}),
              ...(effectiveError.category === 'timeout' ? { timeout: true } : {}),
              ...(effectiveError.networkError ? { networkError: true } : {}),
              ...(effectiveError.retryAfterSeconds !== undefined
                ? { retryAfterSeconds: effectiveError.retryAfterSeconds }
                : {}),
              ...(captured400Message !== undefined ? { errorMessage: captured400Message } : {}),
              consecutiveTransientFailures: priorStreak,
            });
            const observedAt = now();
            const observedSeq = softCooldowns.observe();
            await persistHealth(
              model,
              observedAt,
              observedSeq,
              failureHealth,
              observedErrorStatus !== undefined ? observedErrorStatus : null,
            );
            const provenNoUsage404 = nonUsageHttp404Fallback || verifiedNonbillableModelMissing;
            const attemptTimeout =
              effectiveError instanceof DirectProviderFailure
                ? effectiveError.classificationCategory === 'timeout'
                : effectiveError.category === 'timeout';
            const pendingSoftCooldownMs = provenNoUsage404
              ? SOFT_COOLDOWN_404_MS
              : attemptTimeout
                ? SOFT_COOLDOWN_TIMEOUT_MS
                : paymentRejected
                  ? SOFT_COOLDOWN_402_MS
                  : undefined;
            if (
              pendingSoftCooldownMs !== undefined &&
              (!durableHealth || healthMapUnreadable) &&
              state.retryable === true &&
              !deadlineHit &&
              !input.signal.aborted &&
              abortCause !== 'client-abort' &&
              abortCause !== 'deadline' &&
              !hardQuotaOrPayment &&
              !effectiveError.contentDelivered &&
              !errorBody404Incomplete &&
              effectiveError instanceof DirectProviderFailure
            ) {
              const observation: SoftCooldownObservation = {
                durationMs: pendingSoftCooldownMs,
                observedAt,
                ...(paymentRejected ? { scope: 'account' as const } : {}),
              };
              // A failed write after a readable writable map still needs its local cooldown.
              if (healthMode !== 'read-write' || healthMapUnreadable)
                softCooldowns.awaitDurableTakeover(
                  model.accountId,
                  paymentRejected ? undefined : model.upstreamModelId,
                  observedSeq,
                );
              softObservationSequences.set(observation, observedSeq);
              effectiveError.softCooldown = observation;
            }
          }
        }
        throw effectiveError;
      } finally {
        attemptSignal.removeEventListener('abort', recordAbort);
        stored = undefined;
        key = undefined;
      }
    }
    try {
      await fresh();
      if (!probing) {
        healthMode = await probeHealthMode();
        durableHealth = healthMode === 'read-write';
        if (healthMode !== 'unavailable') {
          const accountIds = [...new Set(capable.map((m) => m.accountId))];
          try {
            healthMap = await healthStore.getHealthMap(accountIds);
          } catch {
            healthMap = undefined;
            healthMapUnreadable = true;
          }
          if (healthMap) {
            if (durableHealth)
              for (const accountId of accountIds) softCooldowns.takeOver(accountId);
            for (const record of healthMap.values())
              softCooldowns.reconcileDurableAccount(record.accountId, record);
            for (const model of capable) {
              if (durableHealth) softCooldowns.takeOver(model.accountId, model.upstreamModelId);
              softCooldowns.reconcileDurable(
                model.accountId,
                model.upstreamModelId,
                healthMap.get(modelHealthKey(model.accountId, model.upstreamModelId)),
              );
            }
          }
          if (durableHealth) {
            for (const model of capable) {
              const record = healthMap?.get(modelHealthKey(model.accountId, model.upstreamModelId));
              if (record && (record.status === 'ok' || record.lastSource === 'manual_reset')) {
                targets.reset(
                  `self-service/${digest([model.id, scope.resolved.fingerprint])}`,
                  now(),
                );
              }
            }
          }
        }
        if (capable.length >= 2 && (await auditVerificationAvailable())) {
          auditAvailable = true;
          const candidateTargets = new Map<
            string,
            { readonly accountId: string; readonly modelId: string }
          >();
          const upstreamCandidates = new Map<string, RegisteredModel[]>();
          for (const model of capable) {
            candidateTargets.set(model.id, {
              accountId: model.accountId,
              modelId: model.upstreamModelId,
            });
            const matches = upstreamCandidates.get(model.upstreamModelId) ?? [];
            matches.push(model);
            upstreamCandidates.set(model.upstreamModelId, matches);
          }
          try {
            const verified = await healthStore.loadVerifiedModelsFromAudit({
              nowMs: now(),
              routeVersion: input.route.version,
              modelAlias: router.id,
              resolveTarget: (row) => {
                if (row.modelAlias !== router.id) return undefined;
                if (row.candidateId !== null) return candidateTargets.get(row.candidateId);
                if (row.upstreamModelId !== null) {
                  const matches = upstreamCandidates.get(row.upstreamModelId);
                  const match = matches?.length === 1 ? matches[0] : undefined;
                  return match
                    ? { accountId: match.accountId, modelId: match.upstreamModelId }
                    : undefined;
                }
                return undefined;
              },
            });
            for (const row of verified) {
              if (row.accountId !== null && row.modelId !== null) {
                const key = modelHealthKey(row.accountId, row.modelId);
                verifiedModelKeys.add(key);
                auditSuccessAt.set(key, row.lastSuccessAtMs);
              }
            }
          } catch {
            // Unreadable audit verification remains unverified.
          }
        }
      }
      const cacheWarmByModelId = new Map<string, boolean>();
      const guardedWarmByModelId = new Map<string, boolean>();
      const cacheWarmQuotaByAccountId = new Map<string, boolean>();
      if (handleScope || guardedHandleScope) {
        const stamp = now();
        const planningPaymentBlocked = active402BlockedAccounts(healthMap, stamp);
        const scopeFor = handleScope ? cacheWarmScopeFor : guardedCacheWarmScopeFor;
        const warmByModelId = handleScope ? cacheWarmByModelId : guardedWarmByModelId;
        for (const model of capable) {
          if (probing || model.enabled !== true) continue;
          const healthKey = modelHealthKey(model.accountId, model.upstreamModelId);
          if (!isHealthSelectable(healthMap?.get(healthKey), stamp)) continue;
          if (softCooldowns.isCooled(model.accountId, model.upstreamModelId, stamp)) continue;
          if (
            !probing &&
            (planningPaymentBlocked.has(model.accountId) ||
              softCooldowns.isAccountCooled(model.accountId, stamp))
          )
            continue;
          const account = accountsById.get(model.accountId);
          if (!account) continue;
          const scope = scopeFor(model, account);
          if (!scope) continue;
          if (handleScope) {
            if (!cacheWarm.lookup(scope, { refresh: false })) continue;
            let quotaAvailable = cacheWarmQuotaByAccountId.get(account.id);
            if (quotaAvailable === undefined) {
              quotaAvailable = await cacheWarmQuotaAvailable(account);
              cacheWarmQuotaByAccountId.set(account.id, quotaAvailable);
            }
            if (quotaAvailable) warmByModelId.set(model.id, true);
            continue;
          }
          let quotaAvailable = cacheWarmQuotaByAccountId.get(account.id);
          if (quotaAvailable === undefined) {
            quotaAvailable = await cacheWarmQuotaAvailable(account);
            cacheWarmQuotaByAccountId.set(account.id, quotaAvailable);
          }
          if (!quotaAvailable) continue;
          if (cacheWarm.lookup(scope, { refresh: false })) warmByModelId.set(model.id, true);
        }
      }
      const requestFingerprint = requestScope.resolved.fingerprint;
      const signalsForEvidence = buildJevRequestState({
        request,
        sharePrompt: router.sharePrompt,
      }).signals;
      const promptTextForClassification = routingPromptText(request);
      const hasReasoningForClassification = requestUsesReasoning({
        ...(request.reasoning_effort !== undefined
          ? { reasoningEffort: request.reasoning_effort }
          : {}),
        ...(request.reasoning !== undefined ? { reasoning: request.reasoning } : {}),
      });
      const detectedPromptClassification = classifyRoutingPrompt({
        text: promptTextForClassification.text,
        hasPriorHistory: request.messages.length > 1,
        hasTools: signalsForEvidence.hasTools,
        hasImages: visionRequired,
        hasReasoning: hasReasoningForClassification,
        truncated: promptTextForClassification.truncated,
      });
      let promptClassification: RoutingPromptClassification | undefined;
      let evidenceTask: ReturnType<typeof selectJevTask>;
      if (routingQualityEnforcementEnabled) {
        promptClassification = detectedPromptClassification;
        const trustedTask =
          promptClassification.task === 'code'
            ? ('code' as const)
            : promptClassification.task === 'reasoning'
              ? ('reasoning' as const)
              : undefined;
        evidenceTask = selectJevTask({
          hasImage: visionRequired,
          ...(request.reasoning_effort !== undefined
            ? { reasoningEffort: request.reasoning_effort }
            : {}),
          ...(request.reasoning !== undefined ? { reasoning: request.reasoning } : {}),
          ...(trustedTask === undefined ? {} : { trustedTask }),
        });
      } else {
        evidenceTask = selectJevTask({
          hasImage: visionRequired,
          ...(request.reasoning_effort !== undefined
            ? { reasoningEffort: request.reasoning_effort }
            : {}),
          ...(request.reasoning !== undefined ? { reasoning: request.reasoning } : {}),
        });
      }
      const requestLanguages = detectedPromptClassification.requiredLanguages;
      const requestContextDemand = bucketContextDemand(signalsForEvidence.estimatedContextTokens);
      const requestOutputDemand = bucketOutputDemand(signalsForEvidence.requestedMaxOutput);
      const qualityNow = routingQualityEnforcementEnabled ? now() : 0;
      const compiledQualityManifest = routingQualityEnforcementEnabled
        ? compileReviewedRoutingQualityManifest(reviewedRoutingQualityManifest, qualityNow)
        : undefined;
      const evidenceCtx = signalsForEvidence.estimatedContextTokens;
      const evidenceOut = signalsForEvidence.requestedMaxOutput ?? 0;
      const evidenceDemandTokens = Math.min(Number.MAX_SAFE_INTEGER, inputTokens + outputTokens);
      const selectionBindings = capable.flatMap((model) => {
        const account = accountsById.get(model.accountId);
        const canonicalOrigin = canonicalOriginOf(account?.origin);
        return canonicalOrigin === undefined
          ? []
          : [
              {
                modelId: model.id,
                accountId: model.accountId,
                canonicalOrigin,
                basePath: model.basePath,
                upstreamModelId: model.upstreamModelId,
              },
            ];
      });
      const runtimeEvidence = await evidenceStore
        .readRuntimeEvidence(selectionBindings, now())
        .catch(
          (): JevRuntimeSelectionEvidence => ({
            prices: new Map(),
            benchmarks: new Map(),
            quota: [],
          }),
        );
      const localQuotaByAccount = new Map<
        string,
        { readonly remaining: number; readonly limit: number; readonly unit: 'requests' | 'tokens' }
      >();
      const localAccounts: {
        readonly account: SelfServiceAccount;
        readonly limit: number;
        readonly windowMs: number;
        readonly tokens: boolean;
      }[] = [];
      for (const accountId of new Set(capable.map((model) => model.accountId))) {
        const account = accountsById.get(accountId);
        if (!account) continue;
        const limit = account.quotaLimit;
        if (
          limit === null ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          isUnmeasurableQuota(account.quotaUnit)
        )
          continue;
        const windowMs = Math.max(
          QUOTA_WINDOWS[account.quotaUnit ?? ''] ?? 0,
          QUOTA_RESETS[account.quotaResetPolicy ?? ''] ?? 0,
        );
        if (!windowMs) continue;
        localAccounts.push({
          account,
          limit,
          windowMs,
          tokens: ['TPD', 'TPM', 'TPM_MONTH'].includes(account.quotaUnit ?? ''),
        });
      }
      if (localAccounts.length > 0 && now() >= 0) {
        try {
          const result = await connection.query(
            `SELECT l.provider_id AS account_id,
                    count(*)::text AS requests,
                    COALESCE(sum(l.quota_units),0)::text AS tokens
             FROM unnest($1::text[], $2::bigint[]) AS w(account_id, since)
             JOIN self_service_attempt_liabilities l
               ON l.provider_id = w.account_id AND l.occurred_at_ms >= w.since
             GROUP BY l.provider_id`,
            [
              localAccounts.map((entry) => entry.account.id),
              localAccounts.map((entry) => String(Math.max(0, now() - entry.windowMs))),
            ],
          );
          const usedByAccount = new Map<string, { requests: number; tokens: number }>();
          for (const raw of result.rows) {
            const row = raw as { account_id?: unknown; requests?: unknown; tokens?: unknown };
            const accountId = row.account_id;
            const requests = parseSafeIntegerText(row.requests);
            const tokens = parseSafeIntegerText(row.tokens);
            if (typeof accountId === 'string' && requests !== undefined && tokens !== undefined)
              usedByAccount.set(accountId, { requests, tokens });
          }
          for (const entry of localAccounts) {
            const used = usedByAccount.get(entry.account.id) ?? { requests: 0, tokens: 0 };
            const consumed = entry.tokens ? used.tokens : used.requests;
            localQuotaByAccount.set(entry.account.id, {
              remaining: entry.limit - consumed,
              limit: entry.limit,
              unit: entry.tokens ? 'tokens' : 'requests',
            });
          }
        } catch {
          // Unavailable local evidence degrades to unknown headroom; locked admission remains.
        }
      }
      const bindingByModelId = new Map(
        selectionBindings.map((binding) => [binding.modelId, binding]),
      );
      const nextSelectionRows = new Map<string, JevSelectionRow>();
      const nextRollingKeyByModelId = new Map<string, string>();
      const nextRollingById = new Map<string, RollingReliabilitySummary>();
      const nextQualityEligibleByModelId = new Map<string, boolean>();
      const nextLocalQuotaEligibleByModelId = new Map<string, boolean>();
      for (const model of capable) {
        const binding = bindingByModelId.get(model.id);
        const bindingKey = binding
          ? jevRuntimeEvidenceKey({
              accountId: binding.accountId,
              canonicalOrigin: binding.canonicalOrigin,
              basePath: binding.basePath,
              upstreamModelId: binding.upstreamModelId,
            })
          : undefined;
        const price = bindingKey ? runtimeEvidence.prices.get(bindingKey) : undefined;
        const benchmarkList = bindingKey ? (runtimeEvidence.benchmarks.get(bindingKey) ?? []) : [];
        const matchingBenchmarks = benchmarkList.filter((row) => row.task === evidenceTask);
        const benchmarkRow = matchingBenchmarks[0];
        const duplicateBenchmark = matchingBenchmarks.length > 1;
        const localQuota = localQuotaByAccount.get(model.accountId);
        const localQuotaDemand =
          localQuota === undefined ? 0 : localQuota.unit === 'tokens' ? evidenceDemandTokens : 1;
        const localQuotaEligible =
          localQuota === undefined || localQuota.remaining >= localQuotaDemand;
        nextLocalQuotaEligibleByModelId.set(model.id, localQuotaEligible);
        let selectionBenchmarkTier: 'low' | 'mid' | 'high' | null = routingQualityEnforcementEnabled
          ? null
          : (benchmarkRow?.tier ?? null);
        const providerBounds = runtimeEvidence.quota
          .filter(
            (row) =>
              binding !== undefined &&
              row.accountId === model.accountId &&
              row.canonicalOrigin === binding.canonicalOrigin &&
              (row.scope === 'account' ||
                (row.basePath === model.basePath && row.upstreamModelId === model.upstreamModelId)),
          )
          .map((row) => ({
            remaining: row.remaining,
            limit: row.limitUnits,
            unit: row.unit,
          }));
        if (routingQualityEnforcementEnabled) {
          let qualityAllowed = false;
          if (
            binding !== undefined &&
            promptClassification !== undefined &&
            compiledQualityManifest !== undefined
          ) {
            const resolution = resolveReviewedRoutingQualityCandidate(compiledQualityManifest, {
              canonicalOrigin: binding.canonicalOrigin,
              basePath: binding.basePath,
              upstreamModelId: binding.upstreamModelId,
              task: evidenceTask,
              benchmark: benchmarkRow,
              duplicateBenchmark,
              nowMs: qualityNow,
            });
            const gate = evaluateCandidateTierAndLanguage({
              prompt: promptClassification,
              evidence: resolution.evidence,
              nowMs: qualityNow,
            });
            selectionBenchmarkTier = gate.effectiveTier === 'unknown' ? null : gate.effectiveTier;
            const bindingRevision =
              resolution.reason === 'ok' &&
              resolution.entry !== undefined &&
              resolution.benchmark !== undefined
                ? digest({
                    accountId: model.accountId,
                    canonicalOrigin: binding.canonicalOrigin,
                    basePath: binding.basePath,
                    upstreamModelId: binding.upstreamModelId,
                    manifestRevision: resolution.entry.revision,
                    benchmarkSourceId: resolution.benchmark.sourceId,
                    benchmarkRevision: resolution.benchmark.revision,
                  })
                : undefined;
            const rollingKey =
              bindingRevision === undefined
                ? undefined
                : digest({
                    routeFingerprint: requestFingerprint,
                    bindingRevision,
                    modelId: model.id,
                  });
            if (rollingKey !== undefined) nextRollingKeyByModelId.set(model.id, rollingKey);
            const rollingSummary = summarizeRollingReliability(
              rollingKey === undefined ? undefined : rollingAttempts.get(rollingKey),
              qualityNow,
            );
            nextRollingById.set(model.id, rollingSummary);
            qualityAllowed = gate.allowed && !rollingSummary.quarantined;
          }
          nextQualityEligibleByModelId.set(model.id, qualityAllowed);
        }
        const recent = recentOutcomes.get(`${requestFingerprint}\0${model.id}`) ?? [];
        const rowNowMs = routingQualityEnforcementEnabled ? qualityNow : now();
        const modelAccount = accountsById.get(model.accountId);
        const modelClassification = models.classifyModel(model.accountId, model.upstreamModelId);
        const visionResolution = modelAccount
          ? resolveVisionSupport({
              origin: modelAccount.origin,
              providerKind: modelAccount.providerKind,
              dialect: modelAccount.dialect,
              basePath: model.basePath,
              upstreamModelId: model.upstreamModelId,
              nowMs: rowNowMs,
              classification: modelClassification,
            })
          : undefined;
        const visionBucket = bucketVisionSupport({
          resolution: visionResolution?.source,
          classification: {
            modality: modelClassification.modality,
            classificationSource: modelClassification.classificationSource,
            inputModalities: modelClassification.inputModalities,
          },
        });
        nextSelectionRows.set(
          model.id,
          buildJevSelectionRow({
            hasImage: visionRequired,
            hasTools: signalsForEvidence.hasTools,
            messageCount: signalsForEvidence.messageCount,
            contextTokens: evidenceCtx,
            outputTokens: evidenceOut,
            nowMs: rowNowMs,
            benchmark: selectionBenchmarkTier,
            vision: visionBucket,
            price: price ? { inputRate: price.inputRate, outputRate: price.outputRate } : null,
            localQuota: localQuota ?? null,
            providerQuota: providerBounds,
            maxInputTokens: model.maxInputTokens,
            maxOutputTokens: model.maxOutputTokens,
            recentOutcomes: recent.map((entry) => ({
              at: entry.at,
              ok200: entry.ok200,
              ...(entry.latencyMs === undefined ? {} : { latencyMs: entry.latencyMs }),
            })),
            cacheWarm: cacheWarmByModelId.get(model.id),
            demandTokens: evidenceDemandTokens,
          }),
        );
      }
      selectionRowsById = nextSelectionRows;
      rollingKeyByModelId = nextRollingKeyByModelId;
      qualityEligibleByModelId = nextQualityEligibleByModelId;
      localQuotaEligibleByModelId = nextLocalQuotaEligibleByModelId;
      const rankedSelectionRows = [...capable]
        .map((model) => ({
          id: model.id,
          row: nextSelectionRows.get(model.id),
        }))
        .filter(
          (entry): entry is { readonly id: string; readonly row: JevSelectionRow } =>
            entry.row !== undefined,
        );
      const sortedSelectionRows = routingQualityEnforcementEnabled
        ? rankedSelectionRows.sort((left, right) =>
            compareJevSelectionRowsWithRolling(
              { ...left, rolling: nextRollingById.get(left.id) },
              { ...right, rolling: nextRollingById.get(right.id) },
            ),
          )
        : rankedSelectionRows.sort(compareJevSelectionRows);
      selectionRankById = new Map(sortedSelectionRows.map((entry, index) => [entry.id, index]));
      const tieRankByModelId = new Map<string, number>();
      let previousSelection: (typeof sortedSelectionRows)[number] | undefined;
      let selectionTieRank = -1;
      for (const entry of sortedSelectionRows) {
        const sameEvidence =
          previousSelection !== undefined &&
          (routingQualityEnforcementEnabled
            ? compareJevSelectionRowsWithRolling(
                {
                  ...previousSelection,
                  id: '',
                  rolling: nextRollingById.get(previousSelection.id),
                },
                { ...entry, id: '', rolling: nextRollingById.get(entry.id) },
              ) === 0
            : compareJevSelectionRows(
                { id: '', row: previousSelection.row },
                { id: '', row: entry.row },
              ) === 0);
        if (!sameEvidence) selectionTieRank++;
        tieRankByModelId.set(entry.id, selectionTieRank);
        previousSelection = entry;
      }
      selectionTieRankById = tieRankByModelId;
      accountUpdatedAtById = new Map();
      if (!probing && playground === undefined) {
        try {
          const accounts = await connection.query(
            'SELECT account_id, updated_at_ms::text AS updated_at_ms FROM management_provider_accounts WHERE account_id=ANY($1::text[])',
            [[...new Set(capable.map((model) => model.accountId))]],
          );
          for (const raw of accounts.rows) {
            const row = raw as { account_id?: unknown; updated_at_ms?: unknown };
            const updatedAt = parseSafeIntegerText(row.updated_at_ms);
            if (typeof row.account_id === 'string' && updatedAt !== undefined)
              accountUpdatedAtById.set(row.account_id, updatedAt);
          }
        } catch {
          // Missing version capture skips optional quota observations for this request.
        }
      }
      const strategy: RoutingStrategy | undefined =
        router.strategy === 'jev'
          ? {
              id: 'jev-research',
              select: async () => undefined,
              selectDetailed: async (
                candidates: readonly StrategyCandidate[],
              ): Promise<StrategySelectionResult> => {
                const stageTracker: { stage?: JevFailureStage } = {};
                const noteStage = (stage: JevFailureStage) => {
                  stageTracker.stage ??= stage;
                };
                const skipDecision = (
                  outcome: 'single-candidate' | 'tool-continuation',
                ): StrategySelectionResult => ({
                  jevDecision: {
                    outcome,
                    choice: null,
                    fallbackStrategy: 'priority',
                    fallbackReason: outcome,
                  },
                });
                const failureDecision = (
                  stage: JevFailureStage,
                  outcome: 'error' | 'timeout' = 'error',
                ): StrategySelectionResult => ({
                  jevDecision: {
                    outcome,
                    choice: null,
                    fallbackStrategy: 'priority',
                    fallbackReason: outcome === 'timeout' ? 'timeout' : 'jev-error',
                    jevFailureStage: stage,
                  },
                });
                const finalize = (
                  decision: JevDecisionSummary,
                  timeoutAbort: boolean,
                ): StrategySelectionResult => {
                  const failed = decision.outcome === 'error' || decision.outcome === 'timeout';
                  let normalized: JevDecisionSummary = decision;
                  if (failed && timeoutAbort) {
                    normalized = cancelledJevFailureDecision(decision, {
                      timeout: true,
                      fallbackStrategy: 'priority',
                    });
                  } else if (failed) {
                    const stage = stageTracker.stage ?? decision.jevFailureStage;
                    const resolvedStage: JevFailureStage = stage ?? 'unknown';
                    if (resolvedStage !== decision.jevFailureStage)
                      normalized = { ...decision, jevFailureStage: resolvedStage };
                  } else if (decision.jevFailureStage !== undefined) {
                    const { jevFailureStage: _omittedStage, ...withoutStage } = decision;
                    normalized = withoutStage;
                  }
                  return {
                    ...(normalized.outcome === 'selected' &&
                    normalized.choice &&
                    candidates.some((c) => c.id === normalized.choice)
                      ? { candidateId: normalized.choice }
                      : {}),
                    jevDecision: normalized,
                  };
                };
                if (isToolContinuationRequest(request)) return skipDecision('tool-continuation');
                if (candidates.length <= 1) return skipDecision('single-candidate');
                const decisionSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
                const timeoutAbort = () => decisionSignal.aborted && !signal.aborted;
                let client: ManagementJevChoicePort | undefined;
                try {
                  client = await waitForStreamOperation(
                    loadResearchJevClient(decisionSignal, noteStage),
                    decisionSignal,
                  );
                } catch {
                  if (decisionSignal.aborted) noteStage(signal.aborted ? 'abort' : 'timeout');
                  else noteStage('unknown');
                  const timeout = timeoutAbort();
                  return failureDecision(
                    stageTracker.stage ?? (timeout ? 'timeout' : 'abort'),
                    timeout ? 'timeout' : 'error',
                  );
                }
                if (!client) {
                  noteStage('client-missing');
                  return failureDecision('client-missing');
                }
                let baseState: ReturnType<typeof buildJevRequestState>;
                let evidence: Record<string, JevOptionEvidence>;
                try {
                  baseState = buildJevRequestState({
                    request,
                    sharePrompt: router.sharePrompt,
                  });
                  evidence = {};
                  for (const candidate of candidates) {
                    evidence[candidate.id] = {
                      ...buildEvidenceFor(candidate.id),
                      ...(cacheWarmByModelId.get(candidate.id) === true ? { cacheWarm: true } : {}),
                    };
                  }
                } catch {
                  noteStage('state');
                  return failureDecision('state');
                }
                let completed: JevDecisionSummary | undefined;
                try {
                  const decisionPromise = client.decide({
                    ...(guard ? { allowEgress: guard.allowJev } : {}),
                    route: {
                      id: router.id,
                      alias: router.id,
                      strategy: 'jev',
                      candidates: [],
                      research: { enabled: true, sharePrompt: router.sharePrompt },
                    },
                    candidates,
                    requestState: {
                      ...baseState,
                      ...(routingQualityEnforcementEnabled ? { task: evidenceTask } : {}),
                      languages: requestLanguages,
                      contextDemand: requestContextDemand,
                      outputDemand: requestOutputDemand,
                      evidence,
                    },
                    compact: true,
                    signal: decisionSignal,
                    now,
                  });
                  const decision = await waitForStreamOperation(
                    decisionPromise,
                    decisionSignal,
                    (value) => {
                      completed = value;
                    },
                  );
                  return finalize(decision, timeoutAbort());
                } catch {
                  if (completed === undefined && decisionSignal.aborted) {
                    // Give an abort-aware strategy one turn to return its completed observation.
                    await new Promise<void>((resolve) => setTimeout(resolve, 0));
                  }
                  if (decisionSignal.aborted) {
                    return {
                      jevDecision: cancelledJevFailureDecision(completed, {
                        timeout: timeoutAbort(),
                        fallbackStrategy: 'priority',
                      }),
                    };
                  }
                  if (completed !== undefined) return finalize(completed, false);
                  noteStage(stageTracker.stage ?? 'unknown');
                  return failureDecision(stageTracker.stage ?? 'unknown');
                }
              },
            }
          : undefined;
      const rankingByModelId = new Map(
        router.candidates.map((candidate) => [candidate.modelId, candidate]),
      );
      // Finish asynchronous policy reads before freezing the reservation and Jev pool.
      let requiresReservation = false;
      if (
        !routingQualityEnforcementEnabled ||
        capable.some((model) => qualityEligibleByModelId.get(model.id))
      ) {
        try {
          await fresh();
          if (deadlineExpired()) return denial('limit');
          const policy = await connection.query(
            'SELECT version FROM reservation_principals WHERE principal_id=$1',
            [principal.id],
          );
          requiresReservation = policy.rows.length > 0;
        } catch {
          return denial('limit');
        }
      }
      const finalAdmissionExclusions = compileRoutingExclusions(now());
      const remainingForReservation = capable.filter((model) => {
        const account = accountsById.get(model.accountId);
        return (
          account !== undefined && !isBindingExcludedAt(finalAdmissionExclusions, model, account)
        );
      });
      if (remainingForReservation.length !== capable.length) {
        capable = remainingForReservation;
        if (!capable.length) return vetoDenied();
      }
      const flexiblePool = router.strategy === 'priority' || router.strategy === 'jev';
      if (deadlineExpired()) throw new SelfServiceError(503);
      const candidateAtMs = now();
      const candidatePaymentBlocked = active402BlockedAccounts(healthMap, candidateAtMs);
      const guardedPreferredCandidateId = guardedHandleScope
        ? capable.find((model) => guardedWarmByModelId.get(model.id) === true)?.id
        : undefined;
      const result = await invokeOwnedRoute<ChatCompletion>({
        principalId: principal.id,
        credentialId: principal.credentialId,
        policyVersions: principal.policyVersions,
        requestId,
        routeVersion: input.route.version,
        modelAlias: router.id,
        principalActive: principal.active,
        statements: principal.statements,
        routeStrategy: router.strategy,
        ...(guard?.sessionDigest ? { sessionDigest: guard.sessionDigest } : {}),
        ...(guardedPreferredCandidateId === undefined
          ? {}
          : { preferredCandidateId: guardedPreferredCandidateId }),
        ...(guard?.skipJev ? { skipUnverifiedJev: true } : {}),
        accountDiversity: flexiblePool,
        allowPaymentFailover: true,
        ...(strategy ? { strategy } : {}),
        maxAttempts: router.maxAttempts,
        totalTimeoutMs: playground
          ? Math.max(1, effectiveDeadlineAt - now())
          : router.totalTimeoutMs,
        clientSignal: input.signal,
        traceStore: traces,
        ...(playground ? { traceDeadlineSignal: playground.signal } : {}),
        targetStateStore: probing ? createRoutingTargetStateStore() : targets,
        ...(ports.random ? { random: ports.random } : {}),
        candidates: capable.map((m) => {
          const healthKey = modelHealthKey(m.accountId, m.upstreamModelId);
          const paymentBlocked =
            !probing &&
            (paymentRejectedAccountIds.has(m.accountId) ||
              candidatePaymentBlocked.has(m.accountId) ||
              softCooldowns.isAccountCooled(m.accountId, candidateAtMs));
          const healthy =
            probing ||
            (!paymentBlocked && isHealthSelectable(healthMap?.get(healthKey), candidateAtMs));
          const verified = verifiedModelKeys.has(healthKey);
          const cooled =
            !probing &&
            flexiblePool &&
            softCooldowns.isCooled(m.accountId, m.upstreamModelId, candidateAtMs);
          const qualityAllowed = routingQualityEnforcementEnabled
            ? (qualityEligibleByModelId.get(m.id) ?? false)
            : true;
          return {
            id: m.id,
            registrationId: m.accountId,
            providerId: m.providerSlug ?? m.accountId,
            ...(m.providerSlug === undefined ? {} : { providerSlug: m.providerSlug }),
            upstreamModelId: m.upstreamModelId,
            priority: rankingByModelId.get(m.id)?.priority ?? 0,
            fallbackTier:
              chatFallbackTier(models.classifyModel(m.accountId, m.upstreamModelId)) +
              (verified ? 0 : 4) +
              (cooled ? 8 : 0),
            weight: rankingByModelId.get(m.id)?.weight ?? 1,
            capabilityEligible: routingQualityEnforcementEnabled ? qualityAllowed : true,
            ...(routingQualityEnforcementEnabled
              ? {
                  qualityEligible: qualityAllowed,
                  localQuotaEligible: localQuotaEligibleByModelId.get(m.id) ?? true,
                }
              : {}),
            healthy,
            quotaEligible: true,
            ...(() => {
              const rank = selectionRankById.get(m.id);
              return rank === undefined ? {} : { selectionRank: rank };
            })(),
            ...(() => {
              const rank = selectionTieRankById.get(m.id);
              return rank === undefined ? {} : { planningSelectionRank: rank };
            })(),
            ...(cacheWarmByModelId.get(m.id) === true ? { cacheWarm: true } : {}),
            stateKey: `self-service/${digest([m.id, scope.resolved.fingerprint])}`,
          };
        }),
        registrations: [...new Map(capable.map((m) => [m.accountId, m])).values()].map((m) => ({
          id: m.accountId,
          providerId: m.accountId,
          kind: 'direct' as const,
        })),
        ports: {
          now,
          writeAudit: async (event) => {
            if (event.kind === 'denied' && event.reason === 'no-candidates')
              return audit.append({ ...event, kind: 'owned-denied', reason: 'no-candidates' });
            if (event.kind === 'attempt') {
              const judgment = judgments.get(event.candidateId);
              const observed = observedHttpStatus.get(event.candidateId);
              const validObserved =
                typeof observed === 'number' &&
                Number.isSafeInteger(observed) &&
                observed >= 100 &&
                observed <= 599
                  ? observed
                  : undefined;
              if (event.outcome === 'succeeded') {
                if (validObserved === 200)
                  return audit.append({
                    ...event,
                    httpStatus: 200,
                    ...(judgment ? { jevJudgment: judgment } : {}),
                  });
                if (judgment) return audit.append({ ...event, jevJudgment: judgment });
              } else if (event.outcome === 'failed') {
                const diagnostics = attempt404Diagnostics.get(event.candidateId);
                return audit.append({
                  ...event,
                  ...(validObserved !== undefined ? { httpStatus: validObserved } : {}),
                  ...(diagnostics && (validObserved === 404 || validObserved === undefined)
                    ? diagnostics
                    : {}),
                  ...(judgment ? { jevJudgment: judgment } : {}),
                });
              }
            }
            return audit.append(event);
          },
          attemptJudgment: (candidate) => judgments.get(candidate.id),
          commitSoftCooldown: (
            candidate: { readonly id: string },
            observation: SoftCooldownObservation,
          ) => {
            if (
              probing ||
              (durableHealth && !healthMapUnreadable) ||
              input.signal.aborted ||
              deadlineExpired()
            )
              return;
            const model = resolvedById.get(candidate.id);
            if (!model) return;
            const observationSequence = softObservationSequences.get(observation);
            if (observation.scope === 'account') {
              softCooldowns.recordAccount(
                model.accountId,
                observation.durationMs,
                observation.observedAt,
                observationSequence,
              );
            } else {
              softCooldowns.record(
                model.accountId,
                model.upstreamModelId,
                observation.durationMs,
                observation.observedAt,
                observationSequence,
              );
            }
          },
          durableHealth: () => probing || (durableHealth && !healthMapUnreadable),
          reserve: async ({ candidates }) => {
            let admittedCandidateIds: readonly string[] | undefined;
            if (deadlineExpired()) return undefined;
            if (requiresReservation) {
              const expiresAt = now() + router.totalTimeoutMs;
              const reserved = await reservations.reserve(
                {
                  principalId: principal.id,
                  credentialId: principal.credentialId,
                  policyVersions: principal.policyVersions,
                  principalActive: principal.active,
                  statements: principal.statements,
                  requestId,
                  routeVersion: input.route.version,
                  modelAlias: router.id,
                  requestBinding: `self-service/${randomUUID()}`,
                  expiresAt,
                  candidates: candidates.map((c) => ({
                    id: c.id,
                    providerId: c.providerId,
                    transportProviderId: c.registrationId,
                    upstreamModelId: c.upstreamModelId,
                    liability: resolvedById.get(c.id)?.liabilityCeilingUsd ?? '1',
                    currency: 'USD',
                    attestationId: `self-service/${c.id}`,
                    validUntil: expiresAt,
                  })),
                },
                (atMs) => {
                  const exclusions = compileRoutingExclusions(atMs);
                  return (id) => {
                    const model = resolvedById.get(id);
                    const account = model && accountsById.get(model.accountId);
                    return !!model && !!account && !isBindingExcludedAt(exclusions, model, account);
                  };
                },
              );
              if (reserved.status === 'admitted') {
                handle = reserved.handle;
                admittedCandidateIds = reserved.admittedCandidateIds;
              } else if (reserved.vetoed) admittedCandidateIds = [];
              else return undefined;
            }
            return {
              ...(admittedCandidateIds ? { admittedCandidateIds } : {}),
              complete: async () => {
                if (handle) await reservations.complete(handle);
              },
            };
          },
          beforeAttempt: async (candidate, remaining) => {
            remainingCandidateIds = remaining;
            if (deadlineExpired()) return { allowed: false as const, reason: 'deadline' as const };
            try {
              await fresh();
            } catch (error) {
              if (deadlineExpired())
                return { allowed: false as const, reason: 'deadline' as const };
              throw error;
            }
            const model = resolvedById.get(candidate.id);
            if (!model) throw new SelfServiceError(503);
            const account = await models.account(model.accountId);
            if (deadlineExpired()) return { allowed: false as const, reason: 'deadline' as const };
            if (!account) throw new SelfServiceError(503);
            if (isBindingExcludedAt(compileRoutingExclusions(now()), model, account))
              return { allowed: false as const, reason: 'veto' as const };
            if (visionRequired && !(await visionSupported(model, account)))
              return { allowed: false as const, reason: 'capability' as const };
            if (!probing) {
              if (paymentRejectedAccountIds.has(model.accountId))
                return { allowed: false as const, reason: 'cooldown' as const };
              if (healthMode !== 'unavailable') {
                try {
                  const latest = await refreshPaymentHealth(model.accountId);
                  const latestRecord = latest.get(
                    modelHealthKey(model.accountId, model.upstreamModelId),
                  );
                  softCooldowns.reconcileDurable(
                    model.accountId,
                    model.upstreamModelId,
                    latestRecord,
                  );
                  if (!isHealthSelectable(latestRecord, now()))
                    return { allowed: false as const, reason: 'cooldown' as const };
                } catch {
                  healthMapUnreadable = true;
                }
              }
              // A failed refresh cannot erase a previously observed 402.
              const admissionAt = now();
              if (
                (admissionPaymentUntil.get(model.accountId) ?? 0) > admissionAt ||
                softCooldowns.isAccountCooled(model.accountId, admissionAt)
              )
                return { allowed: false as const, reason: 'cooldown' as const };
            }
            if (deadlineExpired()) return { allowed: false as const, reason: 'deadline' as const };
            // Persist the admin ceiling as unverified liability before decrypting or contacting upstream.
            const attempt = async (tx: MigrationTransaction, reserve?: ReserveAttempt) => {
              if (deadlineExpired()) return 'deadline' as const;
              // Serialize quota admission across all instances without allowing inference to edit accounts.
              await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1211))', [
                model.accountId,
              ]);
              const current = await models.account(model.accountId, tx);
              if (!current) return false;
              const tokens = ['TPD', 'TPM', 'TPM_MONTH'].includes(current.quotaUnit ?? '');
              const quotaUnits = tokens ? inputTokens + outputTokens : 1;
              let canCoverAnotherAttempt = true;
              if (current.quotaLimit !== null) {
                if (
                  !Number.isSafeInteger(current.quotaLimit) ||
                  current.quotaLimit < 1 ||
                  isUnmeasurableQuota(current.quotaUnit)
                )
                  return false;
                // Conservative sliding windows never grant more than a provider's reset policy.
                const windowMs = Math.max(
                  QUOTA_WINDOWS[current.quotaUnit ?? ''] ?? 0,
                  QUOTA_RESETS[current.quotaResetPolicy ?? ''] ?? 0,
                );
                if (!windowMs) return false;
                const used = await tx.query(
                  'SELECT count(*)::text AS requests,COALESCE(sum(quota_units),0)::text AS tokens FROM self_service_attempt_liabilities WHERE provider_id=$1 AND occurred_at_ms >= $2',
                  [model.accountId, Math.max(0, now() - windowMs)],
                );
                const row = used.rows[0] as { requests: string; tokens: string };
                const units = Number(tokens ? row.tokens : row.requests);
                if (!Number.isSafeInteger(units) || units + quotaUnits > current.quotaLimit)
                  return false;
                canCoverAnotherAttempt = current.quotaLimit - units - quotaUnits >= quotaUnits;
              }
              if (deadlineExpired()) return 'deadline' as const;
              if (isBindingExcludedAt(compileRoutingExclusions(now()), model, current))
                return 'veto' as const;
              const attemptId = handle
                ? await createDurableReservations({
                    connection: { transaction: (callback) => callback(tx) },
                    now,
                    resolveEvidence: async () => undefined,
                  }).start(
                    handle,
                    model.id,
                    (atMs) => !isBindingExcludedAt(compileRoutingExclusions(atMs), model, current),
                  )
                : `${requestId}/managed/${attemptNumber + 1}`;
              if (attemptId === undefined) return 'veto' as const;
              if (attemptId !== `${requestId}/managed/${attemptNumber + 1}`)
                throw new SelfServiceError(503);
              await tx.query(
                'INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms,quota_units) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [
                  attemptId,
                  requestId,
                  principal.id,
                  model.id,
                  model.accountId,
                  model.liabilityCeilingUsd,
                  now(),
                  inputTokens + outputTokens,
                ],
              );
              // Reserve last, so a failure aborts the intent and quota writes as well.
              if (reserve)
                await reserve(
                  attemptId,
                  binding(model, current),
                  model.liabilityCeilingUsd,
                  inputTokens + outputTokens,
                );
              return { attemptId, canCoverAnotherAttempt };
            };
            const admitted = guard
              ? await guard.transaction(connection, attempt, signal)
              : await connection.transaction((tx) => attempt(tx));
            if (admitted === 'deadline' || admitted === 'veto')
              return { allowed: false, reason: admitted };
            lockedQuotaEligibleByAccount.set(
              model.accountId,
              admitted ? admitted.canCoverAnotherAttempt : false,
            );
            if (!admitted) return { allowed: false, reason: 'quota' };
            attemptNumber++;
            attempts.set(model.id, { id: admitted.attemptId, retryable: false, uncertain: false });
            return { allowed: true };
          },
          invokeDirect: async (candidate) =>
            invokeModel(candidate.id, async (model, account, transport) => {
              const registration = directRegistrationForAccount(account);
              let attemptRequest: ChatRequest = bounded;
              let googleCacheHasFunctions =
                bounded.google_cache?.mode === 'reference' && cacheScope?.hasFunctions === true;
              if (bounded.google_cache?.mode === 'create') {
                if (
                  googleCacheCreateAttempted ||
                  account.providerKind !== 'google' ||
                  account.dialect !== 'google' ||
                  account.origin !== GOOGLE_CACHED_CONTENT_ORIGIN
                )
                  throw new DirectProviderFailure('other', false, false);
                googleCacheCreateAttempted = true;
                const built = buildGoogleCacheCreateBody(
                  registration,
                  {
                    id: candidate.id,
                    kind: 'managed',
                    providerId: account.id,
                    upstreamModelId: model.upstreamModelId,
                  },
                  bounded,
                );
                const scopedKey = await transport.resolveSecret(account.credentialRef);
                if (!scopedKey) throw new DirectProviderFailure('other', false, false);
                let pin: Awaited<ReturnType<typeof resolvePublicEndpoint>>;
                try {
                  pin = await resolvePublicEndpoint(
                    { origin: GOOGLE_CACHED_CONTENT_ORIGIN, path: '/v1/chat/completions' },
                    transport.signal,
                    ports.resolveHost,
                  );
                } catch {
                  throw new DirectProviderFailure('other', false, false);
                }
                if (guard) {
                  const attempt = attempts.get(model.id);
                  if (!attempt) throw new SelfServiceError(503);
                  await guard.recheck(attempt.id, binding(model, account));
                  guard.contact(attempt.id);
                }
                let createdResponse: Awaited<ReturnType<typeof sendPinnedJson>>;
                try {
                  createdResponse = await sendPinnedJson(
                    bindAdapterRequest(pin, {
                      path: GOOGLE_CACHED_CONTENT_PATH,
                      method: 'POST',
                      authHeader: 'x-goog-api-key',
                    }),
                    Buffer.from(JSON.stringify(built.body)),
                    scopedKey,
                    transport.signal,
                    {
                      maxResponseBytes: 1048576,
                      maxErrorBodyBytes: 16384,
                      onResponseStarted: () => {},
                      ...(ports.httpsRequest ? { request: ports.httpsRequest } : {}),
                    },
                  );
                } catch {
                  throw new DirectProviderFailure('other', false, true);
                }
                if (createdResponse.status === 429)
                  throw new DirectProviderFailure('rate-limit', false, true, undefined, 429);
                if (createdResponse.status >= 500)
                  throw new DirectProviderFailure(
                    'server-error',
                    false,
                    true,
                    undefined,
                    createdResponse.status,
                  );
                if (createdResponse.status < 200 || createdResponse.status >= 300)
                  throw new DirectProviderFailure(
                    'other',
                    false,
                    true,
                    undefined,
                    createdResponse.status,
                  );
                let createdName: string | undefined;
                let createdModel: string | undefined;
                try {
                  const parsed: unknown = JSON.parse(
                    Buffer.from(createdResponse.body).toString('utf8'),
                  );
                  const record =
                    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
                      ? (parsed as Record<string, unknown>)
                      : undefined;
                  if (
                    typeof record?.name === 'string' &&
                    validGoogleCachedContentHandle(record.name)
                  )
                    createdName = record.name;
                  if (typeof record?.model === 'string') createdModel = record.model;
                } catch {
                  createdName = undefined;
                }
                if (
                  !createdName ||
                  (createdModel !== undefined && createdModel !== `models/${model.upstreamModelId}`)
                ) {
                  throw new DirectProviderFailure('other', false, true);
                }
                const ttlSeconds =
                  googleCacheOptions?.mode === 'create'
                    ? (googleCacheOptions.ttlSeconds ?? DEFAULT_GOOGLE_CACHED_CONTENT_TTL_SECONDS)
                    : DEFAULT_GOOGLE_CACHED_CONTENT_TTL_SECONDS;
                const expiresAtMs = now() + ttlSeconds * 1000;
                if (!Number.isSafeInteger(expiresAtMs))
                  throw new DirectProviderFailure('other', false, true);
                rememberGoogleCacheScope(
                  createdName,
                  {
                    principalId: principal.id,
                    accountId: model.accountId,
                    modelId: model.upstreamModelId,
                    expiresAtMs,
                    hasFunctions: built.hasFunctions,
                  },
                  now(),
                );
                createdGoogleCache = { name: createdName, expiresAtMs };
                googleCacheHasFunctions = built.hasFunctions;
                attemptRequest = googleCacheContinuationRequest(
                  bounded,
                  createdName,
                  built.suffixMessages,
                );
              }
              return createDirectChatInvoker({
                registrations: [registration],
                timeoutMs: transport.timeoutMs,
                allowNonOpenAi404Fallback: !(
                  account.providerKind === 'openai' &&
                  account.origin === 'https://api.openai.com' &&
                  account.dialect === 'openai'
                ),
                allowNonAnswerFailover: true,
                resolveSecret: transport.resolveSecret,
                fetcher: transport.fetch,
                ...(googleCacheHasFunctions ? { googleCacheHasFunctions: true } : {}),
              })(candidate, attemptRequest);
            }),
          writeUsage: async (record) => {
            const attempt = attempts.get(record.selectedCandidateId ?? '');
            if (!attempt || attempt.id !== record.attemptId) throw new SelfServiceError(503);
            const usage = { ...record, upstreamBilledCost: null };
            if (handle)
              await reservations.handoff(
                principal.id,
                requestId,
                usage,
                attempt.retryable,
                attempt.uncertain,
              );
            else await ledger(usage);
            if (guard) await guard.finish(connection, usage);
          },
        },
      });
      if (guard?.failure) throw guard.failure;
      if (handleScope) {
        if (result.status === 'invoked') {
          const model = resolvedById.get(result.candidate.id);
          const account = model ? accountsById.get(model.accountId) : undefined;
          const scope = model && account ? cacheWarmScopeFor(model, account) : undefined;
          if (scope) pendingCacheWarm = scope;
          else invalidateCacheWarm();
        } else {
          invalidateCacheWarm();
        }
      } else if (guardedHandleScope) {
        if (result.status === 'invoked') {
          const model = resolvedById.get(result.candidate.id);
          const account = model ? accountsById.get(model.accountId) : undefined;
          const scope = model && account ? guardedCacheWarmScopeFor(model, account) : undefined;
          if (scope) pendingGuardedWarm = scope;
          else invalidateGuardedCacheWarm();
        } else {
          invalidateGuardedCacheWarm();
        }
      }
      if (result.status === 'failed' && result.reason === 'reservation-reconciliation')
        return {
          status: 'failed',
          reason: 'usage-unavailable',
          possiblyBilled: true,
          ...(!guard && createdGoogleCache ? { google_cache_handle: createdGoogleCache.name } : {}),
        };
      if (result.status === 'denied')
        return {
          status: 'denied',
          reason:
            result.reason === 'no-eligible-model'
              ? 'no-eligible-model'
              : result.reason === 'no-candidates'
                ? 'no-candidates'
                : 'limit',
        };
      return createdGoogleCache && (!guard || result.status === 'invoked')
        ? { ...result, google_cache_handle: createdGoogleCache.name }
        : result;
    } finally {
      if (playground) routeTimeout.removeEventListener('abort', deadlineExpired);
      let completed = false;
      try {
        if (handle) await reservations.complete(handle);
        completed = true;
      } finally {
        try {
          const affinityAllowed =
            completed &&
            (pendingCacheWarm !== undefined || pendingGuardedWarm !== undefined) &&
            !input.signal.aborted &&
            !signal.aborted &&
            !deadlineExpired();
          if (affinityAllowed && pendingCacheWarm) cacheWarm.record(pendingCacheWarm);
          else if (handleScope && (!affinityAllowed || !cacheWarmInvalidated))
            invalidateCacheWarm();
          if (affinityAllowed && pendingGuardedWarm) cacheWarm.record(pendingGuardedWarm);
          else if (guardedHandleScope && (!affinityAllowed || !guardedCacheWarmInvalidated))
            invalidateGuardedCacheWarm();
        } finally {
          const count = (active.get(principal.id) ?? 1) - 1;
          if (count) active.set(principal.id, count);
          else active.delete(principal.id);
        }
      }
    }
  };
  type DiscoveryOutcome = DiscoveredModels | SelfServiceError;
  // Process-local key: cache entries are bound to a credential without retaining it.
  const cacheKey = randomBytes(32);
  const catalogs = new Map<
    string,
    { readonly expiresAt: number; readonly value: DiscoveryOutcome }
  >();
  const loading = new Map<string, Promise<DiscoveryOutcome>>();
  const waiting: (() => void)[] = [];
  let runningDiscoveries = 0;
  async function withDiscoverySlot<T>(task: () => Promise<T>): Promise<T> {
    if (runningDiscoveries >= MAX_CONCURRENT_DISCOVERIES)
      await new Promise<void>((resolve) => waiting.push(resolve));
    else runningDiscoveries++;
    try {
      return await task();
    } finally {
      // Hand the slot to the next waiter directly, so the limit is never exceeded.
      const next = waiting.shift();
      if (next) next();
      else runningDiscoveries--;
    }
  }
  /** Reads the account and its credential in one snapshot; any concurrent change is refused. */
  async function readDiscoveryAccount(accountId: string, signal: AbortSignal, expected?: string) {
    const account = await models.requireAccount(accountId);
    assertExecutableProviderDestination(account.providerKind, account.origin);
    const secret = await waitForStreamOperation(
      connection.transaction(async (tx) => {
        await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        const current = await models.account(accountId, tx);
        if (!current || canonical(current) !== canonical(account) || signal.aborted)
          throw new SelfServiceError(503);
        const bound = createEncryptedProviderSecretResolver(tx, {
          enabled: true,
          wrappingKeyFile: ports.wrappingKeyFile,
        });
        return waitForStreamOperation(bound(current.credentialRef), signal);
      }),
      signal,
    ).catch(() => {
      if (signal.aborted) throw new SelfServiceError(503, 'discovery_timeout');
      throw new SelfServiceError(503, 'discovery_credential_unavailable');
    });
    if (!secret) throw new SelfServiceError(503, 'discovery_credential_unavailable');
    const version = createHmac('sha256', cacheKey)
      .update(canonical(account))
      .update('\0')
      .update(secret)
      .digest('hex');
    if (expected !== undefined && version !== expected)
      throw new SelfServiceError(503, 'discovery_credential_unavailable');
    return { account, secret, version };
  }
  async function contactCatalog(
    accountId: string,
    version: string,
    basePath: string,
    modelId: string | undefined,
  ): Promise<DiscoveredModels> {
    const signal = AbortSignal.timeout(ports.discoveryTimeoutMs ?? 10_000);
    const transportFailure = (error: unknown): never => {
      throw new SelfServiceError(503, discoveryTransportCode(error));
    };
    const { origin } = await models.requireAccount(accountId);
    const pin = await resolvePublicEndpoint(
      { origin, path: '/v1/chat/completions' },
      signal,
      ports.resolveHost,
    ).catch(transportFailure);
    // Re-read after DNS so a rotated or disabled account is never contacted with stale data.
    const { account, secret } = await readDiscoveryAccount(accountId, signal, version);
    const request = listRequest(account.dialect, basePath, secret, modelId);
    if (!request) throw new SelfServiceError(503, 'discovery_credential_unavailable');
    const response = await sendPinnedJson(
      bindAdapterRequest(pin, { ...request, method: 'GET' }),
      new Uint8Array(),
      request.key,
      signal,
      {
        maxResponseBytes: MAX_CATALOG_BYTES,
        onResponseStarted: () => {},
        ...(ports.httpsRequest ? { request: ports.httpsRequest } : {}),
      },
    ).catch(transportFailure);
    if (response.status !== 200) throw new DiscoveryRejected(response.status);
    const text = Buffer.from(response.body).toString('utf8');
    let parsed: unknown;
    try {
      parsed = parseDiscoveryJson(text);
    } catch {
      throw new SelfServiceError(503, 'discovery_response_invalid');
    }
    const catalog = parseModelCatalog(account.dialect, parsed, account.providerKind);
    if (!catalog) throw new SelfServiceError(503, 'discovery_response_invalid');
    // Validate and persist exclusions with the same observation as the visible inventory.
    const observed = catalog.excluded ? [...catalog.models, ...catalog.excluded] : catalog.models;
    if (
      observed.some(
        ({ id }) =>
          id.includes(account.credentialRef) ||
          (!account.keyless && (id.includes(secret) || id.includes(request.key))),
      )
    )
      throw new SelfServiceError(503, 'discovery_response_invalid');
    if (modelId === undefined)
      await models.recordClassifications(accountId, observed, undefined, false, {
        origin: account.origin,
        basePath,
      });
    return {
      object: 'list',
      data: catalog.models,
      ...(catalog.skipped ? { skipped: catalog.skipped } : {}),
    };
  }
  async function discover(
    accountId: string,
    options: {
      readonly basePath?: string | undefined;
      /** Legacy final-provider lookup input: supplied values are rejected before credentials. */
      readonly modelId?: string | undefined;
      readonly refresh?: boolean | undefined;
      readonly signal?: AbortSignal | undefined;
    } = {},
  ): Promise<DiscoveredModels> {
    const { modelId, refresh } = options;
    if (
      (options.basePath !== undefined &&
        (!/^(?:\/[A-Za-z0-9_-]+)*$/u.test(options.basePath) || options.basePath.length > 256)) ||
      (modelId !== undefined &&
        (!UPSTREAM_MODEL_ID.test(modelId) || /(?:^|\/)\.{0,2}(?:\/|$)/u.test(modelId)))
    )
      throw new SelfServiceError(400);
    const known = await models.requireAccount(accountId);
    if (modelId !== undefined) throw new SelfServiceError(400);
    const basePath = options.basePath ?? known.defaultBasePath;
    const { version } = await readDiscoveryAccount(
      accountId,
      AbortSignal.any([AbortSignal.timeout(5000), ...(options.signal ? [options.signal] : [])]),
    );
    const key = `${version}:${basePath}:${modelId ?? ''}`;
    const saved = catalogs.get(key);
    let outcome = !refresh && saved && saved.expiresAt > now() ? saved.value : undefined;
    if (!outcome) {
      // Concurrent callers share one upstream request; one caller leaving does not cancel it.
      let shared = loading.get(key);
      if (!shared) {
        shared = withDiscoverySlot(() => contactCatalog(accountId, version, basePath, modelId))
          .catch((error: unknown) => {
            const httpStatus = error instanceof DiscoveryRejected ? error.httpStatus : undefined;
            const failure = error instanceof SelfServiceError ? error : new SelfServiceError(503);
            ports.log?.({
              event: 'model_discovery_failed',
              accountId,
              providerKind: known.providerKind,
              reason: failure.code,
              ...(httpStatus === undefined ? {} : { httpStatus }),
            });
            return failure;
          })
          .then((value) => {
            catalogs.delete(key);
            if (catalogs.size >= 1024) {
              const oldest = catalogs.keys().next().value;
              if (oldest !== undefined) catalogs.delete(oldest);
            }
            catalogs.set(key, {
              value,
              expiresAt:
                now() +
                (value instanceof SelfServiceError
                  ? DISCOVERY_FAILURE_CACHE_MS
                  : DISCOVERY_CACHE_MS),
            });
            return value;
          })
          .finally(() => loading.delete(key));
        loading.set(key, shared);
      }
      outcome = await waitForStreamOperation(shared, options.signal);
    }
    if (outcome instanceof SelfServiceError)
      throw new SelfServiceError(outcome.status, outcome.code);
    // The cached inventory is raw; an override change must take effect without refetching upstream.
    if (modelId === undefined)
      return { ...outcome, ...(await models.discoveryCandidates(accountId, outcome.data)) };
    return outcome;
  }
  async function playground(
    principal: AuthenticatedPrincipal,
    body: unknown,
    signal: AbortSignal,
    requestId: string,
    deadlineAtMs?: number,
    override?: GuardrailEgressPort,
  ) {
    const guardrailEgress = enabledGuardrail(override) ?? enabledGuardrail(ports.guardrailEgress);
    const deadlineAt = Math.min(deadlineAtMs ?? Infinity, now() + PLAYGROUND_DEADLINE_MS);
    const deadlineController = new AbortController();
    const deadline: PlaygroundDeadline = {
      deadlineAtMs: deadlineAt,
      signal: deadlineController.signal,
      expired: () => deadlineController.signal.aborted || now() >= deadlineAt,
      deadlineReached: false,
    };
    const clientAbort = () => {
      deadline.firstAbort ??= 'client-abort';
    };
    if (signal.aborted) clientAbort();
    else signal.addEventListener('abort', clientAbort, { once: true });
    const deadlineTimer = setTimeout(
      () => {
        deadline.firstAbort ??= 'deadline';
        deadlineController.abort();
      },
      Math.max(0, deadlineAt - now()),
    );
    deadlineTimer.unref?.();
    try {
      const handler = createChatHandler<ChatCompletion>({
        ...(guardrailEgress ? { guardrailEgress } : {}),
        newRequestId: () => requestId,
        now,
        authenticate: async () => principal,
        resolveRoute: (alias, actor) => resolveRoute(alias, actor, deadline),
        listPublishedModels,
        invokeOwned: (input) =>
          invokeOwned({ ...input, ...(guardrailEgress ? { guardrailEgress } : {}) }),
        writeAudit: audit.append,
        writeUsage: ledger,
        checkLimit: async () => false,
        resolveSecret: async () => undefined,
        invokeDirect: async () => {
          throw new SelfServiceError(503);
        },
      });
      const result = await handler(
        new Request('https://internal.invalid/v1/chat/completions', {
          method: 'POST',
          headers: {
            authorization: 'Bearer internal-playground',
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          signal,
        }),
      );
      const canReadConfig = permitted(
        principal,
        'routing:ReadConfiguration',
        'routing-configuration:organization',
      );
      const rawTrace = traces.get(requestId);
      const trace = rawTrace && !canReadConfig ? redactRoutingTraceForSelf(rawTrace) : rawTrace;
      // A failed request keeps its sanitized attempts so the operator can see what was tried.
      if (result.status !== 200) {
        const failure = (await result.json()) as Record<string, unknown>;
        const code = (failure.error as { code?: unknown } | undefined)?.code;
        if (
          deadline.firstAbort !== 'client-abort' &&
          (deadline.expired() || deadline.deadlineReached) &&
          (code === 'upstream_failed' ||
            code === 'route_unavailable' ||
            (code === 'limit_exceeded' && deadline.deadlineReached))
        )
          return { status: 504, body: playgroundTimeout(requestId, trace) };
        return {
          status: result.status,
          body: {
            ...failure,
            ...(trace && code !== 'no_eligible_model' ? { trace } : {}),
          },
        };
      }
      const response: unknown = await result.json();
      return {
        status: 200,
        body: {
          response,
          trace,
          selectedModel: trace?.finalCandidateId ?? null,
          selectedProvider: trace?.finalProviderId ?? null,
          totalLatencyMs: trace?.totalDurationMs ?? 0,
          billingStatus: 'unverified',
        },
      };
    } finally {
      clearTimeout(deadlineTimer);
      signal.removeEventListener('abort', clientAbort);
    }
  }
  const probeRuns = new Map<string, ProbeRun[]>();
  const probeRunKey = (accountId: string, modelId: string) => `${accountId}\0${modelId}`;
  function takeProbeRun(request: ModelHealthProbeRequest): ProbeRun | undefined {
    const key = probeRunKey(request.accountId, request.modelId);
    const list = probeRuns.get(key);
    if (!list?.length) return undefined;
    const index = list.findIndex((run) => run.origin === request.origin);
    if (index < 0) return undefined;
    const [run] = list.splice(index, 1);
    if (!list.length) probeRuns.delete(key);
    return run;
  }
  function probeAbortError() {
    const error = new Error('probe local denial');
    error.name = 'AbortError';
    return error;
  }
  async function validateProbeTarget(
    id: string,
    expectedRevision: string,
    principal: AuthenticatedPrincipal,
  ) {
    await assertPrincipal(principal);
    const current = await models.readRegisteredModel(id);
    if (!current) throw new SelfServiceError(404);
    if (current.revision !== expectedRevision)
      throw new SelfServiceError(409, 'model_revision_conflict', {
        current: models.projectModel(current.model, current.revision),
      });
    if (!current.model.enabled) throw new SelfServiceError(400);
    const configuration = await models.listRouters();
    if (configuration.routers.some((router) => router.id === id)) throw new SelfServiceError(400);
    await models.loadClassifications([current.model]);
    const classification = models.classifyModel(
      current.model.accountId,
      current.model.upstreamModelId,
    );
    if (
      !isModelChatEligible(
        classification,
        current.model.upstreamModelId,
        current.model.chatOptIn === true,
      )
    )
      throw new SelfServiceError(400, 'model_modality_unsupported');
    if (
      !permitted(principal, 'llm:InvokeModel', `model:${id}`) ||
      !permitted(principal, 'llm:UseProvider', `provider:${current.model.accountId}`) ||
      (current.model.providerSlug !== undefined &&
        !permitted(principal, 'llm:UseProvider', `provider:${current.model.providerSlug}`))
    )
      throw new SelfServiceError(403);
    const account = await models.requireAccount(current.model.accountId);
    if (
      isFreeCatalogOnlyProviderKind(account.providerKind) &&
      !isVerifiedFreeModelPair(
        account.providerKind,
        current.model.upstreamModelId,
        current.model.basePath,
        'chat',
      )
    )
      throw new SelfServiceError(400);
    return { current, account };
  }
  async function buildProbeScope(
    id: string,
    principal: AuthenticatedPrincipal,
    capture: ProbeCapture,
  ) {
    const resolved = await resolve(id, principal);
    if (
      !resolved ||
      resolved.router.id !== id ||
      resolved.router.candidates.length !== 1 ||
      resolved.router.candidates[0]?.modelId !== id ||
      resolved.models.length !== 1 ||
      resolved.models[0]?.id !== id
    )
      throw new SelfServiceError(400);
    const reference = Object.freeze({});
    scopes.set(reference, { resolved, principal: structuredClone(principal), probe: capture });
    return {
      kind: 'owned' as const,
      reference,
      version: `self-service/${resolved.fingerprint}`,
    };
  }
  const runtimeProber = createModelHealthProber({
    maxBatchSize: 1,
    minIntervalMs: 2_000,
    now,
    validateOrigin: async (origin) => {
      await resolvePublicEndpoint(
        { origin, path: '/v1/chat/completions' },
        AbortSignal.timeout(5000),
        ports.resolveHost,
      );
    },
    transport: async (request, signal) => {
      const run = takeProbeRun(request);
      if (!run) throw probeAbortError();
      try {
        return await run.run(request, signal);
      } catch (error) {
        if (!signal.aborted)
          run.denial.current ??=
            error instanceof SelfServiceError ? error : new SelfServiceError(503);
        throw probeAbortError();
      }
    },
    recordResult: async (input) => {
      await connection.transaction(async (tx) => {
        await createModelHealthStore(tx).recordHealthResult({
          ...input,
          source: 'probe',
          recordHistory: true,
        });
      });
    },
  });
  async function probeModel(input: ProbeModelInput): Promise<ModelProbeResult> {
    if (
      typeof input.id !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u.test(input.id) ||
      typeof input.expectedRevision !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(input.expectedRevision) ||
      input.confirmBillingRisk !== true
    )
      throw new SelfServiceError(400);
    const emptyHealth: RegisteredModelHealth = {
      status: 'unverified',
      cooldownUntilMs: null,
      lastCheckedAtMs: null,
      reasonCode: null,
      httpStatus: null,
    };
    if (input.signal.aborted) return { id: input.id, cancelled: true, health: emptyHealth };
    const principal = structuredClone(input.principal);
    if ((await probeModelHealthStorage(connection, 'probe')) !== 'available')
      throw new SelfServiceError(503);
    const validated = await validateProbeTarget(input.id, input.expectedRevision, principal);
    if (input.signal.aborted) return { id: input.id, cancelled: true, health: emptyHealth };
    const target = {
      accountId: validated.current.model.accountId,
      modelId: validated.current.model.upstreamModelId,
      origin: validated.account.origin,
    };
    const denial: { current?: SelfServiceError } = {};
    const runEntry: ProbeRun = {
      ...target,
      denial,
      run: async (_request, signal) => {
        if (signal.aborted) throw probeAbortError();
        const capture: ProbeCapture = {};
        try {
          const current = await validateProbeTarget(input.id, input.expectedRevision, principal);
          if (current.account.origin !== target.origin)
            throw new SelfServiceError(400, 'account_origin_unsupported');
          const route = await buildProbeScope(input.id, principal, capture);
          const result = await invokeOwned({
            ...(input.guardrailEgress ? { guardrailEgress: input.guardrailEgress } : {}),
            route,
            principal,
            requestId: input.requestId,
            request: {
              model: input.id,
              messages: [{ role: 'user' as const, content: 'ping' as const }],
              max_tokens: 1,
            },
            signal,
          });
          if (result.status === 'failed' && result.reason !== 'provider-failed')
            throw new SelfServiceError(503);
          if (capture.localDenial) throw capture.localDenial;
          if (result.status === 'denied') {
            if (result.reason === 'limit') throw new SelfServiceError(429);
            throw new SelfServiceError(
              permitted(principal, 'llm:InvokeModel', `model:${input.id}`) ? 503 : 403,
            );
          }
          if (result.status === 'failed') {
            if (capture.upstream) return capture.upstream;
            if (result.upstreamStatus === 429) throw new SelfServiceError(429);
            throw new SelfServiceError(503);
          }
          if (capture.upstream) return capture.upstream;
          return { httpStatus: 200 };
        } catch (error) {
          if (signal.aborted) throw probeAbortError();
          if (error instanceof GuardrailRejected && (error.status === 403 || error.status === 429))
            throw new SelfServiceError(error.status);
          if (error instanceof OwnedRequestUnsupported)
            throw new SelfServiceError(400, 'model_modality_unsupported');
          if (error instanceof SelfServiceError) throw error;
          throw new SelfServiceError(503);
        }
      },
    };
    const key = probeRunKey(target.accountId, target.modelId);
    const queue = probeRuns.get(key);
    if (queue) queue.push(runEntry);
    else probeRuns.set(key, [runEntry]);
    try {
      const batch = await runtimeProber.runBatch({
        targets: [target],
        confirmBillingRisk: true,
        signal: input.signal,
      });
      if (denial.current) throw denial.current;
      const outcome = batch.results[0];
      if (!outcome) return { id: input.id, cancelled: true, health: emptyHealth };
      return {
        id: input.id,
        cancelled: false,
        health: {
          status: outcome.status,
          cooldownUntilMs: outcome.cooldownUntilMs,
          lastCheckedAtMs: outcome.checkedAtMs,
          reasonCode: outcome.reasonCode,
          httpStatus: outcome.httpStatus,
        },
        outcome,
      };
    } finally {
      const list = probeRuns.get(key);
      if (list) {
        const index = list.indexOf(runEntry);
        if (index >= 0) list.splice(index, 1);
        if (!list.length) probeRuns.delete(key);
      }
    }
  }
  /** Explicitly delete an owned Google CachedContent handle; never called on retries/failovers. */
  async function deleteGoogleCachedContent(input: {
    readonly principal: AuthenticatedPrincipal;
    readonly name: string;
  }): Promise<{ readonly deleted: true }> {
    if (!validGoogleCachedContentHandle(input.name)) throw new SelfServiceError(400);
    const principal = structuredClone(input.principal);
    await assertPrincipal(principal);
    const entry = googleCacheScopes.get(input.name);
    if (!entry || entry.expiresAtMs <= now()) {
      if (entry) googleCacheScopes.delete(input.name);
      cacheWarm.invalidate({
        principalId: entry?.principalId ?? principal.id,
        handle: input.name,
        handleKind: 'google-cache',
      });
      throw new SelfServiceError(400);
    }
    if (entry.principalId !== principal.id) throw new SelfServiceError(403);
    if (!permitted(principal, 'llm:UseProvider', `provider:${entry.accountId}`))
      throw new SelfServiceError(403);
    const account = await models.account(entry.accountId);
    if (
      account?.providerKind !== 'google' ||
      account.dialect !== 'google' ||
      account.origin !== GOOGLE_CACHED_CONTENT_ORIGIN
    )
      throw new SelfServiceError(400);
    const signal = AbortSignal.timeout(30_000);
    let key: string | undefined;
    try {
      key = await waitForStreamOperation(resolveSecret(account.credentialRef), signal);
    } catch {
      throw new SelfServiceError(503);
    }
    if (!key || signal.aborted) throw new SelfServiceError(503);
    let pin: Awaited<ReturnType<typeof resolvePublicEndpoint>>;
    try {
      pin = await resolvePublicEndpoint(
        { origin: GOOGLE_CACHED_CONTENT_ORIGIN, path: '/v1/chat/completions' },
        signal,
        ports.resolveHost,
      );
    } catch {
      throw new SelfServiceError(503);
    }
    const resource = input.name.slice('cachedContents/'.length);
    let response: Awaited<ReturnType<typeof sendPinnedJson>>;
    try {
      response = await sendPinnedJson(
        bindAdapterRequest(pin, {
          path: `${GOOGLE_CACHED_CONTENT_PATH}/${resource}`,
          method: 'DELETE',
          authHeader: 'x-goog-api-key',
        }),
        new Uint8Array(),
        key,
        signal,
        {
          maxResponseBytes: 1048576,
          onResponseStarted: () => {},
          ...(ports.httpsRequest ? { request: ports.httpsRequest } : {}),
        },
      );
    } catch {
      throw new SelfServiceError(503);
    }
    if (response.status === 404 || response.status === 410) {
      googleCacheScopes.delete(input.name);
      cacheWarm.invalidate({
        principalId: entry.principalId,
        handle: input.name,
        handleKind: 'google-cache',
      });
      return { deleted: true };
    }
    if (response.status < 200 || response.status >= 300)
      throw new SelfServiceError(response.status === 403 ? 403 : 503);
    googleCacheScopes.delete(input.name);
    cacheWarm.invalidate({
      principalId: entry.principalId,
      handle: input.name,
      handleKind: 'google-cache',
    });
    return { deleted: true };
  }
  const embeddings = createEmbeddingRuntime({
    ...(ports.guardrailEgress ? { guardrailEgress: ports.guardrailEgress } : {}),
    configuration: createEmbeddingConfiguration({
      connection,
      models,
      now,
      enabled: ports.embeddingsEnabled === true,
    }),
    connection,
    now,
    wrappingKeyFile: ports.wrappingKeyFile,
    assertPrincipal,
    ...(ports.httpsRequest ? { httpsRequest: ports.httpsRequest } : {}),
    ...(ports.resolveHost ? { resolveHost: ports.resolveHost } : {}),
  });
  return {
    guardrailEgress: enabledGuardrail(ports.guardrailEgress),
    embeddings,
    listPublishedModels,
    admitManagement,
    admitDiscovery,
    resolveRoute,
    invokeOwned,
    discover,
    playground,
    probeModel,
    deleteGoogleCachedContent,
    owns: (route: OwnedChatRoute) => scopes.has(route.reference),
    trace: (requestId: string, canReadConfig = true) => {
      const trace = traces.get(requestId);
      if (
        !canReadConfig &&
        trace?.outcome === 'denied' &&
        trace.attempts.some((attempt) => attempt.fallbackReason === 'veto')
      )
        return undefined;
      return trace && !canReadConfig ? redactRoutingTraceForSelf(trace) : trace;
    },
  };
}
export type SelfServiceRuntime = ReturnType<typeof createSelfServiceRuntime>;
