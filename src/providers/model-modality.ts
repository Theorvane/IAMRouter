import {
  classifyModelHealthModality,
  type HealthModelModality,
  isExcludedNonChatLiveModelId,
  normalizeCapabilityTokens,
} from '../routing/model-health-policy.ts';
import type { SelfServiceDialect } from './self-service-dialect.ts';

export { isExcludedNonChatLiveModelId };

export const MODEL_MODALITIES = [
  'chat',
  'image',
  'video',
  'audio',
  'embeddings',
  'rerank',
  'moderation',
  'unknown',
] as const;

export type ModelModality = (typeof MODEL_MODALITIES)[number];

export const MODEL_SUB_MODALITIES = ['speech', 'transcription', 'decision'] as const;

export type ModelSubModality = (typeof MODEL_SUB_MODALITIES)[number];

export const CANONICAL_IO_MODALITIES = [
  'text',
  'image',
  'video',
  'audio',
  'speech',
  'transcription',
  'embeddings',
  'rerank',
  'decisions',
  'moderation',
  'file',
] as const;

export type CanonicalIoModality = (typeof CANONICAL_IO_MODALITIES)[number];

export type ClassificationSource = 'provider' | 'heuristic' | 'unknown';

export type InvocationEndpoint = '/v1/chat/completions';

export interface ModelClassification {
  readonly googleInputOmitted?: true;
  readonly modality: ModelModality;
  readonly subModality?: ModelSubModality;
  readonly inputModalities?: readonly CanonicalIoModality[];
  readonly outputModalities?: readonly CanonicalIoModality[];
  readonly supportedEndpoints: readonly InvocationEndpoint[];
  readonly classificationSource: ClassificationSource;
}

export const ROUTER_PURPOSES = [
  'chat',
  'embeddings',
  'rerank',
  'image',
  'audio-stt',
  'audio-tts',
  'completion',
  'other',
] as const;

export type RouterPurpose = (typeof ROUTER_PURPOSES)[number];

/** Exact owner-approved provider-attested chat model IDs (e26038). No family allowlist. */
export const EXACT_PROVIDER_CHAT_MODEL_IDS = Object.freeze([
  'poolside/laguna-xs-2.1',
  'thinkingmachines/inkling-2-mini',
  'thinkingmachines/inkling-2-small',
  'nvidia/cosmos-reason2-8b',
] as const);

const EXACT_PROVIDER_CHAT_MODEL_ID_SET = new Set<string>(EXACT_PROVIDER_CHAT_MODEL_IDS);

export function isExactProviderChatModel(providerKind: string | undefined, id: string): boolean {
  return providerKind === 'nvidia' && EXACT_PROVIDER_CHAT_MODEL_ID_SET.has(id);
}

/** Maps the Phase 1 health taxonomy onto the legacy provider modality vocabulary. */
export function projectHealthModality(
  classification: Pick<ModelClassification, 'modality' | 'classificationSource' | 'subModality'>,
  modelId: string,
): HealthModelModality {
  if (classification.modality === 'chat') {
    if (isExcludedNonChatLiveModelId(modelId)) {
      const fine = classifyModelHealthModality(modelId).modality;
      return fine === 'chat' ? 'other' : fine;
    }
    if (classification.classificationSource === 'provider') return 'chat';
    const fine = classifyModelHealthModality(modelId).modality;
    return fine === 'chat' || fine === 'unknown' ? 'chat' : fine;
  }
  if (classification.modality === 'embeddings') return 'embeddings';
  if (classification.modality === 'rerank') return 'rerank';
  if (classification.modality === 'image') return 'image';
  if (classification.modality === 'audio') {
    if (classification.subModality === 'transcription') return 'audio-stt';
    if (classification.subModality === 'speech') return 'audio-tts';
    return 'other';
  }
  if (classification.modality === 'video' || classification.modality === 'moderation') {
    return 'other';
  }
  if (classification.classificationSource === 'provider') return 'other';
  return classifyModelHealthModality(modelId).modality;
}

export function routerPurposeFor(healthModality: HealthModelModality): RouterPurpose {
  return healthModality === 'unknown' ? 'other' : healthModality;
}

/**
 * Strict chat gate. Requires positive `chat` classification, a compatible fine label,
 * and no contrary output-generation evidence. Missing/unknown is never chat and the
 * legacy `chatOptIn` flag cannot bypass the gate.
 */
export function isModelChatEligible(
  classification: Pick<
    ModelClassification,
    'modality' | 'classificationSource' | 'subModality' | 'outputModalities'
  >,
  modelId: string,
  _chatOptIn = false,
): boolean {
  if (isExcludedNonChatLiveModelId(modelId)) return false;
  if (classification.modality !== 'chat') return false;
  if (isHardBlockedModality(classification)) return false;
  if (hasContraryOutputEvidence(classification.outputModalities)) return false;
  return projectHealthModality(classification, modelId) === 'chat';
}

function hasContraryOutputEvidence(
  outputModalities: readonly CanonicalIoModality[] | undefined,
): boolean {
  if (!outputModalities || outputModalities.length === 0) return false;
  return outputModalities.some((modality) => modality !== 'text');
}

/** Model-level compatibility only: account, IAM and runtime admission remain separate. */
export interface ModelExecutionEligibility {
  readonly liveEndpoint: InvocationEndpoint | '/v1/embeddings' | null;
  readonly canActivate: boolean;
  readonly requiresConfirmation: boolean;
  readonly routingEligibility: 'eligible' | 'model_disabled' | 'unsupported_modality';
}

