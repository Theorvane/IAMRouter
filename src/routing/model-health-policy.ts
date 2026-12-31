export const MODEL_HEALTH_STATUSES = [
  'ok',
  'not_found',
  'unauthorized',
  'rate_limited',
  'non_chat',
  'error',
  'unverified',
] as const;

export type ModelHealthStatus = (typeof MODEL_HEALTH_STATUSES)[number];

export type ModelHealthCooldownKind = 'none' | 'short' | 'long';

export const MODEL_HEALTH_REASON_CODES = [
  'http_200',
  'http_404',
  'http_403',
  'http_401',
  'modality_mismatch',
  'http_400',
  'http_422',
  'http_429',
  'http_5xx',
  'timeout',
  'network_error',
  'unexpected_http_status',
  'unknown_error',
  'origin_blocked',
  'manual_reset',
] as const;

export type ModelHealthReasonCode = (typeof MODEL_HEALTH_REASON_CODES)[number];

const REASON_CODE_SET = new Set<string>(MODEL_HEALTH_REASON_CODES);

export function isModelHealthReasonCode(value: unknown): value is ModelHealthReasonCode {
  return typeof value === 'string' && REASON_CODE_SET.has(value);
}

export const HEALTH_MODEL_MODALITIES = [
  'chat',
  'embeddings',
  'rerank',
  'image',
  'audio-stt',
  'audio-tts',
  'completion',
  'other',
  'unknown',
] as const;

export type HealthModelModality = (typeof HEALTH_MODEL_MODALITIES)[number];

export const DEFAULT_LONG_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_SHORT_COOLDOWN_SCHEDULE_MS: readonly number[] = Object.freeze([
  30_000, 60_000, 120_000, 300_000,
]);
export const DEFAULT_MAX_RETRY_AFTER_MS = 300_000;

export interface ModelHealthFailureInput {
  readonly httpStatus?: number | undefined;
  readonly errorCode?: string | undefined;
  /** Inspected in memory only for modality mismatch indicators; never echoed or persisted. */
  readonly errorMessage?: string | undefined;
  readonly timeout?: boolean | undefined;
  readonly networkError?: boolean | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly consecutiveTransientFailures?: number | undefined;
  readonly modalityMismatch?: boolean | undefined;
}

export interface ModelHealthPolicyOptions {
  readonly longCooldownMs?: number | undefined;
  readonly shortCooldownScheduleMs?: readonly number[] | undefined;
  readonly maxRetryAfterMs?: number | undefined;
}

export interface ModelHealthClassification {
  readonly status: ModelHealthStatus;
  readonly cooldownKind: ModelHealthCooldownKind;
  readonly cooldownMs: number;
  readonly reasonCode: ModelHealthReasonCode;
}

export interface ModalityClassificationResult {
  readonly modality: HealthModelModality;
  readonly source: 'metadata' | 'heuristic' | 'unknown';
  readonly chatEligibleByDefault: boolean;
  readonly reasonCode: string;
}

export interface RankableModelCandidate {
  readonly id: string;
  /** Lower explicit administrator/user priority wins. */
  readonly priority?: number | undefined;
  /** True when passive HTTP 200 success history exists for this candidate. */
  readonly verified?: boolean | undefined;
  readonly status?: ModelHealthStatus | undefined;
}

export interface ModelHealthBadge {
  readonly status: ModelHealthStatus;
  readonly label: string;
  readonly tone: 'success' | 'danger' | 'warning' | 'muted' | 'neutral';
  readonly coolingDown: boolean;
}

// Evaluate the complete trimmed rejection statement before applying a 24h model-wide exclusion.
// Qualified feature/input restrictions (leading or trailing, with or without endpoint hints)
// must remain short-cooldown errors so plain text chat is never suppressed.
const FEATURE_QUALIFICATION_PATTERN =
  /\b(?:(?:for|with|when|using)\s+(?:streaming|images?|vision|tools?|function(?:\s+call(?:ing|s)?)?|structured\s+outputs?|json(?:\s+mode|\s+schema)?|audio|video|files?|attachments?|pdf|reasoning)|(?:image|audio|video|file|vision|multimodal|tool|streaming|structured)\s+(?:input|output|generation|mode))\b/iu;

const NOT_CHAT_MODEL_PATTERN =
  /^(?:this (?:is |model is )?)?not a chat model(?:\s*(?:[,;]|and\b)[\s\S]*)?$/iu;

