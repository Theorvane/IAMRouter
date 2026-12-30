import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntime,
} from '../src/gateway/self-service-runtime.ts';
import {
  actor,
  chatCompletion,
  selfServiceFixture,
  syntheticUpstream,
  type UpstreamReply,
} from './helpers/self-service-fixture.ts';

const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];
const model = (id: string, accountId = 'one', extra: Record<string, unknown> = {}) => ({
  id,
  accountId,
  upstreamModelId: id,
  ...extra,
});
const ranked = (...ids: string[]) =>
  ids.map((modelId, priority) => ({ modelId, priority, weight: 1 }));

type WireCall = {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly headers: Record<string, unknown>;
};
type Reply = (call: WireCall) => UpstreamReply;

async function gateway(f: Awaited<ReturnType<typeof selfServiceFixture>>, reply: Reply) {
  const wire: WireCall[] = [];
  const runtime: SelfServiceRuntime = createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
    random: () => 0,
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticUpstream(({ options, body }) => {
      const call: WireCall = {
        method: String(options.method ?? 'POST'),
        path: String(options.path),
        body,
        headers: options.headers as Record<string, unknown>,
      };
      wire.push(call);
      return reply(call);
    }),
  });
  let requests = 0;
  const handler = createPostgresOwnedChatHandler({
    connection: f.connection,
    now: () => 1000,
    newRequestId: () => `req-${++requests}`,
    bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
    resolveSecret: async () => {
      throw new Error('legacy secret used');
    },
    loadRuntimeApproval: async () => {
      throw new Error('legacy approval used');
    },
    readHealth: () => {
      throw new Error('legacy health used');
    },
    resolveEvidence: async () => undefined,
    selfServiceRuntime: runtime,
  });
  const principals = new Map<string, Awaited<ReturnType<typeof f.principal>>>();
  const tokens = new Map<string, string>();
  async function tokenFor(principalId: string, statements = ALLOW_ALL) {
    let token = tokens.get(principalId);
    if (!token) {
      const principal = await f.principal(principalId, statements);
      principals.set(principalId, principal);
      const issued = await createProxyTokenService({
        store: createPostgresProxyCredentialStore(f.connection),
        now: () => 1000,
      }).issue({
        principalId,
        actorId: principalId,
        requestId: 'issue',
        expiresAt: 100000,
      });
      token = issued.token;
      tokens.set(principalId, token);
    }
    return token;
  }
  return {
    runtime,
    principals,
    async chat(
      modelId: string,
      fields: Record<string, unknown> = {},
      options: { readonly principal?: string; readonly messages?: unknown } = {},
    ) {
      wire.length = 0;
      const token = await tokenFor(options.principal ?? 'user:reader');
      const response = await handler(
        new Request('https://gateway.example.com/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: modelId,
            messages: options.messages ?? [{ role: 'user', content: 'Hello' }],
            ...fields,
          }),
        }),
      );
      const text = await response.text();
      let json: Record<string, unknown> | undefined;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = undefined;
      }
      return { status: response.status, text, json, wire: [...wire] };
    },
  };
}

const googleReply = (text: string, cachedContentTokenCount?: number): UpstreamReply => ({
  body: JSON.stringify({
    responseId: 'gemini-response',
    candidates: [
      {
        content: { role: 'model', parts: [{ text }] },
        finishReason: 'STOP',
      },
    ],
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 2,
      totalTokenCount: 12,
      ...(cachedContentTokenCount === undefined ? {} : { cachedContentTokenCount }),
    },
  }),
});

