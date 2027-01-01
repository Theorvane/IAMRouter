import { createHmac, randomBytes } from 'node:crypto';
import { type AuditAttribution, validAuditAttribution } from '../audit/attribution.ts';
import { serializeAuditCsv } from '../audit/csv.ts';
import { parseAuditHistoryQuery, projectAuditHistoryPage } from '../audit/history-http.ts';
import type { AuditHistoryPage, AuditHistoryQuery } from '../audit/postgres-audit-history.ts';
import { validateConditionBlock } from '../policy/conditions.ts';
import type { Statement } from '../policy/evaluate.ts';
import { evaluate } from '../policy/evaluate.ts';
import type { PolicyVersion } from '../policy/evaluate-attachments.ts';
import {
  type GoogleCacheOptions,
  snapshotGoogleCacheOptions,
} from '../providers/google-cached-content.ts';
import { EMBEDDING_ALIAS } from '../providers/openai-embeddings.ts';
import type { OpenRouterChatAttempt } from '../providers/openrouter-chat.ts';
import {
  authorizeCandidates,
  type RouteCandidate,
  type RouteKind,
} from '../routing/authorize-candidates.ts';
import {
  type DelegatedRouteAuditEvent,
  invokeDelegatedRoute,
} from '../routing/invoke-delegated-route.ts';
import {
  invokeManagedRoute,
  type JevManagedRouteResult,
  type ManagedRouteAuditEvent,
} from '../routing/invoke-jev-managed-route.ts';
import type { JevFetcher } from '../routing/jev-managed-routing.ts';
import {
  createManagedFunctionHttpStreamResponse,
  createManagedHttpStreamResponse,
} from '../streaming/delegated-http-stream.ts';
import type { DelegatedFunctionStreamInput } from '../streaming/invoke-delegated-function-stream.ts';
import type { DelegatedTextStreamInput } from '../streaming/invoke-delegated-text-stream.ts';
import type { ManagedFunctionStreamInput } from '../streaming/invoke-managed-function-stream.ts';
import type { ManagedTextStreamInput } from '../streaming/invoke-managed-text-stream.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import { serializeUsageCsv } from '../usage/csv.ts';
import {
  encodeUsageCursor,
  matchesUsageHistoryFilters,
  parseUsageHistoryQuery,
  type UsageHistoryPage,
  type UsageHistoryQuery,
  validUsageHistoryOrder,
} from '../usage/history.ts';
import { projectUsageJson, type UsageJsonRecord } from '../usage/json.ts';
import type { UsageRecord } from '../usage/record-usage.ts';
import { type ChatMessage, snapshotChatMessages } from './chat-messages.ts';
import {
  type CacheControl,
  type Prediction,
  type PromptCacheOptions,
  type ReasoningEffort,
  type ResponseFormat,
  resolveOutputTokenLimit,
  type StreamOptions,
  snapshotCacheControl,
  snapshotClientMetadata,
  snapshotClientUser,
  snapshotLogitBias,
  snapshotLogprobControls,
  snapshotPrediction,
  snapshotPromptCacheKey,
  snapshotPromptCacheOptions,
  snapshotRequestServiceTier,
  snapshotResponseFormat,
  snapshotSessionId,
  snapshotStopSequences,
  snapshotStreamOptions,
  snapshotTextModalities,
  type TextModalities,
  type Verbosity,
  validateCacheOptionsControls,
  validatePredictionControls,
  validMinP,
  validPenalty,
  validReasoningEffort,
  validRepetitionPenalty,
  validSeed,
  validSingleChoice,
  validTemperature,
  validTopA,
  validTopK,
  validTopP,
  validVerbosity,
} from './chat-parameters.ts';
import {
  type FunctionTool,
  snapshotFunctionTools,
  snapshotParallelToolCalls,
  snapshotToolChoice,
  type ToolChoice,
} from './chat-tools.ts';
import {
  type ClientErrorCode,
  clientErrorFormat,
  createClientErrorResponse,
} from './client-errors.ts';
import { normalizeClientTextMessages } from './client-text-messages.ts';
import {
  enabledGuardrail,
  extractZdr,
  type GuardrailControls,
  type GuardrailEgressPort,
  GuardrailRejected,
} from './guardrail-runtime.ts';
import { compareModelBenchmarks } from './model-benchmark-order.ts';
import {
  isStrictChatPublishedModel,
  type OpenRouterModelMetadata,
  snapshotOpenRouterMetadata,
} from './model-discovery-metadata.ts';
import { isModelDiscoveryPath } from './model-discovery-path.ts';
import {
  type ModelListQuery,
  modelListContinuation,
  parseModelCountQuery,
  parseModelListQuery,
  parseUserModelListQuery,
} from './model-list-query.ts';
import { createModelPriceComparator, createModelPriceRangeMatcher } from './model-price-order.ts';
import { isOpenAIModelPath, parseOpenAIModelAlias } from './openai-model-query.ts';
import { chatContentText, validatePromptCacheHistory } from './prompt-cache-parts.ts';
import {
  type ReasoningConfiguration,
  snapshotReasoningConfiguration,
} from './reasoning-configuration.ts';
import { parseSingleModelAlias } from './single-model-query.ts';

const MAX_BODY_BYTES = 1024 * 1024;

export type { ChatMessage } from './chat-messages.ts';

export interface ChatRequest {
  readonly modalities?: TextModalities;
  readonly prompt_cache_options?: PromptCacheOptions;
  readonly prediction?: Prediction;
  readonly cache_control?: CacheControl;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly user?: string;
  readonly session_id?: string;
  readonly service_tier?: ReturnType<typeof snapshotRequestServiceTier> | null;
  readonly prompt_cache_key?: string;
  readonly google_cache?: GoogleCacheOptions;
  readonly stream_options?: StreamOptions;
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly max_tokens?: number;
  readonly max_completion_tokens?: number;
  readonly temperature?: number;
  readonly n?: 1;
  readonly seed?: number;
  readonly verbosity?: Verbosity;
  readonly reasoning_effort?: ReasoningEffort;
  readonly reasoning?: ReasoningConfiguration;
  readonly include_reasoning?: boolean;
  readonly frequency_penalty?: number;
  readonly presence_penalty?: number;
  readonly response_format?: ResponseFormat;
  readonly top_p?: number;
  readonly repetition_penalty?: number;
  readonly top_a?: number;
  readonly min_p?: number;
  readonly top_k?: number;
  readonly logit_bias?: Readonly<Record<string, number>>;
  readonly logprobs?: boolean;
  readonly top_logprobs?: number;
  readonly tools?: readonly FunctionTool[];
  readonly tool_choice?: ToolChoice;
  readonly parallel_tool_calls?: boolean;
  readonly stop?: string | readonly string[] | null;
}

export interface AuthenticatedPrincipal {
  readonly id: string;
  readonly active: boolean;
  readonly statements: readonly Statement[];
  readonly credentialId: string;
  readonly policyVersions: readonly PolicyVersion[];
}

export interface ManagedChatRoute {
  readonly kind?: 'managed';
  readonly version: string;
  readonly candidates: readonly RouteCandidate[];
  readonly jev?: {
    readonly credentialRef: string;
    readonly minimumConfidence: number;
    readonly sendPrompt: boolean;
  };
}

