import type { SelfServiceDialect } from './self-service-dialect.ts';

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

export type ClassificationSource = 'provider' | 'heuristic' | 'unknown';

export type InvocationEndpoint = '/v1/chat/completions';

export interface ModelClassification {
  readonly modality: ModelModality;
  readonly subModality?: ModelSubModality;
  readonly inputModalities?: readonly string[];
  readonly outputModalities?: readonly string[];
  readonly supportedEndpoints: readonly InvocationEndpoint[];
  readonly classificationSource: ClassificationSource;
}

const CHAT_ENDPOINTS: readonly InvocationEndpoint[] = Object.freeze(['/v1/chat/completions']);
const NO_ENDPOINTS: readonly InvocationEndpoint[] = Object.freeze([]);
const KNOWN_MODALITIES = new Set<string>(MODEL_MODALITIES);

export function isModelModality(value: unknown): value is ModelModality {
  return typeof value === 'string' && KNOWN_MODALITIES.has(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeStringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim().toLowerCase();
    if (!normalized || normalized.length > 64 || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= 16) break;
  }
  return out.length > 0 ? Object.freeze(out) : undefined;
}

function parseModalityArrow(
  value: unknown,
): { readonly input?: readonly string[]; readonly output?: readonly string[] } | undefined {
  if (typeof value !== 'string') return undefined;
  const parts = value.split('->');
  if (parts.length !== 2) return undefined;
  const parseSide = (raw: string | undefined) => {
    if (!raw) return undefined;
    const items = raw
      .split(/[+,]/u)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0 && s.length <= 64);
    return items.length > 0 ? Object.freeze([...new Set(items)]) : undefined;
  };
  const input = parseSide(parts[0]);
  const output = parseSide(parts[1]);
  if (!input && !output) return undefined;
  return {
    ...(input ? { input } : {}),
    ...(output ? { output } : {}),
  };
}

function buildClassification(
  modality: ModelModality,
  classificationSource: ClassificationSource,
  options: {
    readonly subModality?: ModelSubModality;
    readonly inputModalities?: readonly string[];
    readonly outputModalities?: readonly string[];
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
  inputModalities: readonly string[] | undefined,
  outputModalities: readonly string[],
  source: ClassificationSource,
): ModelClassification {
  const outputs = new Set(outputModalities);
  const inputs = new Set(inputModalities ?? []);
  const io = {
    ...(inputModalities ? { inputModalities } : {}),
    outputModalities,
  };
  // Dual-output image/video models (e.g. ["image", "text"] or ["video", "text"]) are classified as
  // image/video so they are never blindly routed through text-only chat completions.
  if (outputs.has('video')) return buildClassification('video', source, io);
  if (outputs.has('image')) return buildClassification('image', source, io);
  if (outputs.has('embeddings') || outputs.has('embedding'))
    return buildClassification('embeddings', source, io);
  if (outputs.has('rerank') || outputs.has('reranker'))
    return buildClassification('rerank', source, io);
  if (outputs.has('moderation')) return buildClassification('moderation', source, io);
  if (outputs.has('decision') || outputs.has('decisions'))
    return buildClassification('moderation', source, { ...io, subModality: 'decision' });
  if (outputs.has('speech'))
    return buildClassification('audio', source, { ...io, subModality: 'speech' });
  if (outputs.has('transcription'))
    return buildClassification('audio', source, { ...io, subModality: 'transcription' });
  if (outputs.has('audio') && !outputs.has('text'))
    return buildClassification('audio', source, { ...io, subModality: 'speech' });
  if (outputs.has('text')) {
    if (inputs.size > 0 && inputs.has('audio') && !inputs.has('text')) {
      return buildClassification('audio', source, { ...io, subModality: 'transcription' });
    }
    return buildClassification('chat', source, io);
  }
  return buildClassification('unknown', 'unknown', io);
}

function classifyDeclaredLabel(
  raw: string,
  inputModalities?: readonly string[],
  outputModalities?: readonly string[],
): ModelClassification | undefined {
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
    value === 'llm' ||
    value === 'text' ||
    value === 'text-generation' ||
    value === 'chat-completion' ||
    value === 'chat-completions' ||
    value === 'image-text-to-text' ||
    value === 'video-text-to-text' ||
    value === 'audio-text-to-text' ||
    value === 'multimodal' ||
    value === 'vlm'
  ) {
    return buildClassification('chat', 'provider', {
      inputModalities: inputModalities ?? Object.freeze(['text']),
      outputModalities: outputModalities ?? Object.freeze(['text']),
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
      outputModalities: outputModalities ?? Object.freeze(['video']),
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
      outputModalities: outputModalities ?? Object.freeze(['image']),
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
      outputModalities: outputModalities ?? Object.freeze(['audio']),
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
      inputModalities: inputModalities ?? Object.freeze(['audio']),
      outputModalities: outputModalities ?? Object.freeze(['text']),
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
      outputModalities: outputModalities ?? Object.freeze(['embeddings']),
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
      outputModalities: outputModalities ?? Object.freeze(['rerank']),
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
      outputModalities: outputModalities ?? Object.freeze(['moderation']),
    });
  }
  if (value === 'decision' || value === 'decisions') {
    return buildClassification('moderation', 'provider', {
      ...io,
      subModality: 'decision',
      outputModalities: outputModalities ?? Object.freeze(['decisions']),
    });
  }
  return undefined;
}