test('failover preserves the canonical request and never appends partial output', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        model('model-a', 'a', { capabilities: ['text', 'tools'] }),
        model('model-b', 'b', { capabilities: ['text', 'tools'] }),
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/failover', strategy: 'priority', candidates: ranked('model-a', 'model-b') },
      ],
    });
    const gatewayFixture = await gateway(f, (call) => {
      if (call.path === '/v1/chat/completions') {
        const parsed = JSON.parse(call.body) as { model?: string };
        return parsed.model === 'model-a'
          ? { status: 503, body: '{}' }
          : { body: chatCompletion('model-b') };
      }
      return { status: 503, body: '{}' };
    });
    const tools = [
      {
        type: 'function',
        function: {
          name: 'lookup',
          parameters: {
            type: 'object',
            properties: { zeta: { type: 'string' }, alpha: { type: 'string' } },
          },
        },
      },
    ];
    const messages = [
      { role: 'system', content: 'Static instructions' },
      { role: 'user', content: 'Hello' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'lookup', arguments: '{"z":1,"a":2}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-1', content: 'result' },
    ];
    const answer = await gatewayFixture.chat(
      'router/failover',
      { tools, temperature: 0.2 },
      { messages },
    );
    assert.equal(answer.status, 200, answer.text);
    assert.equal(answer.wire.length, 2);
    const bodies = answer.wire.map((call) => JSON.parse(call.body) as Record<string, unknown>);
    assert.equal((bodies[0] as { model: string }).model, 'model-a');
    assert.equal((bodies[1] as { model: string }).model, 'model-b');
    const stripModel = (body: Record<string, unknown>) => {
      const { model: _model, ...rest } = body;
      return rest;
    };
    assert.deepEqual(stripModel(bodies[0]!), stripModel(bodies[1]!));
    assert.deepEqual(bodies[0]!.messages, messages);
    const bodyText = answer.wire[1]!.body;
    assert.ok(bodyText.indexOf('"zeta"') < bodyText.indexOf('"alpha"'));
    assert.ok(bodyText.includes('{\\"z\\":1,\\"a\\":2}'));
  } finally {
    await f.close();
  }
});

test('incompatible destinations are skipped before dispatch for signed history', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'compat',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
      credential: 'synthetic-groq-key',
    });
    await f.addAccount({
      accountId: 'google',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-key',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        model('compat-first', 'compat', { capabilities: ['text', 'tools'] }),
        model('gemini', 'google', { capabilities: ['text', 'tools'] }),
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/mixed', strategy: 'priority', candidates: ranked('compat-first', 'gemini') },
        { id: 'router/compat', strategy: 'priority', candidates: ranked('compat-first') },
      ],
    });
    const messages = [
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
    ];
    const gatewayFixture = await gateway(f, (call) =>
      call.path.includes(':generateContent')
        ? googleReply('Google answer')
        : { status: 503, body: '{}' },
    );
    const mixed = await gatewayFixture.chat('router/mixed', {}, { messages });
    assert.equal(mixed.status, 200, mixed.text);
    assert.deepEqual(
      mixed.wire.map((call) => call.path),
      ['/v1beta/models/gemini:generateContent'],
    );
    assert.ok(mixed.wire[0]!.body.includes('"thoughtSignature":"opaque-signature"'));
    assert.ok(mixed.wire[0]!.body.includes('"args":{"z":1,"a":2}'));
    const incompatibleOnly = await gatewayFixture.chat('router/compat', {}, { messages });
    assert.equal(incompatibleOnly.status, 400);
    assert.equal(incompatibleOnly.wire.length, 0);
  } finally {
    await f.close();
  }
});

test('self-service provider-only cache directives never reach unverified compatible hosts', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'groq',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
      credential: 'synthetic-groq-key',
    });
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      credential: 'synthetic-openai-key',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('groq-model', 'groq'), model('openai-model', 'openai')],
    });
    const gatewayFixture = await gateway(f, () => ({ body: chatCompletion('model') }));
    for (const fields of [
      { prompt_cache_key: 'cache-key' },
      { prompt_cache_options: { mode: 'explicit', ttl: '30m' } },
      { cache_control: { type: 'ephemeral', ttl: '1h' } },
    ]) {
      const answer = await gatewayFixture.chat('groq-model', fields);
      assert.equal(answer.status, 400, JSON.stringify(fields));
      assert.equal(answer.wire.length, 0);
    }
    const official = await gatewayFixture.chat('openai-model', {
      prompt_cache_key: 'cache-key',
      prompt_cache_options: { mode: 'explicit', ttl: '30m' },
    });
    assert.equal(official.status, 200, official.text);
    const body = JSON.parse(official.wire[0]!.body) as Record<string, unknown>;
    assert.equal(body.prompt_cache_key, 'cache-key');
    assert.deepEqual(body.prompt_cache_options, { mode: 'explicit', ttl: '30m' });
  } finally {
    await f.close();
  }
});