/** Server-owned reference only; a composed runtime must validate its private binding. */
export interface OwnedChatRoute {
  readonly kind: 'owned';
  readonly version: string;
  readonly reference: object;
}

export class OwnedRequestUnsupported extends Error {
  readonly code: ClientErrorCode;
  constructor(code: ClientErrorCode = 'invalid_request') {
    super('Unsupported owned request');
    this.name = 'OwnedRequestUnsupported';
    this.code = code;
  }
}

export interface DelegatedChatRoute {
  readonly kind: 'delegated';
  readonly version: string;
  readonly credentialRef: string;
  readonly candidates: readonly RouteCandidate[];
}

export interface PublishedModel {
  readonly openRouterMetadata?: OpenRouterModelMetadata;
  /** Internal read-time modality labels for query filtering when openRouterMetadata is absent. */
  readonly modalities?: {
    readonly input?: readonly string[];
    readonly output: readonly string[];
  };
  readonly alias: string;
  readonly created: number;
  readonly enabled: boolean;
  readonly routes: readonly {
    readonly kind: RouteKind;
    readonly candidates: readonly RouteCandidate[];
  }[];
}

export type GatewayAuditEvent =
  | (AuditAttribution & {
      readonly kind: 'stream-interrupted';
      readonly requestId: string;
      readonly routeVersion: string;
      readonly modelAlias: string;
      readonly outcome: 'cancelled' | 'failed';
      readonly upstreamCompleted: boolean;
    })
  | { readonly kind: 'auth-denied'; readonly requestId: string }
  | { readonly kind: 'auth-unavailable'; readonly requestId: string }
  | (AuditAttribution & {
      readonly kind: 'route-unavailable';
      readonly requestId: string;
      readonly modelAlias: string;
    })
  | (AuditAttribution & {
      readonly kind: 'model-list-unavailable' | 'model-read-unavailable';
      readonly requestId: string;
    })
  | (AuditAttribution & {
      readonly kind: 'models-listed' | 'models-counted' | 'model-read';
      readonly requestId: string;
      readonly count: number;
    })
  | (AuditAttribution & {
      readonly kind: 'usage-read';
      readonly requestId: string;
      readonly targetPrincipalId: string;
      readonly count: number;
      readonly mode: 'self' | 'all';
    })
  | (AuditAttribution & {
      readonly kind: 'usage-read-denied' | 'usage-read-unavailable';
      readonly requestId: string;
      readonly targetPrincipalId: string;
      readonly mode: 'self' | 'all';
    })
  | (AuditAttribution & {
      readonly kind: 'audit-history-read';
      readonly requestId: string;
      readonly targetPrincipalId: string;
      readonly count: number;
    })
  | (AuditAttribution & {
      readonly kind: 'audit-history-read-denied' | 'audit-history-read-unavailable';
      readonly requestId: string;
      readonly targetPrincipalId: string;
    })
  | (AuditAttribution & {
      readonly kind: 'request-denied';
      readonly requestId: string;
      readonly reason: 'invalid-request' | 'unknown-model' | 'configuration';
      readonly modelAlias?: string;
    });

export interface EmbeddingCatalogModel {
  readonly id: string;
  readonly object: 'model';
  readonly created: number;
  readonly owned_by: 'iamrouter';
}

export interface ChatHandlerPorts<T> {
  readonly guardrailEgress?: GuardrailEgressPort;
  /** Explicit opt-in only; uses this boundary's authenticated immutable principal. */
  readonly invokeEmbeddings?: (input: {
    readonly principal: AuthenticatedPrincipal;
    readonly requestId: string;
    readonly body: unknown;
    readonly signal: AbortSignal;
  }) => Promise<Response>;
  /** Explicit opt-in only; lists safe embedding alias metadata without provider calls. */
  readonly listEmbeddingModels?: (input: {
    readonly principal: AuthenticatedPrincipal;
    readonly requestId: string;
    readonly signal: AbortSignal;
  }) => Promise<readonly EmbeddingCatalogModel[]>;
  readonly invokeOwnedFunctionStream?: ChatHandlerPorts<T>['invokeOwnedTextStream'];
  readonly invokeOwnedTextStream?: (
    input: GuardrailControls & {
      readonly route: OwnedChatRoute;
      readonly principal: AuthenticatedPrincipal;
      readonly requestId: string;
      readonly request: ChatRequest;
      readonly signal: AbortSignal;
      readonly format: import('./client-errors.ts').ClientErrorFormat;
    },
  ) => Promise<Response>;
  readonly invokeOpenRouterFunctionStream?: DelegatedFunctionStreamInput['ports']['invokeOpenRouterFunctionStream'];
  readonly invokeDirectFunctionStream?: ManagedFunctionStreamInput['ports']['invokeDirectFunctionStream'];
  readonly invokeDirectTextStream?: ManagedTextStreamInput['ports']['invokeDirectTextStream'];
  readonly invokeOpenRouterTextStream?: DelegatedTextStreamInput['ports']['invokeOpenRouterTextStream'];
  readonly newRequestId: () => string;
  readonly authenticate: (proxyToken: string) => Promise<AuthenticatedPrincipal | undefined>;
  readonly resolveRoute: (
    modelAlias: string,
    principal?: AuthenticatedPrincipal,
  ) => Promise<ManagedChatRoute | DelegatedChatRoute | OwnedChatRoute | undefined>;
  readonly listPublishedModels?: (
    principal?: AuthenticatedPrincipal,
  ) => Promise<readonly PublishedModel[]>;
  /** Trusted composition owns actual admission, intent, usage/audit and completion barriers. */
  readonly invokeOwned?: (
    input: GuardrailControls & {
      readonly route: OwnedChatRoute;
      readonly principal: AuthenticatedPrincipal;
      readonly requestId: string;
      readonly request: ChatRequest;
      readonly signal: AbortSignal;
    },
  ) => Promise<JevManagedRouteResult<T>>;
  readonly listUsage?: (query: UsageHistoryQuery) => Promise<UsageHistoryPage>;
  readonly listAudit?: (query: AuditHistoryQuery) => Promise<AuditHistoryPage>;
  readonly checkLimit: (principalId: string, requestId: string) => Promise<boolean>;
  readonly resolveSecret: (credentialRef: string) => Promise<string | undefined>;
  readonly writeAudit: (
    event: GatewayAuditEvent | ManagedRouteAuditEvent | DelegatedRouteAuditEvent,
  ) => Promise<void>;
  /** The backing adapter must append idempotently or durably queue by attempt ID. */
  readonly writeUsage: (record: UsageRecord) => Promise<void>;
  readonly now?: () => number;
  readonly invokeDirect: (candidate: RouteCandidate, request: ChatRequest) => Promise<T>;
  readonly resolveVerifiedProviderSlug?: (
    providerId: string,
    upstreamModelId: string,
  ) => Promise<string | undefined>;
  readonly invokeOpenRouter?: (
    credentialRef: string,
    attempt: OpenRouterChatAttempt,
    request: ChatRequest,
  ) => Promise<T>;
  readonly fetchJev?: JevFetcher;
}

