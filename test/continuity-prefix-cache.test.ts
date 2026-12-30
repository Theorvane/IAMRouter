import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatRequest } from '../src/gateway/chat-handler.ts';
import {
  createDirectChatInvoker,
  isDirectRequestCompatible,
} from '../src/providers/direct-chat.ts';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';

const candidate = {
  id: 'candidate',
  kind: 'managed' as const,
  providerId: 'provider',
  upstreamModelId: 'upstream-model',
};

function fixture(
  kind: 'openai' | 'anthropic' | 'google',
  options: {
    readonly origin?: string;
    readonly providerKind?: string;
    readonly response?: unknown;
  } = {},
) {
  const calls: { url: string; body: string }[] = [];
  const invoker = createDirectChatInvoker({
    registrations: [
      {
        providerId: 'provider',
        kind,
        credentialRef: 'secret/ref',
        maxOutputTokens: 256,
        ...(options.origin === undefined ? {} : { origin: options.origin }),
        ...(options.providerKind === undefined ? {} : { providerKind: options.providerKind }),
      },
    ],
    resolveSecret: async () => 'fixture-key',
    fetcher: async (url, init) => {
      calls.push({ url: String(url), body: String(init?.body) });
      return Response.json(
        options.response ??
          (kind === 'google'
            ? {
                candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
                usageMetadata: {
                  promptTokenCount: 10,
                  candidatesTokenCount: 2,
                  totalTokenCount: 12,
                  cachedContentTokenCount: 6,
                },
              }
            : kind === 'anthropic'
              ? {
                  id: 'msg',
                  content: [{ type: 'text', text: 'ok' }],
                  stop_reason: 'end_turn',
                  usage: { input_tokens: 2, output_tokens: 1 },
                }
              : {
                  id: 'cmpl',
                  created: 1,
                  choices: [
                    {
                      index: 0,
                      message: { role: 'assistant', content: 'ok' },
                      finish_reason: 'stop',
                    },
                  ],
                }),
      );
    },
  });
  return { invoker, calls };
}

const plainRequest = (fields: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'chat',
  messages: [
    { role: 'system', content: 'Be brief' },
    { role: 'user', content: 'Hello' },
  ],
  ...fields,
});

test('OpenAI-only cache directives require a verified OpenAI transport', async () => {
  for (const fields of [
    { prompt_cache_key: 'cache-key' },
    { prompt_cache_options: { mode: 'explicit' as const, ttl: '30m' as const } },
    {
      messages: [
        {
          role: 'user' as const,
          content: [
            {
              type: 'text' as const,
              text: 'x',
              prompt_cache_breakpoint: { mode: 'explicit' as const },
            },
          ],
        },
      ],
    },
  ]) {
    const unverified = fixture('openai', {
      origin: 'https://api.groq.com',
      providerKind: 'groq',
    });
    await assert.rejects(
      unverified.invoker(candidate, plainRequest(fields)),
      (error: unknown) => error instanceof DirectProviderFailure && error.category === 'other',
    );
    assert.equal(unverified.calls.length, 0);

    const verified = fixture('openai', {
      origin: 'https://api.openai.com',
      providerKind: 'openai',
    });
    await verified.invoker(candidate, plainRequest(fields));
    const body = JSON.parse(verified.calls[0]?.body ?? '{}') as Record<string, unknown>;
    if ('prompt_cache_key' in fields) assert.equal(body.prompt_cache_key, 'cache-key');
    if ('prompt_cache_options' in fields)
      assert.deepEqual(body.prompt_cache_options, { mode: 'explicit', ttl: '30m' });
    if ('messages' in fields) assert.ok(Array.isArray(body.messages));
  }
});

test('Anthropic cache_control stays on verified Anthropic transports only', async () => {
  const unverified = fixture('anthropic', {
    origin: 'https://compatible.example',
    providerKind: 'openai_compat',
  });
  await assert.rejects(
    unverified.invoker(
      candidate,
      plainRequest({ cache_control: { type: 'ephemeral', ttl: '1h' } }),
    ),
    (error: unknown) => error instanceof DirectProviderFailure,
  );
  assert.equal(unverified.calls.length, 0);
  const verified = fixture('anthropic', {
    origin: 'https://api.anthropic.com',
    providerKind: 'anthropic',
  });
  await verified.invoker(
    candidate,
    plainRequest({ cache_control: { type: 'ephemeral', ttl: '1h' } }),
  );
  const body = JSON.parse(verified.calls[0]?.body ?? '{}') as Record<string, unknown>;
  assert.deepEqual(body.cache_control, { type: 'ephemeral', ttl: '1h' });
});