function classifyFromEndpoints(endpoints: readonly string[]): ModelClassification | undefined {
  const normalized = endpoints.map((e) => e.trim().toLowerCase());
  const has = (pattern: RegExp) => normalized.some((e) => pattern.test(e));
  if (has(/(?:^|\/)videos?(?:\/|$)/u)) return buildClassification('video', 'provider');
  if (has(/(?:^|\/)images?(?:\/|$)/u)) return buildClassification('image', 'provider');
  if (has(/(?:^|\/)embeddings?(?:\/|$)/u)) return buildClassification('embeddings', 'provider');
  if (has(/(?:^|\/)rerank(?:er)?s?(?:\/|$)/u)) return buildClassification('rerank', 'provider');
  if (has(/(?:^|\/)moderations?(?:\/|$)/u)) return buildClassification('moderation', 'provider');
  if (has(/(?:^|\/)(?:speech|tts)(?:\/|$)/u))
    return buildClassification('audio', 'provider', { subModality: 'speech' });
  if (has(/(?:^|\/)(?:transcriptions?|translations?|stt|asr)(?:\/|$)/u))
    return buildClassification('audio', 'provider', { subModality: 'transcription' });
  if (has(/(?:^|\/)audio(?:\/|$)/u)) return buildClassification('audio', 'provider');
  if (has(/(?:^|\/)(?:chat(?:\/completions)?|openai|anthropic|gemini|messages)(?:\/|$)/u))
    return buildClassification('chat', 'provider', {
      inputModalities: Object.freeze(['text']),
      outputModalities: Object.freeze(['text']),
    });
  return undefined;
}

function classifyFromCapabilities(capabilities: unknown): ModelClassification | undefined {
  if (Array.isArray(capabilities)) {
    const list = normalizeStringList(capabilities);
    if (!list) return undefined;
    if (list.includes('video') || list.includes('video_generation'))
      return buildClassification('video', 'provider');
    if (list.includes('image_generation') || list.includes('text_to_image'))
      return buildClassification('image', 'provider');
    if (list.includes('embeddings') || list.includes('embedding'))
      return buildClassification('embeddings', 'provider');
    if (list.includes('rerank') || list.includes('reranker'))
      return buildClassification('rerank', 'provider');
    if (list.includes('moderation')) return buildClassification('moderation', 'provider');
    if (list.includes('tts') || list.includes('speech'))
      return buildClassification('audio', 'provider', { subModality: 'speech' });
    if (list.includes('transcription') || list.includes('stt') || list.includes('asr'))
      return buildClassification('audio', 'provider', { subModality: 'transcription' });
    if (
      list.includes('chat') ||
      list.includes('chat_completions') ||
      list.includes('completion_chat')
    )
      return buildClassification('chat', 'provider', {
        inputModalities: Object.freeze(['text']),
        outputModalities: Object.freeze(['text']),
      });
    return undefined;
  }
  const caps = asRecord(capabilities);
  if (!caps) return undefined;
  if (caps.video === true || caps.video_generation === true)
    return buildClassification('video', 'provider');
  if (caps.image === true || caps.image_generation === true)
    return buildClassification('image', 'provider');
  if (caps.embeddings === true || caps.embedding === true)
    return buildClassification('embeddings', 'provider');
  if (caps.rerank === true || caps.reranker === true)
    return buildClassification('rerank', 'provider');
  if (caps.moderation === true) return buildClassification('moderation', 'provider');
  if (caps.tts === true || caps.speech === true)
    return buildClassification('audio', 'provider', { subModality: 'speech' });
  if (caps.transcription === true || caps.asr === true || caps.stt === true)
    return buildClassification('audio', 'provider', { subModality: 'transcription' });
  if (caps.chat === true || caps.completion_chat === true || caps.chat_completions === true)
    return buildClassification('chat', 'provider', {
      inputModalities: Object.freeze(['text']),
      outputModalities: Object.freeze(['text']),
    });
  return undefined;
}

