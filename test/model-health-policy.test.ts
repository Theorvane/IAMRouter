import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyModelHealthFailure,
  classifyModelHealthModality,
  compareModelHealthPriority,
  DEFAULT_LONG_COOLDOWN_MS,
  DEFAULT_MAX_RETRY_AFTER_MS,
  formatModelHealthBadge,
  HEALTH_MODEL_MODALITIES,
  isCooldownActive,
  isEligibleForChatRouting,
  isHealthSelectable,
  isModelHealthReasonCode,
  MODEL_HEALTH_REASON_CODES,
  MODEL_HEALTH_STATUSES,
  sortByModelHealthPriority,
} from '../src/routing/model-health-policy.ts';

test('status and modality enums expose the exact documented closed sets', () => {
  assert.deepEqual(MODEL_HEALTH_STATUSES, [
    'ok',
    'not_found',
    'unauthorized',
    'rate_limited',
    'non_chat',
    'error',
    'unverified',
  ]);
  assert.deepEqual(HEALTH_MODEL_MODALITIES, [
    'chat',
    'embeddings',
    'rerank',
    'image',
    'audio-stt',
    'audio-tts',
    'completion',
    'other',
    'unknown',
  ]);
});

test('Layer 1 classifies HTTP 200 as ok with no cooldown', () => {
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 200 }), {
    status: 'ok',
    cooldownKind: 'none',
    cooldownMs: 0,
    reasonCode: 'http_200',
  });
});

test('Layer 1 assigns long cooldown (24h default) to 404, 403, 401, and 400/422 modality mismatch', () => {
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 404 }), {
    status: 'not_found',
    cooldownKind: 'long',
    cooldownMs: DEFAULT_LONG_COOLDOWN_MS,
    reasonCode: 'http_404',
  });
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 403 }), {
    status: 'unauthorized',
    cooldownKind: 'long',
    cooldownMs: DEFAULT_LONG_COOLDOWN_MS,
    reasonCode: 'http_403',
  });
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 401 }), {
    status: 'unauthorized',
    cooldownKind: 'long',
    cooldownMs: DEFAULT_LONG_COOLDOWN_MS,
    reasonCode: 'http_401',
  });
  assert.deepEqual(
    classifyModelHealthFailure({
      httpStatus: 400,
      errorMessage: 'This is not a chat model. Please use /v1/embeddings instead.',
    }),
    {
      status: 'non_chat',
      cooldownKind: 'long',
      cooldownMs: DEFAULT_LONG_COOLDOWN_MS,
      reasonCode: 'modality_mismatch',
    },
  );
  assert.deepEqual(
    classifyModelHealthFailure({
      httpStatus: 422,
      modalityMismatch: true,
      errorMessage: 'sk-secret-must-never-leak',
    }),
    {
      status: 'non_chat',
      cooldownKind: 'long',
      cooldownMs: DEFAULT_LONG_COOLDOWN_MS,
      reasonCode: 'modality_mismatch',
    },
  );
  assert.equal(
    classifyModelHealthFailure({ httpStatus: 404 }, { longCooldownMs: 3_600_000 }).cooldownMs,
    3_600_000,
  );
});

test('Layer 1 never echoes raw upstream error messages into reasonCode', () => {
  const result = classifyModelHealthFailure({
    httpStatus: 422,
    errorMessage: 'This model does not support chat completions; Bearer tok_supersecret',
  });
  assert.equal(result.status, 'non_chat');
  assert.equal(result.reasonCode, 'modality_mismatch');
  assert.ok(!JSON.stringify(result).includes('tok_supersecret'));
});

