import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewNvidiaGlmText } from '../src/providers/nvidia-glm-offline.ts';

const input = {
  model: 'z-ai/glm-5.3-flash',
  messages: [{ role: 'user', content: 'synthetic offline question' }],
  max_tokens: 128,
  stream: false,
};
test('exact documented model and fixed origin preserve supported request semantics', () => {
  const request = {
    ...input,
    temperature: 0.5,
    top_p: 1,
    frequency_penalty: 0,
    presence_penalty: -2,
    seed: 0,
    stop: ['end'],
  };
  const result = previewNvidiaGlmText(request);
  assert.equal(result.url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.deepEqual(result.body, request);
  assert.equal(Object.isFrozen(result.body), true);
  const first = request.messages[0];
  assert.ok(first);
  first.content = 'mutated';
  assert.equal(result.body.messages[0]?.content, 'synthetic offline question');
});
test('unsupported model, mode, routing and sampling intent reject without silent loss', () => {
  for (const change of [
    { model: 'z-ai/glm-5-3-flash' },
    { model: 'nvidia/nemotron-3-super-120b-a12b' },
    { stream: true },
    { stream: undefined },
    { tools: [] },
    { reasoning_effort: 'max' },
    { clear_thinking: true },
    { provider: 'nvidia' },
    { url: 'https://other.invalid' },
    { max_tokens: 0 },
    { max_tokens: 1025 },
    { temperature: 1.01 },
    { top_p: -0.1 },
    { frequency_penalty: -2.1 },
    { presence_penalty: 2.1 },
    { seed: Number.MAX_SAFE_INTEGER + 1 },
    { stop: [] },
    { messages: [] },
    { messages: Array(17).fill({ role: 'user', content: 'x' }) },
    { messages: [{ role: 'user', content: 'x'.repeat(8193) }] },
    { messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] },
  ])
    assert.throws(
      () => previewNvidiaGlmText({ ...input, ...change }),
      /Invalid offline NVIDIA GLM request/,
    );
});
test('plain history and numeric boundaries work without invented defaults', () => {
  const result = previewNvidiaGlmText({
    ...input,
    messages: [
      { role: 'system', content: 'system' },
      { role: 'assistant', content: 'history' },
      { role: 'user', content: 'question' },
    ],
    max_tokens: 1024,
    temperature: 0,
    top_p: 0,
    seed: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(result.body.max_tokens, 1024);
  assert.equal(Object.hasOwn(result.body, 'frequency_penalty'), false);
});
test('accessors are never invoked and failures reveal no content', () => {
  let accessed = false;
  const request = {
    ...input,
    get temperature() {
      accessed = true;
      throw Error('private');
    },
  };
  assert.throws(() => previewNvidiaGlmText(request), {
    message: 'Invalid offline NVIDIA GLM request',
  });
  assert.equal(accessed, false);
});