const GOOGLE_IMAGE_OUTPUT_ID =
  /(?:^|[^a-z])(?:image-generation|imagen)(?:[^a-z]|$)|-image(?:-preview|-exp|-lite|-flash|-pro|$)/iu;
const GOOGLE_TTS_OUTPUT_ID = /(?:^|[^a-z])tts(?:[^a-z]|$)/iu;
const GOOGLE_VIDEO_OUTPUT_ID = /(?:^|[^a-z])(?:veo|video)(?:[^a-z]|$)/iu;

function classifyDeclared(
  dialect: SelfServiceDialect,
  id: string,
  entry: Record<string, unknown>,
): ModelClassification | undefined {
  const arch = asRecord(entry.architecture);
  const arrow = parseModalityArrow(arch?.modality ?? entry.modality);
  const inputModalities =
    normalizeStringList(arch?.input_modalities) ??
    normalizeStringList(entry.input_modalities) ??
    arrow?.input;
  const outputModalities =
    normalizeStringList(arch?.output_modalities) ??
    normalizeStringList(entry.output_modalities) ??
    arrow?.output;

  if (outputModalities) {
    return classifyFromModalities(inputModalities, outputModalities, 'provider');
  }

  // Google AI Studio: supportedGenerationMethods
  if (dialect === 'google' && Array.isArray(entry.supportedGenerationMethods)) {
    const methods = new Set(
      entry.supportedGenerationMethods.filter((m): m is string => typeof m === 'string'),
    );
    if (methods.size > 0) {
      if (methods.has('generateVideos') || methods.has('predictLongRunning')) {
        return buildClassification('video', 'provider', {
          outputModalities: Object.freeze(['video']),
        });
      }
      if (methods.has('generateImage')) {
        return buildClassification('image', 'provider', {
          outputModalities: Object.freeze(['image']),
        });
      }
      if (methods.has('generateContent')) {
        if (GOOGLE_TTS_OUTPUT_ID.test(id)) {
          return buildClassification('audio', 'provider', {
            subModality: 'speech',
            outputModalities: Object.freeze(['audio']),
          });
        }
        if (GOOGLE_IMAGE_OUTPUT_ID.test(id)) {
          return buildClassification('image', 'provider', {
            outputModalities: Object.freeze(['image']),
          });
        }
        return buildClassification('chat', 'provider', {
          inputModalities: inputModalities ?? Object.freeze(['text']),
          outputModalities: Object.freeze(['text']),
        });
      }
      if (
        methods.has('embedContent') ||
        methods.has('batchEmbedContents') ||
        methods.has('embedText')
      ) {
        return buildClassification('embeddings', 'provider', {
          outputModalities: Object.freeze(['embeddings']),
        });
      }
      if (methods.has('predict')) {
        const modality: ModelModality = GOOGLE_VIDEO_OUTPUT_ID.test(id) ? 'video' : 'image';
        return buildClassification(modality, 'provider', {
          outputModalities: Object.freeze([modality]),
        });
      }
      return buildClassification('unknown', 'unknown');
    }
  }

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

  // Generic provider-declared type / kind / pipeline_tag / task string
  for (const field of [entry.type, entry.kind, entry.pipeline_tag, entry.task]) {
    if (typeof field === 'string') {
      const classified = classifyDeclaredLabel(field, inputModalities, outputModalities);
      if (classified) return classified;
    }
  }

  // Top-level modalities array (when provider gives e.g. modalities: ["image"] or ["text", "image"])
  const topModalities = normalizeStringList(entry.modalities);
  if (topModalities) {
    return classifyFromModalities(inputModalities, topModalities, 'provider');
  }

  const endpointList =
    normalizeStringList(entry.supported_endpoint_types) ?? normalizeStringList(entry.endpoints);
  if (endpointList) {
    const classified = classifyFromEndpoints(endpointList);
    if (classified) return classified;
  }

  if (entry.capabilities !== undefined) {
    const classified = classifyFromCapabilities(entry.capabilities);
    if (classified) return classified;
  }

  return undefined;
}

