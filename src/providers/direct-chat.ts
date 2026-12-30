import type { ChatRequest } from '../gateway/chat-handler.ts';
import { type ChatMessage, snapshotChatMessages } from '../gateway/chat-messages.ts';
import {
  type ReasoningEffort,
  resolveOutputTokenLimit,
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
  validateCacheOptionsControls,
  validatePredictionControls,
  validPenalty,
  validReasoningEffort,
  validSeed,
  validSingleChoice,
  validTemperature,
  validTopK,
  validTopP,
  validVerbosity,
} from '../gateway/chat-parameters.ts';
import {
  snapshotFunctionTools,
  snapshotParallelToolCalls,
  snapshotToolChoice,
} from '../gateway/chat-tools.ts';
import {
  hasBlockCacheControls,
  hasPromptCacheBreakpoints,
  validatePromptCacheHistory,
} from '../gateway/prompt-cache-parts.ts';
import type { RouteCandidate } from '../routing/authorize-candidates.ts';
import type { Http404DiagnosticReason } from '../routing/failure-disposition.ts';
import { DirectProviderFailure } from '../routing/invoke-jev-managed-route.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import { normalizeAnthropicChatUsage } from './anthropic-chat-usage.ts';
import {
  normalizeAnthropicFunctionResponse,
  prepareAnthropicFunctions,
  prepareAnthropicMessages,
} from './anthropic-client-functions.ts';
import { snapshotAnthropicServiceTier } from './anthropic-service-tier.ts';
import {
  type AssistantResponse,
  isNonAnswerAssistantResponse,
  normalizeAssistantResponse,
} from './assistant-response.ts';
import { type ChatLogprobs, snapshotChatLogprobs } from './chat-logprobs.ts';
import { type ChatUsage, normalizeChatUsage } from './chat-usage.ts';
import { type GoogleCacheOptions, snapshotGoogleCacheOptions } from './google-cached-content.ts';
import { normalizeGoogleChatLogprobs } from './google-chat-logprobs.ts';
import { normalizeGoogleChatUsage } from './google-chat-usage.ts';
import {
  normalizeGoogleFunctionResponse,
  prepareGoogleCacheResource,
  prepareGoogleFunctions,
  prepareGoogleMessages,
} from './google-client-functions.ts';
import { validateGoogleResponseSchema } from './google-response-schema.ts';
import { parseRetryAfterSeconds } from './retry-after.ts';

export type AuthoritativeModelNotFoundContract = 'openai-direct';

export interface DirectProviderRegistration {
  readonly providerId: string;
  readonly kind: 'openai' | 'anthropic' | 'google';
  readonly credentialRef: string;
  readonly maxOutputTokens?: number;
  /** Explicit opt-in only for verified origins with an authoritative nonbillable 404 model_not_found contract. */
  readonly authoritativeModelNotFoundContract?: AuthoritativeModelNotFoundContract;
  /** Self-service transport proof: both values are required together and gate provider-only fields. */
  readonly origin?: string;
  readonly providerKind?: string;
}

export class InvalidDirectProviderConfiguration extends Error {
  constructor() {
    super('Invalid direct provider configuration');
    this.name = 'InvalidDirectProviderConfiguration';
  }
}

export function snapshotDirectProviderRegistrations(input: unknown): DirectProviderRegistration[] {
  if (!Array.isArray(input)) throw new InvalidDirectProviderConfiguration();
  const ids = new Set<string>();
  return input.map((value: unknown) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new InvalidDirectProviderConfiguration();
    }
    const item = value as Record<string, unknown>;
    if (
      typeof item.providerId !== 'string' ||
      item.providerId.length > 256 ||
      !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u.test(item.providerId) ||
      ids.has(item.providerId) ||
      (item.kind !== 'openai' && item.kind !== 'anthropic' && item.kind !== 'google') ||
      typeof item.credentialRef !== 'string' ||
      item.credentialRef.length > 1024 ||
      !/^[^\s\p{Cc}]+$/u.test(item.credentialRef)
    )
      throw new InvalidDirectProviderConfiguration();
    if (
      (item.kind === 'anthropic' || item.maxOutputTokens !== undefined) &&
      (typeof item.maxOutputTokens !== 'number' ||
        !Number.isSafeInteger(item.maxOutputTokens) ||
        item.maxOutputTokens <= 0)
    ) {
      throw new InvalidDirectProviderConfiguration();
    }
    if (
      item.authoritativeModelNotFoundContract !== undefined &&
      !(item.kind === 'openai' && item.authoritativeModelNotFoundContract === 'openai-direct')
    ) {
      throw new InvalidDirectProviderConfiguration();
    }
    ids.add(item.providerId);
    return {
      providerId: item.providerId,
      kind: item.kind,
      credentialRef: item.credentialRef,
      ...(typeof item.maxOutputTokens === 'number'
        ? { maxOutputTokens: item.maxOutputTokens }
        : {}),
      ...(item.authoritativeModelNotFoundContract === 'openai-direct'
        ? { authoritativeModelNotFoundContract: 'openai-direct' as const }
        : {}),
      ...(typeof item.origin === 'string' && typeof item.providerKind === 'string'
        ? { origin: item.origin, providerKind: item.providerKind }
        : {}),
    };
  });
}

export interface DirectChatPorts {
  readonly registrations: readonly DirectProviderRegistration[];
  readonly resolveSecret: (credentialRef: string) => Promise<string | undefined>;
  readonly fetcher?: typeof fetch;
  readonly timeoutMs?: number;
  /** Owner e23045: opt in non-OpenAI HTTP 404 fallback retry when no usage/content/stream data is present. */
  readonly allowNonOpenAi404Fallback?: boolean;
  /** Self-service opt-in: route complete empty/whitespace or proven service-error 2xx responses to unverified failover. */
  readonly allowNonAnswerFailover?: boolean;
  /** Owned explicit Google cache metadata: the referenced cached prefix declares/contains functions. */
  readonly googleCacheHasFunctions?: boolean;
}

export interface ChatCompletion {
  readonly id: string;
  readonly object: 'chat.completion';
  readonly created: number;
  readonly model: string;
  readonly system_fingerprint?: string | null;
  readonly service_tier?: string | null;
  readonly choices: readonly [
    {
      readonly index: 0;
      readonly message: AssistantResponse;
      readonly finish_reason: 'stop' | 'length' | 'content_filter' | 'tool_calls' | null;
      readonly native_finish_reason?: string | null;
      readonly logprobs?: ChatLogprobs | null;
    },
  ];
  readonly usage?: ChatUsage;
  readonly google_cache?: { readonly name: string; readonly expires_at_ms: number };
}

function verifiedOpenAiTransport(registration: DirectProviderRegistration): boolean {
  return (
    registration.kind === 'openai' &&
    (registration.origin === undefined
      ? registration.providerKind === undefined
      : registration.origin === 'https://api.openai.com' && registration.providerKind === 'openai')
  );
}
function verifiedAnthropicTransport(registration: DirectProviderRegistration): boolean {
  return (
    registration.kind === 'anthropic' &&
    (registration.origin === undefined
      ? registration.providerKind === undefined
      : registration.origin === 'https://api.anthropic.com' &&
        registration.providerKind === 'anthropic')
  );
}
function verifiedGoogleTransport(registration: DirectProviderRegistration): boolean {
  return (
    registration.kind === 'google' &&
    (registration.origin === undefined
      ? registration.providerKind === undefined
      : registration.origin === 'https://generativelanguage.googleapis.com' &&
        registration.providerKind === 'google')
  );
}