export function modelExecutionEligibility(
  classification: Pick<ModelClassification, 'modality' | 'classificationSource'> &
    Partial<Pick<ModelClassification, 'subModality' | 'outputModalities'>>,
  enabled: boolean,
  modelId = '',
): ModelExecutionEligibility {
  const eligible = isModelChatEligible(classification, modelId);
  return Object.freeze({
    liveEndpoint: eligible ? '/v1/chat/completions' : null,
    canActivate: eligible,
    requiresConfirmation: false,
    routingEligibility: !eligible
      ? 'unsupported_modality'
      : enabled
        ? 'eligible'
        : 'model_disabled',
  });
}

const CHAT_ENDPOINTS: readonly InvocationEndpoint[] = Object.freeze(['/v1/chat/completions']);
const NO_ENDPOINTS: readonly InvocationEndpoint[] = Object.freeze([]);
const KNOWN_MODALITIES = new Set<string>(MODEL_MODALITIES);
const KNOWN_SUB_MODALITIES = new Set<string>(MODEL_SUB_MODALITIES);
const IO_MODALITY_MAP: ReadonlyMap<string, CanonicalIoModality> = new Map([
  ['text', 'text'],
  ['image', 'image'],
  ['images', 'image'],
  ['video', 'video'],
  ['videos', 'video'],
  ['audio', 'audio'],
  ['speech', 'speech'],
  ['tts', 'speech'],
  ['transcription', 'transcription'],
  ['transcriptions', 'transcription'],
  ['stt', 'transcription'],
  ['asr', 'transcription'],
  ['embedding', 'embeddings'],
  ['embeddings', 'embeddings'],
  ['rerank', 'rerank'],
  ['reranker', 'rerank'],
  ['reranking', 'rerank'],
  ['decision', 'decisions'],
  ['decisions', 'decisions'],
  ['moderation', 'moderation'],
  ['moderations', 'moderation'],
  ['file', 'file'],
  ['files', 'file'],
]);

export function isModelModality(value: unknown): value is ModelModality {
  return typeof value === 'string' && KNOWN_MODALITIES.has(value);
}

export function isModelSubModality(value: unknown): value is ModelSubModality {
  return typeof value === 'string' && KNOWN_SUB_MODALITIES.has(value);
}

/**
 * Deterministic tie-break rank for chat fallback ordering when explicit user priority is equal:
 * - `0`: provider-verified chat (`classificationSource === 'provider' && modality === 'chat'`)
 * - `1`: heuristic chat LLM (`classificationSource === 'heuristic' && modality === 'chat'`)
 * - `2`: unclassified / unknown (`modality === 'unknown'`)
 * - `3`: heuristic non-chat (`classificationSource === 'heuristic' && modality !== 'chat'`)
 */
export function chatFallbackTier(
  classification: Pick<ModelClassification, 'modality' | 'classificationSource'>,
): 0 | 1 | 2 | 3 {
  if (classification.modality === 'chat') {
    return classification.classificationSource === 'provider' ? 0 : 1;
  }
  if (classification.modality === 'unknown') return 2;
  return 3;
}

/** True when a model is not positively identified as a chat modality. */
export function isNonChatModality(modality: ModelModality): boolean {
  return modality !== 'chat';
}

/**
 * True ONLY when the provider explicitly declared a non-chat modality.
 * Provider-declared non-chat models are unconditionally refused and never overridable.
 */
export function isHardBlockedModality(
  classification: Pick<ModelClassification, 'modality' | 'classificationSource'>,
): boolean {
  return classification.classificationSource === 'provider' && classification.modality !== 'chat';
}

/**
 * Legacy helper retained for stored-contract compatibility. Strict chat gate has no
 * confirmation bypass: non-chat and unknown rows are always refused.
 */
export function requiresOperatorConfirmation(
  _classification: Pick<ModelClassification, 'modality' | 'classificationSource'>,
): boolean {
  return false;
}

/** True only for positively classified chat models; unknown and non-chat never execute. */
export function isChatExecutableModality(modality: ModelModality): boolean {
  return modality === 'chat';
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function sanitizeIoModality(raw: unknown): CanonicalIoModality | undefined {
  if (typeof raw !== 'string') return undefined;
  if (/[\p{Cc}\p{Cf}]/u.test(raw)) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 32) return undefined;
  return IO_MODALITY_MAP.get(normalized);
}

/**
 * Closed-set allow-list sanitizer for input/output modality lists.
 * Drops unknown labels, credentials, and control characters so arbitrary upstream
 * strings are never echoed in discovery, management APIs, or stored metadata.
 */
export function sanitizeIoModalityList(value: unknown): readonly CanonicalIoModality[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<CanonicalIoModality>();
  const out: CanonicalIoModality[] = [];
  for (const item of value) {
    const canonical = sanitizeIoModality(item);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out.length > 0 ? Object.freeze(out) : undefined;
}

/** Internal token normalizer for endpoints; never returned in API payloads. */
function normalizeInternalTokenList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || /[\p{Cc}\p{Cf}]/u.test(item)) continue;
    const normalized = item.trim().toLowerCase();
    if (!normalized || normalized.length > 64 || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= 32) break;
  }
  return out.length > 0 ? Object.freeze(out) : undefined;
}

export function parseModalityArrow(value: unknown):
  | {
      readonly input?: readonly CanonicalIoModality[];
      readonly output?: readonly CanonicalIoModality[];
      readonly unknownOutput: boolean;
    }
  | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) return undefined;
  const parts = value.split('->');
  if (parts.length !== 2) return undefined;
  const parseSide = (raw: string | undefined) => {
    if (!raw) return undefined;
    return sanitizeIoModalityList(raw.split(/[+,]/u));
  };
  const input = parseSide(parts[0]);
  const output = parseSide(parts[1]);
  const unknownOutput =
    parts[1]?.split(/[+,]/u).some((token) => !sanitizeIoModality(token)) ?? false;
  if (!input && !output && !unknownOutput) return undefined;
  return { unknownOutput, ...(input ? { input } : {}), ...(output ? { output } : {}) };
}