test('Layer 1 assigns short backoff cooldowns to 429, 5xx, timeout, network, and generic 400/422', () => {
  assert.deepEqual(
    classifyModelHealthFailure({ httpStatus: 429, consecutiveTransientFailures: 0 }),
    {
      status: 'rate_limited',
      cooldownKind: 'short',
      cooldownMs: 30_000,
      reasonCode: 'http_429',
    },
  );
  assert.equal(
    classifyModelHealthFailure({ httpStatus: 429, consecutiveTransientFailures: 1 }).cooldownMs,
    60_000,
  );
  assert.equal(
    classifyModelHealthFailure({ httpStatus: 429, consecutiveTransientFailures: 2 }).cooldownMs,
    120_000,
  );
  assert.equal(
    classifyModelHealthFailure({ httpStatus: 429, consecutiveTransientFailures: 9 }).cooldownMs,
    300_000,
  );
  assert.equal(
    classifyModelHealthFailure({ httpStatus: 429, retryAfterSeconds: 45 }).cooldownMs,
    45_000,
  );
  assert.equal(
    classifyModelHealthFailure({ httpStatus: 429, retryAfterSeconds: 9_999 }).cooldownMs,
    DEFAULT_MAX_RETRY_AFTER_MS,
  );
  assert.deepEqual(
    classifyModelHealthFailure({ httpStatus: 503, consecutiveTransientFailures: 0 }),
    {
      status: 'error',
      cooldownKind: 'short',
      cooldownMs: 30_000,
      reasonCode: 'http_5xx',
    },
  );
  assert.deepEqual(classifyModelHealthFailure({ timeout: true, consecutiveTransientFailures: 1 }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 60_000,
    reasonCode: 'timeout',
  });
  assert.deepEqual(classifyModelHealthFailure({ networkError: true }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 30_000,
    reasonCode: 'network_error',
  });
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 400 }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 30_000,
    reasonCode: 'http_400',
  });
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 422 }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 30_000,
    reasonCode: 'http_422',
  });
});

test('Layer 2 classifies heuristic model IDs across the complete taxonomy', () => {
  const cases: readonly [string, string, boolean][] = [
    ['urchade/gliner2-pii', 'other', false],
    ['bigcode/starcoder2-15b', 'completion', false],
    ['gpt-3.5-turbo-instruct', 'completion', false],
    ['text-davinci-003', 'completion', false],
    ['text-embedding-3-large', 'embeddings', false],
    ['BAAI/bge-m3', 'embeddings', false],
    ['BAAI/bge-reranker-v2-m3', 'rerank', false],
    ['jina-reranker-v2-base-multilingual', 'rerank', false],
    ['openai/whisper-large-v3', 'audio-stt', false],
    ['deepgram/nova-2-asr', 'audio-stt', false],
    ['openai/tts-1-hd', 'audio-tts', false],
    ['hexgrad/kokoro-82m', 'audio-tts', false],
    ['dall-e-3', 'image', false],
    ['black-forest-labs/FLUX.1-dev', 'image', false],
    ['stabilityai/sdxl-turbo', 'image', false],
    ['meta-llama/llama-guard-3-8b', 'other', false],
    ['openai/gpt-4o-mini', 'chat', true],
    ['anthropic/claude-3.5-sonnet', 'chat', true],
    ['Qwen/Qwen2.5-Coder-32B-Instruct', 'chat', true],
    ['mystery-vendor/opaque-model-x99', 'unknown', false],
  ];
  for (const [modelId, expectedModality, expectedChatEligible] of cases) {
    const result = classifyModelHealthModality(modelId);
    assert.equal(result.modality, expectedModality, `modality mismatch for ${modelId}`);
    assert.equal(
      result.chatEligibleByDefault,
      expectedChatEligible,
      `chatEligibleByDefault mismatch for ${modelId}`,
    );
  }
});

test('Layer 2 prefers explicit /models metadata capability hints over ID heuristics', () => {
  const embedded = classifyModelHealthModality('custom-model-v1', {
    architecture: { output_modalities: ['embeddings'] },
  });
  assert.equal(embedded.modality, 'embeddings');
  assert.equal(embedded.source, 'metadata');
  assert.equal(embedded.chatEligibleByDefault, false);

  const stt = classifyModelHealthModality('custom-audio-1', {
    architecture: { modality: 'audio->text' },
  });
  assert.equal(stt.modality, 'audio-stt');
  assert.equal(stt.source, 'metadata');
  assert.equal(stt.chatEligibleByDefault, false);

  const tts = classifyModelHealthModality('custom-voice-1', {
    output_modalities: ['audio'],
  });
  assert.equal(tts.modality, 'audio-tts');
  assert.equal(tts.source, 'metadata');

  const chat = classifyModelHealthModality('acme-flux-assistant', {
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  });
  assert.equal(chat.modality, 'chat');
  assert.equal(chat.source, 'metadata');
  assert.equal(chat.chatEligibleByDefault, true);

  assert.equal(isEligibleForChatRouting(embedded, false), false);
  assert.equal(isEligibleForChatRouting(embedded, true), false);
  assert.equal(isEligibleForChatRouting(chat, false), true);
});