const UNQUALIFIED_CHAT_UNSUPPORTED_PATTERNS: readonly RegExp[] = Object.freeze([
  /^(?:this |the )?model (?:does not|doesn't) support (?:the )?chat(?: completions?)?(?: endpoint)?(?:\s*[.!;][\s\S]*)?$/iu,
  /^chat completions? (?:is |are )?not supported (?:for|by) (?:this |the )?model(?:\s*[.!;][\s\S]*)?$/iu,
  /^chat endpoint (?:is )?not supported (?:for|by) (?:this |the )?model(?:\s*[.!;][\s\S]*)?$/iu,
  /^model[_\s-]*not[_\s-]*supported[_\s-]*for[_\s-]*chat(?:\s*[.!;][\s\S]*)?$/iu,
  /^(?:this |the )?model only supports (?:the )?(?:legacy )?completions endpoint(?:\s*[.!;][\s\S]*)?$/iu,
]);

function matchesUnqualifiedChatUnsupported(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const match = /^([^.!?]+)([.!?])?/u.exec(trimmed);
  const firstSentence = match?.[1]?.trim() ?? '';
  const terminator = match?.[2];
  if (
    terminator !== '?' &&
    firstSentence &&
    !FEATURE_QUALIFICATION_PATTERN.test(firstSentence) &&
    NOT_CHAT_MODEL_PATTERN.test(firstSentence)
  ) {
    return true;
  }
  if (FEATURE_QUALIFICATION_PATTERN.test(trimmed)) return false;
  return UNQUALIFIED_CHAT_UNSUPPORTED_PATTERNS.some((pattern) => pattern.test(trimmed));
}

const BADGE_META: Readonly<
  Record<ModelHealthStatus, { readonly label: string; readonly tone: ModelHealthBadge['tone'] }>
> = Object.freeze({
  ok: { label: 'OK', tone: 'success' },
  not_found: { label: 'Not Found', tone: 'danger' },
  unauthorized: { label: 'Unauthorized', tone: 'danger' },
  rate_limited: { label: 'Rate Limited', tone: 'warning' },
  non_chat: { label: 'Non-Chat', tone: 'muted' },
  error: { label: 'Error', tone: 'warning' },
  unverified: { label: 'Unverified', tone: 'neutral' },
});

function positiveIntOr(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function validHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

function computeShortCooldownMs(options: {
  readonly schedule: readonly number[];
  readonly maxRetryAfterMs: number;
  readonly consecutiveTransientFailures?: number | undefined;
  readonly retryAfterSeconds?: number | undefined;
}): number {
  const { retryAfterSeconds, maxRetryAfterMs, schedule } = options;
  if (
    typeof retryAfterSeconds === 'number' &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    return Math.min(maxRetryAfterMs, Math.ceil(retryAfterSeconds) * 1000);
  }
  const index = Math.min(
    Math.max(0, Math.floor(options.consecutiveTransientFailures ?? 0)),
    schedule.length - 1,
  );
  return schedule[index] ?? 30_000;
}

function detectsModalityMismatch(input: ModelHealthFailureInput): boolean {
  if (input.modalityMismatch === true) return true;
  if (typeof input.errorCode === 'string' && matchesUnqualifiedChatUnsupported(input.errorCode)) {
    return true;
  }
  if (
    typeof input.errorMessage === 'string' &&
    matchesUnqualifiedChatUnsupported(input.errorMessage)
  ) {
    return true;
  }
  return false;
}

/**
 * Pure Layer 1 failure classifier mapping HTTP/transport outcomes to a closed-set
 * health status, cooldown kind, duration, and safe reason code.
 */
export function classifyModelHealthFailure(
  input: ModelHealthFailureInput,
  options: ModelHealthPolicyOptions = {},
): ModelHealthClassification {
  const longCooldownMs = positiveIntOr(options.longCooldownMs, DEFAULT_LONG_COOLDOWN_MS);
  const rawSchedule = options.shortCooldownScheduleMs;
  const schedule =
    rawSchedule && rawSchedule.length > 0 ? rawSchedule : DEFAULT_SHORT_COOLDOWN_SCHEDULE_MS;
  const maxRetryAfterMs = positiveIntOr(options.maxRetryAfterMs, DEFAULT_MAX_RETRY_AFTER_MS);
  const httpStatus = validHttpStatus(input.httpStatus);

  // Transport failures take precedence even if a partial/stale HTTP status (including 200) is present.
  if (input.timeout === true) {
    return {
      status: 'error',
      cooldownKind: 'short',
      cooldownMs: computeShortCooldownMs({
        schedule,
        maxRetryAfterMs,
        consecutiveTransientFailures: input.consecutiveTransientFailures,
      }),
      reasonCode: 'timeout',
    };
  }

  if (input.networkError === true) {
    return {
      status: 'error',
      cooldownKind: 'short',
      cooldownMs: computeShortCooldownMs({
        schedule,
        maxRetryAfterMs,
        consecutiveTransientFailures: input.consecutiveTransientFailures,
      }),
      reasonCode: 'network_error',
    };
  }

  if (httpStatus === 200) {
    return {
      status: 'ok',
      cooldownKind: 'none',
      cooldownMs: 0,
      reasonCode: 'http_200',
    };
  }

  if (httpStatus !== undefined && httpStatus > 200 && httpStatus < 300) {
    return {
      status: 'error',
      cooldownKind: 'short',
      cooldownMs: computeShortCooldownMs({
        schedule,
        maxRetryAfterMs,
        consecutiveTransientFailures: input.consecutiveTransientFailures,
      }),
      reasonCode: 'unexpected_http_status',
    };
  }

  if (httpStatus === 404) {
    return {
      status: 'not_found',
      cooldownKind: 'long',
      cooldownMs: longCooldownMs,
      reasonCode: 'http_404',
    };
  }

  if (httpStatus === 403 || httpStatus === 401) {
    return {
      status: 'unauthorized',
      cooldownKind: 'long',
      cooldownMs: longCooldownMs,
      reasonCode: httpStatus === 403 ? 'http_403' : 'http_401',
    };
  }

  if (httpStatus === 400 || httpStatus === 422) {
    if (detectsModalityMismatch(input)) {
      return {
        status: 'non_chat',
        cooldownKind: 'long',
        cooldownMs: longCooldownMs,
        reasonCode: 'modality_mismatch',
      };
    }
    return {
      status: 'error',
      cooldownKind: 'short',
      cooldownMs: computeShortCooldownMs({
        schedule,
        maxRetryAfterMs,
        consecutiveTransientFailures: input.consecutiveTransientFailures,
      }),
      reasonCode: httpStatus === 400 ? 'http_400' : 'http_422',
    };
  }

  if (httpStatus === 429) {
    return {
      status: 'rate_limited',
      cooldownKind: 'short',
      cooldownMs: computeShortCooldownMs({
        schedule,
        maxRetryAfterMs,
        consecutiveTransientFailures: input.consecutiveTransientFailures,
        retryAfterSeconds: input.retryAfterSeconds,
      }),
      reasonCode: 'http_429',
    };
  }

  if (httpStatus !== undefined && httpStatus >= 500) {
    return {
      status: 'error',
      cooldownKind: 'short',
      cooldownMs: computeShortCooldownMs({
        schedule,
        maxRetryAfterMs,
        consecutiveTransientFailures: input.consecutiveTransientFailures,
        retryAfterSeconds: httpStatus === 503 ? input.retryAfterSeconds : undefined,
      }),
      reasonCode: 'http_5xx',
    };
  }

  if (httpStatus === 408) {
    return {
      status: 'error',
      cooldownKind: 'short',
      cooldownMs: computeShortCooldownMs({
        schedule,
        maxRetryAfterMs,
        consecutiveTransientFailures: input.consecutiveTransientFailures,
      }),
      reasonCode: 'timeout',
    };
  }

  return {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: computeShortCooldownMs({
      schedule,
      maxRetryAfterMs,
      consecutiveTransientFailures: input.consecutiveTransientFailures,
    }),
    reasonCode: 'unknown_error',
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Both classifiers must decline chat when a capability list cannot be read in full.
 * Bound raw work even for duplicates and never retain a 33rd distinct token.
 */
export function normalizeCapabilityTokens(
  value: unknown,
): readonly string[] | 'overflow' | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length > 256) return 'overflow';
  const tokens = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || /[\p{Cc}\p{Cf}]/u.test(item)) continue;
    const token = item.trim().toLowerCase();
    if (!token || token.length > 64 || tokens.has(token)) continue;
    if (tokens.size === 32) return 'overflow';
    tokens.add(token);
  }
  return tokens.size ? Object.freeze([...tokens]) : undefined;
}