/** Local documented cache-capable model subset for verified official OpenAI transports. */
function openAiCacheCapableModel(model: string): boolean {
  return /^(?:gpt-(?:4o|4\.[1-9]|5)(?:$|[-.])|o[134](?:$|[-.]))/u.test(model);
}
/** Local documented cache-capable model subset for verified official Anthropic transports. */
function anthropicCacheCapableModel(model: string): boolean {
  return /^claude-(?:3(?:$|[-.])|(?:opus|sonnet|haiku)-(?:3|4|5)(?:$|[-.]))/u.test(model);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function items(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function fail(
  category: 'rate-limit' | 'server-error' | 'timeout' | 'other',
  possiblyBilled = false,
  responseStarted = false,
  retryAfterSeconds?: number,
  upstreamStatus?: number,
  contentDelivered?: boolean,
  networkError = false,
  verifiedNonbillableModelMissing = false,
  nonUsageHttp404Fallback = false,
  diagnosticReason?: Http404DiagnosticReason,
  nonAnswer = false,
  hardQuotaOrPayment = false,
  clientAborted = false,
): never {
  throw new DirectProviderFailure(
    category,
    responseStarted,
    possiblyBilled,
    retryAfterSeconds,
    upstreamStatus,
    contentDelivered,
    networkError,
    verifiedNonbillableModelMissing,
    nonUsageHttp404Fallback,
    diagnosticReason,
    nonAnswer,
    hardQuotaOrPayment,
    clientAborted,
  );
}

const MAX_DIRECT_ERROR_BODY_BYTES = 16384;
const MAX_DIRECT_ERROR_JSON_DEPTH = 32;

/**
 * Verifies that every JSON object in an already-parsed RFC 8259 JSON string has
 * strictly unique decoded keys (including Unicode-escaped duplicates such as "\u0063ode").
 * Fails closed on any duplicate key, nesting > 32, or unexpected token.
 */
function hasUniqueJsonObjectKeys(text: string): boolean {
  let pos = 0;
  const len = text.length;

  const skipWs = (): void => {
    while (pos < len) {
      const code = text.charCodeAt(pos);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) pos++;
      else break;
    }
  };

  const scanString = (): string | undefined => {
    if (text.charCodeAt(pos) !== 0x22) return undefined;
    const start = pos++;
    while (pos < len) {
      const code = text.charCodeAt(pos);
      if (code === 0x5c) {
        pos += 2;
        continue;
      }
      if (code === 0x22) {
        pos++;
        try {
          const decoded: unknown = JSON.parse(text.slice(start, pos));
          return typeof decoded === 'string' ? decoded : undefined;
        } catch {
          return undefined;
        }
      }
      pos++;
    }
    return undefined;
  };

  const scanValue = (depth: number): boolean => {
    if (depth > MAX_DIRECT_ERROR_JSON_DEPTH) return false;
    skipWs();
    if (pos >= len) return false;
    const ch = text.charCodeAt(pos);
    if (ch === 0x7b) {
      pos++;
      skipWs();
      if (pos < len && text.charCodeAt(pos) === 0x7d) {
        pos++;
        return true;
      }
      const keys = new Set<string>();
      for (;;) {
        skipWs();
        const key = scanString();
        if (key === undefined || keys.has(key)) return false;
        keys.add(key);
        skipWs();
        if (pos >= len || text.charCodeAt(pos) !== 0x3a) return false;
        pos++;
        if (!scanValue(depth + 1)) return false;
        skipWs();
        if (pos >= len) return false;
        const next = text.charCodeAt(pos);
        if (next === 0x2c) {
          pos++;
          continue;
        }
        if (next === 0x7d) {
          pos++;
          return true;
        }
        return false;
      }
    }
    if (ch === 0x5b) {
      pos++;
      skipWs();
      if (pos < len && text.charCodeAt(pos) === 0x5d) {
        pos++;
        return true;
      }
      for (;;) {
        if (!scanValue(depth + 1)) return false;
        skipWs();
        if (pos >= len) return false;
        const next = text.charCodeAt(pos);
        if (next === 0x2c) {
          pos++;
          continue;
        }
        if (next === 0x5d) {
          pos++;
          return true;
        }
        return false;
      }
    }
    if (ch === 0x22) return scanString() !== undefined;
    const start = pos;
    while (pos < len) {
      const code = text.charCodeAt(pos);
      if (
        code === 0x20 ||
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0d ||
        code === 0x2c ||
        code === 0x7d ||
        code === 0x5d
      )
        break;
      pos++;
    }
    return pos > start;
  };

  if (!scanValue(0)) return false;
  skipWs();
  return pos === len;
}

/** Strip all non-alphanumerics (including `_`, `-`, `.`, `:`, spaces, Unicode dashes U+2013/U+2014). */
function normalize404Compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/gu, '');
}

const COMPACT_TOKEN_OR_BILLING_PATTERN =
  /(?:usage|tokens?|billed|billing|cost|price|pricing|invoice|charges?|charged|credits?|metered|quota|payment|paid|receipt|amount|debit)/u;
const HTTP_STATUS_KEYS = new Set([
  'status',
  'httpstatus',
  'statuscode',
  'httpcode',
  'httpstatuscode',
]);
const STREAM_404_KEYS = new Set(['stream', 'streams', 'streaming', 'chunk', 'chunks', 'sse']);
// Only keys are compacted. Prose is tokenized so "feedback" is not "fee".
const PAYMENT_404_TEXT =
  /\b(?:amount|paid|balance|settle(?:d|ment)?|receipts?|(?:sur)?charg(?:e[ds]?|ing)|costs?|pric(?:es?|ing)|bill(?:s|ed|ing|able)?|payments?|credits?|overage|debit(?:ed)?|deduct(?:ed|ion)?|fees?|invoice[ds]?|tariff|wallet|usd|eur|gbp|chargeapplied|amountpaid|billingdisabled)\b/u;
const USAGE_OR_QUOTA_404_TEXT =
  /\b(?:metered|usage(?:metadata)?|(?:total|input|output|prompt|completion|billed)?tokens?(?:count)?|quota|insufficient|rate ?limit(?:ed)?|limit ?exceeded|quotaexceeded|insufficientquota)\b/u;
const AUTH_404_TEXT =
  /\b(?:unauthori[sz]ed|unauthenticated|authentication|authorization|forbidden|credentials?|api ?key|access ?denied|login|oauth|session)\b/u;
const INVALID_REQUEST_404_TEXT =
  /\b(?:invalid ?request|bad ?request|invalid ?parameter|invalid ?argument|validation|malformed ?request)\b/u;
const OUTPUT_404_TEXT =
  /\b(?:generated ?(?:output|text|content|message|response)|output ?(?:text|content)|completion ?(?:text|output)|assistant ?(?:message|response|output)|chat ?completion|finish ?reason|tool ?calls?)\b/u;
const MEDIA_OUTPUT_KEY =
  /\b(?:audios?|images?|videos?|files?|attachments?|artifacts?|transcripts?|transcriptions?|media|inline data)\b/u;
const DIAGNOSTIC_FILE_KEY =
  /^(?:(?:source|config|configuration)file(?:name|path)?|filename|filepath)$/u;
const CHOICES_404_KEYS = new Set(['choices', 'candidates']);
const CONTENT_404_KEYS = new Set([
  'content',
  'output',
  'outputs',
  'outputtext',
  'generatedtext',
  'generatedoutput',
  'generation',
  'generations',
  'completion',
  'completions',
  'completiontext',
  'text',
  'delta',
  'toolcalls',
  'functioncall',
  'reasoning',
  'reasoningcontent',
  'thinking',
  'response',
  'answer',
  'result',
  'results',
  'assistant',
  'finishreason',
  'refusal',
]);

const NOT_FOUND_404_VALUES = new Set<unknown>([
  'model_not_found',
  'MODEL_NOT_FOUND',
  'not_found',
  'NOT_FOUND',
]);
const STATUS_404_VALUES = new Set<unknown>([404, '404', 'NOT_FOUND', 'not_found']);

function proseWords(entry: string): string {
  return entry
    .replace(/([A-Z])([A-Z][a-z])/gu, '$1 $2')
    .replace(/([a-z])([A-Z])/gu, '$1 $2')
    .replace(/[_\-.:/]+/gu, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();
}

function isContradictorySuccessValue(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 200 && value <= 299;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (/^2[0-9]{2}$/u.test(normalized)) return true;
    return ['ok', 'success', 'succeeded', 'completed', 'complete'].includes(normalized);
  }
  return false;
}

/** Scans one string value or plain 404 body for forbidden usage/billing/auth/request/output prose. */
function scanProse404(
  entry: string,
  allowInvalidRequestErrorType = false,
): Http404DiagnosticReason | undefined {
  if (/(?:^|\r?\n)\s*(?:data|event):/u.test(entry) || entry.includes('[DONE]')) {
    return 'stream-data-present';
  }
  const words = proseWords(entry);
  if (
    PAYMENT_404_TEXT.test(words) ||
    USAGE_OR_QUOTA_404_TEXT.test(words) ||
    /[$€£]\s*\d/u.test(entry)
  ) {
    return 'billing-or-quota-error';
  }
  if (OUTPUT_404_TEXT.test(words)) return 'content-present';
  if (AUTH_404_TEXT.test(words)) return 'unrecognized-envelope';
  if (!allowInvalidRequestErrorType && INVALID_REQUEST_404_TEXT.test(words)) {
    return 'unrecognized-envelope';
  }
  return undefined;
}

/**
 * Defense-in-depth recursive scan across ALL keys/objects/arrays/string values
 * using punctuation- and Unicode-dash-stripped lowercase normalization so diagnostic
 * reasons accurately report usage/output/billing/quota rejections.
 */
function scanForbiddenFields(
  value: unknown,
  depth = 0,
  nonAnswer = false,
): Http404DiagnosticReason | undefined {
  if (depth > MAX_DIRECT_ERROR_JSON_DEPTH) return 'unrecognized-envelope';
  if (typeof value === 'string') return scanProse404(value);
  if (value === null || typeof value !== 'object') {
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = scanForbiddenFields(item, depth + 1, nonAnswer);
      if (found) return found;
    }
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const compact = normalize404Compact(key);
    if (COMPACT_TOKEN_OR_BILLING_PATTERN.test(compact)) return 'usage-present';
    if (STREAM_404_KEYS.has(compact)) return 'stream-data-present';
    if (CHOICES_404_KEYS.has(compact)) return 'choices-present';
    const words = proseWords(key);
    if (
      CONTENT_404_KEYS.has(compact) ||
      OUTPUT_404_TEXT.test(words.replace(/s$/u, '')) ||
      (MEDIA_OUTPUT_KEY.test(words) &&
        !(typeof obj[key] === 'string' && DIAGNOSTIC_FILE_KEY.test(compact)))
    )
      return 'content-present';
  }
  for (const [key, val] of Object.entries(obj)) {
    const compact = normalize404Compact(key);
    const status = HTTP_STATUS_KEYS.has(compact) || compact === 'code' || compact === 'errorcode';
    if (nonAnswer && status) {
      if (typeof val === 'number' || (typeof val === 'string' && /^\d+$/u.test(val.trim()))) {
        if (!serviceErrorEvidence(val)) return 'unrecognized-envelope';
      } else if (typeof val !== 'string' || !val.trim()) return 'unrecognized-envelope';
    }
    if ((status || (nonAnswer && typeof val === 'string')) && isContradictorySuccessValue(val)) {
      return 'unrecognized-envelope';
    }
    if ((compact === 'success' || compact === 'ok') && val !== false) {
      return 'unrecognized-envelope';
    }
    if (typeof val === 'string') {
      const allowInvalidRequestErrorType =
        !nonAnswer && compact === 'type' && val === 'invalid_request_error';
      const found = scanProse404(val, allowInvalidRequestErrorType);
      if (found) return found;
      if (
        compact !== 'message' &&
        compact !== 'detail' &&
        compact !== 'title' &&
        compact !== 'reason' &&
        /(?:^|[^a-z0-9])chat\.completion(?:\.chunk)?(?:$|[^a-z0-9])/iu.test(val)
      ) {
        return 'content-present';
      }
      if (/^assistant$/iu.test(val.trim())) return 'content-present';
    }
  }
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'string') continue;
    const found = scanForbiddenFields(obj[key], depth + 1, nonAnswer);
    if (found) return found;
  }
  return undefined;
}