function snapshotEmbeddingCatalog(value: unknown): readonly EmbeddingCatalogModel[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length === 0) return Object.freeze([]);
  if (value.length !== 1 || !Object.hasOwn(value, 0)) return undefined;
  const item: unknown = value[0];
  if (
    !isRecord(item) ||
    Object.keys(item).length !== 4 ||
    item.id !== EMBEDDING_ALIAS ||
    item.object !== 'model' ||
    item.created !== 0 ||
    item.owned_by !== 'iamrouter'
  )
    return undefined;
  return Object.freeze([
    Object.freeze({
      id: EMBEDDING_ALIAS,
      object: 'model' as const,
      created: 0 as const,
      owned_by: 'iamrouter' as const,
    }),
  ]);
}

function snapshotPrincipal(value: unknown): AuthenticatedPrincipal | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || typeof value.active !== 'boolean') {
    throw new Error('Invalid authenticated principal');
  }
  if (!value.active) return undefined;
  if (
    !validAuditAttribution({
      principalId: value.id,
      credentialId: value.credentialId,
      policyVersions: value.policyVersions,
    }) ||
    typeof value.id !== 'string' ||
    typeof value.credentialId !== 'string' ||
    !Array.isArray(value.statements) ||
    !Array.isArray(value.policyVersions)
  ) {
    throw new Error('Invalid authenticated principal');
  }
  const statements: Statement[] = [];
  for (const statement of value.statements) {
    if (
      !isRecord(statement) ||
      (statement.effect !== 'Allow' && statement.effect !== 'Deny') ||
      !Array.isArray(statement.actions) ||
      !Array.isArray(statement.resources)
    ) {
      throw new Error('Invalid authenticated policy');
    }
    const actions: string[] = [];
    const resources: string[] = [];
    for (const action of statement.actions) {
      if (typeof action !== 'string') throw new Error('Invalid authenticated policy');
      actions.push(action);
    }
    for (const resource of statement.resources) {
      if (typeof resource !== 'string') throw new Error('Invalid authenticated policy');
      resources.push(resource);
    }
    let condition: Statement['condition'];
    if ('condition' in statement && statement.condition !== undefined) {
      const validated = validateConditionBlock(statement.condition);
      if (validated.errors.length > 0 || !validated.block) {
        throw new Error('Invalid authenticated policy');
      }
      condition = validated.block;
    }
    const sid = typeof statement.sid === 'string' ? statement.sid : undefined;
    statements.push(
      Object.freeze({
        ...(sid === undefined ? {} : { sid }),
        effect: statement.effect,
        actions: Object.freeze(actions),
        resources: Object.freeze(resources),
        ...(condition === undefined ? {} : { condition }),
      }),
    );
  }
  const policyVersions: PolicyVersion[] = [];
  for (const policy of value.policyVersions) {
    if (
      !isRecord(policy) ||
      typeof policy.id !== 'string' ||
      !policy.id ||
      typeof policy.version !== 'string' ||
      !policy.version
    ) {
      throw new Error('Invalid authenticated policy version');
    }
    policyVersions.push(Object.freeze({ id: policy.id, version: policy.version }));
  }
  return Object.freeze({
    id: value.id,
    active: true,
    credentialId: value.credentialId,
    statements: Object.freeze(statements),
    policyVersions: Object.freeze(policyVersions),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function projectClientCompletion(value: unknown): unknown {
  if (!isRecord(value) || value.object !== 'chat.completion') return value;
  const usage = value.usage;
  const incompleteUsage =
    Object.hasOwn(value, 'usage') &&
    (!isRecord(usage) ||
      ['prompt_tokens', 'completion_tokens', 'total_tokens'].some(
        (key) =>
          typeof usage[key] !== 'number' || !Number.isSafeInteger(usage[key]) || usage[key] < 0,
      ));
  const unknownFingerprint = value.system_fingerprint === undefined;
  if (!unknownFingerprint && !incompleteUsage) return value;
  const projected = { ...value };
  if (unknownFingerprint) projected.system_fingerprint = null;
  if (incompleteUsage) delete projected.usage;
  return projected;
}

function validCatalog(
  value: unknown,
  metadata: Map<object, OpenRouterModelMetadata>,
): value is readonly PublishedModel[] {
  if (!Array.isArray(value)) return false;
  const aliases = new Set<string>();
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.alias !== 'string' ||
      item.alias.length === 0 ||
      item.alias === EMBEDDING_ALIAS ||
      aliases.has(item.alias) ||
      typeof item.created !== 'number' ||
      !Number.isSafeInteger(item.created) ||
      item.created < 0 ||
      typeof item.enabled !== 'boolean' ||
      !Array.isArray(item.routes) ||
      (item.enabled && item.routes.length === 0)
    )
      return false;
    aliases.add(item.alias);
    const discovery = item.openRouterMetadata;
    if (discovery !== undefined) {
      try {
        metadata.set(item, snapshotOpenRouterMetadata(discovery));
      } catch {
        return false;
      }
    }
    if (item.modalities !== undefined) {
      if (
        !isRecord(item.modalities) ||
        !Array.isArray(item.modalities.output) ||
        item.modalities.output.some((m) => typeof m !== 'string' || !m) ||
        (item.modalities.input !== undefined &&
          (!Array.isArray(item.modalities.input) ||
            item.modalities.input.some((m) => typeof m !== 'string' || !m)))
      )
        return false;
    }
    for (const route of item.routes) {
      if (
        !isRecord(route) ||
        (route.kind !== 'managed' && route.kind !== 'delegated') ||
        !Array.isArray(route.candidates)
      )
        return false;
      for (const candidate of route.candidates) {
        if (
          !isRecord(candidate) ||
          candidate.kind !== route.kind ||
          typeof candidate.id !== 'string' ||
          !candidate.id ||
          typeof candidate.providerId !== 'string' ||
          !candidate.providerId ||
          typeof candidate.upstreamModelId !== 'string' ||
          !candidate.upstreamModelId
        )
          return false;
      }
    }
  }
  return true;
}

interface ValidatedChatRequest extends ChatRequest {
  readonly stream?: true;
}