test('Layer 3 ranks verified ahead of unverified while always preserving explicit priority', () => {
  const sorted = sortByModelHealthPriority([
    { id: 'c-unverified-prio-2', priority: 2, verified: false },
    { id: 'b-verified-prio-2', priority: 2, verified: true },
    { id: 'd-verified-prio-5', priority: 5, verified: true },
    { id: 'a-unverified-prio-1', priority: 1, verified: false },
    { id: 'z-unverified-no-prio' },
    { id: 'm-verified-no-prio', verified: true },
  ]);
  assert.deepEqual(
    sorted.map((entry) => entry.id),
    [
      'a-unverified-prio-1',
      'b-verified-prio-2',
      'c-unverified-prio-2',
      'd-verified-prio-5',
      'm-verified-no-prio',
      'z-unverified-no-prio',
    ],
  );
  assert.equal(
    compareModelHealthPriority({ id: 'b', verified: true }, { id: 'a', verified: false }),
    -1,
  );
  assert.equal(
    compareModelHealthPriority(
      { id: 'b', priority: 10, verified: false },
      { id: 'a', priority: 10, verified: true },
    ),
    1,
  );
});

test('cooldown evaluation and badge formatting match contract', () => {
  const now = 1_000_000;
  assert.equal(isCooldownActive({ cooldownUntilMs: now + 1 }, now), true);
  assert.equal(isCooldownActive({ cooldownUntilMs: now }, now), false);
  assert.equal(isCooldownActive({ cooldownUntilMs: null }, now), false);
  assert.equal(isHealthSelectable({ cooldownUntilMs: now + 1 }, now), false);
  assert.equal(isHealthSelectable({ cooldownUntilMs: now }, now), true);
  assert.equal(isHealthSelectable(undefined, now), true);

  assert.deepEqual(formatModelHealthBadge(undefined, now), {
    status: 'unverified',
    label: 'Unverified',
    tone: 'neutral',
    coolingDown: false,
  });
  assert.deepEqual(
    formatModelHealthBadge({ status: 'not_found', cooldownUntilMs: now + 10_000 }, now),
    {
      status: 'not_found',
      label: 'Not Found',
      tone: 'danger',
      coolingDown: true,
    },
  );
  assert.deepEqual(
    formatModelHealthBadge({ status: 'rate_limited', cooldownUntilMs: now - 1 }, now),
    {
      status: 'rate_limited',
      label: 'Rate Limited',
      tone: 'warning',
      coolingDown: false,
    },
  );
  assert.deepEqual(formatModelHealthBadge({ status: 'ok', cooldownUntilMs: null }, now), {
    status: 'ok',
    label: 'OK',
    tone: 'success',
    coolingDown: false,
  });
});

test('Layer 1 requires unambiguous HTTP 200 and prioritizes transport failures', () => {
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 204 }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 30_000,
    reasonCode: 'unexpected_http_status',
  });
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 201 }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 30_000,
    reasonCode: 'unexpected_http_status',
  });
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 200, timeout: true }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 30_000,
    reasonCode: 'timeout',
  });
  assert.deepEqual(classifyModelHealthFailure({ httpStatus: 200, networkError: true }), {
    status: 'error',
    cooldownKind: 'short',
    cooldownMs: 30_000,
    reasonCode: 'network_error',
  });
});

