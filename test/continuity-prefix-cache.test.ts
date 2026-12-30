import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatRequest } from '../src/gateway/chat-handler.ts';
import { snapshotChatMessages } from '../src/gateway/chat-messages.ts';
import { normalizeClientTextMessages } from '../src/gateway/client-text-messages.ts';
import {
  createDirectChatInvoker,
  isDirectRequestCompatible,
} from '../src/providers/direct-chat.ts';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';
import { invokeManagedTextStream } from '../src/streaming/invoke-managed-text-stream.ts';
import type { UsageRecord } from '../src/usage/record-usage.ts';

const defaultModel = {
  openai: 'gpt-4o',
  anthropic: 'claude-sonnet-4-5',
  google: 'gemini-2.5-flash',
} as const;

function candidateFor(
  kind: keyof typeof defaultModel,
  upstreamModelId: string = defaultModel[kind],
) {
  return {
    id: 'candidate',
    kind: 'managed' as const,
    providerId: 'provider',
    upstreamModelId,
  };
}

function fixture(
  kind: keyof typeof defaultModel,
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

const openAiDirectives = [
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
];

test('OpenAI cache directives require verified transport and cache-capable model', async () => {
  for (const fields of openAiDirectives) {
    const unverified = fixture('openai', {
      origin: 'https://api.groq.com',
      providerKind: 'groq',
    });
    await assert.rejects(
      unverified.invoker(candidateFor('openai'), plainRequest(fields)),
      (error: unknown) => error instanceof DirectProviderFailure && error.category === 'other',
    );
    assert.equal(unverified.calls.length, 0);

    for (const unsupported of ['gpt-3.5-turbo', 'upstream-model', 'text-embedding-3-small']) {
      const unsupportedModel = fixture('openai', {
        origin: 'https://api.openai.com',
        providerKind: 'openai',
      });
      await assert.rejects(
        unsupportedModel.invoker(candidateFor('openai', unsupported), plainRequest(fields)),
        (error: unknown) => error instanceof DirectProviderFailure,
        unsupported,
      );
      assert.equal(unsupportedModel.calls.length, 0);
    }

    for (const supported of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1-mini', 'gpt-5', 'o3-mini']) {
      const verified = fixture('openai', {
        origin: 'https://api.openai.com',
        providerKind: 'openai',
      });
      await verified.invoker(candidateFor('openai', supported), plainRequest(fields));
      const body = JSON.parse(verified.calls[0]?.body ?? '{}') as Record<string, unknown>;
      if ('prompt_cache_key' in fields) assert.equal(body.prompt_cache_key, 'cache-key');
      if ('prompt_cache_options' in fields)
        assert.deepEqual(body.prompt_cache_options, { mode: 'explicit', ttl: '30m' });
      if ('messages' in fields) assert.ok(Array.isArray(body.messages));
    }
  }
});

test('Anthropic cache_control requires verified transport and cache-capable model', async () => {
  const cacheControl = { type: 'ephemeral' as const, ttl: '1h' as const };
  const unverified = fixture('anthropic', {
    origin: 'https://compatible.example',
    providerKind: 'openai_compat',
  });
  await assert.rejects(
    unverified.invoker(candidateFor('anthropic'), plainRequest({ cache_control: cacheControl })),
    (error: unknown) => error instanceof DirectProviderFailure,
  );
  assert.equal(unverified.calls.length, 0);
  for (const unsupported of ['claude-2.1', 'claude-instant-1.2', 'upstream-model']) {
    const unsupportedModel = fixture('anthropic', {
      origin: 'https://api.anthropic.com',
      providerKind: 'anthropic',
    });
    await assert.rejects(
      unsupportedModel.invoker(
        candidateFor('anthropic', unsupported),
        plainRequest({ cache_control: cacheControl }),
      ),
      (error: unknown) => error instanceof DirectProviderFailure,
      unsupported,
    );
    assert.equal(unsupportedModel.calls.length, 0);
  }
  for (const supported of [
    'claude-3-5-sonnet-20241022',
    'claude-sonnet-4-5',
    'claude-opus-4-1-20250805',
  ]) {
    const verified = fixture('anthropic', {
      origin: 'https://api.anthropic.com',
      providerKind: 'anthropic',
    });
    await verified.invoker(
      candidateFor('anthropic', supported),
      plainRequest({ cache_control: cacheControl }),
    );
    const body = JSON.parse(verified.calls[0]?.body ?? '{}') as Record<string, unknown>;
    assert.deepEqual(body.cache_control, { type: 'ephemeral', ttl: '1h' });
  }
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
    await first.invoker(candidateFor(kind), request);
    const second = fixture(kind, {
      origin:
        kind === 'openai'
          ? 'https://api.openai.com'
          : kind === 'anthropic'
            ? 'https://api.anthropic.com'
            : 'https://generativelanguage.googleapis.com',
      providerKind: kind,
    });
    await second.invoker(candidateFor(kind), request);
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
    if (kind === 'google') assert.ok(body.includes('"args":{"z":1,"a":2}'));
  }
});