function buildClassification(
  modality: ModelModality,
  classificationSource: ClassificationSource,
  options: {
    readonly subModality?: ModelSubModality;
    readonly inputModalities?: readonly CanonicalIoModality[];
    readonly outputModalities?: readonly CanonicalIoModality[];
  } = {},
): ModelClassification {
  return Object.freeze({
    modality,
    ...(options.subModality !== undefined ? { subModality: options.subModality } : {}),
    ...(options.inputModalities !== undefined ? { inputModalities: options.inputModalities } : {}),
    ...(options.outputModalities !== undefined
      ? { outputModalities: options.outputModalities }
      : {}),
    supportedEndpoints: modality === 'chat' ? CHAT_ENDPOINTS : NO_ENDPOINTS,
    classificationSource,
  });
}

function classifyFromModalities(
  inputModalities: readonly CanonicalIoModality[] | undefined,
  outputModalities: readonly CanonicalIoModality[],
  source: ClassificationSource,
  options: {
    readonly modelId?: string | undefined;
    readonly audioInputIsTranscription?: boolean | undefined;
  } = {},
): ModelClassification {
  const outputs = new Set(outputModalities);
  const inputs = new Set(inputModalities ?? []);
  const io = {
    ...(inputModalities ? { inputModalities } : {}),
    outputModalities,
  };
  // Dual-output image/video/audio models are classified as generated media even when text is also advertised.
  if (outputs.has('video')) return buildClassification('video', source, io);
  if (outputs.has('image')) return buildClassification('image', source, io);
  if (outputs.has('embeddings')) return buildClassification('embeddings', source, io);
  if (outputs.has('rerank')) return buildClassification('rerank', source, io);
  if (outputs.has('moderation')) return buildClassification('moderation', source, io);
  if (outputs.has('decisions'))
    return buildClassification('moderation', source, { ...io, subModality: 'decision' });
  if (outputs.has('speech'))
    return buildClassification('audio', source, { ...io, subModality: 'speech' });
  if (outputs.has('transcription'))
    return buildClassification('audio', source, { ...io, subModality: 'transcription' });
  if (outputs.has('audio'))
    return buildClassification('audio', source, { ...io, subModality: 'speech' });
  if (outputs.has('text')) {
    // Any additional non-text output (for example "file") is contrary generation evidence.
    if (outputs.size > 1) return buildClassification('unknown', source, io);
    if (inputs.size > 0 && inputs.has('audio') && !inputs.has('text')) {
      const transcriptionId =
        options.audioInputIsTranscription === true ||
        (options.modelId !== undefined && TRANSCRIPTION_ID.test(options.modelId));
      if (transcriptionId)
        return buildClassification('audio', source, { ...io, subModality: 'transcription' });
    }
    return buildClassification('chat', source, io);
  }
  return buildClassification('unknown', source, io);
}

function classifyDeclaredLabel(
  raw: string,
  inputModalities?: readonly CanonicalIoModality[],
  outputModalities?: readonly CanonicalIoModality[],
): ModelClassification | undefined {
  if (/[\p{Cc}\p{Cf}]/u.test(raw)) return undefined;
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/gu, '-');
  if (!value) return undefined;
  const io = {
    ...(inputModalities ? { inputModalities } : {}),
    ...(outputModalities ? { outputModalities } : {}),
  };
  if (
    value === 'chat' ||
    value === 'chat-model' ||
    value === 'llm' ||
    value === 'language' ||
    value === 'language-model' ||
    value === 'text' ||
    value === 'text-generation' ||
    value === 'text-to-text' ||
    value === 'conversational' ||
    value === 'chat-completion' ||
    value === 'chat-completions' ||
    value === 'image-text-to-text' ||
    value === 'video-text-to-text' ||
    value === 'audio-text-to-text' ||
    value === 'multimodal' ||
    value === 'vlm'
  ) {
    return buildClassification('chat', 'provider', {
      inputModalities: inputModalities ?? Object.freeze(['text'] as const),
      outputModalities: outputModalities ?? Object.freeze(['text'] as const),
    });
  }
  if (
    value === 'video' ||
    value === 'video-generation' ||
    value === 'text-to-video' ||
    value === 'image-to-video'
  ) {
    return buildClassification('video', 'provider', {
      ...io,
      outputModalities: outputModalities ?? Object.freeze(['video'] as const),
    });
  }
  if (
    value === 'image' ||
    value === 'images' ||
    value === 'image-generation' ||
    value === 'text-to-image' ||
    value === 'image-to-image' ||
    value === 'diffusion'
  ) {
    return buildClassification('image', 'provider', {
      ...io,
      outputModalities: outputModalities ?? Object.freeze(['image'] as const),
    });
  }
  if (
    value === 'tts' ||
    value === 'speech' ||
    value === 'text-to-speech' ||
    value === 'text-to-audio' ||
    value === 'audio-generation' ||
    value === 'music'
  ) {
    return buildClassification('audio', 'provider', {
      ...io,
      subModality: 'speech',
      outputModalities: outputModalities ?? Object.freeze(['audio'] as const),
    });
  }
  if (
    value === 'asr' ||
    value === 'stt' ||
    value === 'transcription' ||
    value === 'transcriptions' ||
    value === 'speech-to-text' ||
    value === 'automatic-speech-recognition'
  ) {
    return buildClassification('audio', 'provider', {
      ...io,
      subModality: 'transcription',
      inputModalities: inputModalities ?? Object.freeze(['audio'] as const),
      outputModalities: outputModalities ?? Object.freeze(['text'] as const),
    });
  }
  if (value === 'audio') {
    return buildClassification('audio', 'provider', io);
  }
  if (
    value === 'embedding' ||
    value === 'embeddings' ||
    value === 'text-embedding' ||
    value === 'text-embeddings' ||
    value === 'feature-extraction'
  ) {
    return buildClassification('embeddings', 'provider', {
      ...io,
      outputModalities: outputModalities ?? Object.freeze(['embeddings'] as const),
    });
  }
  if (
    value === 'rerank' ||
    value === 'reranker' ||
    value === 'text-ranking' ||
    value === 'reranking'
  ) {
    return buildClassification('rerank', 'provider', {
      ...io,
      outputModalities: outputModalities ?? Object.freeze(['rerank'] as const),
    });
  }
  if (
    value === 'moderation' ||
    value === 'moderations' ||
    value === 'guard' ||
    value === 'safety' ||
    value === 'text-classification'
  ) {
    return buildClassification('moderation', 'provider', {
      ...io,
      outputModalities: outputModalities ?? Object.freeze(['moderation'] as const),
    });
  }
  // The provider schema has no dedicated completion or token-classification modality.
  if (
    value === 'completion' ||
    value === 'completions' ||
    value === 'text-completion' ||
    value === 'token-classification' ||
    value === 'ner' ||
    value === 'pii'
  ) {
    return buildClassification('unknown', 'provider', io);
  }
  if (value === 'decision' || value === 'decisions') {
    return buildClassification('moderation', 'provider', {
      ...io,
      subModality: 'decision',
      outputModalities: outputModalities ?? Object.freeze(['decisions'] as const),
    });
  }
  return undefined;
}