test('Layer 1 does not turn request-specific unsupported input errors into 24h non_chat exclusion', () => {
  const inputError = classifyModelHealthFailure({
    httpStatus: 422,
    errorMessage: 'Unsupported modality: image. Text only.',
  });
  assert.equal(inputError.status, 'error');
  assert.equal(inputError.cooldownKind, 'short');
  assert.equal(inputError.reasonCode, 'http_422');

  const inputError400 = classifyModelHealthFailure({
    httpStatus: 400,
    errorMessage: 'Image input is not supported for this request; text only.',
  });
  assert.equal(inputError400.status, 'error');
  assert.equal(inputError400.cooldownKind, 'short');
  assert.equal(inputError400.reasonCode, 'http_400');

  const inputErrorOnChat = classifyModelHealthFailure({
    httpStatus: 422,
    errorMessage: 'Image input is not supported on /v1/chat/completions. Text only.',
  });
  assert.equal(inputErrorOnChat.status, 'error');
  assert.equal(inputErrorOnChat.cooldownKind, 'short');
  assert.equal(inputErrorOnChat.reasonCode, 'http_422');

  // Qualified feature-restriction 422s must stay short errors (plain text chat may still work).
  for (const qualifiedMessage of [
    "This model doesn't support chat completions with images.",
    'This model does not support chat completions with tools enabled.',
    'This model does not support chat completions for streaming.',
    'This model does not support chat completions for structured outputs.',
    'This model does not support chat completions for audio.',
    'For streaming, this model does not support chat completions.',
    'This model does not support chat completions with images. Please use /v1/images for image generation.',
  ]) {
    const res = classifyModelHealthFailure({ httpStatus: 422, errorMessage: qualifiedMessage });
    assert.equal(res.status, 'error', `expected error for: ${qualifiedMessage}`);
    assert.equal(res.cooldownKind, 'short', `expected short cooldown for: ${qualifiedMessage}`);
    assert.equal(res.reasonCode, 'http_422', `expected http_422 for: ${qualifiedMessage}`);
  }

  // Unqualified model-level rejections (including trailing whitespace or explanation) stay 24h non_chat.
  for (const unqualifiedMessage of [
    'This model does not support chat completions.',
    'This model does not support chat completions   ',
    'This is not a chat model and thus not supported in the v1/chat/completions endpoint. Did you mean to use v1/completions?',
  ]) {
    const res = classifyModelHealthFailure({ httpStatus: 422, errorMessage: unqualifiedMessage });
    assert.equal(res.status, 'non_chat', `expected non_chat for: ${unqualifiedMessage}`);
    assert.equal(res.cooldownKind, 'long', `expected long cooldown for: ${unqualifiedMessage}`);
    assert.equal(
      res.reasonCode,
      'modality_mismatch',
      `expected modality_mismatch for: ${unqualifiedMessage}`,
    );
  }

  // Endpoint advice alone does not rule out text chat on either 400 or 422.
  for (const httpStatus of [400, 422] as const) {
    for (const adviceMessage of [
      'Please use /v1/images/edits to edit images. Plain text chat is supported.',
      'Please use /v1/audio/transcriptions to transcribe audio.',
    ]) {
      const res = classifyModelHealthFailure({ httpStatus, errorMessage: adviceMessage });
      assert.equal(res.status, 'error', `expected error for ${httpStatus}: ${adviceMessage}`);
      assert.equal(res.cooldownKind, 'short');
      assert.equal(res.reasonCode, httpStatus === 400 ? 'http_400' : 'http_422');
    }
    const identityWithExplanation = classifyModelHealthFailure({
      httpStatus,
      errorMessage: 'This is not a chat model. It is designed for image generation.',
    });
    assert.equal(identityWithExplanation.status, 'non_chat');
    assert.equal(identityWithExplanation.cooldownKind, 'long');
    assert.equal(identityWithExplanation.reasonCode, 'modality_mismatch');

    // Interrogative troubleshooting hints ending in '?' must stay short errors.
    const questionHint = classifyModelHealthFailure({
      httpStatus,
      errorMessage: 'Not a chat model? Check whether you selected the right endpoint.',
    });
    assert.equal(questionHint.status, 'error');
    assert.equal(questionHint.cooldownKind, 'short');
    assert.equal(questionHint.reasonCode, httpStatus === 400 ? 'http_400' : 'http_422');
  }

  // Positive chat-endpoint-unsupported signal still produces long non_chat exclusion.
  const chatUnsupported = classifyModelHealthFailure({
    httpStatus: 422,
    errorMessage: 'This model does not support chat completions; use /v1/embeddings.',
  });
  assert.equal(chatUnsupported.status, 'non_chat');
  assert.equal(chatUnsupported.cooldownKind, 'long');
  assert.equal(chatUnsupported.reasonCode, 'modality_mismatch');
});

