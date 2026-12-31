import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import {
  chatFallbackTier,
  classifyCatalogEntry,
  classifyModelId,
  isExcludedNonChatLiveModelId,
  isModelChatEligible,
} from '../src/providers/model-modality.ts';
import { classifyModelHealthModality } from '../src/routing/model-health-policy.ts';

test('OpenRouter provider-declared modalities classify chat, dual-output image/video, embeddings, audio, rerank, and moderation', () => {
  const parsed = parseModelCatalog('openrouter', {
    data: [
      {
        id: 'openai/gpt-4o',
        architecture: {
          modality: 'text+image->text',
          input_modalities: ['text', 'image'],
          output_modalities: ['text'],
        },
      },
      {
        id: 'google/gemini-2.5-flash-image',
        architecture: {
          modality: 'text+image->text+image',
          input_modalities: ['text', 'image'],
          output_modalities: ['image', 'text'],
        },
      },
      {
        id: 'google/veo-3-preview',
        architecture: {
          modality: 'text->video',
          input_modalities: ['text'],
          output_modalities: ['video', 'text'],
        },
      },
      {
        id: 'openai/text-embedding-3-large',
        architecture: {
          input_modalities: ['text'],
          output_modalities: ['embeddings'],
        },
      },
      {
        id: 'openai/whisper-large-v3',
        architecture: {
          input_modalities: ['audio'],
          output_modalities: ['text'],
        },
      },
      {
        id: 'vendor/tts-voice',
        architecture: {
          input_modalities: ['text'],
          output_modalities: ['audio'],
        },
      },
      {
        id: 'cohere/rerank-v3.5',
        architecture: {
          input_modalities: ['text'],
          output_modalities: ['rerank'],
        },
      },
      {
        id: 'meta/custom-guard',
        architecture: {
          input_modalities: ['text'],
          output_modalities: ['moderation'],
        },
      },
      {
        id: 'vendor/obscure-declared-llm',
        architecture: {
          input_modalities: ['text'],
          output_modalities: ['text'],
        },
      },
    ],
  });
  assert.ok(parsed);
  const byId = new Map(parsed.models.map((entry) => [entry.id, entry]));

  assert.deepEqual(byId.get('openai/gpt-4o'), {
    id: 'openai/gpt-4o',
    modality: 'chat',
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    supportedEndpoints: ['/v1/chat/completions'],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('google/gemini-2.5-flash-image'), {
    id: 'google/gemini-2.5-flash-image',
    chat: false,
    modality: 'image',
    inputModalities: ['text', 'image'],
    outputModalities: ['image', 'text'],
    supportedEndpoints: [],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('google/veo-3-preview'), {
    id: 'google/veo-3-preview',
    chat: false,
    modality: 'video',
    inputModalities: ['text'],
    outputModalities: ['video', 'text'],
    supportedEndpoints: [],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('openai/text-embedding-3-large'), {
    id: 'openai/text-embedding-3-large',
    chat: false,
    modality: 'embeddings',
    inputModalities: ['text'],
    outputModalities: ['embeddings'],
    supportedEndpoints: [],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('openai/whisper-large-v3'), {
    id: 'openai/whisper-large-v3',
    chat: false,
    modality: 'audio',
    subModality: 'transcription',
    inputModalities: ['audio'],
    outputModalities: ['text'],
    supportedEndpoints: [],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('vendor/tts-voice'), {
    id: 'vendor/tts-voice',
    chat: false,
    modality: 'audio',
    subModality: 'speech',
    inputModalities: ['text'],
    outputModalities: ['audio'],
    supportedEndpoints: [],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('cohere/rerank-v3.5'), {
    id: 'cohere/rerank-v3.5',
    chat: false,
    modality: 'rerank',
    inputModalities: ['text'],
    outputModalities: ['rerank'],
    supportedEndpoints: [],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('meta/custom-guard'), {
    id: 'meta/custom-guard',
    chat: false,
    modality: 'moderation',
    inputModalities: ['text'],
    outputModalities: ['moderation'],
    supportedEndpoints: [],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('vendor/obscure-declared-llm'), {
    id: 'vendor/obscure-declared-llm',
    modality: 'chat',
    inputModalities: ['text'],
    outputModalities: ['text'],
    supportedEndpoints: ['/v1/chat/completions'],
    classificationSource: 'provider',
  });
});

test('Google supportedGenerationMethods and Cloudflare task.name classify accurately', () => {
  const google = parseModelCatalog('google', {
    models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
      {
        name: 'models/gemini-2.5-flash-preview-tts',
        supportedGenerationMethods: ['generateContent'],
      },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/imagen-3.0-generate-002', supportedGenerationMethods: ['predict'] },
      { name: 'models/veo-2.0-generate-001', supportedGenerationMethods: ['predictLongRunning'] },
    ],
  });
  assert.ok(google);
  const gById = new Map(google.models.map((entry) => [entry.id, entry]));
  assert.equal(gById.get('gemini-2.5-flash')?.modality, 'chat');
  assert.equal(gById.get('gemini-2.5-flash')?.chat, undefined);
  assert.equal(gById.get('gemini-2.5-flash-image')?.modality, 'image');
  assert.equal(gById.get('gemini-2.5-flash-image')?.chat, false);
  assert.equal(gById.get('gemini-2.5-flash-preview-tts')?.modality, 'audio');
  assert.equal(gById.get('gemini-2.5-flash-preview-tts')?.subModality, 'speech');
  assert.equal(gById.get('text-embedding-004')?.modality, 'embeddings');
  assert.equal(gById.get('imagen-3.0-generate-002')?.modality, 'image');
  assert.equal(gById.get('veo-2.0-generate-001')?.modality, 'video');

  const cf = parseModelCatalog('cloudflare', {
    result: [
      { name: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', task: { name: 'Text Generation' } },
      { name: '@cf/black-forest-labs/flux-1-schnell', task: { name: 'Text-to-Image' } },
      { name: '@cf/baai/bge-large-en-v1.5', task: { name: 'Text Embeddings' } },
      { name: '@cf/openai/whisper-large-v3-turbo', task: { name: 'Automatic Speech Recognition' } },
      { name: '@cf/myshell-ai/melotts', task: { name: 'Text-to-Speech' } },
      { name: '@cf/baai/bge-reranker-base', task: { name: 'Text Classification' } },
    ],
  });
  assert.ok(cf);
  const cfById = new Map(cf.models.map((entry) => [entry.id, entry]));
  assert.equal(cfById.get('@cf/meta/llama-3.3-70b-instruct-fp8-fast')?.modality, 'chat');
  assert.equal(cfById.get('@cf/black-forest-labs/flux-1-schnell')?.modality, 'image');
  assert.equal(cfById.get('@cf/baai/bge-large-en-v1.5')?.modality, 'embeddings');
  assert.equal(cfById.get('@cf/openai/whisper-large-v3-turbo')?.modality, 'audio');
  assert.equal(cfById.get('@cf/openai/whisper-large-v3-turbo')?.subModality, 'transcription');
  assert.equal(cfById.get('@cf/myshell-ai/melotts')?.modality, 'audio');
  assert.equal(cfById.get('@cf/myshell-ai/melotts')?.subModality, 'speech');
  assert.equal(cfById.get('@cf/baai/bge-reranker-base')?.modality, 'moderation');
});

test('OpenAI-compatible structured fields (type, kind, capabilities, pipeline_tag, supported_endpoint_types) are honored', () => {
  const parsed = parseModelCatalog('openai', {
    data: [
      { id: 'siliconflow/custom-a', type: 'text' },
      { id: 'siliconflow/custom-b', type: 'image' },
      { id: 'siliconflow/custom-c', type: 'video' },
      { id: 'siliconflow/custom-d', type: 'embedding' },
      { id: 'siliconflow/custom-e', type: 'reranker' },
      { id: 'hf/custom-f', pipeline_tag: 'text-generation' },
      { id: 'hf/custom-g', pipeline_tag: 'text-to-image' },
      { id: 'hf/custom-h', pipeline_tag: 'automatic-speech-recognition' },
      { id: 'gateway/custom-i', supported_endpoint_types: ['embeddings'] },
      { id: 'gateway/custom-j', capabilities: { chat: true } },
      { id: 'gateway/custom-k', kind: 'moderation' },
    ],
  });
  assert.ok(parsed);
  const byId = new Map(parsed.models.map((entry) => [entry.id, entry]));
  assert.equal(byId.get('siliconflow/custom-a')?.modality, 'chat');
  assert.equal(byId.get('siliconflow/custom-a')?.classificationSource, 'provider');
  assert.equal(byId.get('siliconflow/custom-b')?.modality, 'image');
  assert.equal(byId.get('siliconflow/custom-c')?.modality, 'video');
  assert.equal(byId.get('siliconflow/custom-d')?.modality, 'embeddings');
  assert.equal(byId.get('siliconflow/custom-e')?.modality, 'rerank');
  assert.equal(byId.get('hf/custom-f')?.modality, 'chat');
  assert.equal(byId.get('hf/custom-g')?.modality, 'image');
  assert.equal(byId.get('hf/custom-h')?.modality, 'audio');
  assert.equal(byId.get('hf/custom-h')?.subModality, 'transcription');
  assert.equal(byId.get('gateway/custom-i')?.modality, 'embeddings');
  assert.equal(byId.get('gateway/custom-j')?.modality, 'chat');
  assert.equal(byId.get('gateway/custom-k')?.modality, 'moderation');
});

test('bare-ID heuristics classify LLM families, multimodal-input LLMs, non-chat models, and explicit unknown', () => {
  // Chat LLMs including NVIDIA/OpenAI/Anthropic/Google/Qwen/DeepSeek & multimodal-input LLMs
  for (const id of [
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-4o-audio-preview',
    'gpt-4o-mini-audio-preview',
    'o3-mini',
    'claude-3-7-sonnet-20250219',
    'meta/llama-3.3-70b-instruct',
    'nvidia/llama-3.1-nemotron-70b-instruct',
    'deepseek-ai/deepseek-r1',
    'qwen/qwen2.5-vl-72b-instruct',
    'qwen/qwen2.5-omni-7b',
    'mistralai/pixtral-large-2411',
    'google/gemma-3-27b-it',
    'zhipu/glm-4.5',
    'moonshotai/kimi-k2-instruct',
    'typhoon-v2.5',
    'command-a',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'chat', `${id} should classify as chat`);
    assert.equal(result.classificationSource, 'heuristic', id);
    assert.deepEqual(result.supportedEndpoints, ['/v1/chat/completions'], id);
  }

  // Video generation models
  for (const id of [
    'sora-2',
    'kling-v2',
    'wan-2.1',
    'runway-gen4',
    'luma-ray-2',
    'veo-2.0',
    'minimax-hailuo-02',
    'hunyuan-video',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'video', `${id} should classify as video`);
    assert.equal(result.classificationSource, 'heuristic', id);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }

  // Image generation models
  for (const id of [
    'dall-e-3',
    'gpt-image-1',
    'gemini-2.5-flash-image',
    'imagen-3.0-generate-002',
    'flux-1-schnell',
    'sdxl-turbo',
    'midjourney-v6',
    'ideogram-v3',
    'recraft-v3',
    'stabilityai/stable-diffusion-3.5-large',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'image', `${id} should classify as image`);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }

  // Audio (speech, transcription, realtime)
  for (const [id, sub] of [
    ['tts-1-hd', 'speech'],
    ['gpt-4o-mini-tts', 'speech'],
    ['suno-v4', 'speech'],
    ['kokoro-82m', 'speech'],
    ['eleven_multilingual_v2', 'speech'],
    ['whisper-1', 'transcription'],
    ['gpt-4o-transcribe', 'transcription'],
    ['gpt-realtime', undefined],
    ['gpt-4o-realtime-preview', undefined],
  ] as const) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'audio', `${id} should classify as audio`);
    if (sub !== undefined) assert.equal(result.subModality, sub, id);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }

  // Embeddings
  for (const id of [
    'text-embedding-3-small',
    'voyage-3',
    'nomic-text-v1.5',
    'jina-v3',
    'baai/bge-m3',
    'intfloat/multilingual-e5-large',
    'nvidia/nv-embedqa-e5-v5',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'embeddings', `${id} should classify as embeddings`);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }

  // Rerank
  for (const id of [
    'cohere/rerank-v3.5',
    'baai/bge-reranker-v2-m3',
    'nvidia/nv-rerankqa-mistral',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'rerank', `${id} should classify as rerank`);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }

  // Moderation
  for (const id of [
    'omni-moderation-latest',
    'meta-llama/llama-guard-3-8b',
    'google/shieldgemma-9b',
    'ibm/granite-guardian-3.1-8b',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'moderation', `${id} should classify as moderation`);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }

  // Explicit unknown — NEVER blindly classified as chat
  for (const id of [
    'opaque-model-xyz',
    'acme/internal-v2',
    'custom-001',
    'ok',
    'my-finetune:latest',
    'support-assistant-v3',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'unknown', `${id} should classify as unknown`);
    assert.equal(result.classificationSource, 'unknown', id);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }
});

test('chatFallbackTier prefers provider-verified chat over heuristic chat over unknown defaults and unclassifies specialized completion/other IDs', () => {
  assert.equal(classifyModelId('bigcode/starcoder2-15b').modality, 'unknown');
  assert.equal(classifyModelId('bigcode/starcoder2-15b').classificationSource, 'heuristic');
  assert.equal(classifyModelId('fastino/gliner2-pii').modality, 'unknown');
  assert.equal(classifyModelId('fastino/gliner2-pii').classificationSource, 'heuristic');
  assert.equal(classifyModelId('bigcode/starcoder2-15b-instruct').modality, 'unknown');
  assert.equal(
    classifyModelId('bigcode/starcoder2-15b-instruct').classificationSource,
    'heuristic',
  );
  assert.equal(classifyModelId('gpt-3.5-turbo-instruct').modality, 'unknown');
  assert.equal(chatFallbackTier({ modality: 'chat', classificationSource: 'provider' }), 0);
  assert.equal(chatFallbackTier({ modality: 'chat', classificationSource: 'heuristic' }), 1);
  assert.equal(chatFallbackTier({ modality: 'unknown', classificationSource: 'unknown' }), 2);
  assert.equal(chatFallbackTier({ modality: 'embeddings', classificationSource: 'heuristic' }), 3);
});

test('P2-1: base-recognized image models never regress to chat and provider metadata precedence holds', () => {
  // Image models that must classify as image (never chat)
  for (const id of [
    'Qwen/Qwen-Image-Edit',
    'Qwen/Qwen-Image-Edit-2509',
    'qwen-image-plus',
    'qwen-image-max',
    'grok-2-image-1212',
    'tencent/hunyuan-image-3',
    'longcat-image-edit',
    'gpt-5-image-mini',
    'gpt-5.4-image-2',
    'gemini-3.1-flash-image-001',
  ]) {
    const bare = classifyModelId(id);
    assert.equal(bare.modality, 'image', `${id} must classify as image`);
    assert.deepEqual(bare.supportedEndpoints, [], id);
  }

  // Google dialect with generateContent must still classify gemini-3.1-flash-image-001 as image
  const googleImg = classifyCatalogEntry('google', 'gemini-3.1-flash-image-001', {
    name: 'models/gemini-3.1-flash-image-001',
    supportedGenerationMethods: ['generateContent'],
  });
  assert.equal(googleImg.modality, 'image');
  assert.equal(googleImg.classificationSource, 'provider');

  // supported_endpoint_types with image-generation wins over openai
  const epBoth = classifyCatalogEntry('openai', 'vendor/dual-ep', {
    id: 'vendor/dual-ep',
    supported_endpoint_types: ['image-generation', 'openai'],
  });
  assert.equal(epBoth.modality, 'image');
  assert.equal(epBoth.classificationSource, 'provider');

  const epSingle = classifyCatalogEntry('openai', 'qwen-image-edit', {
    id: 'qwen-image-edit',
    supported_endpoint_types: ['image-generation'],
  });
  assert.equal(epSingle.modality, 'image');
  assert.equal(epSingle.classificationSource, 'provider');

  // Object-form modalities: { input, output }
  const objMod = classifyCatalogEntry('openai', 'vendor/llama-paint', {
    id: 'vendor/llama-paint',
    modalities: { input: ['text'], output: ['image'] },
  });
  assert.equal(objMod.modality, 'image');
  assert.equal(objMod.classificationSource, 'provider');
  assert.deepEqual(objMod.inputModalities, ['text']);
  assert.deepEqual(objMod.outputModalities, ['image']);

  // capabilities: { completion_chat: false } must NOT classify as chat and is provider-declared hard-blocked
  const disabledChat = classifyCatalogEntry('openai', 'mistral-x', {
    id: 'mistral-x',
    capabilities: { completion_chat: false },
  });
  assert.notEqual(disabledChat.modality, 'chat');
  assert.equal(disabledChat.classificationSource, 'provider');

  // Ambiguous flat modalities: ["text", "image"] on vision LLM gpt-4o must NOT hard-block as image
  const flatVision = classifyCatalogEntry('openai', 'gpt-4o', {
    id: 'gpt-4o',
    modalities: ['text', 'image'],
  });
  assert.equal(flatVision.modality, 'chat');

  // Explicit chat flag wins over input media capabilities
  const capObj = classifyCatalogEntry('openai', 'gpt-4o', {
    id: 'gpt-4o',
    capabilities: { chat: true, image: true },
  });
  assert.equal(capObj.modality, 'chat');
  assert.equal(capObj.classificationSource, 'provider');
  assert.deepEqual(capObj.inputModalities, ['text', 'image']);

  const capArr = classifyCatalogEntry('openai', 'gemini-3-flash', {
    id: 'gemini-3-flash',
    capabilities: ['chat', 'video', 'vision'],
  });
  assert.equal(capArr.modality, 'chat');
  assert.equal(capArr.classificationSource, 'provider');
  assert.deepEqual(capArr.inputModalities, ['text', 'image', 'video']);

  // type: "language" and model_type: "chat" on opaque IDs
  const langType = classifyCatalogEntry('openai', 'opaque-001', {
    id: 'opaque-001',
    type: 'language',
  });
  assert.equal(langType.modality, 'chat');
  assert.equal(langType.classificationSource, 'provider');

  const modelType = classifyCatalogEntry('openai', 'opaque-002', {
    id: 'opaque-002',
    model_type: 'chat',
  });
  assert.equal(modelType.modality, 'chat');
  assert.equal(modelType.classificationSource, 'provider');
});

test('P1-2: chat-style model IDs classify as chat without false non-chat blocks', () => {
  for (const id of [
    'gpt-35-turbo',
    'groq/compound',
    'phi4',
    'mistralai/voxtral-small-24b-2507',
    'gpt-audio',
    'gpt-6',
    'o5-mini',
    'codex-mini-latest',
    'allam-2-7b',
    'perplexity/r1-1776',
    'microsoft/mai-ds-r1',
    'minimax/minimax-01',
    'openchat-3.5',
    'prime-intellect/intellect-3',
    'google/codegemma-7b',
    'qwen2-audio-7b-instruct',
  ]) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'chat', `${id} should classify as chat`);
    assert.deepEqual(result.supportedEndpoints, ['/v1/chat/completions'], id);
  }
});

test('specialist non-chat catalog IDs stay visible but are excluded from default chat eligibility', () => {
  const cases: readonly [string, string, string | undefined][] = [
    ['nvidia/nvclip', 'embeddings', undefined],
    ['nvidia/riva-translate-4b-instruct-v2', 'unknown', undefined],
    ['nvidia/llama-3.1-nemoguard-8b-topic-control', 'moderation', undefined],
    ['nvidia/llama-3.1-nemotron-safety-guard-8b-v3', 'moderation', undefined],
    ['nvidia/nemotron-3.5-decision-8b', 'moderation', 'decision'],
    ['nvidia/ising-calibration-1.5-31b', 'unknown', undefined],
    ['perplexity-ai/pplx-decider-v1.3', 'moderation', 'decision'],
  ];
  const catalog = parseModelCatalog('openai', {
    data: cases.map(([id]) => ({ id })),
  });
  assert.ok(catalog);
  assert.equal(catalog.skipped, 0);
  const byId = new Map(catalog.models.map((entry) => [entry.id, entry]));
  for (const [id, expectedModality, expectedSubModality] of cases) {
    const entry = byId.get(id);
    assert.ok(entry, `${id} must remain visible in discovery`);
    assert.equal(entry.modality, expectedModality, id);
    assert.equal(entry.subModality, expectedSubModality, id);
    assert.equal(entry.classificationSource, 'heuristic', id);
    assert.equal(entry.chat, false, id);
    assert.deepEqual(entry.supportedEndpoints, [], id);
    assert.equal(isModelChatEligible(entry, id), false, id);
    assert.equal(isModelChatEligible(entry, id, true), false, id);
  }

  for (const id of [
    'meta/llama-3.3-70b-instruct',
    'google/gemma-3-12b-it',
    'nvidia/nemotron-ultra-253b-instruct',
    'openai/gpt-4o-mini',
  ]) {
    const classification = classifyModelId(id);
    assert.equal(classification.modality, 'chat', id);
    assert.equal(isModelChatEligible(classification, id), true, id);
  }
  const reasoning = classifyModelId('nvidia/cosmos-reason2-8b');
  assert.equal(reasoning.modality, 'unknown');
  assert.equal(isModelChatEligible(reasoning, 'nvidia/cosmos-reason2-8b'), false);
});

test('owner e26038: exact NVIDIA provider+ID chat evidence only for four approved models', () => {
  const approved = [
    'poolside/laguna-xs-2.1',
    'thinkingmachines/inkling-2-mini',
    'thinkingmachines/inkling-2-small',
    'nvidia/cosmos-reason2-8b',
  ] as const;
  for (const id of approved) {
    const classification = classifyModelId(id, 'nvidia');
    assert.equal(classification.modality, 'chat', id);
    assert.equal(classification.classificationSource, 'provider', id);
    assert.deepEqual(classification.outputModalities, ['text'], id);
    assert.equal(isModelChatEligible(classification, id), true, id);
    // Same ID under a non-NVIDIA provider stays unclassified and is never chat-eligible.
    for (const provider of ['openai', 'groq', 'anthropic'] as const) {
      const other = classifyModelId(id, provider);
      assert.equal(other.modality, 'unknown', `${provider}:${id}`);
      assert.equal(isModelChatEligible(other, id), false, `${provider}:${id}`);
    }
    assert.equal(isModelChatEligible(classifyModelId(id), id), false, id);
    // Authoritative provider exclusion still wins over the exact evidence.
    const excluded = classifyCatalogEntry(
      'openai',
      id,
      { id, capabilities: { chat: false } },
      'nvidia',
    );
    assert.notEqual(excluded.modality, 'chat', id);
    assert.equal(isModelChatEligible(excluded, id), false, id);
    // Declared non-chat output also wins over the exact evidence.
    const declared = classifyCatalogEntry(
      'openai',
      id,
      { id, architecture: { output_modalities: ['image'] } },
      'nvidia',
    );
    assert.equal(declared.modality, 'image', id);
    assert.equal(isModelChatEligible(declared, id), false, id);
  }
  // No broad NVIDIA family allowlist: other bare NVIDIA IDs remain unknown.
  for (const id of [
    'nvidia/unknown-custom-model',
    'nvidia/llama-3.1-nemoguard-8b-topic-control',
    'poolside/laguna-s-2.1',
    'thinkingmachines/inkling-9-large',
  ]) {
    const classification = classifyModelId(id, 'nvidia');
    assert.notEqual(classification.modality, 'chat', id);
    assert.equal(isModelChatEligible(classification, id), false, id);
  }
});

test('live non-chat Google/Mistral IDs are excluded before provider trust and family matches', () => {
  const liveNonChat = [
    ['google', 'gemini-live-1'],
    ['google', 'gemini-live-duplex-1'],
    ['google', 'gemini-nano-banana-2.1'],
    ['google', 'gemini-nano-banana-3'],
    ['google', 'gemini-transcribe-1'],
    ['google', 'lyria-3.5'],
    ['google', 'lyria-3-clip-preview'],
    ['google', 'lyria-3-pro-preview'],
    ['google', 'lyria-4'],
    ['mistral', 'voxtral-small-2507'],
    ['mistral', 'voxtral-small-latest'],
  ] as const;
  for (const [provider, id] of liveNonChat) {
    assert.equal(isExcludedNonChatLiveModelId(id), true, id);
    for (const variant of [`google/${id}`, `models/${id}`, `mistralai/${id}`]) {
      assert.equal(isExcludedNonChatLiveModelId(variant), true, variant);
      const classification = classifyModelId(variant, provider);
      assert.notEqual(classification.modality, 'chat', variant);
      assert.equal(
        isModelChatEligible(
          { modality: 'chat', classificationSource: 'provider', outputModalities: ['text'] },
          variant,
        ),
        false,
        variant,
      );
    }

    const bare = classifyModelId(id, provider);
    assert.notEqual(bare.modality, 'chat', id);
    assert.equal(isModelChatEligible(bare, id), false, id);
    assert.equal(isModelChatEligible(bare, id, true), false, id);

    const catalogEntry =
      provider === 'google'
        ? {
            name: `models/${id}`,
            supportedGenerationMethods: ['generateContent'],
          }
        : { id, capabilities: { chat: true } };
    const catalog = classifyCatalogEntry(
      provider === 'google' ? 'google' : 'openai',
      id,
      catalogEntry,
      provider,
    );
    assert.notEqual(catalog.modality, 'chat', `${provider}:${id} catalog`);
    assert.equal(isModelChatEligible(catalog, id), false, `${provider}:${id} catalog`);

    for (const classificationSource of ['heuristic', 'provider'] as const) {
      for (const outputModalities of [undefined, ['text'] as const]) {
        const stale = {
          modality: 'chat' as const,
          classificationSource,
          ...(outputModalities === undefined ? {} : { outputModalities }),
        };
        assert.equal(
          isModelChatEligible(stale, id),
          false,
          `${classificationSource}:${id}:${outputModalities}`,
        );
      }
    }
  }

  for (const id of ['gemini-live-preview', 'gemini-nano-banana-pro', 'lyria-next']) {
    assert.equal(isExcludedNonChatLiveModelId(id), true, id);
    assert.notEqual(classifyModelId(id).modality, 'chat', id);
    assert.equal(
      isModelChatEligible({ modality: 'chat', classificationSource: 'provider' }, id),
      false,
      id,
    );
  }

  for (const id of ['acme/lyrian-chat', 'gemini-lively-chat']) {
    assert.equal(isExcludedNonChatLiveModelId(id), false, id);
    for (const classification of [
      classifyModelId(id, 'openai'),
      classifyCatalogEntry('openai', id, {
        id,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      }),
    ]) {
      assert.equal(classification.modality, 'chat', id);
      assert.equal(isModelChatEligible(classification, id), true, id);
    }
  }

  for (const id of ['voxtral-small-latest', 'acme/voxtral-small-latest']) {
    assert.equal(isExcludedNonChatLiveModelId(id), true, id);
    for (const provider of ['google', 'mistral', 'openai'] as const) {
      const classification = classifyModelId(id, provider);
      assert.notEqual(classification.modality, 'chat', `${provider}:${id}`);
      assert.equal(
        isModelChatEligible(
          { modality: 'chat', classificationSource: 'provider', outputModalities: ['text'] },
          id,
        ),
        false,
        `${provider}:${id}`,
      );
      const catalog = classifyCatalogEntry(
        'openai',
        id,
        { id, capabilities: { chat: true } },
        provider,
      );
      assert.notEqual(catalog.modality, 'chat', `${provider}:${id} catalog`);
      assert.equal(isModelChatEligible(catalog, id), false, `${provider}:${id} catalog`);
    }
  }

  for (const [id, output, expected] of [
    ['gemini-live-1', ['audio'], 'audio'],
    ['gemini-nano-banana-3', ['image'], 'image'],
    ['gemini-transcribe-1', ['embeddings'], 'embeddings'],
  ] as const) {
    const providerObservation = classifyCatalogEntry(
      'google',
      id,
      { name: `models/${id}`, architecture: { output_modalities: [...output] } },
      'google',
    );
    assert.equal(providerObservation.modality, expected, id);
    assert.equal(providerObservation.classificationSource, 'provider', id);
    assert.deepEqual(providerObservation.outputModalities, [...output], id);
    assert.equal(isModelChatEligible(providerObservation, id), false, id);
  }

  for (const [provider, id] of [
    ['google', 'gemini-2.5-flash'],
    ['google', 'gemini-3.5-flash'],
    ['google', 'gemini-4-argon'],
    ['mistral', 'mistral-large-latest'],
    ['openai', 'gpt-4o'],
    ['mistral', 'mistralai/voxtral-small-24b-2507'],
  ] as const) {
    assert.equal(isExcludedNonChatLiveModelId(id), false, id);
    const classification = classifyModelId(id, provider);
    assert.equal(classification.modality, 'chat', id);
    assert.equal(isModelChatEligible(classification, id), true, id);
  }
  for (const id of [
    'poolside/laguna-xs-2.1',
    'thinkingmachines/inkling-2-mini',
    'thinkingmachines/inkling-2-small',
    'nvidia/cosmos-reason2-8b',
  ]) {
    assert.equal(isExcludedNonChatLiveModelId(id), false, id);
    const classification = classifyModelId(id, 'nvidia');
    assert.equal(classification.modality, 'chat', id);
    assert.equal(isModelChatEligible(classification, id), true, id);
  }
});

test('live non-chat leaks from router/custom-1 and FIM completion are excluded before provider trust', () => {
  const liveNonChat = [
    ['openai', 'meta-llama/llama-prompt-guard-2-22m'],
    ['openai', 'meta-llama/llama-prompt-guard-2-86m'],
    ['openai', 'openai/gpt-oss-safeguard-20b'],
    ['openai', 'nano-banana-pro-preview'],
    ['google', 'gemini-3.5-transcribe'],
    ['google', 'gemini-2.5-computer-use-preview-10-2025'],
    ['openai', 'deep-research-preview-04-2026'],
    ['openai', 'deep-research-max-preview-04-2026'],
    ['google', 'gemini-robotics-er-2-preview'],
    ['mistral', 'mistral-code-fim-latest'],
  ] as const;
  for (const [provider, id] of liveNonChat) {
    assert.equal(isExcludedNonChatLiveModelId(id), true, id);
    const lastSlash = id.lastIndexOf('/');
    const bare = lastSlash >= 0 ? id.slice(lastSlash + 1) : id;
    for (const variant of [id, `models/${id}`, `acme/${bare}`]) {
      assert.equal(isExcludedNonChatLiveModelId(variant), true, variant);
      const classification = classifyModelId(variant, provider);
      assert.notEqual(classification.modality, 'chat', variant);
      assert.equal(
        isModelChatEligible(
          { modality: 'chat', classificationSource: 'provider', outputModalities: ['text'] },
          variant,
        ),
        false,
        variant,
      );
    }
    const bareClassification = classifyModelId(id, provider);
    assert.notEqual(bareClassification.modality, 'chat', id);
    assert.equal(isModelChatEligible(bareClassification, id), false, id);
    assert.equal(isModelChatEligible(bareClassification, id, true), false, id);
    const catalog = classifyCatalogEntry(
      provider === 'google' ? 'google' : 'openai',
      id,
      provider === 'google'
        ? {
            name: `models/${id}`,
            supportedGenerationMethods: ['generateContent'],
            architecture: {
              input_modalities: ['text'],
              output_modalities: ['text'],
            },
          }
        : {
            id,
            capabilities: { chat: true },
            architecture: {
              input_modalities: ['text'],
              output_modalities: ['text'],
            },
          },
      provider,
    );
    assert.notEqual(catalog.modality, 'chat', `${provider}:${id} catalog`);
    assert.equal(isModelChatEligible(catalog, id), false, `${provider}:${id} catalog`);
  }

  for (const [provider, id] of [
    ['openai', 'openai/gpt-oss-20b'],
    ['openai', 'openai/gpt-oss-120b'],
    ['openai', 'meta/llama-3.3-70b-instruct'],
    ['openai', 'allam-2-7b'],
    ['openai', 'deepseek-v4.1-flash'],
    ['openai', 'mistral-large-latest'],
    ['openai', 'codestral-latest'],
    ['openai', 'acme/lyrian-chat'],
    ['google', 'gemini-2.5-flash'],
    ['google', 'gemini-2.5-pro'],
    ['google', 'gemini-3.5-flash'],
    ['google', 'gemini-lively-chat'],
  ] as const) {
    assert.equal(isExcludedNonChatLiveModelId(id), false, id);
    const classification = classifyModelId(id, provider);
    assert.equal(classification.modality, 'chat', id);
    assert.equal(isModelChatEligible(classification, id), true, id);
  }

  // Delimited family controls: exact prefix before a boundary only.
  for (const id of [
    'nano-banana-pro-preview',
    'nano-banana-2',
    'gemini-nano-banana-3',
    'llama-prompt-guard-2-22m',
    'gpt-oss-safeguard-20b',
    'deep-research-preview-04-2026',
    'gemini-9-transcribe',
    'gemini-9-computer-use-preview',
    'gemini-robotics-er-2-preview',
    'mistral-code-fim-latest',
  ]) {
    assert.equal(isExcludedNonChatLiveModelId(id), true, id);
  }
  for (const id of [
    'nano-banana-chat-test',
    'my-nano-banana-chat',
    'plain-nano-banana-chat-model',
    'not-llama-prompt-guard-chat',
  ]) {
    assert.equal(isExcludedNonChatLiveModelId(id), false, id);
  }
});

test('nano-banana image heuristics match only the final slash leaf, never namespace prefixes', () => {
  for (const id of ['nano-banana/gpt-4o', 'gemini-nano-banana/gpt-4o', 'acme/nano-banana/gpt-4o']) {
    assert.equal(isExcludedNonChatLiveModelId(id), false, id);
    assert.equal(classifyModelHealthModality(id).modality, 'chat', `health:${id}`);
    const classified = classifyModelId(id);
    assert.equal(classified.modality, 'chat', `modality:${id}`);
    assert.equal(classified.classificationSource, 'heuristic', id);
    assert.equal(classifyCatalogEntry('openai', id, { id }).modality, 'chat', `catalog:${id}`);
    assert.equal(isModelChatEligible(classified, id), true, id);
  }
  for (const id of [
    'nano-banana-pro-preview',
    'nano-banana-2',
    'gemini-nano-banana-2.1',
    'gemini-nano-banana-3',
    'acme/nano-banana-pro-preview',
  ]) {
    assert.equal(isExcludedNonChatLiveModelId(id), true, id);
    assert.equal(classifyModelHealthModality(id).modality, 'image', `health:${id}`);
    const classified = classifyModelId(id);
    assert.equal(classified.modality, 'image', `modality:${id}`);
    assert.equal(classifyCatalogEntry('openai', id, { id }).modality, 'image', `catalog:${id}`);
    assert.equal(isModelChatEligible(classified, id), false, id);
  }
});

test('strict chat gate rejects unknown, heuristic non-chat, and contrary output evidence; chatOptIn cannot bypass', () => {
  for (const id of ['opaque-model-xyz', 'custom-private-v1', 'nvidia/ising-calibration-1.5-31b']) {
    const classification = classifyModelId(id);
    assert.equal(isModelChatEligible(classification, id), false, id);
    assert.equal(isModelChatEligible(classification, id, true), false, id);
  }
  const chat = classifyModelId('openai/gpt-4o-mini');
  assert.equal(isModelChatEligible(chat, 'openai/gpt-4o-mini'), true);
  const contrary = {
    modality: 'chat' as const,
    classificationSource: 'provider' as const,
    outputModalities: ['image' as const],
  };
  assert.equal(isModelChatEligible(contrary, 'openai/gpt-4o-mini'), false);
  const incompatibleFine = {
    modality: 'chat' as const,
    classificationSource: 'heuristic' as const,
  };
  // Fine label for a known guard ID is non-chat even when legacy modality claimed chat.
  assert.equal(
    isModelChatEligible(incompatibleFine, 'nvidia/llama-3.1-nemoguard-8b-topic-control'),
    false,
  );
});

test('P2-2: modality labels enforce closed-set allow-list and drop credentials or control chars', () => {
  const secretHex = 'deadbeef0123456789abcdef0123456789abcdef';
  const catalog = parseModelCatalog('openrouter', {
    data: [
      {
        id: 'openai/gpt-4o',
        architecture: {
          input_modalities: ['text', secretHex, 'IMAGE', 'embedding', 'bad\u0000\u0007label'],
          output_modalities: ['text', 'sk-secret-key-1234', '\u001b[31mred'],
          modality: `text+${secretHex}->text+garbage`,
        },
      },
      {
        id: 'vendor/custom',
        modalities: {
          input: ['audio', secretHex],
          output: ['decisions', 'arbitrary_string'],
        },
      },
    ],
  });
  assert.ok(catalog);
  const serialized = JSON.stringify(catalog);
  assert.ok(!serialized.includes(secretHex));
  assert.ok(!serialized.includes('sk-secret-key'));
  assert.ok(!serialized.includes('bad\u0000'));
  assert.ok(!serialized.includes('arbitrary_string'));
  assert.deepEqual(catalog.models[0]?.inputModalities, ['text', 'image', 'embeddings']);
  assert.deepEqual(catalog.models[0]?.outputModalities, ['text']);
  assert.deepEqual(catalog.models[1]?.inputModalities, ['audio']);
  assert.deepEqual(catalog.models[1]?.outputModalities, ['decisions']);
  assert.equal(catalog.models[1]?.modality, 'moderation');
  assert.equal(catalog.models[1]?.subModality, 'decision');
});

test('explicit denials and contrary output or endpoint evidence win over text and exact NVIDIA ID grants', () => {
  const cases = [
    {
      id: 'poolside/laguna-xs-2.1',
      entry: {
        id: 'poolside/laguna-xs-2.1',
        architecture: { output_modalities: ['text'] },
        capabilities: { chat: false },
      },
      modality: 'unknown',
    },
    {
      id: 'thinkingmachines/inkling-2-mini',
      entry: {
        id: 'thinkingmachines/inkling-2-mini',
        architecture: { output_modalities: ['file'] },
      },
      modality: 'unknown',
    },
    {
      id: 'thinkingmachines/inkling-2-small',
      entry: {
        id: 'thinkingmachines/inkling-2-small',
        architecture: { output_modalities: ['text'] },
        capabilities: { image_generation: true },
      },
      modality: 'image',
    },
    {
      id: 'nvidia/cosmos-reason2-8b',
      entry: {
        id: 'nvidia/cosmos-reason2-8b',
        architecture: { output_modalities: ['text'] },
        supported_endpoint_types: ['/v1/embeddings'],
      },
      modality: 'embeddings',
    },
  ] as const;
  for (const item of cases) {
    const classified = classifyCatalogEntry('openai', item.id, item.entry, 'nvidia');
    assert.equal(classified.modality, item.modality, item.id);
    assert.equal(classified.classificationSource, 'provider', item.id);
    assert.equal(isModelChatEligible(classified, item.id), false, item.id);
    assert.equal(isModelChatEligible(classified, item.id, true), false, item.id);
    const parsed = parseModelCatalog('openai', { data: [item.entry] });
    assert.ok(parsed);
    const discovered = parsed.models[0];
    assert.ok(discovered);
    assert.equal(discovered.chat, false, item.id);
    assert.equal(discovered.modality, item.modality, item.id);
    assert.equal(discovered.classificationSource, 'provider', item.id);
    assert.equal(isModelChatEligible(discovered, item.id), false, item.id);
  }
  for (const id of [
    'poolside/laguna-xs-2.1',
    'thinkingmachines/inkling-2-mini',
    'thinkingmachines/inkling-2-small',
    'nvidia/cosmos-reason2-8b',
  ]) {
    const clean = classifyCatalogEntry('openai', id, { id }, 'nvidia');
    assert.equal(clean.modality, 'chat', id);
    assert.equal(clean.classificationSource, 'provider', id);
    assert.equal(isModelChatEligible(clean, id), true, id);
  }
  const multimodal = classifyCatalogEntry('openai', 'gpt-4o', {
    architecture: {
      input_modalities: ['text', 'image', 'audio'],
      output_modalities: ['text'],
    },
  });
  assert.equal(multimodal.modality, 'chat');
  assert.deepEqual(multimodal.inputModalities, ['text', 'image', 'audio']);
  assert.deepEqual(multimodal.outputModalities, ['text']);
  assert.equal(isModelChatEligible(multimodal, 'gpt-4o'), true);
  const audioOnlyInputChat = classifyCatalogEntry('openai', 'gpt-4o-audio-preview', {
    architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
  });
  assert.equal(audioOnlyInputChat.modality, 'chat');
  assert.equal(isModelChatEligible(audioOnlyInputChat, 'gpt-4o-audio-preview'), true);
  const transcription = classifyCatalogEntry('openai', 'openai/whisper-large-v3', {
    architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
  });
  assert.equal(transcription.modality, 'audio');
  assert.equal(transcription.subModality, 'transcription');
});

for (const media of ['image', 'audio', 'video']) {
  test(`input-only ${media} stays chat unless generation is declared`, () => {
    const id = 'gpt-4o';
    const classify = (generation: boolean, outputs: string[]) =>
      classifyCatalogEntry('openai', id, {
        architecture: { input_modalities: ['text', media], output_modalities: outputs },
        capabilities: { [media]: true, [`${media}_generation`]: generation },
      });
    const inputOnly = classify(false, ['text']);
    assert.equal(inputOnly.modality, 'chat');
    assert.equal(isModelChatEligible(inputOnly, id), true);
    assert.deepEqual(inputOnly.inputModalities, ['text', media]);
    assert.equal(classify(true, ['text']).modality, media);
    assert.equal(classify(false, ['text', media]).modality, media);
  });
}

test('text output cannot override other declared outputs or generation methods', () => {
  const architecture = { output_modalities: ['text'] };
  for (const entry of [
    { output_modalities: ['image'] },
    { modalities: { output: ['video'] } },
    { modality: 'text->text+mesh' },
    { modality: 'text->audio' },
    { modalities: ['image'] },
    { supportedGenerationMethods: ['embedContent'] },
  ]) {
    const result = classifyCatalogEntry('google', 'gpt-4o', { architecture, ...entry });
    assert.notEqual(result.modality, 'chat', JSON.stringify(entry));
    assert.equal(result.classificationSource, 'provider');
  }
});

test('provider completion and classification tasks override exact NVIDIA IDs and text output', () => {
  const id = 'poolside/laguna-xs-2.1';
  for (const type of [
    'completion',
    'completions',
    'text-completion',
    'token-classification',
    'text-classification',
    'ner',
    'pii',
    'moderation',
    'guard',
    'safety',
    'video',
    'text-to-video',
  ]) {
    for (const entry of [{ type }, { type, output_modalities: ['text'] }]) {
      const classification = classifyCatalogEntry('openai', id, entry, 'nvidia');
      assert.equal(classification.classificationSource, 'provider', type);
      assert.notEqual(classification.modality, 'chat', type);
      assert.equal(isModelChatEligible(classification, id), false, type);
    }
  }
});

const capabilityFillers = Array.from({ length: 31 }, (_, i) => `feature_${i}`);
for (const [id, media, flag] of [
  ['poolside/laguna-xs-2.1', 'audio', 'audio_generation'],
  ['thinkingmachines/inkling-2-mini', 'audio', 'text_to_audio'],
  ['thinkingmachines/inkling-2-small', 'video', 'video_generation'],
  ['nvidia/cosmos-reason2-8b', 'video', 'text_to_video'],
] as const) {
  test(`NVIDIA rejects ${flag} first or last across the 32-token boundary`, () => {
    for (const count of [30, 31]) {
      const prefix = [media, ...capabilityFillers.slice(0, count)];
      for (const capabilities of [
        [flag, ...prefix],
        [...prefix, flag],
      ]) {
        const entry = {
          id,
          input_modalities: ['text', media],
          output_modalities: ['text'],
          capabilities,
        };
        const result = classifyCatalogEntry('openai', id, entry, 'nvidia');
        assert.equal(result.classificationSource, 'provider');
        assert.equal(isModelChatEligible(result, id), false);
        const parsed = parseModelCatalog('openai', { data: [entry] });
        assert.equal(parsed?.models[0]?.chat, false);
        assert.ok(!JSON.stringify(parsed).includes('feature_'));
      }
    }
  });
}

test('provider declines incomplete capability arrays before explicit chat and exact-ID grants', () => {
  const prefix = ['chat', 'audio', ...capabilityFillers.slice(0, 30)];
  for (const id of ['opaque', 'poolside/laguna-xs-2.1']) {
    const eligible = (capabilities: string[]) =>
      isModelChatEligible(classifyCatalogEntry('openai', id, { capabilities }, 'nvidia'), id);
    assert.equal(eligible(prefix), true);
    assert.equal(eligible([...prefix, 'benign']), false);
    assert.equal(eligible([...prefix, 'audio_generation']), false);
    assert.equal(eligible([...prefix.slice(0, 31), 'audio_generation']), false);
    assert.equal(eligible(Array<string>(256).fill('chat')), true);
    assert.equal(eligible(Array<string>(257).fill('chat')), false);
  }
});

test('benign capability overflow cannot fall through to NVIDIA exact-ID promotion', () => {
  const id = 'poolside/laguna-xs-2.1';
  const capabilities = [...capabilityFillers, 'extra'];
  const classify = (values: unknown) =>
    classifyCatalogEntry('openai', id, { capabilities: values }, 'nvidia');
  assert.equal(classify(capabilities).modality, 'chat');
  assert.notEqual(classify([...capabilities, 'extra2']).modality, 'chat');
  assert.notEqual(
    classify({ ...Object.fromEntries(capabilities.map((token) => [token, true])), chat: false })
      .modality,
    'chat',
  );
});

test('single-envelope text inputs preserve non-chat ID classifications', () => {
  const ids = [
    'text-embedding-3-small',
    'mistral-embed',
    'whisper-1',
    'meta-llama/llama-prompt-guard-2-86m',
  ];
  const parsed = parseModelCatalog('openai', {
    data: ids.map((id) => ({ id, input_modalities: ['text'] })),
  });
  assert.deepEqual(
    parsed?.models.map((row) => row.modality),
    ['embeddings', 'embeddings', 'audio', 'moderation'],
  );
});