function normalizeTokens(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || /[\p{Cc}\p{Cf}]/u.test(item)) continue;
    const trimmed = item.trim().toLowerCase();
    if (trimmed && trimmed.length <= 64) out.push(trimmed);
    if (out.length >= 32) break;
  }
  return out.length > 0 ? out : undefined;
}

function modalityResult(
  modality: HealthModelModality,
  source: ModalityClassificationResult['source'],
  reasonCode: string,
): ModalityClassificationResult {
  return Object.freeze({
    modality,
    source,
    chatEligibleByDefault: modality === 'chat',
    reasonCode,
  });
}

function classifyOutputTokens(
  outputs: readonly string[],
  inputs: readonly string[] | undefined,
  options: {
    readonly modelId?: string | undefined;
    readonly audioInputIsTranscription?: boolean;
  } = {},
): ModalityClassificationResult | undefined {
  const outSet = new Set(outputs);
  const inSet = new Set(inputs ?? []);
  if (outSet.has('embeddings') || outSet.has('embedding')) {
    return modalityResult('embeddings', 'metadata', 'metadata_embeddings');
  }
  if (outSet.has('rerank') || outSet.has('reranker')) {
    return modalityResult('rerank', 'metadata', 'metadata_rerank');
  }
  if (outSet.has('image') || outSet.has('images')) {
    return modalityResult('image', 'metadata', 'metadata_image');
  }
  if (outSet.has('video') || outSet.has('videos')) {
    return modalityResult('other', 'metadata', 'metadata_video');
  }
  if (outSet.has('moderation') || outSet.has('decision') || outSet.has('decisions')) {
    return modalityResult('other', 'metadata', 'metadata_other');
  }
  if (outSet.has('transcription') || outSet.has('stt') || outSet.has('asr')) {
    return modalityResult('audio-stt', 'metadata', 'metadata_audio_stt');
  }
  if (outSet.has('speech') || outSet.has('tts')) {
    return modalityResult('audio-tts', 'metadata', 'metadata_audio_tts');
  }
  if (outSet.has('audio')) {
    return modalityResult('audio-tts', 'metadata', 'metadata_audio_tts');
  }
  if (
    [...outSet].some(
      (token) =>
        token !== 'text' &&
        ![
          'embedding',
          'embeddings',
          'rerank',
          'reranker',
          'image',
          'images',
          'video',
          'videos',
          'moderation',
          'decision',
          'decisions',
          'transcription',
          'stt',
          'asr',
          'speech',
          'tts',
          'audio',
        ].includes(token),
    )
  ) {
    return modalityResult('other', 'metadata', 'metadata_other');
  }
  if (outSet.has('text')) {
    if (inSet.size > 0 && inSet.has('audio') && !inSet.has('text')) {
      const transcriptionId =
        options.audioInputIsTranscription === true ||
        (options.modelId !== undefined && STT_ID.test(options.modelId));
      if (transcriptionId) return modalityResult('audio-stt', 'metadata', 'metadata_audio_stt');
    }
    return modalityResult('chat', 'metadata', 'metadata_chat');
  }
  return undefined;
}