test('deterministic static-first field order preserves caller key order and argument strings', async () => {
  const tools = [
    {
      type: 'function' as const,
      function: {
        name: 'lookup',
        description: 'Lookup',
        parameters: {
          type: 'object',
          properties: {
            zeta: { type: 'string' },
            alpha: { type: 'number' },
          },
        },
      },
    },
  ];
  const messages: ChatRequest['messages'] = [
    { role: 'system', content: 'Static instructions' },
    { role: 'user', content: 'Question' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call-1',
          type: 'function',
          function: { name: 'lookup', arguments: '{ "z": 1, "a": 2 }' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call-1', content: 'result' },
  ];
  for (const [kind, staticMarkers] of [
    ['openai', ['"tools":', '"messages":', '"temperature":']],
    ['anthropic', ['"tools":', '"system":', '"messages":', '"temperature":']],
    ['google', ['"tools":', '"systemInstruction":', '"contents":', '"generationConfig":']],
  ] as const) {
    const first = fixture(kind, {
      origin:
        kind === 'openai'
          ? 'https://api.openai.com'
          : kind === 'anthropic'
            ? 'https://api.anthropic.com'
            : 'https://generativelanguage.googleapis.com',
      providerKind: kind,
    });
    const request = plainRequest({
      messages,
      tools,
      temperature: 0.2,
      top_p: 0.9,
    });
    await first.invoker(candidate, request);
    const second = fixture(kind, {
      origin:
        kind === 'openai'
          ? 'https://api.openai.com'
          : kind === 'anthropic'
            ? 'https://api.anthropic.com'
            : 'https://generativelanguage.googleapis.com',
      providerKind: kind,
    });
    await second.invoker(candidate, request);
    assert.equal(first.calls[0]?.body, second.calls[0]?.body);
    const body = first.calls[0]?.body ?? '';
    const positions = staticMarkers.map((marker) => body.indexOf(marker));
    assert.ok(
      positions.every(
        (position, index) =>
          position >= 0 && (index === 0 || position > (positions[index - 1] ?? -1)),
      ),
    );
    assert.ok(body.indexOf('"zeta"') >= 0 && body.indexOf('"zeta"') < body.indexOf('"alpha"'));
    if (kind === 'openai') assert.ok(body.includes('{ \\"z\\": 1, \\"a\\": 2 }'));
    if (kind === 'google') {
      assert.ok(body.includes('"args":{"z":1,"a":2}'));
    }
  }
});

test('Google thought signatures replay only on verified Google destinations', async () => {
  const signed = plainRequest({
    messages: [
      { role: 'user', content: 'Run lookup' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'lookup', arguments: '{"z":1,"a":2}' },
            extra_content: { google: { thought_signature: 'opaque-signature' } },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-1', content: 'ok' },
    ],
  });
  const openai = fixture('openai', {
    origin: 'https://api.openai.com',
    providerKind: 'openai',
  });
  await assert.rejects(
    openai.invoker(candidate, signed),
    (error: unknown) => error instanceof DirectProviderFailure,
  );
  assert.equal(openai.calls.length, 0);
  const google = fixture('google', {
    origin: 'https://generativelanguage.googleapis.com',
    providerKind: 'google',
  });
  const result = await google.invoker(candidate, signed);
  assert.ok(google.calls[0]?.body.includes('"thoughtSignature":"opaque-signature"'));
  assert.deepEqual(result.usage?.prompt_tokens_details, { cached_tokens: 6 });
});

test('compatibility pre-check matches transport validation without reading secrets', () => {
  const google = {
    providerId: 'provider',
    kind: 'google' as const,
    credentialRef: 'secret/ref',
    origin: 'https://generativelanguage.googleapis.com',
    providerKind: 'google',
  };
  const unverifiedGoogle = {
    ...google,
    origin: 'https://google.example.com',
  };
  const signed = plainRequest({
    messages: [
      { role: 'user', content: 'Q' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'lookup', arguments: '{}' },
            extra_content: { google: { thought_signature: 'sig' } },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-1', content: 'ok' },
    ],
  });
  assert.equal(isDirectRequestCompatible(google, signed), true);
  assert.equal(isDirectRequestCompatible(unverifiedGoogle, signed), false);
  assert.equal(
    isDirectRequestCompatible(
      { ...google, kind: 'openai' },
      plainRequest({ prompt_cache_key: 'key' }),
    ),
    false,
  );
});