test('pass-through messages and function tools retain noncanonical caller property order', async () => {
  const verified = fixture('openai', {
    origin: 'https://api.openai.com',
    providerKind: 'openai',
  });
  const request = {
    model: 'chat',
    temperature: 0.1,
    tools: [
      {
        function: {
          parameters: {
            properties: { zeta: { type: 'string' }, alpha: { type: 'number' } },
            type: 'object',
          },
          description: 'Lookup',
          name: 'lookup',
        },
        type: 'function',
      },
    ],
    messages: [
      { content: 'Static instructions', role: 'system' },
      { content: 'Question', role: 'user' },
      {
        tool_calls: [
          {
            function: { arguments: '{"z":1,"a":2}', name: 'lookup' },
            type: 'function',
            id: 'call-1',
          },
        ],
        role: 'assistant',
        content: null,
      },
      { tool_call_id: 'call-1', content: 'result', role: 'tool' },
    ],
  } as unknown as ChatRequest;
  await verified.invoker(candidateFor('openai'), request);
  const raw = verified.calls[0]?.body ?? '';
  assert.ok(raw.includes('{"content":"Static instructions","role":"system"}'));
  assert.ok(raw.includes('{"content":"Question","role":"user"}'));
  assert.ok(raw.includes('{"tool_call_id":"call-1","content":"result","role":"tool"}'));
  assert.ok(
    raw.includes(
      '"function":{"parameters":{"properties":{"zeta":{"type":"string"},"alpha":{"type":"number"}},"type":"object"},"description":"Lookup","name":"lookup"}',
    ),
  );
  assert.ok(
    raw.includes(
      '"tool_calls":[{"function":{"arguments":"{\\"z\\":1,\\"a\\":2}","name":"lookup"},"type":"function","id":"call-1"}]',
    ),
  );
  assert.ok(
    raw.indexOf('"tools":') < raw.indexOf('"messages":') &&
      raw.indexOf('"messages":') < raw.indexOf('"temperature":'),
  );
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
    openai.invoker(candidateFor('openai'), signed),
    (error: unknown) => error instanceof DirectProviderFailure,
  );
  assert.equal(openai.calls.length, 0);
  const google = fixture('google', {
    origin: 'https://generativelanguage.googleapis.com',
    providerKind: 'google',
  });
  const result = await google.invoker(candidateFor('google'), signed);
  assert.ok(google.calls[0]?.body.includes('"thoughtSignature":"opaque-signature"'));
  assert.deepEqual(result.usage?.prompt_tokens_details, { cached_tokens: 6 });
});