function classifyDeclaredLabel(raw: string): ModalityClassificationResult | undefined {
  if (/[\p{Cc}\p{Cf}]/u.test(raw)) return undefined;
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/gu, '-');
  if (!value) return undefined;
  if (
    value === 'chat' ||
    value === 'chat-model' ||
    value === 'chat-completion' ||
    value === 'chat-completions' ||
    value === 'conversational' ||
    value === 'text-generation' ||
    value === 'llm'
  ) {
    return modalityResult('chat', 'metadata', 'metadata_chat');
  }
  if (value === 'embedding' || value === 'embeddings' || value === 'feature-extraction') {
    return modalityResult('embeddings', 'metadata', 'metadata_embeddings');
  }
  if (value === 'rerank' || value === 'reranker' || value === 'text-ranking') {
    return modalityResult('rerank', 'metadata', 'metadata_rerank');
  }
  if (value === 'image' || value === 'text-to-image' || value === 'image-generation') {
    return modalityResult('image', 'metadata', 'metadata_image');
  }
  if (
    value === 'asr' ||
    value === 'stt' ||
    value === 'transcription' ||
    value === 'speech-to-text' ||
    value === 'automatic-speech-recognition'
  ) {
    return modalityResult('audio-stt', 'metadata', 'metadata_audio_stt');
  }
  if (value === 'tts' || value === 'speech' || value === 'text-to-speech') {
    return modalityResult('audio-tts', 'metadata', 'metadata_audio_tts');
  }
  if (value === 'completion' || value === 'completions' || value === 'text-completion') {
    return modalityResult('completion', 'metadata', 'metadata_completion');
  }
  if (
    value === 'moderation' ||
    value === 'guard' ||
    value === 'safety' ||
    value === 'ner' ||
    value === 'pii' ||
    value === 'token-classification' ||
    value === 'text-classification' ||
    value === 'video' ||
    value === 'text-to-video'
  ) {
    return modalityResult('other', 'metadata', 'metadata_other');
  }
  return undefined;
}