const SUSPICIOUS_404_TYPE_PATTERN =
  /(?:^|[._-])(?:server|conflict|custom|provider|internal|state)(?:$|[._-])|conflict|customproviders?|providerconflict|servererror/iu;

function allowedModelProse(value: string): boolean {
  if ((value.match(/`/gu)?.length ?? 0) % 2 !== 0) return false;
  const trimmed = value.trim();
  if (
    /^(?:the )?model\s+[`'"]?[A-Za-z0-9][A-Za-z0-9._:/@+-]*[`'"]?\s+(?:does not exist(?: or you do not have access to it)?|not found)\.?$/iu.test(
      trimmed,
    )
  )
    return true;
  return false;
}

function suspicious404Prose(value: string): boolean {
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) return true;
  const trimmed = value.trim();
  if ((trimmed.match(/`/gu)?.length ?? 0) % 2 !== 0) return true;
  if (/^(?:not found|model not found|404(?: page not found)?)\s*[:=-]\s*[0-9]/iu.test(trimmed))
    return true;
  if (/^(?:not found|model not found|no such model)\.\s+\S/iu.test(trimmed)) return true;
  if (
    /^the model\b/iu.test(trimmed) &&
    trimmed.toLowerCase() !== 'the model' &&
    !allowedModelProse(trimmed)
  )
    return true;
  if (
    /^model\b/iu.test(trimmed) &&
    !allowedModelProse(trimmed) &&
    !/^model not found\.?$/iu.test(trimmed)
  )
    return true;
  return false;
}

function benign404Identifier(value: unknown): boolean {
  if (typeof value === 'number') return value === 404;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128 || /[\p{Cc}]/u.test(trimmed)) return false;
  if (isContradictorySuccessValue(trimmed)) return false;
  if (/^\d+$/u.test(trimmed)) return trimmed === '404';
  if (SUSPICIOUS_404_TYPE_PATTERN.test(trimmed)) return false;
  return true;
}

/** Loose envelope check for compatible non-OpenAI 404s: unknown wrappers pass, suspicious known fields reject. */
function invalid404EnvelopeValue(value: unknown, depth = 0): boolean {
  if (depth > MAX_DIRECT_ERROR_JSON_DEPTH) return true;
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => invalid404EnvelopeValue(item, depth + 1));
  const obj = value as Record<string, unknown>;
  for (const [key, val] of Object.entries(obj)) {
    const compact = normalize404Compact(key);
    if (
      (compact === 'message' || compact === 'detail' || compact === 'title') &&
      typeof val === 'string'
    ) {
      if (suspicious404Prose(val)) return true;
    }
    if (compact === 'reason' && val !== null && !benign404Identifier(val)) return true;
    if (
      (compact === 'code' || compact === 'errorcode') &&
      val !== null &&
      !benign404Identifier(val)
    )
      return true;
    if (HTTP_STATUS_KEYS.has(compact)) {
      if (val === 404 || (typeof val === 'string' && val.trim() === '404')) continue;
      if (
        compact === 'status' &&
        typeof val === 'string' &&
        /(?:^|[_.-])not[_.-]found$/iu.test(val.trim()) &&
        benign404Identifier(val)
      )
        continue;
      return true;
    }
    if (compact === 'type' && typeof val === 'string' && SUSPICIOUS_404_TYPE_PATTERN.test(val))
      return true;
    if (invalid404EnvelopeValue(val, depth + 1)) return true;
  }
  return false;
}

// Root and nested objects share a closed scalar vocabulary. Only the root can
// introduce error/errors. Diagnostics from the separate scan never authorize retry.
function isAllowed404ErrorEnvelope(
  value: unknown,
  allowEmptyOrProblemDetails: boolean,
  depth = 0,
): boolean {
  if (depth > MAX_DIRECT_ERROR_JSON_DEPTH) return false;
  const obj = record(value);
  if (!obj) return false;
  const entries = Object.entries(obj);
  if (depth === 0) {
    if (entries.length === 0) return allowEmptyOrProblemDetails;
    if (Object.hasOwn(obj, 'error') && Object.hasOwn(obj, 'errors')) return false;
  }
  let hasStatus = false;
  for (const [key, val] of entries) {
    switch (key) {
      case 'error':
        if (depth !== 0 || !isAllowed404ErrorEnvelope(val, false, 1)) return false;
        break;
      case 'errors':
        if (depth !== 0 || !Array.isArray(val)) return false;
        if (!val.every((entry) => isAllowed404ErrorEnvelope(entry, false, 1))) return false;
        break;
      case 'details':
        if (Array.isArray(val)) {
          if (!val.every((entry) => isAllowed404ErrorEnvelope(entry, false, depth + 1)))
            return false;
        } else if (!isAllowed404ErrorEnvelope(val, false, depth + 1)) return false;
        break;
      case 'status':
      case 'http_status':
      case 'status_code':
        if (!STATUS_404_VALUES.has(val)) return false;
        hasStatus = true;
        break;
      case 'code':
        if (val !== null && !STATUS_404_VALUES.has(val) && !NOT_FOUND_404_VALUES.has(val))
          return false;
        break;
      case 'reason':
        if (val !== null && !NOT_FOUND_404_VALUES.has(val)) return false;
        break;
      case 'type':
        if (
          val !== null &&
          val !== 'invalid_request_error' &&
          val !== 'not_found_error' &&
          !NOT_FOUND_404_VALUES.has(val)
        )
          return false;
        break;
      case 'param':
        if (val !== null && val !== 'model') return false;
        break;
      case 'id':
      case 'request_id':
      case 'requestId':
        if (
          val !== null &&
          (typeof val !== 'string' ||
            !/^(?:req_)?(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu.test(val))
        )
          return false;
        break;
      case 'message':
      case 'detail':
      case 'title':
        if (val === null || val === '') break;
        if (typeof val !== 'string') return false;
        // Match the entire field. Only the model ID varies, with paired quotes
        // and no whitespace. Prose alone cannot verify an OpenAI rejection.
        if (
          /^(?:missing|(?:model )?not found|no such model|function not found for account)\.?$/i.test(
            val,
          )
        )
          break;
        if (
          !/^(?:the )?model ([`'"]?)[a-z0-9](?:[a-z0-9._:/@-]*[a-z0-9])?\1 (?:not found|does not exist(?: or you do not have access to it)?)\.?$/i.test(
            val,
          )
        )
          return false;
        break;
      default:
        return false;
    }
  }
  return depth > 0 || Object.hasOwn(obj, 'error') || (allowEmptyOrProblemDetails && hasStatus);
}

/**
 * Combines defense-in-depth forbidden field/code scanning with a strict safe error-only
 * envelope allowlist. Any usage/billing/output/quota indicator, incompatible status value,
 * arbitrary metadata, or unknown key/shape fails closed before either verified OpenAI
 * nonbillable or e23045 non-OpenAI 404 retry.
 */
function detectUsageOrContentInJson(
  value: unknown,
  allowEmptyOrProblemDetails = true,
): Http404DiagnosticReason | undefined {
  const forbidden = scanForbiddenFields(value, 0);
  if (forbidden) return forbidden;
  if (!isAllowed404ErrorEnvelope(value, allowEmptyOrProblemDetails)) return 'unrecognized-envelope';
  return undefined;
}

async function readBounded404Body(
  response: Response,
  signal: AbortSignal,
): Promise<
  | { readonly ok: true; readonly text: string; readonly contentType: string | undefined }
  | { readonly ok: false; readonly reason: Http404DiagnosticReason }
