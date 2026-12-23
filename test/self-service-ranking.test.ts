import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import {
  actor,
  chatCompletion,
  selfServiceFixture,
  syntheticUpstream,
  type UpstreamReply,
} from './helpers/self-service-fixture.ts';

const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];
type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;

/** The external OpenAI-compatible endpoint with a real proxy token and a controlled upstream. */
async function externalGateway(
  f: Fixture,
  reply: (model: string) => UpstreamReply,
  options: {
    readonly statements?: Parameters<Fixture['principal']>[1];
    readonly jevChoice?: SelfServiceRuntimePorts['jevChoice'];
    readonly reader?: string;
  } = {},
) {
  const principalId = options.reader ?? 'user:reader';
  await f.principal(principalId, options.statements ?? ALLOW_ALL);
  const calls: string[] = [];
  const wire: { path: string; headers: Record<string, unknown>; body: string }[] = [];
  let request = 0;
  const handler = createPostgresOwnedChatHandler({
    connection: f.connection,
    now: () => 1000,
    newRequestId: () => `${principalId}-${++request}`,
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
    selfServiceRuntime: createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      random: () => 0,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      ...(options.jevChoice ? { jevChoice: options.jevChoice } : {}),
      httpsRequest: syntheticUpstream(({ options: sent, body }) => {
        const path = String(sent.path);
        const model =
          (JSON.parse(body) as { model?: string }).model ??
          /models\/([^:]+):/u.exec(path)?.[1] ??
          '';
        calls.push(model);
        wire.push({ path, headers: sent.headers as Record<string, unknown>, body });
        return reply(model);
      }),
    }),
  });
  const { token } = await createProxyTokenService({
    store: createPostgresProxyCredentialStore(f.connection),
    now: () => 1000,
  }).issue({ principalId, actorId: principalId, requestId: 'issue', expiresAt: 100000 });
  return {
    wire,
    /** Returns the upstream contact order of exactly this request. */
    async chat(model: string) {
      calls.length = 0;
      wire.length = 0;
      const response = await handler(
        new Request('https://gateway.example.com/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Hello' }] }),
        }),
      );
      return { status: response.status, text: await response.text(), calls: [...calls] };
    },
  };
}
const model = (id: string, accountId = 'one') => ({ id, accountId, upstreamModelId: id });
const ranked = (...ids: string[]) => ids.map((modelId, priority) => ({ modelId, priority }));
const ok = (id: string): UpstreamReply => ({ body: chatCompletion(id) });

test('two routers rank the same activated models differently and execute exactly that order', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('alpha'), model('beta'), model('gamma')],
    });
    // Deliberately opposite to model-ID order in one router, so an ID sort cannot pass.
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/fast', strategy: 'priority', candidates: ranked('gamma', 'alpha', 'beta') },
        { id: 'router/smart', strategy: 'priority', candidates: ranked('beta', 'gamma', 'alpha') },
      ],
    });
    const saved = await f.service.listRouters();
    assert.deepEqual(
      saved.routers.map((router) => router.candidates.map((c) => c.modelId)),
      [
        ['gamma', 'alpha', 'beta'],
        ['beta', 'gamma', 'alpha'],
      ],
    );
    const healthy = await externalGateway(f, ok);
    assert.deepEqual((await healthy.chat('router/fast')).calls, ['gamma']);
    assert.deepEqual((await healthy.chat('router/smart')).calls, ['beta']);

    const firstDown = (down: string[]) => (id: string) =>
      down.includes(id) ? { status: 503, body: '{}' } : ok(id);
    const fast = await externalGateway(f, firstDown(['gamma']), { reader: 'user:fast' });
    const fastAnswer = await fast.chat('router/fast');
    assert.equal(fastAnswer.status, 200, fastAnswer.text);
    assert.deepEqual(fastAnswer.calls, ['gamma', 'alpha']);
    assert.match(fastAnswer.text, /Answer alpha/u);
    const smart = await externalGateway(f, firstDown(['beta', 'gamma']), { reader: 'user:smart' });
    assert.deepEqual((await smart.chat('router/smart')).calls, ['beta', 'gamma', 'alpha']);
  } finally {
    await f.close();
  }
});