const CHAT_ENDPOINT =
  /^(?:openai|anthropic|gemini)$|(?:^|[/_-])(?:chat(?:[/_-]completions)?|messages)\/?$/u;

function classifyFromEndpoints(endpoints: readonly string[]): ModelClassification | undefined {
  const normalized = endpoints.map((e) => e.trim().toLowerCase());
  const has = (pattern: RegExp) => normalized.some((e) => pattern.test(e));
  if (has(/(?:^|[/_-])videos?(?:$|[/_-])|video[-_]?gen|text[-_]?to[-_]?video/u))
    return buildClassification('video', 'provider', {
      outputModalities: Object.freeze(['video'] as const),
    });
  if (has(/(?:^|[/_-])images?(?:$|[/_-])|image[-_]?gen|text[-_]?to[-_]?image|dall[-_]?e/u))
    return buildClassification('image', 'provider', {
      outputModalities: Object.freeze(['image'] as const),
    });
  if (has(/(?:^|[/_-])embed(?:ding)?s?(?:$|[/_-])/u))
    return buildClassification('embeddings', 'provider', {
      outputModalities: Object.freeze(['embeddings'] as const),
    });
  if (has(/(?:^|[/_-])rerank(?:er|ing)?s?(?:$|[/_-])/u))
    return buildClassification('rerank', 'provider', {
      outputModalities: Object.freeze(['rerank'] as const),
    });
  if (has(/(?:^|[/_-])moderations?(?:$|[/_-])/u))
    return buildClassification('moderation', 'provider', {
      outputModalities: Object.freeze(['moderation'] as const),
    });
  if (has(/(?:^|[/_-])(?:speech|tts)(?:$|[/_-])/u))
    return buildClassification('audio', 'provider', {
      subModality: 'speech',
      outputModalities: Object.freeze(['audio'] as const),
    });
  if (has(/(?:^|[/_-])(?:transcriptions?|translations?|stt|asr)(?:$|[/_-])/u))
    return buildClassification('audio', 'provider', {
      subModality: 'transcription',
      inputModalities: Object.freeze(['audio'] as const),
      outputModalities: Object.freeze(['text'] as const),
    });
  if (has(/(?:^|[/_-])audio(?:$|[/_-])/u))
    return buildClassification('audio', 'provider', {
      outputModalities: Object.freeze(['audio'] as const),
    });
  if (has(CHAT_ENDPOINT))
    return buildClassification('chat', 'provider', {
      inputModalities: Object.freeze(['text'] as const),
      outputModalities: Object.freeze(['text'] as const),
    });
  return undefined;
}