> {
  if (signal.aborted) return { ok: false, reason: 'aborted' };
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType === 'text/event-stream') {
    void response.body?.cancel().catch(() => {});
    return { ok: false, reason: 'stream-data-present' };
  }
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > MAX_DIRECT_ERROR_BODY_BYTES) {
      void response.body?.cancel().catch(() => {});
      return { ok: false, reason: 'oversized-body' };
    }
  }
  if (!response.body) return { ok: true, text: '', contentType };
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let totalBytes = 0;
  let text = '';
  let finished = false;
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal.aborted) return { ok: false, reason: 'aborted' };
    for (;;) {
      if (signal.aborted) return { ok: false, reason: 'aborted' };
      const next = await waitForStreamOperation(reader.read(), signal);
      if (signal.aborted) return { ok: false, reason: 'aborted' };
      if (next.done) {
        finished = true;
        break;
      }
      totalBytes += next.value.byteLength;
      if (totalBytes > MAX_DIRECT_ERROR_BODY_BYTES) {
        return { ok: false, reason: 'oversized-body' };
      }
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, text, contentType };
  } catch {
    return { ok: false, reason: signal.aborted ? 'aborted' : 'read-error' };
  } finally {
    if (!finished) void reader.cancel().catch(() => {});
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

/**
 * Verifies the authoritative OpenAI direct `model_not_found` HTTP 404 contract:
 * bounded UTF-8 JSON (<= 16 KiB), abort-safe, never logs/retains error text,
 * rejects unrecognized prose and duplicate JSON keys at any depth, and requires
 * `error.type === 'invalid_request_error'`, `error.code === 'model_not_found'`,
 * and absent `usage`/choice/content properties.
 */
async function classifyDirectOpenAi404(
  response: Response,
  signal: AbortSignal,
): Promise<{ readonly verified: boolean; readonly reason: Http404DiagnosticReason }> {
  if (response.status !== 404) return { verified: false, reason: 'read-error' };
  if (signal.aborted) return { verified: false, reason: 'aborted' };
  const read = await readBounded404Body(response, signal);
  if (!read.ok) return { verified: false, reason: read.reason };
  if (
    read.contentType &&
    read.contentType !== 'application/json' &&
    !read.contentType.endsWith('+json')
  ) {
    return { verified: false, reason: 'non-json' };
  }
  if (!read.text.trim()) return { verified: false, reason: 'empty-body' };
  if (/(?:^|\r?\n)\s*(?:data|event):/u.test(read.text)) {
    return { verified: false, reason: 'stream-data-present' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    return { verified: false, reason: 'invalid-json' };
  }
  if (!hasUniqueJsonObjectKeys(read.text)) {
    return { verified: false, reason: 'duplicate-json-key' };
  }
  const root = record(parsed);
  if (!root) return { verified: false, reason: 'invalid-json' };
  if (Object.hasOwn(root, 'usage')) return { verified: false, reason: 'usage-present' };
  const payloadLeak = detectUsageOrContentInJson(root, false);
  if (payloadLeak) return { verified: false, reason: payloadLeak };
  const err = record(root.error);
  if (!err) return { verified: false, reason: 'missing-model-not-found-code' };
  if (err.type !== 'invalid_request_error')
    return { verified: false, reason: 'unexpected-error-type' };
  if (err.code !== 'model_not_found')
    return { verified: false, reason: 'missing-model-not-found-code' };
  return { verified: true, reason: 'openai-model-not-found' };
}

/**
 * Classifies a non-OpenAI HTTP 404 response for owner-approved (e23045) fallback retry.
 * Retries ONLY when NOT aborted, NOT truncated/errored, NOT SSE/stream data, and either
 * a genuinely completed empty body, an exact canonical non-usage plain-text/JSON 404 shape,
 * OR unique-key JSON with NO usage/choices/content/output.
 * Always keeps `possiblyBilled: true` so billing provenance remains honestly unverified.
 */
export async function failNonOpenAi404(response: Response, signal: AbortSignal): Promise<never> {
  const read = await readBounded404Body(response, signal);
  if (!read.ok) {
    fail('other', true, true, undefined, 404, false, false, false, false, read.reason);
  }
  const trimmed = read.text.trim();
  if (!trimmed) {
    fail('other', true, true, undefined, 404, false, false, false, true, 'non-openai-no-usage-404');
  }
  if (/(?:^|\r?\n)\s*(?:data|event):/u.test(read.text) || read.text.includes('[DONE]')) {
    fail('other', true, true, undefined, 404, false, false, false, false, 'stream-data-present');
  }
  const jsonLooking =
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('"') ||
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null' ||
    /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(trimmed);
  if (!jsonLooking) {
    const proseReason = scanProse404(trimmed);
    if (proseReason) {
      fail('other', true, true, undefined, 404, false, false, false, false, proseReason);
    }
    if (trimmed === 'Not Found' || trimmed === '404 page not found') {
      fail(
        'other',
        true,
        true,
        undefined,
        404,
        false,
        false,
        false,
        true,
        'non-openai-no-usage-404',
      );
    }
    fail('other', true, true, undefined, 404, false, false, false, false, 'non-json');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    fail('other', true, true, undefined, 404, false, false, false, false, 'invalid-json');
  }
  if (!hasUniqueJsonObjectKeys(read.text)) {
    fail('other', true, true, undefined, 404, false, false, false, false, 'duplicate-json-key');
  }
  const forbidden = scanForbiddenFields(parsed, 0);
  if (forbidden) {
    fail('other', true, true, undefined, 404, false, false, false, false, forbidden);
  }
  if (!record(parsed)) {
    fail('other', true, true, undefined, 404, false, false, false, false, 'unrecognized-envelope');
  }
  if (invalid404EnvelopeValue(parsed, 0)) {
    fail('other', true, true, undefined, 404, false, false, false, false, 'unrecognized-envelope');
  }
  fail('other', true, true, undefined, 404, false, false, false, true, 'non-openai-no-usage-404');
}

/**
 * Classifies an HTTP 404 response from an opted-in direct OpenAI endpoint across
 * non-streaming and pre-SSE streaming paths, always preserving HTTP 404 and failing
 * closed (`possiblyBilled: true`) on any ambiguity, duplicate JSON key, or body read fault.
 */
export async function failVerifiedDirectOpenAi404(
  response: Response,
  signal: AbortSignal,
): Promise<never> {
  const { verified, reason } = await classifyDirectOpenAi404(response, signal);
  if (verified) fail('other', false, true, undefined, 404, false, false, true, false, reason);
  fail('other', true, true, undefined, 404, false, false, false, false, reason);
}
function completion(
  id: unknown,
  created: unknown,
  model: string,
  content: unknown,
  finish: 'stop' | 'length' | 'content_filter' | 'tool_calls' | null,
  stats?: ChatCompletion['usage'],
  assistant?: AssistantResponse,
  nativeReason?: string | null,
  logprobs?: ChatLogprobs,
): ChatCompletion {
  const message = assistant ?? normalizeAssistantResponse({ role: 'assistant', content }, finish);
  if (!message) fail('other');
  return {
    id: typeof id === 'string' && id ? id : `direct-${crypto.randomUUID()}`,
    object: 'chat.completion',
    created: count(created) ?? Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: finish,
        ...(nativeReason === undefined ? {} : { native_finish_reason: nativeReason }),
        ...(logprobs === undefined ? {} : { logprobs }),
      },
    ],
    ...(stats ? { usage: stats } : {}),
  };
}
function normalize(
  kind: DirectProviderRegistration['kind'],
  body: unknown,
  model: string,
): ChatCompletion {
  const value = record(body);
  if (!value) fail('other');
  if (kind === 'openai') {
    const fingerprint = value.system_fingerprint;
    const serviceTier = value.service_tier;
    if (serviceTier !== undefined && serviceTier !== null && typeof serviceTier !== 'string')
      fail('other');
    if (fingerprint !== undefined && fingerprint !== null && typeof fingerprint !== 'string')
      fail('other');
    const choices = items(value.choices);
    const first = record(choices?.[0]);
    if (choices?.length !== 1 || first?.index !== 0) fail('other');
    const nativeReason = first.native_finish_reason;
    if (nativeReason !== undefined && nativeReason !== null && typeof nativeReason !== 'string')
      fail('other');
    const message = normalizeAssistantResponse(record(first.message), first.finish_reason);
    if (!message) fail('other');
    const logprobs = snapshotChatLogprobs(first.logprobs);
    const finish = first.finish_reason;
    if (
      finish !== 'stop' &&
      finish !== 'length' &&
      finish !== 'content_filter' &&
      finish !== 'tool_calls' &&
      finish !== null
    )
      fail('other');
    const result = completion(
      value.id,
      value.created,
      model,
      message.content,
      finish,
      normalizeChatUsage(value.usage),
      message,
      nativeReason,
    );
    return {
      ...result,
      choices: [{ ...result.choices[0], ...(logprobs === undefined ? {} : { logprobs }) }],
      ...(fingerprint === undefined ? {} : { system_fingerprint: fingerprint }),
      ...(serviceTier === undefined ? {} : { service_tier: serviceTier }),
    };
  }
  if (kind === 'anthropic') {
    const serviceTier = snapshotAnthropicServiceTier(value.usage);
    const withServiceTier = (result: ChatCompletion): ChatCompletion =>
      serviceTier === undefined ? result : { ...result, service_tier: serviceTier };
    const refusal = value.stop_reason === 'refusal';
    const blocks = items(value.content);
    if (value.stop_reason === 'tool_use') {
      const assistant = blocks && normalizeAnthropicFunctionResponse(blocks, value.stop_reason);
      if (!assistant) fail('other');
      return withServiceTier(
        completion(
          value.id,
          undefined,
          model,
          assistant.content,
          'tool_calls',
          normalizeAnthropicChatUsage(value.usage),
          assistant,
        ),
      );
    }
    if (
      !blocks ||
      (!refusal && blocks.length === 0) ||
      blocks.some(
        (block) => record(block)?.type !== 'text' || typeof record(block)?.text !== 'string',
      )
    )
      fail('other');
    if (refusal) {
      return withServiceTier(
        completion(
          value.id,
          undefined,
          model,
          null,
          'content_filter',
          normalizeAnthropicChatUsage(value.usage),
          { role: 'assistant', content: null, refusal: null },
        ),
      );
    }
    const stopReason = value.stop_reason;
    if (stopReason !== 'max_tokens' && stopReason !== 'end_turn' && stopReason !== 'stop_sequence')
      fail('other');
    return withServiceTier(
      completion(
        value.id,
        undefined,
        model,
        blocks.map((block) => record(block)?.text).join(''),
        stopReason === 'max_tokens' ? 'length' : 'stop',
        normalizeAnthropicChatUsage(value.usage),
      ),
    );
  }
  const googleUsage = normalizeGoogleChatUsage(value.usageMetadata);
  const candidates = items(value.candidates);
  if (record(value.promptFeedback)?.blockReason === 'SAFETY') {
    if (value.candidates !== undefined && candidates?.length !== 0) fail('other');
    return completion(value.responseId, undefined, model, null, 'content_filter', googleUsage);
  }
  const first = record(candidates?.[0]);
  if (candidates?.length !== 1 || !first || (first.index !== undefined && first.index !== 0))
    fail('other');
  if (first.finishReason === 'SAFETY') {
    if (first.content !== undefined) {
      const content = record(first.content);
      if (
        !content ||
        Object.keys(content).some((key) => key !== 'role' && key !== 'parts') ||
        (content.role !== undefined && content.role !== 'model') ||
        (content.parts !== undefined &&
          (!Array.isArray(content.parts) || content.parts.length !== 0))
      )
        fail('other');
    }
    return completion(value.responseId, undefined, model, null, 'content_filter', googleUsage);
  }
  if (first.finishReason !== 'MAX_TOKENS' && first.finishReason !== 'STOP') fail('other');
  const logprobs = normalizeGoogleChatLogprobs(first.logprobsResult);
  const parts = items(record(first?.content)?.parts);
  if (parts?.some((part) => Object.hasOwn(record(part) ?? {}, 'functionCall'))) {
    const content = record(first.content);
    if (
      first.finishReason !== 'STOP' ||
      !content ||
      (content.role !== undefined && content.role !== 'model') ||
      Object.keys(content).some((key) => key !== 'role' && key !== 'parts')
    )
      fail('other');
    const assistant = normalizeGoogleFunctionResponse(parts, true);
    if (!assistant) fail('other');
    return completion(
      value.responseId,
      undefined,
      model,
      assistant.content,
      'tool_calls',
      googleUsage,
      assistant,
      undefined,
      logprobs,
    );
  }
  if (
    !parts ||
    parts.length === 0 ||
    parts.some(
      (part) =>
        typeof record(part)?.text !== 'string' ||
        Object.keys(record(part) ?? {}).some((key) => key !== 'text' && key !== 'thought') ||
        (record(part)?.thought !== undefined && record(part)?.thought !== false),
    )
  )
    fail('other');
  return completion(
    value.responseId,
    undefined,
    model,
    parts.map((part) => record(part)?.text).join(''),
    first.finishReason === 'MAX_TOKENS' ? 'length' : 'stop',
    googleUsage,
    undefined,
    undefined,
    logprobs,
  );
}