test('Google ID-less function calls use local client correlation and omit it on native replay', async () => {
  const callResponse = {
    candidates: [
      {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: { name: 'lookup', args: { z: 1, a: 2 } },
              thoughtSignature: 'sig-opaque',
            },
          ],
        },
        finishReason: 'STOP',
      },
    ],
  };
  const first = fixture('google', {
    origin: 'https://generativelanguage.googleapis.com',
    providerKind: 'google',
    response: callResponse,
  });
  const result = await first.invoker(
    candidateFor('google'),
    plainRequest({ messages: [{ role: 'user', content: 'Call lookup' }] }),
  );
  const call = result.choices[0]?.message.tool_calls?.[0];
  assert.ok(call);
  assert.match(call.id, /^og_google_missing_id_[0-9a-f-]{36}$/u);
  assert.equal(call.extra_content?.google.thought_signature, 'sig-opaque');
  const second = fixture('google', {
    origin: 'https://generativelanguage.googleapis.com',
    providerKind: 'google',
  });
  await second.invoker(
    candidateFor('google'),
    plainRequest({
      messages: [
        { role: 'user', content: 'Call lookup' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [call],
        },
        { role: 'tool', tool_call_id: call.id, content: 'result' },
      ],
    }),
  );
  const body = JSON.parse(second.calls[0]?.body ?? '{}') as {
    contents: { role: string; parts: Record<string, unknown>[] }[];
  };
  const functionCall = body.contents[1]?.parts.find((part) => 'functionCall' in part);
  assert.ok(functionCall);
  assert.equal('id' in (functionCall.functionCall as Record<string, unknown>), false);
  assert.equal(functionCall.thoughtSignature, 'sig-opaque');
  assert.deepEqual(functionCall.functionCall, {
    name: 'lookup',
    args: { z: 1, a: 2 },
  });
  const responsePart = body.contents[2]?.parts[0] as {
    functionResponse: { id?: string; name: string; response: unknown };
  };
  assert.equal(responsePart.functionResponse.id, undefined);
  assert.equal(responsePart.functionResponse.name, 'lookup');
});