const MAX_ENDPOINT_LIST_ITEMS = 256;

function classifyEndpoints(raw: unknown): ModalityClassificationResult | undefined {
  if (!Array.isArray(raw)) return undefined;
  // Oversized endpoint lists fail closed identically regardless of element order.
  if (raw.length > MAX_ENDPOINT_LIST_ITEMS) {
    return modalityResult('other', 'metadata', 'metadata_endpoint_list_too_large');
  }
  let hasChat = false;
  let hasRerank = false;
  let hasEmbeddings = false;
  let hasImage = false;
  let hasStt = false;
  let hasTts = false;
  let hasCompletion = false;
  let sawAny = false;
  for (const item of raw) {
    if (typeof item !== 'string' || /[\p{Cc}\p{Cf}]/u.test(item)) continue;
    const ep = item.trim().toLowerCase();
    if (!ep || ep.length > 64) continue;
    sawAny = true;
    if (ep.includes('chat')) hasChat = true;
    else if (ep.includes('rerank')) hasRerank = true;
    else if (ep.includes('embed')) hasEmbeddings = true;
    else if (ep.includes('image')) hasImage = true;
    else if (ep.includes('transcription') || ep.includes('stt') || ep.includes('asr')) {
      hasStt = true;
    } else if (ep.includes('speech') || ep.includes('tts')) hasTts = true;
    else if (ep.includes('completion')) hasCompletion = true;
  }
  if (!sawAny) return undefined;
  if (hasChat) return modalityResult('chat', 'metadata', 'metadata_chat');
  if (hasRerank) return modalityResult('rerank', 'metadata', 'metadata_rerank');
  if (hasEmbeddings) return modalityResult('embeddings', 'metadata', 'metadata_embeddings');
  if (hasImage) return modalityResult('image', 'metadata', 'metadata_image');
  if (hasStt) return modalityResult('audio-stt', 'metadata', 'metadata_audio_stt');
  if (hasTts) return modalityResult('audio-tts', 'metadata', 'metadata_audio_tts');
  if (hasCompletion) return modalityResult('completion', 'metadata', 'metadata_completion');
  return undefined;
}

function isOversizedEndpointList(raw: unknown): boolean {
  return Array.isArray(raw) && raw.length > MAX_ENDPOINT_LIST_ITEMS;
}

function isSpecificNonChat(
  value: ModalityClassificationResult | undefined,
): value is ModalityClassificationResult {
  return value !== undefined && value.modality !== 'chat' && value.modality !== 'unknown';
}