/** Keep instruction text separators without moving or annotating an explicit caller block. */
function prepareAnthropicSystem(messages: readonly ChatMessage[]): string | readonly object[] {
  if (messages.every((message) => typeof message.content === 'string'))
    return messages.map((message) => message.content).join('\n');
  return messages.flatMap((message, index) => {
    if (message.content === null) fail('other');
    const parts =
      typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : message.content;
    return [...(index ? [{ type: 'text', text: '\n' }] : []), ...parts];
  });
}

export type DirectChatStreamingMode =
  | boolean
  | 'function'
  | 'anthropic-function'
  | 'google-function'
  | 'anthropic-text'
  | 'google-text';

export interface DirectRequestSnapshot {
  readonly messages: readonly ChatMessage[];
  readonly logprobControls: ReturnType<typeof snapshotLogprobControls>;
  readonly prediction: ReturnType<typeof snapshotPrediction>;
  readonly modalities: ReturnType<typeof snapshotTextModalities>;
  readonly cacheOptions: ReturnType<typeof snapshotPromptCacheOptions>;
  readonly cacheControl: ReturnType<typeof snapshotCacheControl>;
  readonly metadata: ReturnType<typeof snapshotClientMetadata>;
  readonly user: ReturnType<typeof snapshotClientUser>;
  readonly serviceTier: ReturnType<typeof snapshotRequestServiceTier>;
  readonly promptCacheKey: ReturnType<typeof snapshotPromptCacheKey>;
  readonly topK: number | undefined;
  readonly verbosity: ChatRequest['verbosity'];
  readonly reasoningEffort: ReasoningEffort | undefined;
  readonly seed: number | undefined;
  readonly frequencyPenalty: number | undefined;
  readonly presencePenalty: number | undefined;
  readonly responseFormat: ReturnType<typeof snapshotResponseFormat>;
  readonly logitBias: ReturnType<typeof snapshotLogitBias>;
  readonly tools: ReturnType<typeof snapshotFunctionTools>;
  readonly toolChoice: ReturnType<typeof snapshotToolChoice>;
  readonly parallelToolCalls: ReturnType<typeof snapshotParallelToolCalls>;
  readonly n: 1 | undefined;
  readonly topP: number | undefined;
  readonly temperature: number | undefined;
  readonly maxTokens: number | undefined;
  readonly stop: ReturnType<typeof snapshotStopSequences>;
  readonly googleCache: GoogleCacheOptions | undefined;
}

/** Pure pre-secret request snapshot shared by dispatch and candidate compatibility checks. */
export function snapshotDirectChatRequest(
  registration: DirectProviderRegistration,
  upstreamModelId: string,
  request: ChatRequest,
  streaming: DirectChatStreamingMode = false,
): DirectRequestSnapshot {
  const verifiedOpenAi = verifiedOpenAiTransport(registration);
  const verifiedAnthropic = verifiedAnthropicTransport(registration);
  const verifiedGoogle = verifiedGoogleTransport(registration);
  const verifiedOpenAiCache = verifiedOpenAi && openAiCacheCapableModel(upstreamModelId);
  const verifiedAnthropicCache = verifiedAnthropic && anthropicCacheCapableModel(upstreamModelId);
  let logprobControls: ReturnType<typeof snapshotLogprobControls>;
  let prediction: ReturnType<typeof snapshotPrediction>;
  let modalities: ReturnType<typeof snapshotTextModalities>;
  let cacheOptions: ReturnType<typeof snapshotPromptCacheOptions>;
  let cacheControl: ReturnType<typeof snapshotCacheControl>;
  let metadata: ReturnType<typeof snapshotClientMetadata>;
  let user: ReturnType<typeof snapshotClientUser>;
  let serviceTier: ReturnType<typeof snapshotRequestServiceTier>;
  let promptCacheKey: ReturnType<typeof snapshotPromptCacheKey>;
  let googleCache: GoogleCacheOptions | undefined;
  try {
    if (snapshotSessionId(request.session_id) !== undefined) fail('other');
    serviceTier = snapshotRequestServiceTier(request.service_tier);
    if (serviceTier !== undefined) {
      const supportedTier =
        registration.kind === 'openai'
          ? serviceTier !== 'ultrafast'
          : registration.kind === 'anthropic' &&
            (serviceTier === 'auto' || serviceTier === 'default');
      if (!supportedTier) fail('other');
    }
    prediction = snapshotPrediction(request.prediction);
    if (prediction !== undefined && registration.kind !== 'openai') fail('other');
    modalities = snapshotTextModalities(request.modalities);
    if (modalities !== undefined && registration.kind !== 'openai') fail('other');
    cacheOptions = snapshotPromptCacheOptions(request.prompt_cache_options);
    if (cacheOptions !== undefined && (!verifiedOpenAiCache || cacheOptions.ttl === '12h'))
      fail('other');
    cacheControl = snapshotCacheControl(request.cache_control);
    validateCacheOptionsControls(cacheOptions, cacheControl);
    if (cacheControl !== undefined && !verifiedAnthropicCache) fail('other');
    googleCache = snapshotGoogleCacheOptions(request.google_cache);
    if (googleCache !== undefined && !verifiedGoogle) fail('other');
    if (googleCache?.mode === 'create' && streaming !== false) fail('other');
    metadata = snapshotClientMetadata(request.metadata);
    if (metadata !== undefined && registration.kind !== 'openai') fail('other');
    user = snapshotClientUser(request.user);
    promptCacheKey = snapshotPromptCacheKey(request.prompt_cache_key);
    if (promptCacheKey !== undefined && !verifiedOpenAiCache) fail('other');
    if (user !== undefined && registration.kind !== 'openai') fail('other');
    logprobControls = snapshotLogprobControls(request.logprobs, request.top_logprobs);
    if (
      registration.kind !== 'openai' &&
      !(registration.kind === 'google' && !streaming) &&
      Object.keys(logprobControls).length > 0
    )
      fail('other');
  } catch (error) {
    if (error instanceof DirectProviderFailure) throw error;
    fail('other');
  }
  const minP = request.min_p ?? undefined;
  if (minP !== undefined) fail('other');
  const topA = request.top_a ?? undefined;
  if (topA !== undefined) fail('other');
  const repetitionPenalty = request.repetition_penalty ?? undefined;
  if (repetitionPenalty !== undefined) fail('other');
  const topK = request.top_k ?? undefined;
  if (
    !validTopK(topK) ||
    (topK !== undefined &&
      (registration.kind === 'openai' || (registration.kind === 'google' && topK > 2147483647)))
  )
    fail('other');
  const verbosity = request.verbosity ?? undefined;
  if (
    !validVerbosity(verbosity) ||
    (verbosity !== undefined &&
      (registration.kind === 'google' ||
        (registration.kind === 'openai' && (verbosity === 'xhigh' || verbosity === 'max'))))
  )
    fail('other');
  try {
    if (request.reasoning !== undefined || request.include_reasoning !== undefined) fail('other');
  } catch (error) {
    if (error instanceof DirectProviderFailure) throw error;
    fail('other');
  }
  const reasoningEffort = request.reasoning_effort ?? undefined;
  if (
    !validReasoningEffort(reasoningEffort) ||
    (reasoningEffort !== undefined &&
      (registration.kind === 'anthropic' ||
        (registration.kind === 'google' && ['none', 'xhigh', 'max'].includes(reasoningEffort))))
  )
    fail('other');
  const seed = request.seed ?? undefined;
  if (
    !validSeed(seed) ||
    (seed !== undefined &&
      (registration.kind === 'anthropic' ||
        (registration.kind === 'google' && (seed < -2147483648 || seed > 2147483647))))
  )
    fail('other');
  const frequencyPenalty = request.frequency_penalty ?? undefined;
  const presencePenalty = request.presence_penalty ?? undefined;
  if (
    !validPenalty(frequencyPenalty) ||
    !validPenalty(presencePenalty) ||
    (registration.kind === 'anthropic' &&
      (frequencyPenalty !== undefined || presencePenalty !== undefined))
  )
    fail('other');
  let responseFormat: ReturnType<typeof snapshotResponseFormat>;
  try {
    responseFormat = snapshotResponseFormat(request.response_format);
  } catch {
    fail('other');
  }
  if (registration.kind === 'anthropic' && responseFormat?.type === 'json_object') fail('other');
  if (registration.kind === 'anthropic' && responseFormat?.type === 'json_schema') fail('other');
  if (registration.kind === 'google' && responseFormat)
    validateGoogleResponseSchema(responseFormat);
  let logitBias: ReturnType<typeof snapshotLogitBias>;
  try {
    logitBias = snapshotLogitBias(request.logit_bias);
  } catch {
    fail('other');
  }
  if (registration.kind !== 'openai' && logitBias !== undefined) fail('other');
  let tools: ReturnType<typeof snapshotFunctionTools>;
  let toolChoice: ReturnType<typeof snapshotToolChoice>;
  let parallelToolCalls: ReturnType<typeof snapshotParallelToolCalls>;
  try {
    tools = snapshotFunctionTools(request.tools);
    toolChoice = snapshotToolChoice(request.tool_choice);
    parallelToolCalls = snapshotParallelToolCalls(request.parallel_tool_calls);
    if (
      registration.kind === 'google' &&
      responseFormat?.type === 'json_schema' &&
      (tools !== undefined || toolChoice !== undefined || parallelToolCalls !== undefined)
    )
      fail('other');
  } catch (error) {
    if (error instanceof DirectProviderFailure) throw error;
    fail('other');
  }
  const n = request.n;
  if (!validSingleChoice(n)) fail('other');
  const topP = request.top_p ?? undefined;
  if (!validTopP(topP)) fail('other');
  const temperature = request.temperature ?? undefined;
  if (!validTemperature(temperature, registration.kind === 'anthropic' ? 1 : 2)) fail('other');
  let maxTokens: number | undefined;
  let maxCompletionTokens: unknown;
  try {
    maxCompletionTokens = request.max_completion_tokens;
    maxTokens = resolveOutputTokenLimit(request.max_tokens, maxCompletionTokens);
  } catch {
    fail('other');
  }
  let stop: ReturnType<typeof snapshotStopSequences>;
  try {
    stop = snapshotStopSequences(request.stop);
  } catch {
    fail('other');
  }
  let messages: readonly ChatMessage[];
  try {
    messages = snapshotChatMessages(request.messages);
    validatePromptCacheHistory(cacheControl, messages, cacheOptions, tools);
    if (tools?.some((tool) => tool.cache_control !== undefined) && !verifiedAnthropicCache)
      fail('other');
    if (hasPromptCacheBreakpoints(messages) && !verifiedOpenAiCache) fail('other');
    if (hasBlockCacheControls(messages) && !verifiedAnthropicCache) fail('other');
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
    if (
      (!verifiedGoogle || (streaming !== false && streaming !== 'google-function')) &&
      messages.some((message) =>
        message.tool_calls?.some((call) => call.extra_content !== undefined),
      )
    )
      fail('other');
    if (registration.kind !== 'openai' && messages.some((message) => message.name !== undefined))
      fail('other');
    if (
      messages.some(
        (message) =>
          Object.hasOwn(message, 'reasoning') ||
          Object.hasOwn(message, 'reasoning_details') ||
          (registration.kind !== 'openai' && Object.hasOwn(message, 'refusal')) ||
          (message.role === 'assistant' &&
            message.content === null &&
            !Object.hasOwn(message, 'refusal') &&
            !message.tool_calls?.length),
      )
    )
      fail('other');
  } catch (error) {
    if (error instanceof DirectProviderFailure) throw error;
    fail('other');
  }
  if (streaming) {
    try {
      snapshotStreamOptions(request.stream_options);
      if (
        registration.kind !==
          (streaming === 'anthropic-text' || streaming === 'anthropic-function'
            ? 'anthropic'
            : streaming === 'google-text' || streaming === 'google-function'
              ? 'google'
              : 'openai') ||
        (streaming !== 'function' &&
          streaming !== 'anthropic-function' &&
          streaming !== 'google-function' &&
          (tools !== undefined ||
            toolChoice !== undefined ||
            parallelToolCalls !== undefined ||
            messages.some(
              (message) => message.role === 'tool' || message.tool_calls !== undefined,
            )))
      )
        fail('other');
    } catch (error) {
      if (error instanceof DirectProviderFailure) throw error;
      fail('other');
    }
  }
  return {
    messages,
    logprobControls,
    prediction,
    modalities,
    cacheOptions,
    cacheControl,
    metadata,
    user,
    serviceTier,
    promptCacheKey,
    topK,
    verbosity,
    reasoningEffort,
    seed,
    frequencyPenalty,
    presencePenalty,
    responseFormat,
    logitBias,
    tools,
    toolChoice,
    parallelToolCalls,
    n,
    topP,
    temperature,
    maxTokens,
    stop,
    googleCache,
  };
}