function classifyFromCapabilities(
  capabilities: unknown,
  id: string,
  inputOnly: readonly CanonicalIoModality[],
): ModelClassification | undefined {
  if (Array.isArray(capabilities)) {
    const list = normalizeCapabilityTokens(capabilities);
    if (list === 'overflow') return buildClassification('unknown', 'provider');
    if (!list) return undefined;
    const set = new Set(list);
    // Explicit non-chat generation capabilities win first.
    if (set.has('video_generation') || set.has('text_to_video'))
      return buildClassification('video', 'provider', {
        outputModalities: Object.freeze(['video'] as const),
      });
    if (set.has('image_generation') || set.has('text_to_image'))
      return buildClassification('image', 'provider', {
        outputModalities: Object.freeze(['image'] as const),
      });
    if (set.has('embeddings') || set.has('embedding'))
      return buildClassification('embeddings', 'provider', {
        outputModalities: Object.freeze(['embeddings'] as const),
      });
    if (set.has('rerank') || set.has('reranker'))
      return buildClassification('rerank', 'provider', {
        outputModalities: Object.freeze(['rerank'] as const),
      });
    if (set.has('moderation'))
      return buildClassification('moderation', 'provider', {
        outputModalities: Object.freeze(['moderation'] as const),
      });
    if (
      set.has('audio_generation') ||
      set.has('text_to_audio') ||
      set.has('tts') ||
      set.has('speech')
    )
      return buildClassification('audio', 'provider', {
        subModality: 'speech',
        outputModalities: Object.freeze(['audio'] as const),
      });
    if (set.has('transcription') || set.has('stt') || set.has('asr'))
      return buildClassification('audio', 'provider', {
        subModality: 'transcription',
        inputModalities: Object.freeze(['audio'] as const),
        outputModalities: Object.freeze(['text'] as const),
      });
    // Explicit chat wins over input media capabilities such as image/video/vision/audio.
    if (
      set.has('chat') ||
      set.has('chat_completions') ||
      set.has('completion_chat') ||
      set.has('text_generation')
    ) {
      const inputs: CanonicalIoModality[] = ['text'];
      if (set.has('image') || set.has('vision')) inputs.push('image');
      if (set.has('video')) inputs.push('video');
      if (set.has('audio')) inputs.push('audio');
      return buildClassification('chat', 'provider', {
        inputModalities: Object.freeze(inputs),
        outputModalities: Object.freeze(['text'] as const),
      });
    }
    if (set.has('video') && !inputOnly.includes('video'))
      return buildClassification('video', 'provider', {
        outputModalities: Object.freeze(['video'] as const),
      });
    if (set.has('image') && !inputOnly.includes('image'))
      return buildClassification('image', 'provider', {
        outputModalities: Object.freeze(['image'] as const),
      });
    if (set.has('audio') && !inputOnly.includes('audio'))
      return buildClassification('audio', 'provider', {
        outputModalities: Object.freeze(['audio'] as const),
      });
    return undefined;
  }

  const caps = asRecord(capabilities);
  if (!caps) return undefined;
  // Explicit non-chat generation capabilities win first.
  if (caps.video_generation === true || caps.text_to_video === true)
    return buildClassification('video', 'provider', {
      outputModalities: Object.freeze(['video'] as const),
    });
  if (caps.image_generation === true || caps.text_to_image === true)
    return buildClassification('image', 'provider', {
      outputModalities: Object.freeze(['image'] as const),
    });
  if (caps.embeddings === true || caps.embedding === true)
    return buildClassification('embeddings', 'provider', {
      outputModalities: Object.freeze(['embeddings'] as const),
    });
  if (caps.rerank === true || caps.reranker === true)
    return buildClassification('rerank', 'provider', {
      outputModalities: Object.freeze(['rerank'] as const),
    });
  if (caps.moderation === true)
    return buildClassification('moderation', 'provider', {
      outputModalities: Object.freeze(['moderation'] as const),
    });
  if (
    caps.audio_generation === true ||
    caps.text_to_audio === true ||
    caps.tts === true ||
    caps.speech === true
  )
    return buildClassification('audio', 'provider', {
      subModality: 'speech',
      outputModalities: Object.freeze(['audio'] as const),
    });
  if (caps.transcription === true || caps.asr === true || caps.stt === true)
    return buildClassification('audio', 'provider', {
      subModality: 'transcription',
      inputModalities: Object.freeze(['audio'] as const),
      outputModalities: Object.freeze(['text'] as const),
    });

  const chatDisabled =
    caps.chat === false || caps.completion_chat === false || caps.chat_completions === false;
  if (chatDisabled) {
    // Provider explicitly marked chat unsupported: classify non-chat modality if recognizable,
    // and mark classificationSource as 'provider' so it is never treated as chat or overridable.
    const nonChat = classifyNonChatModelId(id);
    return nonChat
      ? buildClassification(nonChat.modality, 'provider', {
          ...(nonChat.subModality !== undefined ? { subModality: nonChat.subModality } : {}),
          ...(nonChat.inputModalities !== undefined
            ? { inputModalities: nonChat.inputModalities }
            : {}),
          ...(nonChat.outputModalities !== undefined
            ? { outputModalities: nonChat.outputModalities }
            : {}),
        })
      : buildClassification('unknown', 'provider');
  }

  // Explicit chat wins over input media capabilities such as image/video/vision/audio.
  if (
    caps.chat === true ||
    caps.completion_chat === true ||
    caps.chat_completions === true ||
    caps.text_generation === true
  ) {
    const inputs: CanonicalIoModality[] = ['text'];
    if (caps.image === true || caps.vision === true) inputs.push('image');
    if (caps.video === true) inputs.push('video');
    if (caps.audio === true) inputs.push('audio');
    return buildClassification('chat', 'provider', {
      inputModalities: Object.freeze(inputs),
      outputModalities: Object.freeze(['text'] as const),
    });
  }

  if (caps.video === true && !inputOnly.includes('video'))
    return buildClassification('video', 'provider', {
      outputModalities: Object.freeze(['video'] as const),
    });
  if (caps.image === true && !inputOnly.includes('image'))
    return buildClassification('image', 'provider', {
      outputModalities: Object.freeze(['image'] as const),
    });
  if (caps.audio === true && !inputOnly.includes('audio'))
    return buildClassification('audio', 'provider', {
      outputModalities: Object.freeze(['audio'] as const),
    });
  return undefined;
}

const GOOGLE_IMAGE_OUTPUT_ID =
  /(?:^|[^a-z])(?:imagen|image(?!-(?:to-)?text(?=$|[^a-z])))(?:[^a-z]|$)/iu;
const GOOGLE_TTS_OUTPUT_ID = /(?:^|[^a-z])tts(?:[^a-z]|$)/iu;
const GOOGLE_VIDEO_OUTPUT_ID = /(?:^|[^a-z])(?:veo|video)(?:[^a-z]|$)/iu;