function classifyDeclaredMetadata(
  metadata: Record<string, unknown>,
  caps: Record<string, unknown> | undefined,
  modelId?: string,
): ModalityClassificationResult | undefined {
  // Check endpoint-list size bounds BEFORE generic output_modalities: ['text'] inference
  // so oversized lists fail closed consistently regardless of element order or text output.
  if (
    isOversizedEndpointList(metadata.supported_endpoint_types) ||
    isOversizedEndpointList(metadata.endpoints)
  ) {
    return modalityResult('other', 'metadata', 'metadata_endpoint_list_too_large');
  }

  const arch = asRecord(metadata.architecture);
  const modalitiesObj = asRecord(metadata.modalities);
  const explicitInput =
    normalizeTokens(arch?.input_modalities) ??
    normalizeTokens(metadata.input_modalities) ??
    normalizeTokens(modalitiesObj?.input);
  const explicitOutput =
    normalizeTokens(arch?.output_modalities) ??
    normalizeTokens(metadata.output_modalities) ??
    normalizeTokens(modalitiesObj?.output);
  let inputTokens = explicitInput;
  let outputTokens = explicitOutput;

  const arrowRaw = arch?.modality ?? metadata.modality;
  let arrowOnly = false;
  if (typeof arrowRaw === 'string' && !/[\p{Cc}\p{Cf}]/u.test(arrowRaw)) {
    const parts = arrowRaw.split('->');
    if (parts.length === 2) {
      const arrowInput = normalizeTokens(parts[0]?.split(/[+,]/u));
      const arrowOutput = normalizeTokens(parts[1]?.split(/[+,]/u));
      if (inputTokens === undefined) inputTokens = arrowInput;
      if (outputTokens === undefined) outputTokens = arrowOutput;
      arrowOnly = explicitInput === undefined && explicitOutput === undefined;
    }
  }
  const outputClassified = outputTokens
    ? classifyOutputTokens(outputTokens, inputTokens, {
        modelId,
        audioInputIsTranscription: arrowOnly,
      })
    : undefined;
  if (isSpecificNonChat(outputClassified)) {
    return outputClassified;
  }

  let labelClassified: ModalityClassificationResult | undefined;
  for (const field of [
    metadata.pipeline_tag,
    metadata.task,
    metadata.type,
    metadata.model_type,
    metadata.kind,
  ]) {
    if (typeof field === 'string') {
      const classified = classifyDeclaredLabel(field);
      if (classified) {
        labelClassified = classified;
        break;
      }
    }
  }
  if (isSpecificNonChat(labelClassified)) {
    return labelClassified;
  }

  const endpointClassified =
    classifyEndpoints(metadata.supported_endpoint_types) ?? classifyEndpoints(metadata.endpoints);
  if (isSpecificNonChat(endpointClassified)) {
    return endpointClassified;
  }

  if (caps) {
    if (caps.embeddings === true || caps.embedding === true) {
      return modalityResult('embeddings', 'metadata', 'metadata_embeddings');
    }
    if (caps.rerank === true || caps.reranker === true) {
      return modalityResult('rerank', 'metadata', 'metadata_rerank');
    }
    if (caps.image_generation === true || caps.text_to_image === true) {
      return modalityResult('image', 'metadata', 'metadata_image');
    }
    if (caps.transcription === true || caps.stt === true || caps.asr === true) {
      return modalityResult('audio-stt', 'metadata', 'metadata_audio_stt');
    }
    if (caps.video_generation === true || caps.text_to_video === true) {
      return modalityResult('other', 'metadata', 'metadata_other');
    }
    if (
      caps.audio_generation === true ||
      caps.text_to_audio === true ||
      caps.tts === true ||
      caps.speech === true
    ) {
      return modalityResult('audio-tts', 'metadata', 'metadata_audio_tts');
    }
    if (caps.moderation === true) {
      return modalityResult('other', 'metadata', 'metadata_other');
    }
  }
  if (outputClassified) return outputClassified;
  if (labelClassified) return labelClassified;
  if (endpointClassified) return endpointClassified;

  if (caps?.chat === true || caps?.chat_completions === true) {
    return modalityResult('chat', 'metadata', 'metadata_chat');
  }
  return undefined;
}

function classifyMetadata(
  metadata: Record<string, unknown>,
  modelId?: string,
): ModalityClassificationResult | undefined {
  const tokens = normalizeCapabilityTokens(metadata.capabilities);
  if (tokens === 'overflow')
    return modalityResult('other', 'metadata', 'metadata_capability_list_too_large');
  const caps = tokens
    ? Object.fromEntries(tokens.map((token) => [token, true]))
    : asRecord(metadata.capabilities);
  const declared = classifyDeclaredMetadata(metadata, caps, modelId);
  // Explicit chat:false denies chat eligibility while preserving any declared non-chat modality.
  if (caps && (caps.chat === false || caps.chat_completions === false)) {
    if (declared && declared.modality !== 'chat' && declared.modality !== 'unknown') {
      return Object.freeze({
        ...declared,
        chatEligibleByDefault: false,
        reasonCode: 'metadata_chat_disabled',
      });
    }
    return modalityResult('other', 'metadata', 'metadata_chat_disabled');
  }
  return declared;
}

const EXCLUDED_NON_CHAT_LIVE_MODEL_IDS = new Set<string>([
  'gemini-live-1',
  'gemini-live-duplex-1',
  'gemini-nano-banana-2.1',
  'gemini-nano-banana-3',
  'gemini-transcribe-1',
  'lyria-3.5',
  'lyria-3-clip-preview',
  'lyria-3-pro-preview',
  'lyria-4',
  'voxtral-small-2507',
  'voxtral-small-latest',
  'llama-prompt-guard-2-22m',
  'llama-prompt-guard-2-86m',
  'gpt-oss-safeguard-20b',
  'nano-banana-pro-preview',
  'gemini-3.5-transcribe',
  'gemini-2.5-computer-use-preview-10-2025',
  'deep-research-preview-04-2026',
  'deep-research-max-preview-04-2026',
  'gemini-robotics-er-2-preview',
  'mistral-code-fim-latest',
]);
const EXCLUDED_NON_CHAT_LIVE_MODEL_FAMILY =
  /^(?:(?:gemini-live|lyria|llama-prompt-guard|gpt-oss-safeguard|deep-research|gemini-robotics|mistral-code-fim)(?:$|[-_./:])|(?:gemini-nano-banana|nano-banana)(?:$|[-_./:])(?!chat(?:$|[-_./:])))/u;