test('a switched-off entry keeps its rank but is never called', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('alpha'), model('beta'), model('gamma')],
    });
    const candidates = ranked('gamma', 'beta', 'alpha').map((entry) => ({
      ...entry,
      enabled: entry.modelId !== 'gamma',
    }));
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/one', strategy: 'priority', candidates },
        {
          id: 'router/off',
          strategy: 'priority',
          candidates: [{ modelId: 'alpha', priority: 0, enabled: false }],
        },
      ],
    });
    assert.deepEqual((await f.service.listRouters()).routers[0]?.candidates, [
      { modelId: 'gamma', priority: 0, weight: 1, enabled: false },
      { modelId: 'beta', priority: 1, weight: 1 },
      { modelId: 'alpha', priority: 2, weight: 1 },
    ]);
    const gateway = await externalGateway(f, () => ({ status: 503, body: '{}' }));
    assert.deepEqual((await gateway.chat('router/one')).calls, ['beta', 'alpha']);
    const off = await gateway.chat('router/off');
    assert.notEqual(off.status, 200);
    assert.deepEqual(off.calls, []);
    // Switching a model off removes it from every router without editing them.
    await f.service.writeModel(actor, { action: 'deactivate', ids: ['beta'] });
    const next = await externalGateway(f, ok, { reader: 'user:next' });
    assert.deepEqual((await next.chat('router/one')).calls, ['alpha']);
  } finally {
    await f.close();
  }
});

test('rank meaning per mode: Jev falls back in rank order; weighted and fastest ignore it in one group', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('alpha'), model('beta'), model('gamma')],
    });
    const group = ['gamma', 'beta', 'alpha'].map((modelId) => ({
      modelId,
      priority: 0,
      weight: modelId === 'beta' ? 1000 : 1,
    }));
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/jev', strategy: 'jev', candidates: ranked('gamma', 'beta', 'alpha') },
        { id: 'router/weighted', strategy: 'weighted', candidates: group },
        { id: 'router/latency', strategy: 'latency', candidates: group },
      ],
    });
    const chosen = await externalGateway(
      f,
      (id) => (id === 'alpha' ? { status: 503, body: '{}' } : ok(id)),
      {
        jevChoice: {
          origin: 'https://jev.example.com',
          decide: async () => ({
            outcome: 'selected',
            choice: 'alpha',
            fallbackStrategy: 'priority',
          }),
        },
      },
    );
    assert.deepEqual((await chosen.chat('router/jev')).calls, ['alpha', 'gamma']);
    const broken = await externalGateway(f, ok, {
      reader: 'user:broken',
      jevChoice: {
        origin: 'https://jev.example.com',
        decide: async () => {
          throw new Error('unavailable');
        },
      },
    });
    assert.deepEqual((await broken.chat('router/jev')).calls, ['gamma']);
    for (const router of ['router/weighted', 'router/latency'])
      assert.equal((await broken.chat(router)).calls.length, 1);
  } finally {
    await f.close();
  }
});

test('one router can rank Google, Cloudflare and OpenRouter models with their own adapters', async () => {
  const f = await selfServiceFixture();
  const cloudflareAccount = 'cf-account-0001';
  try {
    await f.addAccount({
      accountId: 'google',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-key-000000',
    });
    await f.addAccount({
      accountId: 'workers',
      providerKind: 'cloudflare',
      origin: 'https://api.cloudflare.com',
      credential: `${cloudflareAccount}:cf-secret-token-000000000000`,
    });
    await f.addAccount({
      accountId: 'openrouter',
      providerKind: 'openrouter',
      origin: 'https://openrouter.ai',
      credential: 'synthetic-openrouter-key-0000',
    });
    const delegated = {
      id: 'or-llama',
      accountId: 'openrouter',
      upstreamModelId: 'meta-llama/llama-3.3-70b',
    };
    await assert.rejects(
      f.service.writeModel(actor, { action: 'activate', models: [delegated] }),
      (error: unknown) =>
        error instanceof Error && 'code' in error && error.code === 'final_provider_required',
    );
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [
        { id: 'gemini', accountId: 'google', upstreamModelId: 'gemini-3-flash' },
        {
          id: 'cf-llama',
          accountId: 'workers',
          upstreamModelId: '@cf/meta/llama-3.1-8b-instruct',
        },
        { ...delegated, providerSlug: 'groq' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/mixed',
          strategy: 'priority',
          candidates: ranked('or-llama', 'cf-llama', 'gemini'),
        },
      ],
    });
    const google = JSON.stringify({
      candidates: [
        { content: { role: 'model', parts: [{ text: 'Answer gemini' }] }, finishReason: 'STOP' },
      ],
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
    });
    // Neurons cannot be measured here: the call is refused, and the account says why.
    const notice = async () =>
      (await f.service.listAccountEligibility()).find((entry) => entry.accountId === 'workers');
    assert.deepEqual(await notice(), {
      accountId: 'workers',
      eligible: true,
      notice: 'account_quota_unmeasurable',
    });
    const unmeasured = await externalGateway(
      f,
      (id) => (id === 'gemini-3-flash' ? { body: google } : { status: 503, body: '{}' }),
      { reader: 'user:unmeasured' },
    );
    assert.deepEqual((await unmeasured.chat('router/mixed')).calls, [
      'meta-llama/llama-3.3-70b',
      'gemini-3-flash',
    ]);
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'workers',
      label: 'workers',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 100,
    });
    assert.deepEqual(await notice(), { accountId: 'workers', eligible: true });
    const last = await externalGateway(f, (id) =>
      id === 'gemini-3-flash' ? { body: google } : { status: 503, body: '{}' },
    );
    const answer = await last.chat('router/mixed');
    assert.equal(answer.status, 200, answer.text);
    assert.match(answer.text, /Answer gemini/u);
    assert.deepEqual(answer.calls, [
      'meta-llama/llama-3.3-70b',
      '@cf/meta/llama-3.1-8b-instruct',
      'gemini-3-flash',
    ]);
    assert.deepEqual(
      last.wire.map((call) => call.path),
      [
        '/api/v1/chat/completions',
        `/client/v4/accounts/${cloudflareAccount}/ai/v1/chat/completions`,
        '/v1beta/models/gemini-3-flash:generateContent',
      ],
    );
    assert.deepEqual(
      last.wire.map(({ headers }) => headers.authorization ?? headers['x-goog-api-key']),
      [
        'Bearer synthetic-openrouter-key-0000',
        'Bearer cf-secret-token-000000000000',
        'synthetic-google-key-000000',
      ],
    );
    const pinned = (JSON.parse(last.wire[0]?.body ?? '{}') as { provider: unknown }).provider;
    assert.deepEqual((pinned as { only: string[] }).only, ['groq']);

    const first = await externalGateway(
      f,
      (id) => ({ body: JSON.stringify({ ...JSON.parse(chatCompletion(id)), provider: 'Groq' }) }),
      { reader: 'user:first' },
    );
    const delegatedAnswer = await first.chat('router/mixed');
    assert.equal(delegatedAnswer.status, 200, delegatedAnswer.text);
    assert.deepEqual(delegatedAnswer.calls, ['meta-llama/llama-3.3-70b']);

    const denied = await externalGateway(f, (id) => ok(id), {
      reader: 'user:denied',
      statements: [
        ...ALLOW_ALL,
        { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:groq'] },
      ],
    });
    assert.deepEqual((await denied.chat('router/mixed')).calls, ['@cf/meta/llama-3.1-8b-instruct']);
  } finally {
    await f.close();
  }
});