function classifyDeclared(
  dialect: SelfServiceDialect,
  id: string,
  entry: Record<string, unknown>,
): ModelClassification | undefined {
  const arch = asRecord(entry.architecture);
  const modalitiesObj = asRecord(entry.modalities);
  const arrow = parseModalityArrow(arch?.modality ?? entry.modality);
  const explicitInput =
    sanitizeIoModalityList(arch?.input_modalities) ??
    sanitizeIoModalityList(entry.input_modalities) ??
    sanitizeIoModalityList(modalitiesObj?.input);
  const declaredOutputs = [arch?.output_modalities, entry.output_modalities, modalitiesObj?.output]
    .filter(Array.isArray)
    .flat();
  const inputModalities = explicitInput ?? arrow?.input;
  const outputModalities = sanitizeIoModalityList([...declaredOutputs, ...(arrow?.output ?? [])]);
  const arrowOnly =
    explicitInput === undefined && declaredOutputs.length === 0 && arrow !== undefined;
  const endpointList =
    normalizeInternalTokenList(entry.supported_endpoint_types) ??
    normalizeInternalTokenList(entry.endpoints);

  const inputOnly =
    outputModalities?.length === 1 && outputModalities[0] === 'text' ? (inputModalities ?? []) : [];
  const capability = classifyFromCapabilities(entry.capabilities, id, inputOnly);
  if (capability && capability.modality !== 'chat') return capability;

  let label: ModelClassification | undefined;
  for (const field of [
    entry.type,
    entry.model_type,
    entry.kind,
    entry.pipeline_tag,
    entry.task,
    asRecord(entry.task)?.name,
  ]) {
    if (typeof field !== 'string') continue;
    const classified = classifyDeclaredLabel(field, inputModalities, outputModalities);
    if (classified && classified.modality !== 'chat') return classified;
    label ??= classified;
  }

  const endpoint = endpointList && classifyFromEndpoints(endpointList);
  if (endpointList && !endpointList.some((token) => CHAT_ENDPOINT.test(token))) {
    return endpoint ?? buildClassification('unknown', 'provider');
  }

  // Preserve contrary evidence without exposing arbitrary output labels.
  const unknownOutput =
    arrow?.unknownOutput || declaredOutputs.some((token) => !sanitizeIoModality(token));
  const output =
    outputModalities &&
    classifyFromModalities(inputModalities, outputModalities, 'provider', {
      modelId: id,
      audioInputIsTranscription: arrowOnly,
    });
  if (output && output.modality !== 'chat') return output;
  if (unknownOutput)
    return buildClassification('unknown', 'provider', {
      ...(inputModalities ? { inputModalities } : {}),
      ...(outputModalities ? { outputModalities } : {}),
    });

  // Top-level modalities array: unambiguously non-chat only when 'text' is absent
  // (e.g. ["image"] or ["embeddings"]). Flat arrays containing 'text' alongside media
  // (such as ["text", "image"] on vision LLMs like gpt-4o) are ambiguous between input and output,
  // so fall through to endpoints, capabilities, or ID heuristics rather than hard-blocking as image.
  const topModalities = sanitizeIoModalityList(entry.modalities);
  if (topModalities && !topModalities.includes('text')) {
    return classifyFromModalities(inputModalities, topModalities, 'provider', {
      modelId: id,
      audioInputIsTranscription: false,
    });
  }

  // Google AI Studio: supportedGenerationMethods
  if (dialect === 'google' && Array.isArray(entry.supportedGenerationMethods)) {
    const methods = new Set(
      entry.supportedGenerationMethods.filter((m): m is string => typeof m === 'string'),
    );
    if (methods.size > 0) {
      if (methods.has('generateVideos') || methods.has('predictLongRunning')) {
        return buildClassification('video', 'provider', {
          outputModalities: Object.freeze(['video'] as const),
        });
      }
      if (methods.has('generateImage')) {
        return buildClassification('image', 'provider', {
          outputModalities: Object.freeze(['image'] as const),
        });
      }
      if (methods.has('generateContent')) {
        if (GOOGLE_TTS_OUTPUT_ID.test(id)) {
          return buildClassification('audio', 'provider', {
            subModality: 'speech',
            outputModalities: Object.freeze(['audio'] as const),
          });
        }
        if (GOOGLE_IMAGE_OUTPUT_ID.test(id)) {
          return buildClassification('image', 'provider', {
            outputModalities: Object.freeze(['image'] as const),
          });
        }
        const chat = buildClassification('chat', 'provider', {
          inputModalities: inputModalities ?? Object.freeze(['text'] as const),
          outputModalities: Object.freeze(['text'] as const),
        });
        // An empty or malformed declaration is still a declaration.
        const omitted =
          arch?.input_modalities === undefined &&
          entry.input_modalities === undefined &&
          entry.modalities === undefined &&
          arch?.modality === undefined &&
          entry.modality === undefined;
        return omitted ? Object.freeze({ ...chat, googleInputOmitted: true as const }) : chat;
      }
      if (
        methods.has('embedContent') ||
        methods.has('batchEmbedContents') ||
        methods.has('embedText')
      ) {
        return buildClassification('embeddings', 'provider', {
          outputModalities: Object.freeze(['embeddings'] as const),
        });
      }
      if (methods.has('predict')) {
        const modality: ModelModality = GOOGLE_VIDEO_OUTPUT_ID.test(id) ? 'video' : 'image';
        return buildClassification(modality, 'provider', {
          outputModalities: Object.freeze([modality] as const),
        });
      }
      return buildClassification('unknown', 'unknown');
    }
  }

  if (output) return output;

  // Cloudflare Workers AI: task.name
  if (dialect === 'cloudflare') {
    const taskName = asRecord(entry.task)?.name;
    if (typeof taskName === 'string' && taskName.trim()) {
      return (
        classifyDeclaredLabel(taskName, inputModalities, outputModalities) ??
        buildClassification('unknown', 'unknown')
      );
    }
  }

  return label ?? endpoint ?? capability;
}