const EXCLUDED_NON_CHAT_LIVE_MODEL_SPECIALIST_FAMILY =
  /^gemini-[a-z0-9][a-z0-9.-]*-(?:transcribe|computer-use)(?:$|[-_./:])/u;

/**
 * One shared exclusion list for live non-chat IDs that must not inherit chat from
 * stale provider declarations, stored heuristic rows, or broad family heuristics.
 */
export function isExcludedNonChatLiveModelId(upstreamModelId: string): boolean {
  const raw = upstreamModelId.trim().toLowerCase();
  if (!raw) return false;
  const slash = raw.lastIndexOf('/');
  const normalized = slash >= 0 ? raw.slice(slash + 1) : raw;
  if (!normalized) return false;
  return (
    EXCLUDED_NON_CHAT_LIVE_MODEL_IDS.has(normalized) ||
    EXCLUDED_NON_CHAT_LIVE_MODEL_FAMILY.test(normalized) ||
    EXCLUDED_NON_CHAT_LIVE_MODEL_SPECIALIST_FAMILY.test(normalized)
  );
}

const OTHER_SPECIALIZED_ID =
  /(?:^|[^a-z])(?:gliner[0-9]*|pii|ner|moderation|omni-moderation|llama-?guard|nemoguard|safety[-_]?guard|shieldgemma|prompt-?guard|granite-?guardian|aegis(?:[-_a-z0-9]*)?guard|decision|decider|riva[-_]?translate|ising[-_]?calibration|sora|veo|kling|runway|midjourney|text-to-video|video-gen)(?:[^a-z]|$)/iu;
const RERANK_ID = /(?:^|[^a-z])rerank(?:er|qa)?(?:[^a-z]|$)/iu;
const EMBEDDING_ID =
  /(?:^|[^a-z])(?:embed(?:ding|qa)?s?|text-embedding|voyage(?=$|-)|nomic-text|jina-v[0-9]|bge-(?:large|base|small|m3|multilingual)|e5-(?:large|base|small|mistral)|gte-(?:large|base|small)|mxbai-embed|nv-embed|nvclip)(?:[^a-z]|$)/iu;
const IMAGE_ID =
  /(?:^|[^a-z])(?:dall-?e|gpt-image|chatgpt-image|imagen|flux|sdxl|sd3|stable-diffusion|ideogram|recraft|kolors|cogview|seedream|hidream|kandinsky|text-to-image|image-gen)(?:[^a-z]|$)/iu;
const NANO_BANANA_IMAGE_LEAF = /(?:^|[^a-z])nano-banana(?:[^a-z]|$)/iu;

function finalSlashLeaf(value: string): string {
  const slash = value.lastIndexOf('/');
  return slash >= 0 ? value.slice(slash + 1) : value;
}
const STT_ID =
  /(?:^|[^a-z])(?:whisper|transcrib(?:e|er|ing)|transcription|deepgram|parakeet|asr|stt|speech-to-text|speech2text)(?:[^a-z]|$)/iu;
const TTS_ID =
  /(?:^|[^a-z])(?:tts|text-to-speech|kokoro|eleven(?=_)|elevenlabs|cartesia|rime|suno|udio|musicgen|lyria|playht|speechify|cosyvoice|chatterbox|fish-speech)(?:[^a-z]|$)/iu;
const COMPLETION_ONLY_ID =
  /(?:^|[^a-z])(?:starcoder[0-9]*|santacoder|incoder|codegen|text-davinci|davinci-002|babbage-002|gpt-3\.5-turbo-instruct)(?:[^a-z]|$)/iu;
const CHAT_ID =
  /(?:^|[/:_-])(?:gpt-(?:3\.5|35|[4-9]o?|oss)|o[1345](?=$|[-.])|claude|gemini|gemma|llama|mistral|mixtral|codestral|qwen|qwq|deepseek|command|grok|phi-?[1-9]|glm|kimi|minimax|nemotron|granite|solar|hermes|chat|instruct|coder|reasoner)(?=$|[/:_.-]|[0-9])/iu;