/** Pre-dispatch compatibility check including candidate-specific wire preparation. */
export function isDirectRequestCompatible(
  registration: DirectProviderRegistration,
  candidate: RouteCandidate,
  request: ChatRequest,
  streaming: DirectChatStreamingMode = false,
  googleCacheHasFunctions = false,
): boolean {
  try {
    const snapshot = snapshotDirectChatRequest(
      registration,
      candidate.upstreamModelId,
      request,
      streaming,
    );
    if (snapshot.googleCache?.mode === 'create') {
      if (streaming !== false) return false;
      const { suffixMessages, hasFunctions } = buildGoogleCacheFromSnapshot(candidate, snapshot);
      const continuation = googleCacheContinuationRequest(
        request,
        'cachedContents/precheck',
        suffixMessages,
      );
      const continuationSnapshot = snapshotDirectChatRequest(
        registration,
        candidate.upstreamModelId,
        continuation,
        false,
      );
      prepare(registration, candidate, continuationSnapshot, false, hasFunctions);
      return true;
    }
    prepare(registration, candidate, snapshot, streaming !== false, googleCacheHasFunctions);
    return true;
  } catch {
    return false;
  }
}

function prepare(
  registration: DirectProviderRegistration,
  candidate: RouteCandidate,
  snapshot: DirectRequestSnapshot,
  streaming = false,
  googleCacheHasFunctions = false,
): { url: string; headers: Record<string, string>; body: object } {
  const {
    messages: inputMessages,
    logprobControls,
    prediction,
    modalities,
    cacheOptions,
    cacheControl,
    metadata,
    user,
    serviceTier,
    promptCacheKey,
    topK,
    verbosity,
    reasoningEffort,
    seed,
    frequencyPenalty,
    presencePenalty,
    responseFormat,
    logitBias,
    tools,
    toolChoice,
    parallelToolCalls,
    n,
    topP,
    temperature,
    maxTokens,
    stop,
    googleCache,
  } = snapshot;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const outputLimit =
    maxTokens === undefined
      ? undefined
      : Math.min(maxTokens, registration.maxOutputTokens ?? maxTokens);
  if (registration.kind === 'openai') {
    headers.authorization = `Bearer ${''}`;
    return {
      url: 'https://api.openai.com/v1/chat/completions',
      headers,
      body: {
        model: candidate.upstreamModelId,
        ...(tools === undefined ? {} : { tools }),
        ...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
        ...(parallelToolCalls === undefined ? {} : { parallel_tool_calls: parallelToolCalls }),
        messages: inputMessages,
        stream: streaming,
        ...(streaming ? { stream_options: { include_usage: true } } : {}),
        ...(modalities === undefined ? {} : { modalities }),
        ...(serviceTier === undefined ? {} : { service_tier: serviceTier }),
        ...(cacheOptions === undefined ? {} : { prompt_cache_options: cacheOptions }),
        ...(prediction === undefined ? {} : { prediction }),
        ...(metadata === undefined ? {} : { metadata }),
        ...(user === undefined ? {} : { user }),
        ...(promptCacheKey === undefined ? {} : { prompt_cache_key: promptCacheKey }),
        ...(n === undefined ? {} : { n }),
        ...(seed === undefined ? {} : { seed }),
        ...(verbosity === undefined ? {} : { verbosity }),
        ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
        ...(frequencyPenalty === undefined ? {} : { frequency_penalty: frequencyPenalty }),
        ...(presencePenalty === undefined ? {} : { presence_penalty: presencePenalty }),
        ...(responseFormat === undefined ? {} : { response_format: responseFormat }),
        ...(logitBias === undefined ? {} : { logit_bias: logitBias }),
        ...logprobControls,
        ...(outputLimit === undefined ? {} : { max_tokens: outputLimit }),
        ...(temperature === undefined ? {} : { temperature }),
        ...(topP === undefined ? {} : { top_p: topP }),
        ...(stop === undefined ? {} : { stop }),
      },
    };
  }
  const system = inputMessages.filter(
    (message) => message.role === 'system' || message.role === 'developer',
  );
  const messages = inputMessages.filter(
    (message) => message.role !== 'system' && message.role !== 'developer',
  );
  if (
    messages.length === 0 ||
    inputMessages
      .slice(system.length)
      .some((message) => message.role === 'system' || message.role === 'developer')
  )
    fail('other');
  if (registration.kind === 'anthropic') {
    if (
      !Number.isSafeInteger(registration.maxOutputTokens) ||
      (registration.maxOutputTokens ?? 0) <= 0
    )
      fail('other');
    headers['x-api-key'] = '';
    headers['anthropic-version'] = '2023-06-01';
    return {
      url: 'https://api.anthropic.com/v1/messages',
      headers,
      body: {
        model: candidate.upstreamModelId,
        ...(cacheControl === undefined ? {} : { cache_control: cacheControl }),
        ...prepareAnthropicFunctions(tools, toolChoice, parallelToolCalls),
        ...(system.length ? { system: prepareAnthropicSystem(system) } : {}),
        messages: prepareAnthropicMessages(messages),
        max_tokens: outputLimit ?? registration.maxOutputTokens,
        ...(streaming ? { stream: true } : {}),
        ...(serviceTier === undefined
          ? {}
          : { service_tier: serviceTier === 'default' ? 'standard_only' : serviceTier }),
        ...(verbosity === undefined ? {} : { output_config: { effort: verbosity } }),
        ...(temperature === undefined ? {} : { temperature }),
        ...(topP === undefined ? {} : { top_p: topP }),
        ...(topK === undefined ? {} : { top_k: topK }),
        ...(stop === undefined ? {} : { stop_sequences: typeof stop === 'string' ? [stop] : stop }),
      },
    };
  }
  if (!/^[A-Za-z0-9._-]+$/u.test(candidate.upstreamModelId)) fail('other');
  const functions = prepareGoogleFunctions(tools, toolChoice, parallelToolCalls);
  const hasFunctions =
    Boolean(tools?.length) ||
    messages.some((message) => message.role === 'tool' || Boolean(message.tool_calls?.length)) ||
    googleCacheHasFunctions;
  if (hasFunctions && reasoningEffort !== undefined) fail('other');
  headers['x-goog-api-key'] = '';
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${candidate.upstreamModelId}:${streaming ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
    headers,
    body: {
      ...(googleCache?.mode === 'reference' ? { cachedContent: googleCache.name } : {}),
      ...functions,
      ...(system.length
        ? {
            systemInstruction: {
              parts: [{ text: system.map((message) => message.content).join('\n') }],
            },
          }
        : {}),
      contents: prepareGoogleMessages(messages),
      ...(!hasFunctions &&
      outputLimit === undefined &&
      stop === undefined &&
      temperature === undefined &&
      topP === undefined &&
      n === undefined &&
      frequencyPenalty === undefined &&
      presencePenalty === undefined &&
      responseFormat === undefined &&
      topK === undefined &&
      seed === undefined &&
      reasoningEffort === undefined &&
      Object.keys(logprobControls).length === 0
        ? {}
        : {
            generationConfig: {
              ...(logprobControls.logprobs === undefined
                ? {}
                : { responseLogprobs: logprobControls.logprobs }),
              ...(logprobControls.top_logprobs === undefined
                ? {}
                : { logprobs: logprobControls.top_logprobs }),
              ...(hasFunctions ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
              ...(reasoningEffort === undefined
                ? {}
                : { thinkingConfig: { thinkingLevel: reasoningEffort } }),
              ...(topK === undefined ? {} : { topK }),
              ...(seed === undefined ? {} : { seed }),
              ...(frequencyPenalty === undefined ? {} : { frequencyPenalty }),
              ...(presencePenalty === undefined ? {} : { presencePenalty }),
              ...(responseFormat === undefined
                ? {}
                : {
                    responseMimeType:
                      responseFormat.type === 'text' ? 'text/plain' : 'application/json',
                    ...(responseFormat.type === 'json_schema'
                      ? { responseJsonSchema: responseFormat.json_schema.schema }
                      : {}),
                  }),
              ...(n === undefined ? {} : { candidateCount: n }),
              ...(topP === undefined ? {} : { topP }),
              ...(temperature === undefined ? {} : { temperature }),
              ...(outputLimit === undefined ? {} : { maxOutputTokens: outputLimit }),
              ...(stop === undefined
                ? {}
                : { stopSequences: typeof stop === 'string' ? [stop] : stop }),
            },
          }),
    },
  };
}

/** Build the explicit Google CachedContent resource body and disjoint uncached final turn. */
function buildGoogleCacheFromSnapshot(
  candidate: RouteCandidate,
  snapshot: DirectRequestSnapshot,
): {
  readonly body: object;
  readonly suffixMessages: readonly ChatMessage[];
  readonly hasFunctions: boolean;
} {
  const options = snapshot.googleCache;
  if (options?.mode !== 'create' || options.ttlSeconds === undefined) fail('other');
  if (!/^[A-Za-z0-9._-]+$/u.test(candidate.upstreamModelId)) fail('other');
  const system = snapshot.messages.filter(
    (message) => message.role === 'system' || message.role === 'developer',
  );
  const conversation = snapshot.messages.filter(
    (message) => message.role !== 'system' && message.role !== 'developer',
  );
  if (
    conversation.length === 0 ||
    snapshot.messages
      .slice(system.length)
      .some((message) => message.role === 'system' || message.role === 'developer')
  )
    fail('other');
  let suffixStart = 0;
  for (let index = conversation.length - 1; index >= 0; index--) {
    const message = conversation[index];
    if (message?.role === 'user') {
      suffixStart = index;
      break;
    }
  }
  const prefix = conversation.slice(0, suffixStart);
  const suffixMessages = Object.freeze(conversation.slice(suffixStart));
  if (system.length === 0 && prefix.length === 0 && (snapshot.tools?.length ?? 0) === 0)
    fail('other');
  const hasFunctions =
    (snapshot.tools?.length ?? 0) > 0 ||
    prefix.some((message) => message.role === 'tool' || Boolean(message.tool_calls?.length));
  if (hasFunctions && snapshot.reasoningEffort !== undefined) fail('other');
  const body = prepareGoogleCacheResource(
    candidate.upstreamModelId,
    system,
    prefix,
    snapshot.tools,
    snapshot.toolChoice,
    snapshot.parallelToolCalls,
    options.ttlSeconds,
    options.displayName,
  );
  return { body, suffixMessages, hasFunctions };
}

export function buildGoogleCacheCreateBody(
  registration: DirectProviderRegistration,
  candidate: RouteCandidate,
  request: ChatRequest,
): {
  readonly body: object;
  readonly suffixMessages: readonly ChatMessage[];
  readonly hasFunctions: boolean;
} {
  if (!verifiedGoogleTransport(registration)) fail('other');
  const snapshot = snapshotDirectChatRequest(
    registration,
    candidate.upstreamModelId,
    request,
    false,
  );
  return buildGoogleCacheFromSnapshot(candidate, snapshot);
}

/** Reuse an owned explicit Google cache handle without repeating its cached prefix. */
export function googleCacheContinuationRequest(
  request: ChatRequest,
  name: string,
  suffixMessages: readonly ChatMessage[],
): ChatRequest {
  const {
    tools: _tools,
    tool_choice: _toolChoice,
    parallel_tool_calls: _parallel,
    ...rest
  } = request;
  return Object.freeze({
    ...rest,
    messages: suffixMessages,
    google_cache: Object.freeze({ mode: 'reference' as const, name }),
  });
}

function serviceErrorEvidence(value: unknown): boolean {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 500 && value < 600;
  if (typeof value !== 'string') return false;
  return (
    /^5\d\d$/u.test(value.trim()) ||
    /\b(?:(?:server|service|internal|gateway|upstream|api|backend) (?:is )?(?:temporarily )?(?:error|unavailable|failure|timeout|overloaded)|temporarily unavailable|bad gateway|overloaded|maintenance)\b/u.test(
      proseWords(value),
    )
  );
}

function isProvenEmptyServiceErrorWrapper(value: unknown): boolean {
  const obj = record(value);
  if (!obj) return false;
  const error = record(obj.error);
  const failed =
    obj.success === false ||
    obj.ok === false ||
    obj.status === 'error' ||
    obj.status === 'failed' ||
    obj.status === 'failure';
  const evidence = [
    obj.error,
    obj.error_code,
    obj.errorCode,
    error?.code,
    error?.type,
    error?.status,
    error?.message,
    failed ? obj.message : undefined,
  ];
  return evidence.some(serviceErrorEvidence) && !scanForbiddenFields(obj, 0, true);
}

// Normalization has verified the sole empty stop reply. Exempt only its structural
// fields, retaining extensions at every level for the same vetoes as error wrappers.
function hasUnsafeEmptyReply(kind: DirectProviderRegistration['kind'], value: unknown): boolean {
  const body = record(value);
  if (!body) return true;
  if (kind === 'openai') {
    const { choices, object, ...root } = body;
    if (object !== undefined && object !== 'chat.completion') return true;
    const { message, finish_reason: _finish, ...choice } = record(items(choices)?.[0]) ?? {};
    const { role: _role, content: _content, ...extra } = record(message) ?? {};
    return !!scanForbiddenFields([root, choice, extra], 0, true);
  }
  if (kind === 'anthropic') {
    const { content, role, ...root } = body;
    if (role !== undefined && role !== 'assistant') return true;
    const blocks = items(content)?.map((block) => {
      const { text: _text, ...extra } = record(block) ?? {};
      return extra;
    });
    return !!scanForbiddenFields([root, blocks], 0, true);
  }
  const { candidates, ...root } = body;
  const { content, finishReason: _finish, ...candidate } = record(items(candidates)?.[0]) ?? {};
  // Google normalization accepts only text and an optional false thought flag in each part.
  const { parts: _parts, ...extra } = record(content) ?? {};
  return !!scanForbiddenFields([root, candidate, extra], 0, true);
}

/** Runtime 429 veto: bounded explicit hard quota/payment body inspection (never used for 404 retry authority). */
export function isExplicitHardQuotaOrPaymentBody(
  body: Uint8Array | undefined,
  complete: boolean,
): boolean {
  if (!body || body.byteLength === 0 || body.byteLength > MAX_DIRECT_ERROR_BODY_BYTES || !complete)
    return false;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return false;
  }
  const trimmed = text.trim();
  if (!trimmed) return false;
  const explicitHardPattern =
    /(?:insufficient\s+quota|insufficient\s+(?:credit|credits|balance|funds)|credit\s+(?:balance|limit)|out\s+of\s+credits?|no\s+credits?|(?:credits?|quota|balance|budget|funds?)\s+(?:are\s+|is\s+|has\s+been\s+|have\s+been\s+)?(?:exhausted|depleted|used\s+up|zero|empty)|exhaust(?:ed|ing)?\s+(?:your\s+|its\s+|their\s+|the\s+)?(?:credits?|quota|balance|budget|funds?)|billing\s+hard\s+limit|hard\s+(?:limit|cap)|spending\s+(?:limit|cap)|billing\s+(?:is\s+)?(?:disabled|required)|payment\s+required|budget\s+exceeded|monthly\s+limit|plan\s+limit|account\s+(?:suspended|disabled)|balance\s+(?:insufficient|zero|exhausted)|check\s+your\s+plan\s+and\s+billing|add\s+funds|funds?\s+(?:exhausted|required|needed))/iu;
  const shortWindowPattern =
    /\b(?:per\s+(?:second|minute)|rpm|rps|tpm|tps|(?:retry|try again|resets?)\s+(?:in|after)\s+\d+(?:\.\d+)?\s*(?:ms|s|secs?|seconds?|m|mins?|minutes?))\b/iu;
  const signals: string[] = [];
  let exhausted = false;
  let retryAfter = false;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      if (!hasUniqueJsonObjectKeys(text)) return false;
      JSON.parse(text, (key: string, value: unknown) => {
        const field = proseWords(key);
        if (value === false) return value;
        if (typeof value === 'string' || typeof value === 'number') {
          const scalar = String(value).trim();
          if (
            /^(?:credits?|(?:credits? )?balance|funds?|budget)$/u.test(field) &&
            scalar !== '' &&
            Number.isFinite(Number(scalar))
          ) {
            if (Number(scalar) <= 0) exhausted = true;
            return value;
          }
          signals.push(`${field} ${proseWords(scalar)}`, scalar);
          if (
            /^retry after (?:seconds?|secs?|ms|milliseconds?)$/u.test(field) &&
            /^\d+(?:\.\d+)?$/u.test(scalar)
          )
            retryAfter = true;
        } else {
          signals.push(field);
        }
        return value;
      });
    } catch {
      return false;
    }
  } else {
    signals.push(proseWords(trimmed), trimmed);
  }
  if (exhausted || signals.some((words) => explicitHardPattern.test(words))) return true;
  if (retryAfter || signals.some((words) => shortWindowPattern.test(words))) return false;
  return signals.some((words) => /\bquota\b/u.test(words));
}