test('bulk activation is atomic, audited, repeatable and keeps existing bounds', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'off', enabled: false });
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'activate',
        models: [model('alpha'), model('beta', 'off')],
      }),
    );
    assert.deepEqual(await f.service.listModels(), []);
    await f.service.writeModel(actor, {
      action: 'create',
      model: { ...model('alpha'), enabled: false, maxOutputTokens: 77 },
    });
    for (let round = 0; round < 2; round++)
      await f.service.writeModel(actor, {
        action: 'activate',
        models: [model('alpha'), model('beta')],
      });
    const active = await f.service.listModels();
    assert.deepEqual(
      active.map((entry) => [entry.id, entry.enabled]),
      [
        ['alpha', true],
        ['beta', true],
      ],
    );
    assert.equal(active[0]?.maxOutputTokens, 77);
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'activate',
        models: [{ ...model('alpha'), upstreamModelId: 'different' }],
      }),
    );
    await assert.rejects(
      f.service.writeModel(actor, { action: 'deactivate', ids: ['alpha', 'missing'] }),
    );
    assert.equal((await f.service.listModels())[0]?.enabled, true);
    const audited = await f.connection.query(
      "SELECT operation FROM self_service_management_audit WHERE operation LIKE 'model:%activate'",
      [],
    );
    assert.equal(audited.rows.length, 4);
  } finally {
    await f.close();
  }
});

test('activation without a path uses the API path of the provider, so calls reach it', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'groq',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
      credential: 'synthetic-groq-credential',
    });
    assert.deepEqual(await f.service.listAccountEligibility(), [
      { accountId: 'groq', eligible: true, basePath: '/openai/v1' },
    ]);
    await f.service.writeModel(actor, { action: 'activate', models: [model('alpha', 'groq')] });
    await f.service.writeModel(actor, { action: 'create', model: model('beta', 'groq') });
    await f.service.writeModel(actor, {
      action: 'create',
      model: { ...model('gamma', 'groq'), basePath: '/custom/v2' },
    });
    const gateway = await externalGateway(f, ok);
    for (const [id, path] of [
      ['alpha', '/openai/v1/chat/completions'],
      ['beta', '/openai/v1/chat/completions'],
      ['gamma', '/custom/v2/chat/completions'],
    ] as const) {
      assert.equal((await gateway.chat(id)).status, 200);
      assert.equal(gateway.wire[0]?.path, path);
    }
  } finally {
    await f.close();
  }
});