for (const httpStatus of [400, 422]) {
  test(`Layer 1 requires chat rejection beyond a modality label on HTTP ${httpStatus}`, () => {
    for (const errorMessage of [
      'This is an image model, but it also supports text chat.',
      'This is an image model that also supports text chat.',
      'This is an image model.',
    ]) {
      const result = classifyModelHealthFailure({ httpStatus, errorMessage });
      assert.equal(result.status, 'error', errorMessage);
      assert.equal(result.cooldownMs, 30_000);
    }

    const rejection = classifyModelHealthFailure({
      httpStatus,
      errorMessage: 'This is not a chat model.',
    });
    assert.equal(rejection.status, 'non_chat');
    assert.equal(rejection.cooldownMs, 86_400_000);
  });
}

test('Layer 2 respects explicit capabilities.chat:false and order-independent endpoint sets', () => {
  const chatDisabledWithTextOutput = classifyModelHealthModality('vendor/text-only-nonchat', {
    output_modalities: ['text'],
    capabilities: { chat: false },
  });
  assert.equal(chatDisabledWithTextOutput.chatEligibleByDefault, false);
  assert.equal(chatDisabledWithTextOutput.source, 'metadata');
  assert.equal(chatDisabledWithTextOutput.reasonCode, 'metadata_chat_disabled');

  const endpointsA = classifyModelHealthModality('vendor/dual-endpoint', {
    endpoints: ['/v1/completions', '/v1/chat/completions'],
  });
  const endpointsB = classifyModelHealthModality('vendor/dual-endpoint', {
    endpoints: ['/v1/chat/completions', '/v1/completions'],
  });
  assert.equal(endpointsA.modality, 'chat');
  assert.equal(endpointsA.chatEligibleByDefault, true);
  assert.deepEqual(endpointsA, endpointsB);

  const nonChatEndpoints = classifyModelHealthModality('vendor/embed-only', {
    endpoints: ['/v1/embeddings', '/v1/rerank'],
  });
  assert.equal(nonChatEndpoints.chatEligibleByDefault, false);

  // Oversized 33-endpoint list must be order-independent (chat at end vs start).
  const completions32 = Array.from({ length: 32 }, (_, i) => `/v1/completions-${i}`);
  const forward33 = classifyModelHealthModality('vendor/many-endpoints', {
    endpoints: [...completions32, '/v1/chat/completions'],
  });
  const reverse33 = classifyModelHealthModality('vendor/many-endpoints', {
    endpoints: ['/v1/chat/completions', ...completions32],
  });
  assert.equal(forward33.modality, 'chat');
  assert.equal(forward33.chatEligibleByDefault, true);
  assert.deepEqual(forward33, reverse33);

  // Explicitly declared embeddings modality is preserved when capabilities.chat is false.
  const embeddingsChatDisabled = classifyModelHealthModality('vendor/embed-v2', {
    output_modalities: ['embeddings'],
    capabilities: { chat: false },
  });
  assert.equal(embeddingsChatDisabled.modality, 'embeddings');
  assert.equal(embeddingsChatDisabled.chatEligibleByDefault, false);
  assert.equal(embeddingsChatDisabled.source, 'metadata');
  assert.equal(embeddingsChatDisabled.reasonCode, 'metadata_chat_disabled');

  // Lists beyond the hard scan cap fail closed identically regardless of order.
  const hugeForward = classifyModelHealthModality('vendor/huge-endpoints', {
    endpoints: [
      ...Array.from({ length: 260 }, (_, i) => `/v1/completions-${i}`),
      '/v1/chat/completions',
    ],
  });
  const hugeReverse = classifyModelHealthModality('vendor/huge-endpoints', {
    endpoints: [
      '/v1/chat/completions',
      ...Array.from({ length: 260 }, (_, i) => `/v1/completions-${i}`),
    ],
  });
  assert.equal(hugeForward.chatEligibleByDefault, false);
  assert.deepEqual(hugeForward, hugeReverse);

  // Oversized endpoint list must fail closed even when generic output_modalities: ['text'] is present.
  const hugeWithTextOutput = classifyModelHealthModality('vendor/huge-with-text', {
    output_modalities: ['text'],
    endpoints: Array.from({ length: 257 }, (_, i) => `/v1/completions-${i}`),
  });
  assert.equal(hugeWithTextOutput.chatEligibleByDefault, false);
  assert.equal(hugeWithTextOutput.reasonCode, 'metadata_endpoint_list_too_large');

  // Specific non-chat endpoint declaration is preserved when chat:false and output_modalities is text.
  const completionChatDisabled = classifyModelHealthModality('vendor/comp-with-text', {
    output_modalities: ['text'],
    capabilities: { chat: false },
    endpoints: ['/v1/completions'],
  });
  assert.equal(completionChatDisabled.modality, 'completion');
  assert.equal(completionChatDisabled.chatEligibleByDefault, false);
  assert.equal(completionChatDisabled.source, 'metadata');
  assert.equal(completionChatDisabled.reasonCode, 'metadata_chat_disabled');
});