/** Invoke only an administrator-registered direct provider through its fixed official host. */
export function createDirectChatTransport(
  ports: DirectChatPorts,
): (
  candidate: RouteCandidate,
  request: ChatRequest,
  streaming?:
    | boolean
    | 'function'
    | 'anthropic-function'
    | 'google-function'
    | 'anthropic-text'
    | 'google-text',
  cancellation?: AbortSignal,
) => Promise<DirectChatTransportResult> {
  const registrations = snapshotDirectProviderRegistrations(ports.registrations);
  return async (inputCandidate, request, streaming = false, cancellation) => {
    let candidate: RouteCandidate;
    let clientModelAlias: string;
    try {
      candidate = Object.freeze({
        id: inputCandidate.id,
        kind: inputCandidate.kind,
        providerId: inputCandidate.providerId,
        upstreamModelId: inputCandidate.upstreamModelId,
      });
      clientModelAlias = request.model;
    } catch {
      fail('other');
    }
    const registration = registrations.find((item) => item.providerId === candidate.providerId);
    if (!registration || candidate.kind !== 'managed') fail('other');
    const snapshot = snapshotDirectChatRequest(
      registration,
      candidate.upstreamModelId,
      request,
      streaming,
    );
    if (snapshot.googleCache?.mode === 'create') fail('other');
    const configuredTimeout = ports.timeoutMs;
    const timeoutMs = configuredTimeout === undefined ? 30_000 : configuredTimeout;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647)
      fail('other');
    const prepared = prepare(
      registration,
      candidate,
      snapshot,
      streaming !== false,
      snapshot.googleCache?.mode === 'reference' && ports.googleCacheHasFunctions === true,
    );
    const body = JSON.stringify(prepared.body);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
    if (signal.aborted) fail(timeout.aborted ? 'timeout' : 'other');
    let key: string | undefined;
    try {
      key = await waitForStreamOperation(
        Promise.resolve().then(() => ports.resolveSecret(registration.credentialRef)),
        signal,
      );
    } catch {
      fail(timeout.aborted ? 'timeout' : 'other');
    }
    if (!key) fail('other');
    if (signal.aborted) fail(timeout.aborted ? 'timeout' : 'other');
    const keyHeader =
      registration.kind === 'openai'
        ? 'authorization'
        : registration.kind === 'anthropic'
          ? 'x-api-key'
          : 'x-goog-api-key';
    prepared.headers[keyHeader] = registration.kind === 'openai' ? `Bearer ${key}` : key;
    let response: Response;
    try {
      response = await waitForStreamOperation(
        (ports.fetcher ?? fetch)(prepared.url, {
          method: 'POST',
          headers: prepared.headers,
          body,
          redirect: 'error',
          signal,
        }),
        signal,
        (lateResponse) => {
          void lateResponse.body?.cancel().catch(() => {});
        },
      );
    } catch (error) {
      if (error instanceof DirectProviderFailure) throw error;
      if (cancellation?.aborted && !timeout.aborted)
        fail(
          'other',
          true,
          false,
          undefined,
          undefined,
          false,
          false,
          false,
          false,
          undefined,
          false,
          false,
          true,
        );
      if (
        timeout.aborted ||
        (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))
      )
        fail('timeout', true);
      fail('other', true, false, undefined, undefined, false, true);
    }
    return {
      response,
      timeout,
      signal,
      candidate,
      clientModelAlias,
      providerKind: registration.kind,
      ...(registration.authoritativeModelNotFoundContract === undefined
        ? {}
        : {
            authoritativeModelNotFoundContract: registration.authoritativeModelNotFoundContract,
          }),
    };
  };
}