test('compatibility pre-check matches transport wire preparation and model capability', () => {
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
  const openAi = {
    providerId: 'provider',
    kind: 'openai' as const,
    credentialRef: 'secret/ref',
    origin: 'https://api.openai.com',
    providerKind: 'openai',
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
  assert.equal(isDirectRequestCompatible(google, candidateFor('google'), signed), true);
  assert.equal(isDirectRequestCompatible(unverifiedGoogle, candidateFor('google'), signed), false);
  assert.equal(
    isDirectRequestCompatible(
      { ...google, kind: 'openai' },
      candidateFor('openai'),
      plainRequest({ prompt_cache_key: 'key' }),
    ),
    false,
  );
  assert.equal(
    isDirectRequestCompatible(
      openAi,
      candidateFor('openai', 'gpt-4o'),
      plainRequest({ prompt_cache_key: 'key' }),
    ),
    true,
  );
  assert.equal(
    isDirectRequestCompatible(
      openAi,
      candidateFor('openai', 'upstream-model'),
      plainRequest({ prompt_cache_key: 'key' }),
    ),
    false,
  );
  const tools = [
    { type: 'function' as const, function: { name: 'lookup', parameters: { type: 'object' } } },
  ];
  for (const fields of [
    { tools, parallel_tool_calls: false },
    { tools, reasoning_effort: 'medium' as const },
  ]) {
    assert.equal(
      isDirectRequestCompatible(google, candidateFor('google'), plainRequest(fields)),
      false,
    );
    assert.equal(
      isDirectRequestCompatible(openAi, candidateFor('openai'), plainRequest(fields)),
      true,
    );
  }
  const singleTurnCreate = plainRequest({
    messages: [{ role: 'user', content: 'Only turn' }],
    google_cache: { mode: 'create' as const, ttlSeconds: 60 },
  });
  assert.equal(isDirectRequestCompatible(google, candidateFor('google'), singleTurnCreate), false);
  const cachedTurn = plainRequest({
    messages: [
      { role: 'system', content: 'Static' },
      { role: 'user', content: 'Question' },
    ],
    google_cache: { mode: 'create' as const, ttlSeconds: 60 },
  });
  assert.equal(isDirectRequestCompatible(google, candidateFor('google'), cachedTurn), true);
});

test('partial-output stream failover stops once Model A delivered content and never calls Model B', async () => {
  const frames: string[] = [];
  const usage: UsageRecord[] = [];
  const audits: unknown[] = [];
  const calls: string[] = [];
  const input: Parameters<typeof invokeManagedTextStream>[0] = {
    principalId: 'p',
    credentialId: 'c',
    policyVersions: [],
    principalActive: true,
    requestId: 'r',
    routeVersion: 'v',
    modelAlias: 'alias',
    candidates: ['one', 'two'].map((id) => ({
      id,
      kind: 'managed' as const,
      providerId: 'openai',
      upstreamModelId: 'gpt-4o',
    })),
    statements: [
      {
        effect: 'Allow',
        actions: ['llm:InvokeModel', 'llm:UseProvider'],
        resources: ['model:alias', 'provider:openai'],
      },
    ],
    request: { model: 'alias', messages: [{ role: 'user', content: 'private prompt' }] },
    onFrame: async (frame) => {
      frames.push(frame);
    },
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'unused',
      writeUsage: async (record) => {
        usage.push(record);
      },
      writeAudit: async (event) => {
        audits.push(event);
      },
      invokeDirectTextStream: async (candidate, request, onDelta) => {
        calls.push(candidate.id);
        assert.deepEqual(request.messages, [{ role: 'user', content: 'private prompt' }]);
        if (candidate.id === 'one') {
          await onDelta({
            kind: 'delta',
            id: 's',
            created: 4,
            model: 'alias',
            content: 'partial Model A output',
            finishReason: null,
          });
          throw new DirectProviderFailure('server-error', false, false);
        }
        await onDelta({
          kind: 'delta',
          id: 's',
          created: 4,
          model: 'alias',
          content: 'Model B output',
          finishReason: 'stop',
        });
        return {
          status: 'complete',
          id: 's',
          model: 'alias',
          finishReason: 'stop',
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        };
      },
    },
  };
  const result = await invokeManagedTextStream(input);
  assert.equal(result.status, 'failed');
  assert.deepEqual(calls, ['one']);
  assert.equal(frames.length, 1);
  assert.ok(frames[0]?.includes('partial Model A output'));
  assert.equal(
    frames.some((frame) => frame.includes('Model B')),
    false,
  );
  assert.equal(usage.length, 1);
  assert.equal(usage[0]?.possiblyBilled, true);
  assert.equal(usage[0]?.actualInferenceProviderId, 'openai');
  assert.equal(audits.filter((event) => (event as { kind?: string }).kind === 'attempt').length, 1);
});

test('nested prompt-cache part and breakpoint preserve noncanonical caller key order', async () => {
  const rawMessages = [
    {
      role: 'user',
      content: [
        {
          text: 'Cached prefix',
          prompt_cache_breakpoint: { ttl: '30m', mode: 'explicit' },
          type: 'text',
        },
      ],
    },
  ];
  const normalized = snapshotChatMessages(normalizeClientTextMessages(rawMessages));
  assert.equal(
    JSON.stringify(normalized),
    '[{"role":"user","content":[{"text":"Cached prefix","prompt_cache_breakpoint":{"ttl":"30m","mode":"explicit"},"type":"text"}]}]',
  );
  const verified = fixture('openai', {
    origin: 'https://api.openai.com',
    providerKind: 'openai',
  });
  await verified.invoker(candidateFor('openai'), {
    model: 'chat',
    messages: normalized,
  } as ChatRequest);
  assert.ok(
    (verified.calls[0]?.body ?? '').includes(
      '"content":[{"text":"Cached prefix","prompt_cache_breakpoint":{"ttl":"30m","mode":"explicit"},"type":"text"}]',
    ),
  );
});
