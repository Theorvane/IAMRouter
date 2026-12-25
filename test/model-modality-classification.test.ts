import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import { classifyModelId } from '../src/providers/model-modality.ts';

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
  for (const id of ['opaque-model-xyz', 'acme/internal-v2', 'custom-001', 'ok']) {
    const result = classifyModelId(id);
    assert.equal(result.modality, 'unknown', `${id} should classify as unknown`);
    assert.equal(result.classificationSource, 'unknown', id);
    assert.deepEqual(result.supportedEndpoints, [], id);
  }
});