test('Layer 2 keeps specialist non-chat IDs excluded by default and opt-in, without blocking chat controls', () => {
  const specialistCases: readonly [string, string][] = [
    ['nvidia/nvclip', 'embeddings'],
    ['nvidia/riva-translate-4b-instruct-v2', 'other'],
    ['nvidia/llama-3.1-nemoguard-8b-topic-control', 'other'],
    ['nvidia/llama-3.1-nemotron-safety-guard-8b-v3', 'other'],
    ['nvidia/nemotron-3.5-decision-8b', 'other'],
    ['nvidia/ising-calibration-1.5-31b', 'other'],
    ['perplexity-ai/pplx-decider-v1.3', 'other'],
  ];
  for (const [modelId, expectedModality] of specialistCases) {
    const result = classifyModelHealthModality(modelId);
    assert.equal(result.modality, expectedModality, modelId);
    assert.equal(result.source, 'heuristic', modelId);
    assert.equal(result.chatEligibleByDefault, false, modelId);
    assert.equal(isEligibleForChatRouting(result), false, modelId);
    assert.equal(isEligibleForChatRouting(result, true), false, modelId);
  }

  for (const modelId of [
    'meta/llama-3.3-70b-instruct',
    'google/gemma-3-12b-it',
    'nvidia/nemotron-ultra-253b-instruct',
    'openai/gpt-4o-mini',
  ]) {
    const result = classifyModelHealthModality(modelId);
    assert.equal(result.modality, 'chat', modelId);
    assert.equal(result.chatEligibleByDefault, true, modelId);
  }
  const reasoning = classifyModelHealthModality('nvidia/cosmos-reason2-8b');
  assert.equal(reasoning.modality, 'unknown');
  assert.equal(reasoning.chatEligibleByDefault, false);
  assert.equal(isEligibleForChatRouting(reasoning, true), false);
});