export interface DirectChatTransportResult {
  readonly response: Response;
  readonly providerKind: DirectProviderRegistration['kind'];
  readonly authoritativeModelNotFoundContract?: AuthoritativeModelNotFoundContract;
  readonly timeout: AbortSignal;
  readonly signal: AbortSignal;
  readonly candidate: RouteCandidate;
  readonly clientModelAlias: string;
}

/** Invoke only a registered direct provider using the captured request scope. */
export function createDirectChatInvoker(
  ports: DirectChatPorts,
): (
  candidate: RouteCandidate,
  request: ChatRequest,
  cancellation?: AbortSignal,
) => Promise<ChatCompletion> {
  const invoke = createDirectChatTransport(ports);
  return async (candidate, request, cancellation) => {
    const {
      response,
      providerKind,
      authoritativeModelNotFoundContract,
      clientModelAlias,
      signal,
      timeout,
    } = await invoke(candidate, request, false, cancellation);
    if (response.status === 429)
      fail(
        'rate-limit',
        true,
        true,
        parseRetryAfterSeconds(response.headers.get('retry-after')),
        429,
        false,
      );
    if (response.status >= 500)
      fail(
        'server-error',
        true,
        true,
        response.status === 503
          ? parseRetryAfterSeconds(response.headers.get('retry-after'))
          : undefined,
        response.status,
        false,
      );
    if (response.status === 404) {
      if (authoritativeModelNotFoundContract === 'openai-direct') {
        await failVerifiedDirectOpenAi404(response, signal);
      }
      if (ports.allowNonOpenAi404Fallback === true) {
        await failNonOpenAi404(response, signal);
      }
      fail('other', true, true, undefined, 404, false, false, false, false, 'non-openai-host');
    }
    if (!response.ok) fail('other', true, true, undefined, response.status, false);
    let probeText: string | undefined;
    if (!Object.hasOwn(response, 'json')) {
      try {
        const probe = response.clone();
        probeText = await waitForStreamOperation(probe.text(), signal);
        if (signal.aborted) fail(timeout.aborted ? 'timeout' : 'other', true, true);
      } catch {
        void response.body?.cancel().catch(() => {});
        fail(timeout.aborted ? 'timeout' : 'other', true, true);
      }
      if (!probeText.trim()) {
        void response.body?.cancel().catch(() => {});
        fail(
          'other',
          true,
          true,
          undefined,
          response.status,
          false,
          false,
          false,
          false,
          undefined,
          true,
        );
      }
    }
    let body: unknown;
    try {
      body = await waitForStreamOperation(response.json(), signal);
      if (signal.aborted) fail(timeout.aborted ? 'timeout' : 'other', true, true);
    } catch (error) {
      if (error instanceof DirectProviderFailure) throw error;
      void response.body?.cancel().catch(() => {});
      fail(timeout.aborted ? 'timeout' : 'other', true, true, undefined, response.status);
    }
    if (isProvenEmptyServiceErrorWrapper(body)) {
      if (probeText === undefined || !hasUniqueJsonObjectKeys(probeText)) {
        fail('other', true, true, undefined, response.status);
      }
      fail(
        'other',
        true,
        true,
        undefined,
        response.status,
        false,
        false,
        false,
        false,
        undefined,
        true,
      );
    }
    try {
      const normalized = normalize(providerKind, body, clientModelAlias);
      if (
        (ports.allowNonAnswerFailover === true || ports.allowNonOpenAi404Fallback === true) &&
        normalized.usage === undefined &&
        normalized.choices[0]?.finish_reason === 'stop' &&
        isNonAnswerAssistantResponse(normalized.choices[0].message)
      ) {
        if (
          probeText === undefined ||
          !hasUniqueJsonObjectKeys(probeText) ||
          hasUnsafeEmptyReply(providerKind, body)
        ) {
          fail('other', true, true, undefined, response.status);
        }
        fail(
          'other',
          true,
          true,
          undefined,
          response.status,
          false,
          false,
          false,
          false,
          undefined,
          true,
        );
      }
      return providerKind === 'anthropic' || providerKind === 'google'
        ? { ...normalized, system_fingerprint: null }
        : normalized;
    } catch (error) {
      if (error instanceof DirectProviderFailure && error.nonAnswer) throw error;
      fail('other', true, true, undefined, response.status);
    }
  };
}
