import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ChatRequest, createChatHandler } from '../src/gateway/chat-handler.ts';
import { createDirectChatInvoker } from '../src/providers/direct-chat.ts';
import { createOpenRouterChatInvoker } from '../src/providers/openrouter-chat.ts';
import { createOpenRouterTextStreamInvoker } from '../src/providers/openrouter-stream.ts';
import {
  assertRetiredClientRequest,
  assertRetiredClientSdkRequest,
} from './helpers/retired-client-request.ts';

const kinds = ['openai', 'anthropic', 'google', 'openrouter'] as const;
type Kind = (typeof kinds)[number];
function body(kind: Kind) {
  if (kind === 'anthropic')
    return {
      id: 'completion',
      content: [{ type: 'text', text: 'reply' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 2, output_tokens: 1 },
    };
  if (kind === 'google')
    return {
      responseId: 'completion',
      candidates: [{ content: { parts: [{ text: 'reply' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 },
    };
  return {
    id: 'completion',
    created: 1,
    model: 'model',
    system_fingerprint: 'fp_fixture',
    choices: [
      { index: 0, message: { role: 'assistant', content: 'reply' }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 2, completion_tokens: 1 },
  };
}
function adapter(
  kind: Kind,
  cap?: number,
  mutate?: () => void,
  transportFails = false,
  responses?: readonly object[],
) {
  const sent: Record<string, unknown>[] = [];
  let secrets = 0;
  const resolveSecret = async () => {
    secrets++;
    mutate?.();
    return 'fixture-key';
  };
  const fetcher: typeof fetch = async (_, init) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    if (!transportFails && sent.at(-1)?.stream) {
      const chunk = (delta: object, finish_reason: string | null, extra: object = {}) =>
        'data: ' +
        JSON.stringify({
          id: 'gen',
          created: 1,
          object: 'chat.completion.chunk',
          model: 'model',
          system_fingerprint: 'fp_fixture',
          choices: [{ index: 0, delta, finish_reason }],
          ...extra,
        }) +
        '\n\n';
      return new Response(
        chunk({ content: 'reply' }, null) +
          chunk({}, 'stop') +
          chunk({}, 'stop', { usage: { prompt_tokens: 2, completion_tokens: 1 } }) +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    return transportFails
      ? new Response('private fixture upstream error', { status: 400 })
      : Response.json(responses?.[sent.length - 1] ?? body(kind));
  };
  const candidate = {
    id: 'candidate',
    kind: kind === 'openrouter' ? ('delegated' as const) : ('managed' as const),
    providerId: 'provider',
    upstreamModelId: 'model',
  };
  const invoke =
    kind === 'openrouter'
      ? createOpenRouterChatInvoker({ credentialRef: 'secret/reference', resolveSecret, fetcher })
      : createDirectChatInvoker({
          registrations: [
            {
              providerId: 'provider',
              kind,
              credentialRef: 'secret/reference',
              ...(cap !== undefined || kind === 'anthropic' ? { maxOutputTokens: cap ?? 128 } : {}),
            },
          ],
          resolveSecret,
          fetcher,
        });
  return {
    stream: createOpenRouterTextStreamInvoker({
      credentialRef: 'secret/reference',
      resolveSecret,
      fetcher,
    }),
    candidate,
    sent,
    secrets: () => secrets,
    call: (request: ChatRequest) =>
      kind === 'openrouter'
        ? (invoke as ReturnType<typeof createOpenRouterChatInvoker>)(
            { upstreamModelId: 'model', authorizedProviderSlugs: ['provider'] },
            request,
          )
        : (invoke as ReturnType<typeof createDirectChatInvoker>)(candidate, request),
  };
}
function httpFixture(
  kind: Kind,
  options: {
    auth?: boolean;
    usageFail?: boolean;
    outcomeFail?: boolean;
    deny?: boolean;
    explicitDeny?: boolean;
    denyAction?: 'llm:InvokeModel' | 'llm:UseProvider';
    limit?: boolean;
    audit?: boolean;
    fail?: boolean;
    mutate?: () => void;
    responses?: readonly object[];
  } = {},
) {
  const f = adapter(kind, undefined, options.mutate, options.fail, options.responses);
  const audits: unknown[] = [];
  const usage: unknown[] = [];
  let routes = 0;
  const handler = createChatHandler({
    newRequestId: () => 'request',
    authenticate: async () =>
      options.auth
        ? undefined
        : {
            id: 'user',
            active: true,
            credentialId: 'credential',
            policyVersions: [],
            statements: options.deny
              ? []
              : [
                  { effect: 'Allow', actions: ['*'], resources: ['*'] },
                  ...(options.explicitDeny || options.denyAction
                    ? [
                        {
                          effect: 'Deny' as const,
                          actions: [options.denyAction ?? '*'],
                          resources: ['*'],
                        },
                      ]
                    : []),
                ],
          },
    resolveRoute: async () => {
      routes++;
      return kind === 'openrouter'
        ? {
            kind: 'delegated',
            version: 'v1',
            credentialRef: 'secret/reference',
            candidates: [f.candidate],
          }
        : { version: 'v1', candidates: [f.candidate] };
    },
    checkLimit: async () => !options.limit,
    resolveSecret: async () => 'unused',
    writeAudit: async (event) => {
      if (options.outcomeFail && event.kind === 'delegated-attempt')
        throw new Error('private history audit');
      if (options.audit) throw new Error('private fixture');
      audits.push(event);
    },
    writeUsage: async (record) => {
      if (options.usageFail) throw new Error('private history usage');
      usage.push(record);
    },
    invokeOpenRouterTextStream: (_ref, ...args) => f.stream(...args),
    invokeDirect: async (_, chat) => f.call(chat),
    invokeOpenRouter: async (_, __, chat) => f.call(chat),
    resolveVerifiedProviderSlug: async () => 'provider',
  });
  return { ...f, handler, audits, usage, routes: () => routes };
}
function input(fields: Record<string, unknown> = {}) {
  return {
    model: 'chat',
    messages: [{ role: 'user', content: 'private prompt' }],
    max_tokens: 17,
    temperature: 0.4,
    top_p: 0.7,
    n: 1,
    stop: ['marker'],
    response_format: { type: 'text' },
    ...fields,
  };
}
function request(path: string, fields: Record<string, unknown> = {}) {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
    body: JSON.stringify(input(fields)),
  });
}

function safe(f: ReturnType<typeof httpFixture>) {
  assert.doesNotMatch(
    JSON.stringify([f.audits, f.usage]),
    /exclude|reasoning|private|fixture-key/u,
  );
}
test('retired boundary: exclusion preserves exact booleans and omission alongside supported controls on both bases and modes', async () => {
  for (const stream of [false, true])
    for (const exclude of [undefined, false, true])
      await assertRetiredClientRequest({
        stream,
        reasoning: {
          effort: 'high',
          summary: 'concise',
          ...(exclude === undefined ? {} : { exclude }),
        },
        reasoning_effort: 'high',
      });
  for (const exclude of [false, true]) await assertRetiredClientRequest({ reasoning: { exclude } });
});

test('invalid exclusion and effort conflicts reject before routing and credentials', async () => {
  for (const reasoning of [
    { exclude: null },
    { exclude: 'true' },
    { exclude: 0 },
    { exclude: [] },
    { exclude: {} },
    { exclude: true, enabled: 'private' },
    { exclude: false, max_tokens: 0 },
    { exclude: true, effort: 'low' },
    { exclude: true, effort: null },
  ]) {
    const f = httpFixture('openrouter');
    assert.equal(
      (
        await f.handler(
          request('/api/v1/chat/completions', { reasoning, reasoning_effort: 'high' }),
        )
      ).status,
      400,
    );
    assert.equal(f.routes(), 0);
    assert.equal(f.secrets(), 0);
    safe(f);
  }
  for (const reasoning of [{ exclude: undefined }, { exclude: null }, { exclude: 'private' }]) {
    const f = adapter('openrouter');
    await assert.rejects(() => f.call(input({ reasoning }) as unknown as ChatRequest));
    assert.equal(f.secrets(), 0);
    assert.equal(f.sent.length, 0);
  }
});
test('retired boundary: exclusion getters are captured once and frozen before async mutation with safe accessor failures', async () => {
  let reads = 0;
  const config = Object.defineProperty({ summary: 'auto' }, 'exclude', {
    enumerable: true,
    get: () => {
      reads++;
      return reads === 1;
    },
  });
  const f = adapter('openrouter');
  await assert.rejects(f.call(input({ reasoning: config }) as unknown as ChatRequest));
  assert.equal(reads, 1);
  assert.deepEqual(f.sent, []);
  assert.equal(f.secrets(), 0);
  const reasoning = { exclude: false, effort: 'low' };
  const late = adapter('openrouter', undefined, () => {
    reasoning.exclude = true;
    reasoning.effort = 'private';
  });
  await assert.rejects(late.call(input({ reasoning }) as unknown as ChatRequest));
  assert.deepEqual(late.sent, []);
  assert.equal(late.secrets(), 0);
  for (const kind of kinds) {
    const malformed = Object.defineProperty({}, 'exclude', {
      enumerable: true,
      get: () => {
        throw new Error('private accessor');
      },
    });
    const denied = adapter(kind);
    await assert.rejects(
      () => denied.call(input({ reasoning: malformed }) as unknown as ChatRequest),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /private/u);
        return true;
      },
    );
    assert.equal(denied.secrets(), 0);
  }
});
test('native providers reject exclusion before secrets and usage', async () => {
  for (const kind of ['openai', 'anthropic', 'google'] as const)
    for (const exclude of [false, true]) {
      const f = httpFixture(kind);
      assert.equal(
        (await f.handler(request('/v1/chat/completions', { reasoning: { exclude } }))).status,
        502,
      );
      assert.equal(f.secrets(), 0);
      assert.equal(f.sent.length, 0);
      assert.equal(f.usage.length, 0);
      safe(f);
    }
});
test('retired boundary: exclusion retains authentication IAM limits persistence privacy and billing including streams', async () => {
  for (const [options, status] of [
    [{ auth: true }, 401, false],
    [{ deny: true }, 403, false],
    [{ explicitDeny: true }, 403, false],
    [{ denyAction: 'llm:InvokeModel' }, 403, false],
    [{ denyAction: 'llm:UseProvider' }, 403, false],
    [{ limit: true }, 429, false],
    [{ audit: true }, 503, false],
    [{ usageFail: true }, 503, true],
    [{ outcomeFail: true }, 503, true],
    [{ fail: true }, 502, true],
  ] as const) {
    const f = httpFixture('openrouter', options);
    const response = await f.handler(
      request('/api/v1/chat/completions', { reasoning: { exclude: true } }),
    );
    assert.equal(response.status, status === 401 || status === 403 ? status : 503);
    assert.equal(f.secrets(), 0);
    assert.equal(f.sent.length, 0);
    assert.doesNotMatch(await response.text(), /private|fixture-key/u);
    safe(f);
    assert.deepEqual(f.usage, []);
  }
  for (const options of [{ usageFail: true }, { outcomeFail: true }]) {
    const f = httpFixture('openrouter', options);
    const response = await f.handler(
      request('/v1/chat/completions', { stream: true, reasoning: { exclude: false } }),
    );
    assert.equal(response.status, 503);
    const wire = await response.text();
    assert.match(wire, /"error"/u);
    assert.equal(f.secrets(), 0);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.usage, []);
    assert.doesNotMatch(wire, /\[DONE\]|private|fixture-key/u);
    safe(f);
  }
});
test('retired boundary: exclusion accepts historical input before denial foring does not locally strip returned reasoning or fabricate reduced accounting', async () => {
  const upstream = {
    ...body('openrouter'),
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: 'reply',
          reasoning: 'private reasoning',
          reasoning_details: [{ type: 'reasoning.summary', summary: 'private summary' }],
        },
        finish_reason: 'stop',
      },
    ],
  };
  const f = httpFixture('openrouter', { responses: [upstream] });
  const response = await f.handler(
    request('/v1/chat/completions', { reasoning: { exclude: true, summary: 'concise' } }),
  );
  assert.equal(response.status, 503);
  assert.equal(f.secrets(), 0);
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.usage, []);
  assert.doesNotMatch(await response.text(), /private|fixture-key|\[DONE\]/u);
  safe(f);
  for (const content of ['', null]) {
    const empty = {
      ...body('openrouter'),
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'length' }],
    };
    const failed = httpFixture('openrouter', { responses: [empty] });
    const result = await failed.handler(
      request('/v1/chat/completions', { reasoning: { exclude: true } }),
    );
    assert.equal(result.status, 503);
    assert.equal(failed.secrets(), 0);
    assert.deepEqual(failed.sent, []);
    assert.deepEqual(failed.usage, []);
    safe(failed);
  }
});
test('retired boundary: actual OpenAI-compatible SDK preserves raw exclusion through both chat bases and stream modes', async () => {
  for (const stream of [false, true])
    for (const exclude of [false, true])
      await assertRetiredClientSdkRequest({ stream, reasoning: { exclude, summary: 'concise' } }, [
        'reasoning.exclude',
      ]);
});

test('retired boundary: pinned OpenRouter SDK stripping exclusion remains an explicit compatibility gap', async () => {
  for (const stream of [false, true])
    for (const exclude of [false, true])
      await assertRetiredClientSdkRequest({ stream, reasoning: { exclude, summary: 'concise' } }, [
        'reasoning.exclude',
      ]);
});