// Multimodal-input chat LLMs that must stay classified as chat despite containing "audio"/"omni"
const MULTIMODAL_CHAT_LLM =
  /(?:^|[/:_-])(?:gpt-(?:4o(?:-mini)?-)?audio(?:-preview|-mini)?|qwen[0-9.]*-(?:omni|audio)|kimi-audio|voxtral)(?:$|[/:_-])/iu;

// Negative non-chat heuristics (ordered carefully so rerank precedes embeddings, moderation precedes llama/gemma, video precedes image)
const MODERATION_ID =
  /(?:^|[^a-z])(?:moderation|omni-moderation|llama-?guard|nemoguard|safety[-_]?guard|shieldgemma|prompt-?guard|granite-?guardian|aegis(?:[-_a-z0-9]*)?guard)(?:[^a-z]|$)/iu;
const DECISION_ID = /(?:^|[^a-z])(?:decision|decider)(?:[^a-z]|$)/iu;
const RERANK_ID = /(?:^|[^a-z])rerank(?:er|qa)?(?:[^a-z]|$)/iu;
const EMBEDDING_ID =
  /(?:^|[^a-z])(?:embed(?:ding|qa)?s?|voyage(?=$|-)|nomic-text|jina-v[0-9]|bge|e5|gte|mxbai-embed|nv-embed|nvclip)(?:[^a-z]|$)/iu;
const VIDEO_ID =
  /(?:^|[^a-z])(?:sora|veo|kling|runway|wan(?=-?[0-9])|luma|hailuo|pika|seedance|cogvideo|hunyuan-video|mochi|vidu|pixverse|text-to-video|image-to-video|t2v|i2v|video-gen|video)(?:[^a-z]|$)/iu;
const IMAGE_ID =
  /(?:^|[^a-z])(?:dall-?e|gpt-image|chatgpt-image|imagen|flux|sdxl|sd3|stable-diffusion|diffusion|midjourney|ideogram|recraft|kolors|cogview|seedream|hidream|kandinsky|playground-v|text-to-image|image-to-image|image-gen|image-generation|t2i|i2i|inpaint|upscale|image(?!-(?:to-)?text(?=$|[^a-z])))(?:[^a-z]|$)/iu;
const NANO_BANANA_IMAGE_LEAF = /(?:^|[^a-z])nano-banana(?:[^a-z]|$)/iu;

function finalSlashLeaf(value: string): string {
  const slash = value.lastIndexOf('/');
  return slash >= 0 ? value.slice(slash + 1) : value;
}
const TRANSCRIPTION_ID =
  /(?:^|[^a-z])(?:whisper|transcrib(?:e|er|ing)|transcription|deepgram|parakeet|canary(?=-?[0-9])|asr|stt|speech-to-text|speech2text)(?:[^a-z]|$)/iu;
const SPEECH_ID =
  /(?:^|[^a-z])(?:tts|text-to-speech|suno|udio|kokoro|eleven(?=_)|elevenlabs|musicgen|lyria|chirp|cartesia|rime|orpheus|chatterbox|fish-speech|cosyvoice|playht|speechify|speech|music)(?:[^a-z]|$)/iu;
const REALTIME_AUDIO_ID = /(?:^|[^a-z])(?:realtime|audio)(?:[^a-z]|$)/iu;

// Positive LLM / chat model family heuristics (for providers that return bare { id } without metadata)
const CHAT_LLM_FAMILY =
  /(?:^|[/:_-])(?:gpt-(?:3\.5|35|[4-9]o?|oss)|chatgpt-4o|o[1345](?=$|[-.])|codex|claude|gemini|gemma|codegemma|learnlm|llama|codellama|mistral|mixtral|codestral|pixtral|ministral|magistral|devstral|mathstral|qwen|qwq|qvq|deepseek|command|aya|phi-?[1-9]|wizardlm|yi(?=-)|glm|chatglm|kimi|moonshot|minimax(?=$|[-/])|abab|doubao|ernie|hunyuan|internlm|internvl|baichuan|grok|sonar|jamba|nemotron|granite|falcon|nova-(?:pro|lite|micro|premier)|titan-text|olmo|solar|hermes|dolphin|vicuna|starling|zephyr|smollm|tinyllama|dbrx|arctic|palmyra|sealion|sea-lion|typhoon|longcat|aion|step-[1-9]|skywork|telechat|bailing|ling(?=-)|seed(?=-)|llava|molmo|smolvlm|mercury|inflection|reka|lfm|exaone|hyperclova|kanana|trinity|sarvam|bielik|eurollm|teuken|apertus|tulu|cogito|arcee|virtuoso|maestro|supernova|morph|relace|kat(?=-)|mimo|compound|allam|r1(?=$|[-_])|mai-ds|openchat|intellect-[1-9]|chat|instruct|coder|reasoner|thinking|llm|vlm)(?=$|[/:_.-]|[0-9])|(?:^|[-_/])(?:it|vl)(?=$|[-_/])/iu;

