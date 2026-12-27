import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ChatRequest, createChatHandler } from '../src/gateway/chat-handler.ts';
import { createDirectChatInvoker } from '../src/providers/direct-chat.ts';
import { createOpenRouterChatInvoker } from '../src/providers/openrouter-chat.ts';
import { assertRetiredClientSdkRequest } from './helpers/retired-client-request.ts';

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
function adapter(kind: Kind, cap?: number, mutate?: () => void, transportFails = false) {
  const sent: Record<string, unknown>[] = [];
  let secrets = 0;
  const resolveSecret = async () => {
    secrets++;
    mutate?.();
    return 'fixture-key';
  };
  const fetcher: typeof fetch = async (_, init) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return transportFails
      ? new Response('private fixture unsupported top_p error', { status: 400 })
      : Response.json(body(kind));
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
    deny?: boolean;
    explicitDeny?: boolean;
    limit?: boolean;
    audit?: boolean;
    ledger?: boolean;
    outcomeAudit?: boolean;
    fail?: boolean;
    mutate?: () => void;
  } = {},
) {
  const f = adapter(kind, undefined, options.mutate, options.fail);
  const audits: unknown[] = [];
  const usage: unknown[] = [];
  let routes = 0;
  const handler = createChatHandler({
    newRequestId: () => 'request',
    authenticate: async () => ({
      id: 'user',
      active: true,
      credentialId: 'credential',
      policyVersions: [],
      statements: options.deny
        ? []
        : [
            { effect: 'Allow', actions: ['*'], resources: ['*'] },
            ...(options.explicitDeny
              ? [{ effect: 'Deny' as const, actions: ['*'], resources: ['*'] }]
              : []),
          ],
    }),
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
      if (options.audit || (options.outcomeAudit && event.kind === 'delegated-attempt'))
        throw new Error('private fixture');
      audits.push(event);
    },
    writeUsage: async (record) => {
      if (options.ledger) throw new Error('private ledger');
      usage.push(record);
    },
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

test('retired repetition_penalty denies both public bases before credentials', async () => {
  for (const path of ['/v1/chat/completions', '/api/v1/chat/completions']) {
    const f = httpFixture('openrouter');
    const response = await f.handler(request(path, { repetition_penalty: 1.25 }));
    assert.equal(response.status, 503);
    assert.equal(f.secrets(), 0);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.usage, []);
  }
});

for (const kind of kinds)
  test(`${kind}: repetition_penalty defaults, range and destination support stay explicit`, async () => {
    for (const path of ['/v1/chat/completions', '/api/v1/chat/completions'])
      for (const value of [undefined, null, 0, 0.25, 1, 1.25, 2]) {
        const f = httpFixture(kind),
          unsupported = kind !== 'openrouter' && value !== undefined && value !== null;
        const response = await f.handler(
          request(path, value === undefined ? {} : { repetition_penalty: value }),
        );
        assert.equal(response.status, kind === 'openrouter' ? 503 : unsupported ? 502 : 200);
        assert.equal(f.secrets(), kind === 'openrouter' || unsupported ? 0 : 1);
        assert.equal(f.sent.length, kind === 'openrouter' || unsupported ? 0 : 1);
        assert.equal(f.usage.length, kind === 'openrouter' || unsupported ? 0 : 1);
        if (kind !== 'openrouter' && !unsupported)
          assert.equal(f.sent[0]?.repetition_penalty, value ?? undefined);
      }
  });
const invalids = [-0.1, 2.1, 'private invalid', true, [], {}];
test('malformed repetition_penalty rejects before routing and native credential access', async () => {
  for (const path of ['/v1/chat/completions', '/api/v1/chat/completions'])
    for (const value of invalids) {
      const f = httpFixture('openrouter'),
        response = await f.handler(request(path, { repetition_penalty: value }));
      assert.equal(response.status, 400);
      assert.equal(f.routes(), 0);
      assert.equal(f.secrets(), 0);
      assert.equal(f.usage.length, 0);
      assert.doesNotMatch(await response.text(), /private/u);
      assert.doesNotMatch(JSON.stringify(f.audits), /private/u);
    }
  for (const kind of kinds)
    for (const value of [
      ...invalids,
      NaN,
      Infinity,
      -Infinity,
      ...(kind === 'openrouter' ? [] : [0, 1, 2]),
    ]) {
      const f = adapter(kind);
      await assert.rejects(
        () => f.call(input({ repetition_penalty: value }) as unknown as ChatRequest),
        (error: unknown) =>
          error instanceof Error && 'possiblyBilled' in error && error.possiblyBilled === false,
      );
      assert.equal(f.secrets(), 0);
      assert.equal(f.sent.length, 0);
    }
});
test('delegated repetition_penalty is captured once before asynchronous credential resolution', async () => {
  const mutable = { ...input(), repetition_penalty: 1.25 };
  const f = adapter('openrouter', undefined, () => {
    mutable.repetition_penalty = 0.9;
  });
  await assert.rejects(f.call(mutable as unknown as ChatRequest));
  assert.deepEqual(f.sent, []);
  assert.equal(f.secrets(), 0);
  assert.equal(mutable.repetition_penalty, 1.25);
  let reads = 0;
  const getter = Object.defineProperty(input(), 'repetition_penalty', {
    get: () => {
      reads++;
      return reads === 1 ? 0.3 : -1;
    },
  });
  const observed = adapter('openrouter');
  await assert.rejects(observed.call(getter as unknown as ChatRequest));
  assert.deepEqual(observed.sent, []);
  assert.equal(observed.secrets(), 0);
  assert.equal(reads, 1);
});
test('repetition_penalty retains denial, limit, safe transport failure and accounting boundaries', async () => {
  for (const options of [
    { deny: true },
    { explicitDeny: true },
    { limit: true },
    { audit: true },
  ]) {
    const f = httpFixture('openrouter', options),
      response = await f.handler(request('/api/v1/chat/completions', { repetition_penalty: 0.2 }));
    assert.equal(response.status, options.deny || options.explicitDeny ? 403 : 503);
    assert.equal(f.secrets(), 0);
    assert.equal(f.sent.length, 0);
    assert.equal(f.usage.length, 0);
  }
  const f = httpFixture('openrouter', { fail: true });
  const response = await f.handler(
    request('/api/v1/chat/completions', { repetition_penalty: 0.2 }),
  );
  assert.equal(response.status, 503);
  assert.equal(f.secrets(), 0);
  assert.deepEqual(f.sent, []);
  assert.equal(f.usage.length, 0);
  assert.doesNotMatch(await response.text(), /private|fixture-key/u);
  assert.doesNotMatch(JSON.stringify([f.audits, f.usage]), /private prompt|fixture-key/u);
});
test('actual SDK sockets deny retired repetition_penalty on both bases', async () => {
  await assertRetiredClientSdkRequest({ repetition_penalty: 1.25 });
});

test('delegated repetition_penalty cannot return success before required ledger and outcome audit', async () => {
  for (const options of [{ ledger: true }, { outcomeAudit: true }]) {
    const f = httpFixture('openrouter', options),
      response = await f.handler(request('/api/v1/chat/completions', { repetition_penalty: 0.2 }));
    assert.equal(response.status, 503);
    assert.equal(f.secrets(), 0);
    assert.equal(f.sent.length, 0);
    assert.equal(f.usage.length, 0);
    assert.doesNotMatch(await response.text(), /private|fixture-key/u);
  }
});