// Multimodal-input chat LLMs that must stay classified as chat despite containing "audio"/"omni"
const MULTIMODAL_CHAT_LLM =
  /(?:^|[/:_-])(?:gpt-4o(?:-mini)?-audio(?:-preview)?|qwen[0-9.]*-omni|kimi-audio)(?:$|[/:_-])/iu;

// Negative non-chat heuristics (ordered carefully so rerank precedes embeddings, moderation precedes llama/gemma, etc.)
const MODERATION_ID =
  /(?:^|[^a-z])(?:moderation|omni-moderation|llama-?guard|shieldgemma|safeguard|prompt-?guard|granite-?guardian|aegis(?:[-_a-z0-9]*)?guard)(?:[^a-z]|$)/iu;
const RERANK_ID = /(?:^|[^a-z])rerank(?:er|qa)?(?:[^a-z]|$)/iu;
const EMBEDDING_ID =
  /(?:^|[^a-z])(?:embed(?:ding|qa)?s?|voyage(?=$|-)|nomic-text|jina-v[0-9]|bge|e5|gte|mxbai-embed|nv-embed)(?:[^a-z]|$)/iu;
const VIDEO_ID =
  /(?:^|[^a-z])(?:sora|veo|kling|runway|wan(?=-?[0-9])|luma|hailuo|pika|seedance|cogvideo|hunyuan-video|mochi|vidu|pixverse|text-to-video|image-to-video|t2v|i2v|video-gen|video)(?:[^a-z]|$)/iu;
const IMAGE_ID =
  /(?:^|[^a-z])(?:dall-?e|gpt-image|chatgpt-image|imagen|flux|sdxl|sd3|stable-diffusion|diffusion|midjourney|ideogram|recraft|kolors|cogview|seedream|hidream|kandinsky|playground-v|text-to-image|image-to-image|image-gen|image-generation|t2i|i2i|inpaint|upscale)(?:[^a-z]|$)|-image(?:-preview|-exp|-lite|-flash|-pro|$)/iu;
const TRANSCRIPTION_ID =
  /(?:^|[^a-z])(?:whisper|transcrib(?:e|er|ing)|transcription|deepgram|parakeet|canary(?=-?[0-9])|asr|stt|speech-to-text|speech2text)(?:[^a-z]|$)/iu;
const SPEECH_ID =
  /(?:^|[^a-z])(?:tts|text-to-speech|suno|udio|kokoro|eleven(?=_)|elevenlabs|musicgen|lyria|chirp|cartesia|rime|orpheus|chatterbox|fish-speech|cosyvoice|playht|speechify|speech|music)(?:[^a-z]|$)/iu;
const REALTIME_AUDIO_ID = /(?:^|[^a-z])(?:realtime|audio)(?:[^a-z]|$)/iu;

