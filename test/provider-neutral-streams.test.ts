import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('native consumers and managed delivery execute without OpenRouter modules or transport', () => {
  const loader = `export async function resolve(specifier, context, nextResolve) {
    if (/openrouter-|invoke-delegated-/.test(specifier)) {
      throw new Error('OpenRouter module unavailable: ' + specifier);
    }
    return nextResolve(specifier, context);
  }`;
  const preload = `import { register } from 'node:module';
    register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(loader)}`)}, import.meta.url);
    globalThis.fetch = async () => { throw new Error('Provider network unavailable'); };`;
  const { NODE_TEST_CONTEXT: _parentTestContext, ...env } = process.env;
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      '--import',
      `data:text/javascript,${encodeURIComponent(preload)}`,
      '--test',
      'test/direct-openai-stream.test.ts',
      'test/direct-openai-function-response.test.ts',
      'test/direct-anthropic-stream.test.ts',
      'test/direct-anthropic-function-response.test.ts',
      'test/direct-google-stream.test.ts',
      'test/direct-google-function-response.test.ts',
      'test/direct-openai-stream-invoker.test.ts',
      'test/direct-anthropic-stream-invoker.test.ts',
      'test/direct-google-stream-invoker.test.ts',
      'test/managed-text-stream.test.ts',
      'test/managed-function-stream.test.ts',
    ],
    {
      cwd: new URL('..', import.meta.url),
      env,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /# pass [1-9][0-9]*/u);
});

test('neutral primitives preserve wire fields, legacy identity and terminal ordering', async () => {
  const chunks = await import('../src/streaming/stream-chunks.ts');
  const text = await import('../src/streaming/text-stream-sequence.ts');
  const functions = await import('../src/streaming/function-stream-sequence.ts');
  const sse = await import('../src/streaming/client-sse.ts');
  const legacyChunks = await import('../src/streaming/openrouter-stream-chunks.ts');
  const legacyText = await import('../src/streaming/openrouter-stream-sequence.ts');
  const legacyFunctions = await import('../src/streaming/openrouter-function-stream-sequence.ts');
  const legacySse = await import('../src/streaming/openrouter-client-sse.ts');
  assert.equal(chunks.decodeTextStreamPayload, legacyChunks.decodeOpenRouterStreamPayload);
  assert.equal(
    chunks.decodeFunctionStreamPayload,
    legacyChunks.decodeOpenRouterFunctionStreamPayload,
  );
  assert.equal(text.TextStreamSequence, legacyText.OpenRouterTextStreamSequence);
  assert.equal(text.StreamSequenceFailure, legacyText.OpenRouterStreamSequenceFailure);
  assert.equal(functions.FunctionStreamSequence, legacyFunctions.OpenRouterFunctionStreamSequence);
  assert.equal(sse.encodeTextSse, legacySse.encodeOpenRouterTextSse);
  assert.equal(sse.encodeFunctionSse, legacySse.encodeOpenRouterFunctionSse);

  const scope = { upstreamModelId: 'upstream', clientModelAlias: 'published' };
  const identity = {
    id: 'fixture',
    created: 42,
    model: 'upstream',
    object: 'chat.completion.chunk',
  };
  const payload = JSON.stringify({
    ...identity,
    choices: [
      {
        index: 0,
        delta: { role: 'assistant', content: null, refusal: 'no', reasoning: 'why' },
        finish_reason: 'stop',
      },
    ],
  });
  const event = chunks.decodeTextStreamPayload(payload, scope);
  assert.equal(
    sse.encodeTextSse(event),
    'data: {"id":"fixture","object":"chat.completion.chunk","created":42,"model":"published","choices":[{"index":0,"delta":{"role":"assistant","content":null,"refusal":"no","reasoning":"why"},"finish_reason":"stop"}]}\n\n',
  );
  const sequence = new text.TextStreamSequence();
  sequence.accept(event);
  sequence.accept(
    chunks.decodeTextStreamPayload(
      JSON.stringify({ ...identity, choices: [], usage: null }),
      scope,
    ),
  );
  sequence.accept(chunks.decodeTextStreamPayload('[DONE]', scope));
  assert.deepEqual(sequence.finish(), {
    status: 'complete',
    id: 'fixture',
    model: 'published',
    finishReason: 'stop',
    usage: undefined,
  });
  assert.equal(sse.encodeTextSse({ kind: 'done' }), 'data: [DONE]\n\n');
  assert.throws(
    () => new text.TextStreamSequence().finish(),
    legacyText.OpenRouterStreamSequenceFailure,
  );

  const calls = chunks.snapshotFunctionCallFragments(
    [
      {
        index: 0,
        id: 'call',
        type: 'function',
        function: { name: 'lookup', arguments: '{}' },
        extra_content: { google: { thought_signature: 'signed' } },
      },
    ],
    true,
  );
  const functionEvent = {
    kind: 'delta' as const,
    id: 'fixture',
    created: 42,
    model: 'published',
    finishReason: 'tool_calls' as const,
    toolCalls: calls,
  };
  const functionSequence = new functions.FunctionStreamSequence();
  functionSequence.accept(functionEvent);
  functionSequence.accept({
    kind: 'usage',
    id: 'fixture',
    created: 42,
    model: 'published',
    finishReason: null,
    usage: undefined,
  });
  functionSequence.accept({ kind: 'done' });
  const complete = functionSequence.finish();
  assert.equal(complete.status, 'complete');
  if (complete.status === 'complete') {
    assert.equal(complete.toolCalls?.[0]?.extra_content?.google.thought_signature, 'signed');
    assert.ok(Object.isFrozen(complete.toolCalls));
  }
  assert.ok(sse.encodeFunctionSse(functionEvent)?.includes('"thought_signature":"signed"'));
});