test('Google explicit cached content is opt-in, bounded, scoped, and never created by default', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'google',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-key',
    });
    await f.addAccount({
      accountId: 'other-google',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-key-2',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        model('gemini-a', 'google'),
        model('gemini-b', 'google'),
        model('gemini-other', 'other-google'),
      ],
    });
    let creates = 0;
    const createdBodies: Record<string, unknown>[] = [];
    const deleted: string[] = [];
    const gatewayFixture = await gateway(f, (call) => {
      if (call.path === '/v1beta/cachedContents' && call.method === 'POST') {
        creates++;
        const parsed = JSON.parse(call.body) as Record<string, unknown>;
        createdBodies.push(parsed);
        const modelName = String(parsed.model ?? '');
        return {
          body: JSON.stringify({
            name: `cachedContents/cache-${creates}`,
            model: modelName,
          }),
        };
      }
      if (call.method === 'DELETE' && call.path.startsWith('/v1beta/cachedContents/')) {
        deleted.push(call.path);
        return { status: 204, body: '' };
      }
      if (call.path.includes(':generateContent')) return googleReply('Cached answer', 7);
      return { status: 503, body: '{}' };
    });
    const defaultAnswer = await gatewayFixture.chat('gemini-a');
    assert.equal(defaultAnswer.status, 200, defaultAnswer.text);
    assert.equal(creates, 0);
    assert.equal(JSON.parse(defaultAnswer.wire[0]!.body).cachedContent, undefined);
    assert.equal(JSON.parse(defaultAnswer.wire[0]!.body).contents.length, 1);

    const createAnswer = await gatewayFixture.chat(
      'gemini-a',
      { google_cache: { mode: 'create', ttl_seconds: 120 } },
      {
        messages: [
          { role: 'system', content: 'Static instructions' },
          { role: 'user', content: 'Question' },
        ],
      },
    );
    assert.equal(createAnswer.status, 200, createAnswer.text);
    assert.equal(creates, 1);
    assert.equal(createdBodies[0]!.ttl, '120s');
    assert.equal(createdBodies[0]!.model, 'models/gemini-a');
    assert.deepEqual(createAnswer.json?.google_cache, {
      name: 'cachedContents/cache-1',
      expires_at_ms: 121000,
    });
    const generated = JSON.parse(createAnswer.wire[1]!.body) as Record<string, unknown>;
    assert.equal(generated.cachedContent, 'cachedContents/cache-1');
    assert.equal(generated.systemInstruction, undefined);
    assert.deepEqual(generated.contents, [{ role: 'user', parts: [{ text: 'Question' }] }]);
    assert.equal(
      (createAnswer.json?.usage as { prompt_tokens_details?: { cached_tokens?: number } })
        ?.prompt_tokens_details?.cached_tokens,
      7,
    );

    const defaultTtl = await gatewayFixture.chat(
      'gemini-a',
      { google_cache: { mode: 'create' } },
      {
        messages: [
          { role: 'system', content: 'Static' },
          { role: 'user', content: 'Q' },
        ],
      },
    );
    assert.equal(defaultTtl.status, 200, defaultTtl.text);
    assert.equal(createdBodies[1]!.ttl, '600s');
    for (const ttl_seconds of [59, 3601, 1.5, '60']) {
      const invalidTtl = await gatewayFixture.chat('gemini-a', {
        google_cache: { mode: 'create', ttl_seconds },
      });
      assert.equal(invalidTtl.status, 400, String(ttl_seconds));
      assert.equal(invalidTtl.wire.length, 0);
    }
    for (const google_cache of [
      { mode: 'reference', name: 'https://evil.example/cachedContents/x' },
      { mode: 'reference', name: 'cachedContents/x', ttl_seconds: 60 },
      { mode: 'create', name: 'cachedContents/x' },
      { mode: 'implicit' },
      { mode: 'reference', name: 'cachedContents/x', extra: true },
    ]) {
      const malformed = await gatewayFixture.chat('gemini-a', { google_cache });
      assert.equal(malformed.status, 400);
      assert.equal(malformed.wire.length, 0);
    }

    const referenceAnswer = await gatewayFixture.chat(
      'gemini-a',
      { google_cache: { mode: 'reference', name: 'cachedContents/cache-1' } },
      { messages: [{ role: 'user', content: 'Next question' }] },
    );
    assert.equal(referenceAnswer.status, 200, referenceAnswer.text);
    assert.equal(creates, 2);
    assert.equal(JSON.parse(referenceAnswer.wire[0]!.body).cachedContent, 'cachedContents/cache-1');
    const aliasAnswer = await gatewayFixture.chat(
      'gemini-a',
      { cached_content: 'cachedContents/cache-1' },
      { messages: [{ role: 'user', content: 'Alias question' }] },
    );
    assert.equal(aliasAnswer.status, 200, aliasAnswer.text);
    assert.equal(JSON.parse(aliasAnswer.wire[0]!.body).cachedContent, 'cachedContents/cache-1');
    const both = await gatewayFixture.chat('gemini-a', {
      google_cache: { mode: 'reference', name: 'cachedContents/cache-1' },
      cached_content: 'cachedContents/cache-1',
    });
    assert.equal(both.status, 400);
    assert.equal(both.wire.length, 0);

    for (const wrongTarget of ['gemini-b', 'gemini-other']) {
      const mismatched = await gatewayFixture.chat(wrongTarget, {
        google_cache: { mode: 'reference', name: 'cachedContents/cache-1' },
      });
      assert.equal(mismatched.status, 400, wrongTarget);
      assert.equal(mismatched.wire.length, 0);
    }
    const crossPrincipal = await gatewayFixture.chat(
      'gemini-a',
      { google_cache: { mode: 'reference', name: 'cachedContents/cache-1' } },
      { principal: 'user:other' },
    );
    assert.equal(crossPrincipal.status, 400);
    assert.equal(crossPrincipal.wire.length, 0);

    const owner = gatewayFixture.principals.get('user:reader');
    const other = gatewayFixture.principals.get('user:other');
    assert.ok(owner && other);
    await assert.rejects(
      gatewayFixture.runtime.deleteGoogleCachedContent({
        principal: other,
        name: 'cachedContents/cache-1',
      }),
      (error: unknown) => (error as { status?: number }).status === 403,
    );
    assert.equal(deleted.length, 0);
    assert.deepEqual(
      await gatewayFixture.runtime.deleteGoogleCachedContent({
        principal: owner,
        name: 'cachedContents/cache-1',
      }),
      { deleted: true },
    );
    assert.deepEqual(deleted, ['/v1beta/cachedContents/cache-1']);
    await assert.rejects(
      gatewayFixture.runtime.deleteGoogleCachedContent({
        principal: owner,
        name: 'cachedContents/cache-1',
      }),
      (error: unknown) => (error as { status?: number }).status === 400,
    );
  } finally {
    await f.close();
  }
});