function classifyNonChatModelId(value: string): ModelClassification | undefined {
  if (DECISION_ID.test(value)) {
    return buildClassification('moderation', 'heuristic', {
      subModality: 'decision',
      outputModalities: Object.freeze(['decisions'] as const),
    });
  }
  if (MODERATION_ID.test(value)) {
    return buildClassification('moderation', 'heuristic', {
      outputModalities: Object.freeze(['moderation'] as const),
    });
  }
  if (RERANK_ID.test(value)) {
    return buildClassification('rerank', 'heuristic', {
      outputModalities: Object.freeze(['rerank'] as const),
    });
  }
  if (EMBEDDING_ID.test(value)) {
    return buildClassification('embeddings', 'heuristic', {
      outputModalities: Object.freeze(['embeddings'] as const),
    });
  }
  if (VIDEO_ID.test(value)) {
    return buildClassification('video', 'heuristic', {
      outputModalities: Object.freeze(['video'] as const),
    });
  }
  if (IMAGE_ID.test(value) || NANO_BANANA_IMAGE_LEAF.test(finalSlashLeaf(value))) {
    return buildClassification('image', 'heuristic', {
      outputModalities: Object.freeze(['image'] as const),
    });
  }
  if (TRANSCRIPTION_ID.test(value)) {
    return buildClassification('audio', 'heuristic', {
      subModality: 'transcription',
      inputModalities: Object.freeze(['audio'] as const),
      outputModalities: Object.freeze(['text'] as const),
    });
  }
  if (SPEECH_ID.test(value)) {
    return buildClassification('audio', 'heuristic', {
      subModality: 'speech',
      inputModalities: Object.freeze(['text'] as const),
      outputModalities: Object.freeze(['audio'] as const),
    });
  }
  if (REALTIME_AUDIO_ID.test(value)) {
    return buildClassification('audio', 'heuristic', {
      outputModalities: Object.freeze(['audio'] as const),
    });
  }
  return undefined;
}

/** Deterministic classification from upstream model ID and optional provider kind. */
export function classifyModelId(id: string, providerKind?: string): ModelClassification {
  const value = id.trim();
  if (!value) return buildClassification('unknown', 'unknown');
  if (isExcludedNonChatLiveModelId(value)) {
    const excludedNonChat = classifyNonChatModelId(value);
    if (excludedNonChat) return excludedNonChat;
    return buildClassification('unknown', 'heuristic');
  }

  // Phase 1 specialized other/completion heuristics precede legacy chat guesses.
  // IDs representable in the legacy taxonomy keep that modality; the fine health
  // label is recomputed from the ID when projected.
  const specialized = classifyModelHealthModality(value);
  if (specialized.modality === 'other' || specialized.modality === 'completion') {
    const legacyNonChat = classifyNonChatModelId(value);
    if (legacyNonChat) return legacyNonChat;
    return buildClassification('unknown', 'heuristic');
  }
  if (MULTIMODAL_CHAT_LLM.test(value)) {
    return buildClassification('chat', 'heuristic', {
      inputModalities: Object.freeze(['text', 'audio'] as const),
      outputModalities: Object.freeze(['text'] as const),
    });
  }
  const nonChat = classifyNonChatModelId(value);
  if (nonChat) return nonChat;
  if (isExactProviderChatModel(providerKind, value)) {
    return buildClassification('chat', 'provider', {
      inputModalities: Object.freeze(['text'] as const),
      outputModalities: Object.freeze(['text'] as const),
    });
  }
  if (CHAT_LLM_FAMILY.test(value)) {
    return buildClassification('chat', 'heuristic', {
      inputModalities: Object.freeze(['text'] as const),
      outputModalities: Object.freeze(['text'] as const),
    });
  }
  return buildClassification('unknown', 'unknown');
}

/**
 * Applies exact provider+ID chat evidence only when no authoritative provider declaration
 * and no negative classifier evidence exists. Provider exclusions always win.
 */
export function applyProviderChatEvidence(
  classification: ModelClassification,
  providerKind: string | undefined,
  id: string,
): ModelClassification {
  if (!isExactProviderChatModel(providerKind, id)) return classification;
  if (classification.modality === 'chat') return classification;
  if (classification.classificationSource === 'provider') return classification;
  if (classification.modality !== 'unknown') return classification;
  if (classification.outputModalities?.some((modality) => modality !== 'text'))
    return classification;
  if (classifyNonChatModelId(id)) return classification;
  return buildClassification('chat', 'provider', {
    inputModalities: Object.freeze(['text'] as const),
    outputModalities: Object.freeze(['text'] as const),
  });
}

/**
 * Classifies one provider catalog entry:
 * 1. Provider-declared capability fields (architecture, supportedGenerationMethods, task, type, etc.)
 * 2. Dual-output image/video models stay classified as image/video (non-routable in Chat)
 * 3. Deterministic ID heuristics (negative non-chat rules + exact provider evidence + LLM families)
 * 4. Explicit `unknown` fallback (never blindly classified as chat).
 */
export function classifyCatalogEntry(
  dialect: SelfServiceDialect,
  id: string,
  entry: Record<string, unknown>,
  providerKind?: string,
): ModelClassification {
  const classification = classifyDeclared(dialect, id, entry) ?? classifyModelId(id, providerKind);
  if (classification.modality === 'chat' && isExcludedNonChatLiveModelId(id))
    return classifyModelId(id, providerKind);
  if (classification.modality !== 'chat' || !deniesImageInput(entry)) return classification;
  // Explicit denial outranks synthesized Google defaults and heuristic chat fallbacks.
  return buildClassification('chat', 'provider', {
    inputModalities: Object.freeze(
      classification.inputModalities?.filter((token) => token !== 'image') ?? ['text'],
    ),
    outputModalities: classification.outputModalities ?? Object.freeze(['text'] as const),
  });
}

export function deniesImageInput(entry: Record<string, unknown>): boolean {
  const capabilities = asRecord(entry.capabilities);
  return ['vision', 'image', 'image_input', 'supports_vision', 'supports_image_input'].some(
    (key) => capabilities?.[key] === false || entry[key] === false,
  );
}