function validateChat(
  value: unknown,
  streaming = false,
  functionStreaming = false,
  sessionHeader?: string | null,
): ValidatedChatRequest | undefined {
  if (!isRecord(value)) return undefined;
  if (
    Object.keys(value).some(
      (key) =>
        ![
          'model',
          'prediction',
          'modalities',
          'prompt_cache_options',
          'cache_control',
          'metadata',
          'user',
          'session_id',
          'service_tier',
          'prompt_cache_key',
          'google_cache',
          'cached_content',
          'messages',
          'stream',
          'stream_options',
          'max_tokens',
          'max_completion_tokens',
          'stop',
          'temperature',
          'top_p',
          'repetition_penalty',
          'top_a',
          'min_p',
          'top_k',
          'logit_bias',
          'logprobs',
          'top_logprobs',
          'tools',
          'tool_choice',
          'parallel_tool_calls',
          'n',
          'seed',
          'verbosity',
          'reasoning_effort',
          'reasoning',
          'include_reasoning',
          'frequency_penalty',
          'presence_penalty',
          'response_format',
        ].includes(key),
    )
  ) {
    return undefined;
  }
  if (value.stream !== undefined && value.stream !== false && !(streaming && value.stream === true))
    return undefined;
  if (
    value.stream === true &&
    !functionStreaming &&
    (value.tools !== undefined ||
      value.tool_choice !== undefined ||
      value.parallel_tool_calls !== undefined)
  )
    return undefined;
  const verbosity = value.verbosity ?? undefined;
  if (!validVerbosity(verbosity)) return undefined;
  const reasoningEffort = value.reasoning_effort ?? undefined;
  if (!validReasoningEffort(reasoningEffort)) return undefined;
  const seed = value.seed ?? undefined;
  if (!validSeed(seed)) return undefined;
  const temperature = value.temperature ?? undefined;
  if (!validTemperature(temperature)) return undefined;
  if (!validSingleChoice(value.n)) return undefined;
  const frequencyPenalty = value.frequency_penalty ?? undefined;
  const presencePenalty = value.presence_penalty ?? undefined;
  if (!validPenalty(frequencyPenalty) || !validPenalty(presencePenalty)) return undefined;
  const topK = value.top_k ?? undefined;
  if (!validTopK(topK)) return undefined;
  let reasoning: ReasoningConfiguration | undefined;
  let prediction: ReturnType<typeof snapshotPrediction>;
  let modalities: ReturnType<typeof snapshotTextModalities>;
  let cacheOptions: ReturnType<typeof snapshotPromptCacheOptions>;
  let cacheControl: ReturnType<typeof snapshotCacheControl>;
  let metadata: ReturnType<typeof snapshotClientMetadata>;
  let user: ReturnType<typeof snapshotClientUser>;
  let sessionId: ReturnType<typeof snapshotSessionId>;
  let serviceTier: ReturnType<typeof snapshotRequestServiceTier>;
  let promptCacheKey: ReturnType<typeof snapshotPromptCacheKey>;
  let googleCache: GoogleCacheOptions | undefined;
  let logitBias: ReturnType<typeof snapshotLogitBias>;
  let logprobControls: ReturnType<typeof snapshotLogprobControls>;
  let streamOptions: ReturnType<typeof snapshotStreamOptions>;
  let tools: ReturnType<typeof snapshotFunctionTools>;
  let toolChoice: ReturnType<typeof snapshotToolChoice>;
  let parallelToolCalls: ReturnType<typeof snapshotParallelToolCalls>;
  try {
    prediction = snapshotPrediction(value.prediction);
    modalities = snapshotTextModalities(value.modalities);
    cacheOptions = snapshotPromptCacheOptions(value.prompt_cache_options);
    cacheControl = snapshotCacheControl(value.cache_control);
    validateCacheOptionsControls(cacheOptions, cacheControl);
    metadata = snapshotClientMetadata(value.metadata);
    serviceTier = snapshotRequestServiceTier(value.service_tier);
    user = snapshotClientUser(value.user);
    sessionId = snapshotSessionId(
      Object.hasOwn(value, 'session_id') ? value.session_id : (sessionHeader ?? undefined),
    );
    promptCacheKey = snapshotPromptCacheKey(value.prompt_cache_key);
    if (Object.hasOwn(value, 'google_cache') && Object.hasOwn(value, 'cached_content'))
      throw new TypeError('Invalid google cache options');
    const cachedContentAlias = Object.hasOwn(value, 'cached_content')
      ? value.cached_content
      : undefined;
    googleCache = snapshotGoogleCacheOptions(
      cachedContentAlias === undefined
        ? value.google_cache
        : typeof cachedContentAlias === 'string'
          ? { mode: 'reference', name: cachedContentAlias }
          : cachedContentAlias,
    );
    logprobControls = snapshotLogprobControls(value.logprobs, value.top_logprobs);
    reasoning = snapshotReasoningConfiguration(
      value.reasoning,
      reasoningEffort,
      value.include_reasoning,
    );
    streamOptions = snapshotStreamOptions(value.stream_options);
    if (streamOptions !== undefined && value.stream !== true) return undefined;
    logitBias = snapshotLogitBias(value.logit_bias);
    tools = snapshotFunctionTools(value.tools);
    toolChoice = snapshotToolChoice(value.tool_choice);
    parallelToolCalls = snapshotParallelToolCalls(value.parallel_tool_calls);
  } catch {
    return undefined;
  }
  const minP = value.min_p ?? undefined;
  if (!validMinP(minP)) return undefined;
  const topA = value.top_a ?? undefined;
  if (!validTopA(topA)) return undefined;
  const repetitionPenalty = value.repetition_penalty ?? undefined;
  if (!validRepetitionPenalty(repetitionPenalty)) return undefined;
  const topP = value.top_p ?? undefined;
  if (!validTopP(topP)) return undefined;
  let maxTokens: number | undefined;
  let maxCompletionTokens: unknown;
  let responseFormat: ResponseFormat | undefined;
  try {
    responseFormat = snapshotResponseFormat(value.response_format);
    maxCompletionTokens = value.max_completion_tokens;
    maxTokens = resolveOutputTokenLimit(value.max_tokens, maxCompletionTokens);
  } catch {
    return undefined;
  }
  let stop: ReturnType<typeof snapshotStopSequences>;
  try {
    stop = snapshotStopSequences(value.stop);
  } catch {
    return undefined;
  }
  if (typeof value.model !== 'string' || !value.model) return undefined;
  let messages: readonly ChatMessage[];
  try {
    messages = snapshotChatMessages(normalizeClientTextMessages(value.messages));
    validatePromptCacheHistory(cacheControl, messages, cacheOptions, tools);
    validatePredictionControls(prediction, {
      tools,
      toolChoice,
      parallelToolCalls,
      logprobControls,
      frequencyPenalty,
      presencePenalty,
      maxCompletionTokens,
      hasFunctionHistory: messages.some(
        (message) => message.role === 'tool' || message.tool_calls !== undefined,
      ),
    });
  } catch {
    return undefined;
  }
  if (
    value.stream === true &&
    !functionStreaming &&
    messages.some((message) => message.role === 'tool' || 'tool_calls' in message)
  )
    return undefined;
  return {
    model: value.model,
    ...(prediction === undefined ? {} : { prediction }),
    ...(modalities === undefined ? {} : { modalities }),
    ...(cacheOptions === undefined ? {} : { prompt_cache_options: cacheOptions }),
    ...(cacheControl === undefined ? {} : { cache_control: cacheControl }),
    ...(metadata === undefined ? {} : { metadata }),
    ...(user === undefined ? {} : { user }),
    ...(sessionId === undefined ? {} : { session_id: sessionId }),
    ...(serviceTier === undefined ? {} : { service_tier: serviceTier }),
    ...(promptCacheKey === undefined ? {} : { prompt_cache_key: promptCacheKey }),
    ...(googleCache === undefined ? {} : { google_cache: googleCache }),
    messages,
    ...(value.stream === true ? { stream: true } : {}),
    ...(streamOptions === undefined ? {} : { stream_options: streamOptions }),
    ...(seed === undefined ? {} : { seed }),
    ...(verbosity === undefined ? {} : { verbosity }),
    ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(frequencyPenalty === undefined ? {} : { frequency_penalty: frequencyPenalty }),
    ...(presencePenalty === undefined ? {} : { presence_penalty: presencePenalty }),
    ...(responseFormat === undefined ? {} : { response_format: responseFormat }),
    ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
    ...(temperature === undefined ? {} : { temperature }),
    ...(topP === undefined ? {} : { top_p: topP }),
    ...(repetitionPenalty === undefined ? {} : { repetition_penalty: repetitionPenalty }),
    ...(topA === undefined ? {} : { top_a: topA }),
    ...(minP === undefined ? {} : { min_p: minP }),
    ...(topK === undefined ? {} : { top_k: topK }),
    ...(logitBias === undefined ? {} : { logit_bias: logitBias }),
    ...logprobControls,
    ...(tools === undefined ? {} : { tools }),
    ...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
    ...(parallelToolCalls === undefined ? {} : { parallel_tool_calls: parallelToolCalls }),
    ...(value.n === undefined ? {} : { n: value.n }),
    ...(stop === undefined ? {} : { stop }),
  };
}