test('Google cache options reject non-Google routes and failover never creates or deletes caches', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'groq',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
      credential: 'synthetic-groq-key',
    });
    await f.addAccount({
      accountId: 'g1',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-key-1',
    });
    await f.addAccount({
      accountId: 'g2',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-key-2',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('groq-only', 'groq'), model('gem-one', 'g1'), model('gem-two', 'g2')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/google', strategy: 'priority', candidates: ranked('gem-one', 'gem-two') },
      ],
    });
    let creates = 0;
    let deletes = 0;
    const generateCalls: string[] = [];
    const gatewayFixture = await gateway(f, (call) => {
      if (call.method === 'POST' && call.path === '/v1beta/cachedContents') {
        creates++;
        const parsed = JSON.parse(call.body) as { model?: string };
        return {
          body: JSON.stringify({ name: `cachedContents/cache-${creates}`, model: parsed.model }),
        };
      }
      if (call.method === 'DELETE') {
        deletes++;
        return { status: 204, body: '' };
      }
      if (call.path.includes(':generateContent')) {
        generateCalls.push(call.path);
        return { status: 503, body: '{}' };
      }
      return { status: 503, body: '{}' };
    });
    const nonGoogle = await gatewayFixture.chat('groq-only', {
      google_cache: { mode: 'reference', name: 'cachedContents/cache-1' },
    });
    assert.equal(nonGoogle.status, 400);
    assert.equal(nonGoogle.wire.length, 0);

    const failedCreate = await gatewayFixture.chat(
      'router/google',
      { google_cache: { mode: 'create', ttl_seconds: 60 } },
      {
        messages: [
          { role: 'system', content: 'Static' },
          { role: 'user', content: 'Q' },
        ],
      },
    );
    assert.equal(failedCreate.status, 502);
    assert.equal(creates, 1);
    assert.equal(deletes, 0);
    assert.deepEqual(generateCalls, ['/v1beta/models/gem-one:generateContent']);

    const created = await gatewayFixture.chat(
      'gem-one',
      { google_cache: { mode: 'create', ttl_seconds: 60 } },
      {
        messages: [
          { role: 'system', content: 'Static' },
          { role: 'user', content: 'Q' },
        ],
      },
    );
    assert.equal(created.status, 502);
    assert.equal(creates, 2);
    const referenceFailover = await gatewayFixture.chat('router/google', {
      google_cache: { mode: 'reference', name: 'cachedContents/cache-2' },
    });
    assert.equal(referenceFailover.status, 502);
    assert.equal(creates, 2);
    assert.equal(deletes, 0);
    assert.deepEqual(generateCalls.slice(-1), ['/v1beta/models/gem-one:generateContent']);
  } finally {
    await f.close();
  }
});