// Positive LLM / chat model family heuristics (for providers that return bare { id } without metadata)
const CHAT_LLM_FAMILY =
  /(?:^|[/:_-])(?:gpt-(?:3\.5|4o?|5|oss)|chatgpt-4o|o[134](?=$|-)|claude|gemini|gemma|learnlm|llama|codellama|mistral|mixtral|codestral|pixtral|ministral|magistral|devstral|mathstral|qwen|qwq|qvq|deepseek|command|aya|phi-[1-9]|wizardlm|yi(?=-)|glm|chatglm|kimi|moonshot|minimax-m|abab|doubao|ernie|hunyuan|internlm|internvl|baichuan|grok|sonar|jamba|nemotron|granite|falcon|nova-(?:pro|lite|micro|premier)|titan-text|olmo|solar|hermes|dolphin|vicuna|starling|zephyr|starcoder|smollm|tinyllama|dbrx|arctic|palmyra|sealion|sea-lion|typhoon|longcat|aion|step-[1-9]|skywork|telechat|bailing|ling(?=-)|seed(?=-)|llava|molmo|smolvlm|mercury|inflection|reka|lfm|exaone|hyperclova|kanana|trinity|sarvam|bielik|eurollm|teuken|apertus|tulu|cogito|arcee|virtuoso|maestro|supernova|morph|relace|kat(?=-)|mimo|chat|instruct|coder|reasoner|thinking|llm|vlm)(?=$|[/:_.-]|[0-9])|(?:^|[-_/])(?:it|vl)(?=$|[-_/])/iu;

/** Deterministic classification from upstream model ID alone (cold cache or bare { id } provider). */
export function classifyModelId(id: string): ModelClassification {
  const value = id.trim();
  if (!value) return buildClassification('unknown', 'unknown');

  if (MULTIMODAL_CHAT_LLM.test(value)) {
    return buildClassification('chat', 'heuristic', {
      inputModalities: Object.freeze(['text', 'audio']),
      outputModalities: Object.freeze(['text']),
    });
  }
  if (MODERATION_ID.test(value)) {
    return buildClassification('moderation', 'heuristic', {
      outputModalities: Object.freeze(['moderation']),
    });
  }
  if (RERANK_ID.test(value)) {
    return buildClassification('rerank', 'heuristic', {
      outputModalities: Object.freeze(['rerank']),
    });
  }
  if (EMBEDDING_ID.test(value)) {
    return buildClassification('embeddings', 'heuristic', {
      outputModalities: Object.freeze(['embeddings']),
    });
  }
  if (VIDEO_ID.test(value)) {
    return buildClassification('video', 'heuristic', {
      outputModalities: Object.freeze(['video']),
    });
  }
  if (IMAGE_ID.test(value)) {
    return buildClassification('image', 'heuristic', {
      outputModalities: Object.freeze(['image']),
    });
  }
  if (TRANSCRIPTION_ID.test(value)) {
    return buildClassification('audio', 'heuristic', {
      subModality: 'transcription',
      inputModalities: Object.freeze(['audio']),
      outputModalities: Object.freeze(['text']),
    });
  }
  if (SPEECH_ID.test(value)) {
    return buildClassification('audio', 'heuristic', {
      subModality: 'speech',
      inputModalities: Object.freeze(['text']),
      outputModalities: Object.freeze(['audio']),
    });
  }
  if (REALTIME_AUDIO_ID.test(value)) {
    return buildClassification('audio', 'heuristic', {
      outputModalities: Object.freeze(['audio']),
    });
  }
  if (CHAT_LLM_FAMILY.test(value)) {
    return buildClassification('chat', 'heuristic', {
      inputModalities: Object.freeze(['text']),
      outputModalities: Object.freeze(['text']),
    });
  }
  return buildClassification('unknown', 'unknown');
}

/**
 * Classifies one provider catalog entry:
 * 1. Provider-declared capability fields (architecture, supportedGenerationMethods, task, type, etc.)
 * 2. Dual-output image/video models stay classified as image/video (non-routable in Chat)
 * 3. Deterministic ID heuristics (negative non-chat rules + positive LLM family rules)
 * 4. Explicit `unknown` fallback (never blindly classified as chat).
 */
export function classifyCatalogEntry(
  dialect: SelfServiceDialect,
  id: string,
  entry: Record<string, unknown>,
): ModelClassification {
  return classifyDeclared(dialect, id, entry) ?? classifyModelId(id);
}