async function readJsonBody(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
  signal?: AbortSignal,
): Promise<unknown> {
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return undefined;
  }
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    while (true) {
      const { done, value } = await waitForStreamOperation(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body) as unknown;
  } catch {
    await reader.cancel().catch(() => undefined);
    return undefined;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

/** A controlled chat HTTP boundary with optional controlled text and delegated function streaming. */
export function createChatHandler<T>(
  ports: ChatHandlerPorts<T>,
): (request: Request) => Promise<Response> {
  const guardrail = enabledGuardrail(ports.guardrailEgress);
  const sessionKey = guardrail ? randomBytes(32) : undefined;
  return async (request) => {
    const requestId = ports.newRequestId();
    const url = new URL(request.url);
    const format = clientErrorFormat(url.pathname);
    const singleModelPath = url.pathname.startsWith('/api/v1/model/');
    const openAIModelPath = isOpenAIModelPath(url.pathname);
    const errorResponse = (
      status: number,
      code: ClientErrorCode,
      id: string,
      retryAfterSeconds?: number,
    ) => {
      const response = createClientErrorResponse(status, code, id, format, retryAfterSeconds);
      if (isModelDiscoveryPath(url.pathname)) response.headers.set('cache-control', 'no-store');
      return response;
    };
    const managedResponse = (result: JevManagedRouteResult<T>): Response => {
      let response: Response;
      if (result.status === 'invoked')
        response = Response.json(projectClientCompletion(result.response), {
          status: 200,
          headers: { 'x-request-id': requestId },
        });
      else if (result.status === 'denied') {
        if (result.reason === 'limit') response = errorResponse(429, 'limit_exceeded', requestId);
        else if (result.reason === 'secret-unavailable')
          response = errorResponse(503, 'credential_unavailable', requestId);
        else if (result.reason === 'no-eligible-model')
          response = errorResponse(403, 'no_eligible_model', requestId);
        else response = errorResponse(403, 'forbidden', requestId);
      } else if (result.reason === 'provider-failed')
        response = errorResponse(
          format === 'openrouter' ? (result.upstreamStatus ?? 502) : 502,
          'upstream_failed',
          requestId,
          result.retryAfterSeconds,
        );
      else if (result.reason === 'usage-unavailable')
        response = errorResponse(503, 'usage_unavailable', requestId);
      else response = errorResponse(503, 'audit_unavailable', requestId);
      if ('google_cache_handle' in result && typeof result.google_cache_handle === 'string')
        response.headers.set('x-google-cache-handle', result.google_cache_handle);
      return response;
    };
    const chatRequest =
      request.method === 'POST' &&
      (url.pathname === '/v1/chat/completions' || url.pathname === '/api/v1/chat/completions');
    const embeddingRequest =
      request.method === 'POST' &&
      url.pathname === '/v1/embeddings' &&
      typeof ports.invokeEmbeddings === 'function';
    const embeddingCatalogRequest =
      request.method === 'GET' &&
      url.pathname === '/v1/embeddings/models' &&
      typeof ports.listEmbeddingModels === 'function';
    const modelListRequest =
      request.method === 'GET' &&
      (url.pathname === '/v1/models' || url.pathname === '/api/v1/models');
    const modelCountRequest = request.method === 'GET' && url.pathname === '/api/v1/models/count';
    const userModelListRequest = request.method === 'GET' && url.pathname === '/api/v1/models/user';
    const modelGetRequest = request.method === 'GET' && (singleModelPath || openAIModelPath);
    const usageListRequest = request.method === 'GET' && url.pathname === '/v1/usage';
    const auditListRequest = request.method === 'GET' && url.pathname === '/v1/audit';
    if (
      !chatRequest &&
      !embeddingRequest &&
      !embeddingCatalogRequest &&
      !modelListRequest &&
      !modelCountRequest &&
      !userModelListRequest &&
      !modelGetRequest &&
      !usageListRequest &&
      !auditListRequest
    ) {
      return errorResponse(404, 'not_found', requestId);
    }

    const authorization = request.headers.get('authorization');
    const token = /^Bearer ([^\s]+)$/iu.exec(authorization ?? '')?.[1];
    let principal: AuthenticatedPrincipal | undefined;
    if (token) {
      try {
        const authenticated = await ports.authenticate(token);
        principal = snapshotPrincipal(authenticated);
      } catch {
        try {
          await ports.writeAudit({ kind: 'auth-unavailable', requestId });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(503, 'authentication_unavailable', requestId);
      }
    }
    if (!principal?.active) {
      try {
        await ports.writeAudit({ kind: 'auth-denied', requestId });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(401, 'unauthorized', requestId);
    }

    const candidateAttribution: AuditAttribution = {
      principalId: principal.id,
      credentialId: principal.credentialId,
      policyVersions: principal.policyVersions,
    };
    if (!validAuditAttribution(candidateAttribution)) {
      try {
        await ports.writeAudit({ kind: 'auth-unavailable', requestId });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(503, 'authentication_unavailable', requestId);
    }
    const attribution: AuditAttribution = {
      ...candidateAttribution,
      policyVersions: candidateAttribution.policyVersions.map(({ id, version }) => ({
        id,
        version,
      })),
    };

    if (embeddingCatalogRequest && ports.listEmbeddingModels) {
      const unavailable = async () => {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'model-list-unavailable',
            requestId,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(503, 'catalog_unavailable', requestId);
      };
      let data: readonly EmbeddingCatalogModel[] | undefined;
      try {
        data = snapshotEmbeddingCatalog(
          await ports.listEmbeddingModels({
            principal,
            requestId,
            signal: request.signal,
          }),
        );
      } catch {
        return unavailable();
      }
      if (!data) return unavailable();
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'models-listed',
          requestId,
          count: data.length,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return Response.json(
        { object: 'list', data },
        { status: 200, headers: { 'x-request-id': requestId, 'cache-control': 'no-store' } },
      );
    }

    if (embeddingRequest && ports.invokeEmbeddings) {
      try {
        const body = await readJsonBody(
          request,
          65536,
          AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
        );
        return await ports.invokeEmbeddings({ principal, requestId, body, signal: request.signal });
      } catch {
        return errorResponse(503, 'upstream_failed', requestId);
      }
    }

    if (auditListRequest) {
      let parsed: ReturnType<typeof parseAuditHistoryQuery>;
      try {
        parsed = parseAuditHistoryQuery(url);
      } catch {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'request-denied',
            requestId,
            reason: 'invalid-request',
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(400, 'invalid_request', requestId);
      }
      const targetPrincipalId = parsed.requestedPrincipalId ?? principal.id;
      const decision = evaluate({
        principalActive: principal.active,
        principalId: principal.id,
        action: 'audit:Read',
        resource: `principal:${targetPrincipalId}`,
        statements: principal.statements,
      });
      if (decision.effect !== 'Allow') {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'audit-history-read-denied',
            requestId,
            targetPrincipalId,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(403, 'forbidden', requestId);
      }
      let page: AuditHistoryPage;
      let auditCsv: string | null = null;
      try {
        if (!ports.listAudit) throw new Error('audit reader unavailable');
        page = projectAuditHistoryPage(
          await ports.listAudit({
            principalId: targetPrincipalId,
            limit: parsed.limit,
            cursor: parsed.cursor,
            ...(parsed.requestId === undefined ? {} : { requestId: parsed.requestId }),
            ...(parsed.modelAlias === undefined ? {} : { modelAlias: parsed.modelAlias }),
            ...(parsed.fromMs === undefined ? {} : { fromMs: parsed.fromMs }),
            ...(parsed.toMs === undefined ? {} : { toMs: parsed.toMs }),
          }),
          targetPrincipalId,
          parsed.limit,
          parsed.cursor,
          parsed,
        );
        if (parsed.format === 'csv') auditCsv = serializeAuditCsv(page, targetPrincipalId, parsed);
      } catch {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'audit-history-read-unavailable',
            requestId,
            targetPrincipalId,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(503, 'audit_history_unavailable', requestId);
      }
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'audit-history-read',
          requestId,
          targetPrincipalId,
          count: page.events.length,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      if (auditCsv !== null) {
        return new Response(auditCsv, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="iamrouter-audit.csv"',
            'cache-control': 'no-store',
            'x-request-id': requestId,
            'x-has-more': String(page.nextCursor !== null),
            ...(page.nextCursor === null ? {} : { 'x-next-cursor': page.nextCursor }),
          },
        });
      }
      return Response.json(
        {
          object: 'list',
          data: page.events,
          has_more: page.nextCursor !== null,
          next_cursor: page.nextCursor,
        },
        { status: 200, headers: { 'x-request-id': requestId } },
      );
    }

    if (usageListRequest) {
      let parsed: ReturnType<typeof parseUsageHistoryQuery>;
      try {
        parsed = parseUsageHistoryQuery(url);
      } catch {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'request-denied',
            requestId,
            reason: 'invalid-request',
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(400, 'invalid_request', requestId);
      }
      const mode = parsed.requestedPrincipalId === null ? 'self' : 'all';
      const targetPrincipalId = parsed.requestedPrincipalId ?? principal.id;
      const decision = evaluate({
        principalActive: principal.active,
        principalId: principal.id,
        action: mode === 'self' ? 'usage:ReadSelf' : 'usage:ReadAll',
        resource: `principal:${targetPrincipalId}`,
        statements: principal.statements,
      });
      if (decision.effect !== 'Allow') {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'usage-read-denied',
            requestId,
            targetPrincipalId,
            mode,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(403, 'forbidden', requestId);
      }
      let data: UsageJsonRecord[];
      let hasMore: boolean;
      let nextCursor: string | null;
      let csv: string | null = null;
      try {
        if (!ports.listUsage) throw new Error('usage reader unavailable');
        const page = await ports.listUsage({
          principalId: targetPrincipalId,
          limit: parsed.limit,
          cursor: parsed.cursor,
          ...(parsed.requestId === undefined ? {} : { requestId: parsed.requestId }),
          ...(parsed.modelAlias === undefined ? {} : { modelAlias: parsed.modelAlias }),
          ...(parsed.fromMs === undefined ? {} : { fromMs: parsed.fromMs }),
          ...(parsed.toMs === undefined ? {} : { toMs: parsed.toMs }),
        });
        if (
          !page ||
          !Array.isArray(page.records) ||
          page.records.length > parsed.limit ||
          typeof page.hasMore !== 'boolean' ||
          (page.hasMore && page.records.length === 0)
        ) {
          throw new Error('invalid usage page');
        }
        data = page.records.map(projectUsageJson);
        if (
          data.some(
            (record) =>
              record.principalId !== targetPrincipalId ||
              !matchesUsageHistoryFilters(record, parsed),
          )
        ) {
          throw new Error('cross-principal usage row');
        }
        if (!validUsageHistoryOrder(data, parsed.cursor)) throw new Error('invalid usage order');
        const last = data.at(-1);
        if (page.hasMore && (!last || last.attemptId.length > 512)) {
          throw new Error('invalid usage cursor');
        }
        nextCursor =
          page.hasMore && last
            ? encodeUsageCursor({ occurredAt: last.occurredAt, attemptId: last.attemptId })
            : null;
        hasMore = page.hasMore;
        if (parsed.format === 'csv') csv = serializeUsageCsv(data);
      } catch {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'usage-read-unavailable',
            requestId,
            targetPrincipalId,
            mode,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(503, 'usage_unavailable', requestId);
      }
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'usage-read',
          requestId,
          targetPrincipalId,
          mode,
          count: data.length,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      if (csv !== null) {
        return new Response(csv, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="iamrouter-usage.csv"',
            'cache-control': 'no-store',
            'x-request-id': requestId,
            'x-has-more': String(hasMore),
            ...(nextCursor === null ? {} : { 'x-next-cursor': nextCursor }),
          },
        });
      }
      return Response.json(
        { object: 'list', data, has_more: hasMore, next_cursor: nextCursor },
        { status: 200, headers: { 'x-request-id': requestId } },
      );
    }

    if (modelListRequest || modelCountRequest || userModelListRequest || modelGetRequest) {
      const requestedModelAlias = modelGetRequest
        ? openAIModelPath
          ? parseOpenAIModelAlias(url)
          : parseSingleModelAlias(url)
        : undefined;
      const query: ModelListQuery | undefined = modelGetRequest
        ? requestedModelAlias === undefined
          ? undefined
          : { offset: 0 }
        : modelCountRequest
          ? parseModelCountQuery(url)
          : userModelListRequest
            ? parseUserModelListQuery(url)
            : parseModelListQuery(url, format === 'openrouter');
      if (!query) {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'request-denied',
            requestId,
            reason: 'invalid-request',
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(400, 'invalid_request', requestId);
      }
      let catalog: readonly PublishedModel[] | undefined;
      const unavailableResponse = async () => {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: modelGetRequest ? 'model-read-unavailable' : 'model-list-unavailable',
            requestId,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(503, 'catalog_unavailable', requestId);
      };
      try {
        catalog = await ports.listPublishedModels?.(principal);
      } catch {
        catalog = undefined;
      }
      const metadata = new Map<object, OpenRouterModelMetadata>();
      if (!validCatalog(catalog, metadata)) return unavailableResponse();
      const authorized = catalog.filter(
        (model) =>
          model.enabled &&
          isStrictChatPublishedModel(model) &&
          model.routes.some(
            (route) =>
              route.kind === 'managed' &&
              authorizeCandidates({
                principalActive: principal.active,
                modelAlias: model.alias,
                routeKind: route.kind,
                candidates: route.candidates,
                statements: principal.statements,
              }).candidates.length > 0,
          ),
      );
      const search = query.searchText?.toLowerCase();
      const matchesPrice =
        query.priceRanges === undefined
          ? undefined
          : createModelPriceRangeMatcher(query.priceRanges);
      const visible = authorized.filter((model) => {
        const published = metadata.get(model);
        return (
          (requestedModelAlias === undefined || model.alias === requestedModelAlias) &&
          (matchesPrice === undefined || matchesPrice(published)) &&
          (query.benchmarkRanges === undefined ||
            query.benchmarkRanges.every((range) => {
              const score = published?.benchmarks?.artificial_analysis?.[range.index];
              return (
                score !== undefined &&
                score !== null &&
                (range.minimum === undefined || score >= range.minimum) &&
                (range.maximum === undefined || score <= range.maximum)
              );
            })) &&
          (query.inputModalities === undefined ||
            query.inputModalities.every(
              (modality) =>
                (published?.architecture.input_modalities ?? model.modalities?.input)?.includes(
                  modality,
                ) === true,
            )) &&
          (search === undefined ||
            [model.alias, published?.name, published?.canonical_slug].some(
              (text) => text?.toLowerCase().includes(search) === true,
            )) &&
          (query.outputModalities === undefined ||
            query.outputModalities.includes('all') ||
            query.outputModalities.some(
              (modality) =>
                (published?.architecture.output_modalities ?? model.modalities?.output)?.includes(
                  modality,
                ) === true,
            )) &&
          (query.supportedParameters === undefined ||
            query.supportedParameters.every(
              (parameter) => published?.supported_parameters.includes(parameter) === true,
            )) &&
          (query.minimumContextLength === undefined ||
            (published?.context_length !== undefined &&
              published.context_length !== null &&
              published.context_length >= query.minimumContextLength))
        );
      });
      if (query.sortOrder === 'newest') visible.sort((left, right) => right.created - left.created);
      else if (query.sortOrder === 'context-high-to-low')
        visible.sort(
          (left, right) =>
            (metadata.get(right)?.context_length ?? -1) -
            (metadata.get(left)?.context_length ?? -1),
        );
      else if (
        query.sortOrder === 'pricing-low-to-high' ||
        query.sortOrder === 'pricing-high-to-low'
      ) {
        const compare = createModelPriceComparator(query.sortOrder);
        visible.sort((left, right) => compare(metadata.get(left), metadata.get(right)));
      } else if (query.sortOrder !== undefined) {
        const sort = query.sortOrder;
        visible.sort((left, right) =>
          compareModelBenchmarks(sort, metadata.get(left), metadata.get(right)),
        );
      }
      const singleModel = visible[0];
      if (
        modelGetRequest &&
        !openAIModelPath &&
        singleModel !== undefined &&
        !metadata.has(singleModel)
      )
        return unavailableResponse();
      const selected = modelCountRequest
        ? []
        : query.limit === undefined
          ? visible
          : visible.slice(query.offset, query.offset + query.limit);
      const data = selected.map((model) => ({
        ...(format === 'openrouter' ? metadata.get(model) : {}),
        id: model.alias,
        object: 'model',
        created: model.created,
        owned_by: 'iamrouter',
      }));
      const nextOffset = query.offset + data.length;
      const next =
        query.limit !== undefined && nextOffset < visible.length
          ? modelListContinuation(
              query,
              nextOffset,
              userModelListRequest ? '/api/v1/models/user' : '/api/v1/models',
            )
          : null;
      try {
        await ports.writeAudit({
          ...attribution,
          kind: modelGetRequest
            ? 'model-read'
            : modelCountRequest
              ? 'models-counted'
              : 'models-listed',
          requestId,
          count: modelCountRequest ? visible.length : data.length,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      if (modelGetRequest) {
        const model = data[0];
        return model === undefined
          ? errorResponse(404, 'not_found', requestId)
          : Response.json(openAIModelPath ? model : { data: model }, {
              status: 200,
              headers: { 'x-request-id': requestId, 'cache-control': 'no-store' },
            });
      }
      if (modelCountRequest)
        return Response.json(
          { data: { count: visible.length } },
          {
            status: 200,
            headers: { 'x-request-id': requestId, 'cache-control': 'no-store' },
          },
        );
      return Response.json(
        {
          object: 'list',
          data,
          ...(format === 'openrouter' ? { total_count: visible.length, links: { next } } : {}),
        },
        { status: 200, headers: { 'x-request-id': requestId, 'cache-control': 'no-store' } },
      );
    }

    let body = await readJsonBody(request).catch(() => undefined);
    const sessionHeader = request.headers.get('x-session-id');
    let requireZdr = false;
    if (guardrail && isRecord(body)) {
      ({ body, requireZdr } = extractZdr(body));
      if (
        sessionHeader !== null &&
        (!sessionHeader.trim() ||
          /[\p{Cc},]/u.test(sessionHeader) ||
          Array.from(sessionHeader).length > 256)
      )
        body = undefined;
    }
    const bodyHasSessionId = isRecord(body) && Object.hasOwn(body, 'session_id');
    let chat = validateChat(
      body,
      typeof ports.invokeDirectTextStream === 'function' ||
        typeof ports.invokeDirectFunctionStream === 'function' ||
        typeof ports.invokeOpenRouterTextStream === 'function' ||
        typeof ports.invokeOpenRouterFunctionStream === 'function' ||
        typeof ports.invokeOwnedTextStream === 'function' ||
        typeof ports.invokeOwnedFunctionStream === 'function',
      typeof ports.invokeDirectFunctionStream === 'function' ||
        typeof ports.invokeOpenRouterFunctionStream === 'function' ||
        typeof ports.invokeOwnedFunctionStream === 'function',
      guardrail ? null : sessionHeader,
    );
    if (!chat) {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'request-denied',
          requestId,
          reason: 'invalid-request',
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(400, 'invalid_request', requestId);
    }
    if (chat.model === EMBEDDING_ALIAS) {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'request-denied',
          requestId,
          reason: 'unknown-model',
          modelAlias: chat.model,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(404, 'unknown_model', requestId);
    }
    if (typeof ports.writeUsage !== 'function') {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'request-denied',
          requestId,
          reason: 'configuration',
          modelAlias: chat.model,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(503, 'usage_unavailable', requestId);
    }

    let route: ManagedChatRoute | DelegatedChatRoute | OwnedChatRoute | undefined;
    try {
      route = await ports.resolveRoute(chat.model, principal);
    } catch {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'route-unavailable',
          requestId,
          modelAlias: chat.model,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(503, 'route_unavailable', requestId);
    }
    if (!route) {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'request-denied',
          requestId,
          reason: 'unknown-model',
          modelAlias: chat.model,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(404, 'unknown_model', requestId);
    }

    // A legacy adapter has no transactional guardrail boundary.
    if (guardrail && route.kind !== 'owned') {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'request-denied',
          requestId,
          reason: 'configuration',
          modelAlias: chat.model,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(403, 'forbidden', requestId);
    }
    if (route.kind === 'delegated') {
      try {
        const unavailable = await invokeDelegatedRoute({
          ...attribution,
          requestId,
          routeVersion: route.version,
          modelAlias: chat.model,
          principalActive: principal.active,
          candidates: route.candidates,
          statements: principal.statements,
          credentialRef: route.credentialRef,
          request: chat,
          ports: { writeAudit: ports.writeAudit, checkLimit: async () => false },
        });
        if (unavailable.status === 'failed')
          return errorResponse(503, 'audit_unavailable', requestId);
        if (unavailable.status === 'denied' && unavailable.reason === 'no-candidates')
          return errorResponse(403, 'forbidden', requestId);
      } catch {
        try {
          await ports.writeAudit({
            ...attribution,
            kind: 'request-denied',
            requestId,
            reason: 'configuration',
            modelAlias: chat.model,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(503, 'route_unavailable', requestId);
      }
      return errorResponse(503, 'route_unavailable', requestId);
    }

    // The OpenRouter header fallback has no native session equivalent. Explicit body fields
    // retain native rejection; an advisory client header must not invent that body field.
    if (
      (route.kind === 'managed' || route.kind === 'owned') &&
      !bodyHasSessionId &&
      chat.session_id !== undefined
    ) {
      const { session_id: _headerSessionId, ...nativeChat } = chat;
      chat = nativeChat;
    }

    if (route.kind === 'owned') {
      try {
        const controls: GuardrailControls = guardrail
          ? {
              requireZdr,
              ...(sessionKey && sessionHeader
                ? {
                    sessionDigest: createHmac('sha256', sessionKey)
                      .update(
                        JSON.stringify([
                          guardrail.orgId,
                          principal.id,
                          principal.credentialId,
                          chat.model,
                          sessionHeader,
                        ]),
                      )
                      .digest('hex'),
                  }
                : {}),
            }
          : {};
        const hasFunctions =
          chat.tools !== undefined ||
          chat.tool_choice !== undefined ||
          chat.parallel_tool_calls !== undefined ||
          chat.messages.some((message) => message.role === 'tool' || 'tool_calls' in message);
        const ownedStream = hasFunctions
          ? ports.invokeOwnedFunctionStream
          : ports.invokeOwnedTextStream;
        if (chat.stream && ownedStream)
          return await ownedStream({
            ...controls,
            route,
            principal,
            requestId,
            request: chat,
            signal: request.signal,
            format,
          });
        if (!ports.invokeOwned || chat.stream) {
          await ports.writeAudit({
            ...attribution,
            kind: 'request-denied',
            requestId,
            reason: chat.stream ? 'invalid-request' : 'configuration',
            modelAlias: chat.model,
          });
          return chat.stream
            ? errorResponse(400, 'invalid_request', requestId)
            : errorResponse(503, 'route_unavailable', requestId);
        }
        return managedResponse(
          await ports.invokeOwned({
            ...controls,
            route,
            principal,
            requestId,
            request: chat,
            signal: request.signal,
          }),
        );
      } catch (error) {
        try {
          if (error instanceof GuardrailRejected) {
            await ports.writeAudit({
              ...attribution,
              kind: 'request-denied',
              requestId,
              reason: 'configuration',
              modelAlias: chat.model,
            });
            return errorResponse(
              error.status,
              error.status === 429
                ? 'limit_exceeded'
                : error.status === 403
                  ? 'forbidden'
                  : 'route_unavailable',
              requestId,
            );
          }
          if (error instanceof OwnedRequestUnsupported) {
            await ports.writeAudit({
              ...attribution,
              kind: 'request-denied',
              requestId,
              reason: 'invalid-request',
              modelAlias: chat.model,
            });
            return errorResponse(400, error.code, requestId);
          }
          await ports.writeAudit({
            ...attribution,
            kind: 'route-unavailable',
            requestId,
            modelAlias: chat.model,
          });
        } catch {
          return errorResponse(503, 'audit_unavailable', requestId);
        }
        return errorResponse(503, 'route_unavailable', requestId);
      }
    }

    const functionRequest =
      chat.tools !== undefined ||
      chat.tool_choice !== undefined ||
      chat.parallel_tool_calls !== undefined ||
      chat.messages.some((message) => message.role === 'tool' || 'tool_calls' in message);
    const streamAvailable = functionRequest
      ? !!ports.invokeDirectFunctionStream
      : !!ports.invokeDirectTextStream || !!ports.invokeDirectFunctionStream;
    if (chat.stream && !streamAvailable) {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'request-denied',
          requestId,
          reason: 'invalid-request',
          modelAlias: chat.model,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(400, 'invalid_request', requestId);
    }

    try {
      if (
        'jev' in route &&
        (!isRecord(route.jev) ||
          typeof route.jev.credentialRef !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u.test(route.jev.credentialRef) ||
          route.jev.credentialRef.length > 256 ||
          typeof route.jev.minimumConfidence !== 'number' ||
          !Number.isFinite(route.jev.minimumConfidence) ||
          route.jev.minimumConfidence < 0 ||
          route.jev.minimumConfidence > 1 ||
          typeof route.jev.sendPrompt !== 'boolean')
      ) {
        throw new Error('invalid managed route');
      }
      const managedScope = {
        ...attribution,
        requestId,
        routeVersion: route.version,
        principalActive: principal.active,
        modelAlias: chat.model,
        candidates: route.candidates,
        statements: principal.statements,
        ...(route.jev ? { jev: route.jev } : {}),
        ...(route.jev?.sendPrompt
          ? {
              promptText: chat.messages
                .map((message) => `${message.role}: ${chatContentText(message.content)}`)
                .join('\n'),
            }
          : {}),
      };
      const managedPorts = {
        checkLimit: () => ports.checkLimit(principal.id, requestId),
        resolveSecret: ports.resolveSecret,
        writeAudit: ports.writeAudit,
        writeUsage: ports.writeUsage,
        ...(ports.now ? { now: ports.now } : {}),
        ...(ports.fetchJev ? { fetchJev: ports.fetchJev } : {}),
      };
      if (
        chat.stream &&
        ports.invokeDirectFunctionStream &&
        (functionRequest || !ports.invokeDirectTextStream)
      )
        return createManagedFunctionHttpStreamResponse({
          ...managedScope,
          request: chat,
          signal: request.signal,
          format,
          ports: { ...managedPorts, invokeDirectFunctionStream: ports.invokeDirectFunctionStream },
        });
      if (chat.stream && ports.invokeDirectTextStream)
        return createManagedHttpStreamResponse({
          ...managedScope,
          request: chat,
          signal: request.signal,
          format,
          ports: { ...managedPorts, invokeDirectTextStream: ports.invokeDirectTextStream },
        });
      const result = await invokeManagedRoute({
        ...managedScope,
        ports: {
          ...managedPorts,
          invokeDirect: (candidate) => ports.invokeDirect(candidate, chat),
        },
      });
      return managedResponse(result);
    } catch {
      try {
        await ports.writeAudit({
          ...attribution,
          kind: 'request-denied',
          requestId,
          reason: 'configuration',
          modelAlias: chat.model,
        });
      } catch {
        return errorResponse(503, 'audit_unavailable', requestId);
      }
      return errorResponse(503, 'route_unavailable', requestId);
    }
  };
}