test('Layer 2 excludes live non-chat Google/Mistral IDs before provider metadata and family matches', () => {
  const liveNonChat = [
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
  ] as const;
  for (const id of liveNonChat) {
    const bare = classifyModelHealthModality(id);
    assert.notEqual(bare.modality, 'chat', id);
    assert.equal(bare.chatEligibleByDefault, false, id);
    assert.equal(isEligibleForChatRouting(bare), false, id);
    assert.equal(isEligibleForChatRouting(bare, true), false, id);
    for (const metadata of [
      { capabilities: { chat: true } },
      { output_modalities: ['text'], capabilities: { chat: true } },
      { output_modalities: ['text'] },
    ]) {
      const result = classifyModelHealthModality(id, metadata);
      assert.notEqual(result.modality, 'chat', id);
      assert.equal(result.chatEligibleByDefault, false, id);
      assert.equal(isEligibleForChatRouting(result, true), false, id);
    }
  }
  for (const id of [
    'gemini-live-preview',
    'gemini-nano-banana-pro',
    'lyria-next',
    'google/gemini-live-1',
    'models/gemini-nano-banana-3',
    'mistralai/voxtral-small-2507',
  ]) {
    const result = classifyModelHealthModality(id);
    assert.notEqual(result.modality, 'chat', id);
    assert.equal(result.chatEligibleByDefault, false, id);
  }
  for (const id of ['voxtral-small-latest', 'acme/voxtral-small-latest']) {
    for (const metadata of [
      undefined,
      { capabilities: { chat: true } },
      { output_modalities: ['text'] },
    ]) {
      const result = classifyModelHealthModality(id, metadata);
      assert.notEqual(result.modality, 'chat', id);
      assert.equal(result.chatEligibleByDefault, false, id);
    }
  }
  for (const id of ['acme/lyrian-chat', 'gemini-lively-chat']) {
    const result = classifyModelHealthModality(id);
    assert.equal(result.modality, 'chat', id);
    assert.equal(result.chatEligibleByDefault, true, id);
  }
  for (const [id, output, expected] of [
    ['gemini-live-1', ['audio'], 'audio-tts'],
    ['gemini-nano-banana-3', ['image'], 'image'],
    ['gemini-transcribe-1', ['embeddings'], 'embeddings'],
  ] as const) {
    const result = classifyModelHealthModality(id, { output_modalities: [...output] });
    assert.equal(result.modality, expected, id);
    assert.equal(result.source, 'metadata', id);
    assert.equal(result.chatEligibleByDefault, false, id);
  }
  for (const id of [
    'gemini-2.5-flash',
    'gemini-3.5-flash',
    'gemini-4-argon',
    'mistral-large-latest',
    'gpt-4o',
  ]) {
    const result = classifyModelHealthModality(id);
    assert.equal(result.modality, 'chat', id);
    assert.equal(result.chatEligibleByDefault, true, id);
    assert.equal(isEligibleForChatRouting(result), true, id);
  }
});

test('Layer 2 excludes newly observed live non-chat leaks and FIM completion while preserving chat controls', () => {
  const liveNonChat = [
    'meta-llama/llama-prompt-guard-2-22m',
    'meta-llama/llama-prompt-guard-2-86m',
    'openai/gpt-oss-safeguard-20b',
    'nano-banana-pro-preview',
    'gemini-3.5-transcribe',
    'gemini-2.5-computer-use-preview-10-2025',
    'deep-research-preview-04-2026',
    'deep-research-max-preview-04-2026',
    'gemini-robotics-er-2-preview',
    'mistral-code-fim-latest',
  ];
  for (const id of liveNonChat) {
    for (const metadata of [
      undefined,
      { capabilities: { chat: true } },
      { output_modalities: ['text'], capabilities: { chat: true } },
    ]) {
      const result = classifyModelHealthModality(id, metadata);
      assert.notEqual(result.modality, 'chat', `${id}:${JSON.stringify(metadata)}`);
      assert.equal(result.chatEligibleByDefault, false, id);
      assert.equal(isEligibleForChatRouting(result, true), false, id);
    }
  }
  for (const id of [
    'openai/gpt-oss-20b',
    'openai/gpt-oss-120b',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.5-flash',
    'deepseek-v4.1-flash',
    'meta/llama-3.3-70b-instruct',
    'mistral-large-latest',
    'codestral-latest',
  ]) {
    const result = classifyModelHealthModality(id);
    assert.equal(result.modality, 'chat', id);
    assert.equal(result.chatEligibleByDefault, true, id);
    assert.equal(isEligibleForChatRouting(result), true, id);
  }
});

test('closed-set reason codes reject arbitrary regex-shaped strings', () => {
  assert.equal(isModelHealthReasonCode('http_200'), true);
  assert.equal(isModelHealthReasonCode('unexpected_http_status'), true);
  assert.equal(isModelHealthReasonCode('not_in_enum'), false);
  assert.ok(MODEL_HEALTH_REASON_CODES.includes('origin_blocked'));
  assert.ok(MODEL_HEALTH_REASON_CODES.includes('manual_reset'));
});