/**
 * Pure Layer 2 modality classifier (standalone, no dependency on `model-modality.ts`).
 * Prefers explicit `/models` metadata capability hints, then deterministic ID heuristics,
 * and falls back to explicit `unknown`.
 */
export function classifyModelHealthModality(
  modelId: string,
  metadata?: Record<string, unknown> | undefined,
): ModalityClassificationResult {
  const value = modelId.trim();
  const excluded = isExcludedNonChatLiveModelId(value);
  if (metadata) {
    const fromMeta = classifyMetadata(metadata, value);
    if (fromMeta && (!excluded || fromMeta.modality !== 'chat')) return fromMeta;
  }
  if (!value) return modalityResult('unknown', 'unknown', 'empty_model_id');
  if (OTHER_SPECIALIZED_ID.test(value)) {
    return modalityResult('other', 'heuristic', 'heuristic_other');
  }
  if (RERANK_ID.test(value)) {
    return modalityResult('rerank', 'heuristic', 'heuristic_rerank');
  }
  if (EMBEDDING_ID.test(value)) {
    return modalityResult('embeddings', 'heuristic', 'heuristic_embeddings');
  }
  if (IMAGE_ID.test(value) || NANO_BANANA_IMAGE_LEAF.test(finalSlashLeaf(value))) {
    return modalityResult('image', 'heuristic', 'heuristic_image');
  }
  if (STT_ID.test(value)) {
    return modalityResult('audio-stt', 'heuristic', 'heuristic_audio_stt');
  }
  if (TTS_ID.test(value)) {
    return modalityResult('audio-tts', 'heuristic', 'heuristic_audio_tts');
  }
  if (COMPLETION_ONLY_ID.test(value)) {
    return modalityResult('completion', 'heuristic', 'heuristic_completion');
  }
  if (excluded) {
    return modalityResult('other', 'heuristic', 'heuristic_other');
  }
  if (CHAT_ID.test(value)) {
    return modalityResult('chat', 'heuristic', 'heuristic_chat');
  }
  return modalityResult('unknown', 'unknown', 'unclassified');
}

/** Strict chat routing: only positively classified chat is eligible; manual opt-in cannot bypass. */
export function isEligibleForChatRouting(
  classification: Pick<ModalityClassificationResult, 'chatEligibleByDefault'>,
  _manualOptIn = false,
): boolean {
  return classification.chatEligibleByDefault === true;
}

function hasPriority(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Deterministic Layer 3 comparator:
 * 1. Explicit user priority (lower wins) always takes precedence.
 * 2. On equal or unspecified priority, verified HTTP 200 history ranks ahead of unverified.
 * 3. Ties break deterministically by ASCII candidate ID ascending.
 */
export function compareModelHealthPriority(
  a: RankableModelCandidate,
  b: RankableModelCandidate,
): number {
  const aHas = hasPriority(a.priority);
  const bHas = hasPriority(b.priority);
  if (aHas && bHas && a.priority !== b.priority) {
    return (a.priority as number) - (b.priority as number);
  }
  if (aHas !== bHas) {
    return aHas ? -1 : 1;
  }
  const aVerified = a.verified === true;
  const bVerified = b.verified === true;
  if (aVerified !== bVerified) {
    return aVerified ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortByModelHealthPriority<T extends RankableModelCandidate>(
  candidates: readonly T[],
): T[] {
  return [...candidates].sort(compareModelHealthPriority);
}

export function isCooldownActive(
  record: { readonly cooldownUntilMs?: number | null | undefined },
  nowMs: number,
): boolean {
  return typeof record.cooldownUntilMs === 'number' && record.cooldownUntilMs > nowMs;
}

export function isHealthSelectable(
  record: { readonly cooldownUntilMs?: number | null | undefined } | undefined,
  nowMs: number,
): boolean {
  if (!record) return true;
  return !isCooldownActive(record, nowMs);
}

export function formatModelHealthBadge(
  record:
    | {
        readonly status: ModelHealthStatus;
        readonly cooldownUntilMs?: number | null | undefined;
      }
    | undefined,
  nowMs: number,
): ModelHealthBadge {
  if (!record) {
    return {
      status: 'unverified',
      label: BADGE_META.unverified.label,
      tone: BADGE_META.unverified.tone,
      coolingDown: false,
    };
  }
  const meta = BADGE_META[record.status];
  return {
    status: record.status,
    label: meta.label,
    tone: meta.tone,
    coolingDown: isCooldownActive(record, nowMs),
  };
}