test('Layer 2 prefers generated audio and non-text outputs over text while audio input to text output remains chat', () => {
  const generatedAudio = classifyModelHealthModality('custom-model-v1', {
    input_modalities: ['text'],
    output_modalities: ['text', 'audio'],
  });
  assert.equal(generatedAudio.modality, 'audio-tts');
  assert.equal(generatedAudio.chatEligibleByDefault, false);
  assert.equal(isEligibleForChatRouting(generatedAudio, true), false);

  const generatedFile = classifyModelHealthModality('custom-model-v1', {
    input_modalities: ['text'],
    output_modalities: ['text', 'file'],
  });
  assert.notEqual(generatedFile.modality, 'chat');
  assert.equal(generatedFile.chatEligibleByDefault, false);

  const multimodal = classifyModelHealthModality('gpt-4o-audio-preview', {
    input_modalities: ['audio'],
    output_modalities: ['text'],
  });
  assert.equal(multimodal.modality, 'chat');
  assert.equal(multimodal.chatEligibleByDefault, true);
  assert.equal(isEligibleForChatRouting(multimodal), true);

  const contradiction = classifyModelHealthModality('custom-model-v1', {
    output_modalities: ['text'],
    capabilities: { image_generation: true },
  });
  assert.equal(contradiction.modality, 'image');
  assert.equal(contradiction.chatEligibleByDefault, false);
});

for (const [media, modality] of [
  ['audio', 'audio-tts'],
  ['video', 'other'],
  ['image', 'image'],
] as const) {
  const metadata = { input_modalities: ['text', media], output_modalities: ['text'] };
  test(`Layer 2 accepts input-only ${media} capabilities`, () => {
    for (const capabilities of [{ [media]: true }, [media]]) {
      const input = classifyModelHealthModality('gpt-4o', { ...metadata, capabilities });
      assert.equal(input.modality, 'chat');
      assert.equal(isEligibleForChatRouting(input), true);
    }
  });
  for (const flag of [`${media}_generation`, `text_to_${media}`]) {
    test(`Layer 2 rejects ${flag} in object and array capabilities before text chat`, () => {
      for (const capabilities of [
        { [media]: true, [flag]: true },
        [flag],
        [media, flag],
        [...Array<string>(32).fill(media), flag],
      ]) {
        const generated = classifyModelHealthModality('gpt-4o', { ...metadata, capabilities });
        assert.equal(generated.modality, modality);
        assert.equal(generated.chatEligibleByDefault, false);
        assert.equal(isEligibleForChatRouting(generated, true), false);
      }
    });
  }
}

const capabilityFillers = Array.from({ length: 31 }, (_, i) => `feature_${i}`);
for (const media of ['audio', 'video', 'image']) {
  for (const flag of [`${media}_generation`, `text_to_${media}`]) {
    test(`health rejects ${flag} first or last across the 32-token boundary`, () => {
      for (const count of [30, 31]) {
        const prefix = [media, ...capabilityFillers.slice(0, count)];
        for (const capabilities of [
          [flag, ...prefix],
          [...prefix, flag],
        ]) {
          const result = classifyModelHealthModality('gpt-4o', {
            input_modalities: ['text', media],
            output_modalities: ['text'],
            capabilities,
          });
          assert.equal(isEligibleForChatRouting(result, true), false);
        }
      }
    });
  }
}

test('health declines incomplete capability arrays even with a chat token', () => {
  const prefix = ['chat', 'audio', ...capabilityFillers.slice(0, 30)];
  const eligible = (capabilities: string[]) =>
    isEligibleForChatRouting(classifyModelHealthModality('opaque', { capabilities }));
  assert.equal(eligible(prefix), true);
  assert.equal(eligible([...prefix, 'benign']), false);
  assert.equal(eligible([...prefix, 'audio_generation']), false);
  assert.equal(eligible([...prefix.slice(0, 31), 'audio_generation']), false);
  assert.equal(eligible(Array<string>(256).fill('chat')), true);
  assert.equal(eligible(Array<string>(257).fill('chat')), false);
});

test('health fails closed on benign capability overflow despite declared text output', () => {
  const capabilities = [...capabilityFillers, 'extra'];
  const classify = (values: unknown) =>
    classifyModelHealthModality('gpt-4o', { output_modalities: ['text'], capabilities: values });
  assert.equal(classify(capabilities).chatEligibleByDefault, true);
  assert.equal(classify([...capabilities, 'extra2']).chatEligibleByDefault, false);
  assert.equal(
    classify({ ...Object.fromEntries(capabilities.map((token) => [token, true])), chat: false })
      .chatEligibleByDefault,
    false,
  );
});
