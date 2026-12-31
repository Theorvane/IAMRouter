import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConfiguredJevChoiceClient } from '../src/gateway/builtin-management-jev-custody.ts';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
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
    readonly traceStore?: SelfServiceRuntimePorts['traceStore'];
    readonly reader?: string;
    readonly random?: () => number;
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
      random: options.random ?? (() => 0),
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      ...(options.traceStore ? { traceStore: options.traceStore } : {}),
      ...(options.jevChoice ? { jevChoice: options.jevChoice } : {}),
      httpsRequest: syntheticUpstream(({ options: sent, body }) => {
        const path = String(sent.path);
        const rawModel =
          (JSON.parse(body) as { model?: string }).model ??
          /models\/([^:]+):/u.exec(path)?.[1] ??
          '';
        const model = rawModel.startsWith('claude/') ? rawModel.slice('claude/'.length) : rawModel;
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
    async models() {
      const response = await handler(
        new Request('https://gateway.example.com/v1/models', {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      const body = (await response.json()) as { data?: { id: string }[] };
      return { status: response.status, ids: body.data?.map((entry) => entry.id).sort() };
    },
  };
}
const chatUpstream = (id: string) => (id.startsWith('claude/') ? id : `claude/${id}`);
const model = (id: string, accountId = 'one') => ({
  id,
  accountId,
  upstreamModelId: chatUpstream(id),
});
const ranked = (...ids: string[]) => ids.map((modelId, priority) => ({ modelId, priority }));
const ok = (id: string): UpstreamReply => ({ body: chatCompletion(id) });

test('public /v1/chat/completions stops replay after possible output or an incomplete 429', async (t) => {
  const transient = {
    status: 429,
    body: JSON.stringify({ error: { code: 'rate_limit_exceeded' } }),
  };
  for (const [name, primary, retry] of [
    ['delayed 200 with usage', { ...ok('a'), endDelayMs: 1200 }, false],
    [
      'delayed hard quota',
      {
        status: 429,
        body: JSON.stringify({ error: { code: 'insufficient_quota' } }),
        endDelayMs: 1200,
      },
      false,
    ],
    ['prematurely closed transient 429', { ...transient, closeBeforeEnd: true }, false],
    ['complete transient 429', transient, true],
    ['pre-header stall', { hang: true }, true],
  ] as const) {
    await t.test(name, async () => {
      const f = await selfServiceFixture();
      try {
        await f.addAccount({ accountId: 'one' });
        await f.service.writeModel(actor, {
          action: 'activate',
          allowUnclassified: true,
          models: [{ ...model('a'), timeoutMs: 600 }, model('b')],
        });
        await f.service.saveRouters(actor, {
          expectedGeneration: 0,
          routers: [{ id: 'router/public', strategy: 'priority', candidates: ranked('a', 'b') }],
        });
        const gateway = await externalGateway(f, (id) => (id === 'a' ? primary : ok(id)));
        const result = await gateway.chat('router/public');
        assert.deepEqual(result.calls, retry ? ['a', 'b'] : ['a']);
        if (retry) {
          assert.equal(result.status, 200);
          assert.match(result.text, /Answer b/u);
          return;
        }
        assert.equal(result.status, 502);
        const body = JSON.parse(result.text) as { error: { code: string }; request_id: string };
        assert.equal(body.error.code, 'upstream_failed');
        assert.doesNotMatch(
          result.text,
          /Answer a|insufficient_quota|rate_limit_exceeded|playground_timeout/u,
        );
        const usage = await f.connection.query(
          'SELECT attempt_id FROM usage_records WHERE request_id=$1',
          [body.request_id],
        );
        assert.deepEqual(usage.rows, [{ attempt_id: `${body.request_id}/managed/1` }]);
      } finally {
        await f.close();
      }
    });
  }
});

test('two routers rank the same activated models differently and execute exactly that order', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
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

test('only Models decides whether a model is used: routers skip it and cannot store a switch', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('beta')],
    });
    const candidates = ranked('beta', 'alpha');
    const save = (expectedGeneration: number, entries: unknown[]) =>
      f.service.saveRouters(actor, {
        expectedGeneration,
        routers: [{ id: 'router/one', strategy: 'priority', candidates: entries }],
      });
    await save(0, candidates);
    const saved = await f.service.listRouters();
    for (const enabled of [false, true])
      await assert.rejects(
        save(
          1,
          candidates.map((entry) => ({ ...entry, enabled })),
        ),
        { status: 400 },
      );
    assert.deepEqual(await f.service.listRouters(), saved);
    // Switching a model off removes it from every router without editing them.
    await f.service.writeModel(actor, { action: 'deactivate', ids: ['beta'] });
    const off = await externalGateway(f, ok);
    assert.deepEqual((await off.chat('router/one')).calls, ['alpha']);
    assert.deepEqual(await f.service.listRouters(), saved);
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('beta')],
    });
    const on = await externalGateway(f, ok, { reader: 'user:next' });
    assert.deepEqual((await on.chat('router/one')).calls, ['beta']);
  } finally {
    await f.close();
  }
});

test('Jev skips a singleton best tier even when a later candidate exists', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('gamma'), model('alpha')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [{ id: 'router/jev', strategy: 'jev', candidates: ranked('gamma', 'alpha') }],
    });
    let decisions = 0;
    const gateway = await externalGateway(f, ok, {
      jevChoice: {
        origin: 'https://jev.example.com',
        decide: async () => {
          decisions++;
          throw new Error('unexpected Jev call');
        },
      },
    });
    assert.deepEqual((await gateway.chat('router/jev')).calls, ['gamma']);
    assert.equal(decisions, 0);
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
      allowUnclassified: true,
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
        {
          id: 'router/jev',
          strategy: 'jev',
          candidates: [
            { modelId: 'beta', priority: 0 },
            { modelId: 'gamma', priority: 0 },
            { modelId: 'alpha', priority: 1 },
          ],
        },
        { id: 'router/weighted', strategy: 'weighted', candidates: group },
        { id: 'router/latency', strategy: 'latency', candidates: group },
      ],
    });
    const pools: string[][] = [];
    const chosen = await externalGateway(
      f,
      (id) => (id === 'gamma' ? { status: 503, body: '{}' } : ok(id)),
      {
        jevChoice: {
          origin: 'https://jev.example.com',
          decide: async ({ candidates }) => {
            pools.push(candidates.map((c) => c.id));
            return { outcome: 'selected', choice: 'gamma', fallbackStrategy: 'priority' };
          },
        },
      },
    );
    assert.deepEqual((await chosen.chat('router/jev')).calls, ['gamma', 'beta']);
    assert.deepEqual(pools.splice(0), [['beta', 'gamma']]);
    const broken = await externalGateway(f, ok, {
      reader: 'user:broken',
      jevChoice: {
        origin: 'https://jev.example.com',
        decide: async ({ candidates }) => {
          pools.push(candidates.map((c) => c.id));
          throw new Error('unavailable');
        },
      },
    });
    assert.deepEqual((await broken.chat('router/jev')).calls, ['beta']);
    assert.deepEqual(pools.splice(0), [['beta', 'gamma']]);
    const traceStore = createRoutingTraceStore();
    const crossPriority = await externalGateway(f, ok, {
      traceStore,
      reader: 'user:cross-priority',
      jevChoice: {
        origin: 'https://jev.example.com',
        decide: async ({ candidates }) => {
          pools.push(candidates.map((c) => c.id));
          return { outcome: 'selected', choice: 'alpha', fallbackStrategy: 'priority' };
        },
      },
    });
    assert.deepEqual((await crossPriority.chat('router/jev')).calls, ['beta']);
    assert.deepEqual(pools, [['beta', 'gamma']]);
    const decision = traceStore.list()[0]?.jev;
    assert.equal(decision?.outcome, 'error');
    assert.equal(decision?.choice, null);
    assert.equal(decision?.fallbackReason, 'invalid-response');
    for (const router of ['router/weighted', 'router/latency'])
      assert.equal((await broken.chat(router)).calls.length, 1);
  } finally {
    await f.close();
  }
});

test('one router can rank Google, Cloudflare and a generic compatible account with their own adapters', async () => {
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
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      credential: 'synthetic-openrouter-key-0000',
    });
    const delegated = {
      id: 'or-llama',
      accountId: 'openrouter',
      upstreamModelId: 'meta-llama/llama-3.3-70b',
    };
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [delegated],
    });
    assert.equal(
      (await f.service.listModels()).find((row) => row.id === delegated.id)?.providerSlug,
      undefined,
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
        delegated,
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
        '/v1/chat/completions',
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
    assert.equal(pinned, undefined);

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
        { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:openrouter'] },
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
        allowUnclassified: true,
        models: [model('alpha'), model('beta', 'off')],
      }),
    );
    assert.deepEqual(await f.service.listModels(), []);
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { ...model('alpha'), enabled: false, maxOutputTokens: 77 },
    });
    for (let round = 0; round < 2; round++)
      await f.service.writeModel(actor, {
        action: 'activate',
        allowUnclassified: true,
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
        allowUnclassified: true,
        models: [{ ...model('alpha'), upstreamModelId: 'claude/different' }],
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
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'groq')],
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: model('beta', 'groq'),
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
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

/** Writes rows past the API, as an earlier build of this feature or an import could have. */
const storeRouters = (f: Fixture, routers: unknown) =>
  f.connection.query(
    'UPDATE self_service_router_configuration SET routers=$1::jsonb WHERE singleton=true',
    [JSON.stringify(routers)],
  );

test('stored entries with the removed switch never route while off, and a save cleans them', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('beta'), model('gamma')],
    });
    const base = { strategy: 'priority', enabled: true, maxAttempts: 4, totalTimeoutMs: 60000 };
    await storeRouters(f, [
      {
        ...base,
        id: 'router/mixed',
        candidates: [
          { modelId: 'alpha', priority: 0, weight: 1, enabled: false },
          { modelId: 'beta', priority: 1, weight: 1, enabled: true },
          { modelId: 'gamma', priority: 2, weight: 1 },
        ],
      },
      {
        ...base,
        id: 'router/off',
        candidates: [{ modelId: 'alpha', priority: 0, weight: 1, enabled: false }],
      },
    ]);
    const gateway = await externalGateway(f, () => ({ status: 503, body: '{}' }));
    // Even when every other entry fails, the switched-off one is not a fallback.
    assert.deepEqual((await gateway.chat('router/mixed')).calls, ['beta', 'gamma']);
    const off = await gateway.chat('router/off');
    assert.equal(off.status, 403);
    assert.deepEqual(off.calls, []);
    assert.deepEqual((await gateway.chat('alpha')).calls, ['alpha']);
    const { generation, routers } = await f.service.listRouters();
    assert.deepEqual(
      routers.map((entry) => entry.candidates),
      [
        [
          { modelId: 'beta', priority: 1, weight: 1 },
          { modelId: 'gamma', priority: 2, weight: 1 },
        ],
        [],
      ],
    );
    // An empty router is a stored leftover only; a save still needs at least one model.
    await assert.rejects(
      f.service.saveRouters(actor, { expectedGeneration: generation, routers }),
      { status: 400 },
    );
    const repaired = routers.map((entry) =>
      entry.candidates.length ? entry : { ...entry, candidates: ranked('gamma') },
    );
    await f.service.saveRouters(actor, { expectedGeneration: generation, routers: repaired });
    const stored = await f.connection.query(
      'SELECT routers::text AS routers FROM self_service_router_configuration',
      [],
    );
    const text = String((stored.rows[0] as { routers: string }).routers);
    for (const router of JSON.parse(text) as { candidates: object[] }[])
      for (const candidate of router.candidates) assert.ok(!('enabled' in candidate));
    const after = await externalGateway(f, ok, { reader: 'user:after' });
    assert.deepEqual((await after.chat('router/off')).calls, ['gamma']);
  } finally {
    await f.close();
  }
});

test('a repair ID never takes over a registered model, a router or another alias', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('router/unreadable-1')],
    });
    const good = { id: 'router/unreadable-2', strategy: 'priority', candidates: ranked('alpha') };
    const broken: [string, unknown[]][] = [
      ['null', [null]],
      ['no fields', [{}]],
      ['a number', [5]],
      ['an invalid ID', [{ ...good, id: 'has space' }]],
      ['a repeated ID', [{ id: 'router/dup' }, { id: 'router/dup' }]],
    ];
    for (const [label, rows] of broken) {
      await storeRouters(f, [good, ...rows]);
      const gateway = await externalGateway(f, ok, {
        reader: `user:${label.replaceAll(' ', '-')}`,
      });
      for (const [name, upstream] of [
        ['router/unreadable-1', 'router/unreadable-1'],
        ['router/unreadable-2', 'alpha'],
      ] as const)
        assert.deepEqual((await gateway.chat(name)).calls, [upstream], `${label}: ${name}`);
      const { generation, routers } = await f.service.listRouters();
      assert.equal(routers.at(-1)?.id, 'router/unreadable-3', label);
      assert.deepEqual((await gateway.chat('router/unreadable-3')).calls, [], label);
      // The administrator can save the repaired router under the ID that was shown.
      await f.service.saveRouters(actor, {
        expectedGeneration: generation,
        routers: [good, { ...good, id: 'router/unreadable-3' }],
      });
      assert.deepEqual((await gateway.chat('router/unreadable-3')).calls, ['alpha'], label);
    }
    // An alias owned by the catalog keeps its own path and does not break the model list.
    await storeRouters(f, [good, null]);
    await f.connection.query(
      "INSERT INTO catalog_models(alias,created_at_seconds,enabled) VALUES('router/unreadable-3',1,true)",
      [],
    );
    const listed = await (await externalGateway(f, ok, { reader: 'user:list' })).models();
    assert.deepEqual(listed, {
      status: 200,
      ids: ['alpha', 'router/unreadable-1', 'router/unreadable-2'],
    });
  } finally {
    await f.close();
  }
});

test('an unreadable stored router closes only itself, keeps its ID and can be repaired', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha')],
    });
    const good = { id: 'router/good', strategy: 'priority', candidates: ranked('alpha') };
    const entry = { modelId: 'alpha', priority: 0, weight: 1 };
    await storeRouters(f, [
      good,
      {
        ...good,
        id: 'router/flag',
        displayName: 'Flag',
        candidates: [{ ...entry, enabled: 'no' }],
      },
      { ...good, id: 'router/mode', strategy: 'random' },
      { ...good, id: 'router/repeat', candidates: [entry, entry] },
      { ...good, id: 'router/twice' },
      { ...good, id: 'router/twice' },
      { ...good, id: 'has space' },
      null,
    ]);
    const gateway = await externalGateway(f, ok);
    assert.deepEqual((await gateway.chat('router/good')).calls, ['alpha']);
    assert.deepEqual((await gateway.chat('alpha')).calls, ['alpha']);
    const { generation, routers } = await f.service.listRouters();
    assert.deepEqual(
      routers.map((router) => [router.id, router.enabled, router.unreadable ?? false]),
      [
        ['router/good', true, false],
        ['router/flag', false, true],
        ['router/mode', false, true],
        ['router/repeat', false, true],
        ['router/twice', false, true],
        ['router/unreadable-1', false, true],
        ['router/unreadable-2', false, true],
        ['router/unreadable-3', false, true],
      ],
    );
    assert.equal(routers[1]?.displayName, 'Flag');
    for (const router of routers.slice(1)) {
      const answer = await gateway.chat(router.id);
      // A generated repair ID is not a model name at all; a kept ID stays reserved and closed.
      assert.equal(answer.status, router.repairId ? 404 : 403, router.id);
      assert.deepEqual(answer.calls, [], router.id);
    }
    // The ID stays taken, so no model can start answering calls meant for the router.
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: { ...model('router/flag'), upstreamModelId: 'claude/alpha' },
      }),
      { status: 409 },
    );
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('beta')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: generation,
      routers: [good, { ...good, id: 'router/flag', candidates: ranked('beta') }],
    });
    const after = await externalGateway(f, ok, { reader: 'user:after' });
    assert.deepEqual((await after.chat('router/flag')).calls, ['beta']);
    assert.ok((await f.service.listRouters()).routers.every((router) => !router.unreadable));
  } finally {
    await f.close();
  }
});

for (const count of [33, 1024])
  test(`router capacity round-trips ${count} models and filters before bounded execution`, async () => {
    const f = await selfServiceFixture();
    try {
      await f.addAccount({ accountId: 'one' });
      const ids = Array.from({ length: count }, (_, i) => `capacity-${String(i).padStart(4, '0')}`);
      for (let start = 0; start < count; start += 256)
        await f.service.writeModel(actor, {
          action: 'activate',
          allowUnclassified: true,
          models: ids.slice(start, start + 256).map((id) => model(id)),
        });
      await f.service.saveRouters(actor, {
        expectedGeneration: 0,
        routers: [
          {
            id: 'router/capacity',
            strategy: 'priority',
            maxAttempts: 2,
            candidates: ranked(...ids),
          },
        ],
      });
      const stored = await f.service.listRouters();
      assert.deepEqual(
        stored.routers[0]?.candidates.map((c) => c.modelId),
        ids,
      );
      assert.equal(stored.routers[0]?.maxAttempts, 2);
      const failing = await externalGateway(f, () => ({ status: 503, body: '{}' }), {
        reader: 'user:bounded',
      });
      const bounded = await failing.chat('router/capacity');
      assert.notEqual(bounded.status, 200);
      assert.deepEqual(bounded.calls, ids.slice(0, 2));
      for (let start = 0; start < count - 1; start += 256)
        await f.service.writeModel(actor, {
          action: 'deactivate',
          ids: ids.slice(start, Math.min(start + 256, count - 1)),
        });
      const gateway = await externalGateway(f, ok);
      const answer = await gateway.chat('router/capacity');
      assert.equal(answer.status, 200, answer.text);
      assert.deepEqual(answer.calls, [ids[count - 1]]);
      await assert.rejects(
        f.service.saveRouters(actor, {
          expectedGeneration: stored.generation,
          routers: [
            {
              id: 'router/overflow',
              strategy: 'priority',
              candidates: ranked(...Array.from({ length: 1025 }, (_, i) => `overflow-${i}`)),
            },
          ],
        }),
        { status: 400 },
      );
    } finally {
      await f.close();
    }
  });

test('weighted strategy can choose candidate 33 on the first bounded request attempt', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    const ids = Array.from({ length: 33 }, (_, i) => `weighted-${String(i).padStart(3, '0')}`);
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: ids.map((id) => model(id)),
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/large-weighted',
          strategy: 'weighted',
          maxAttempts: 1,
          candidates: ids.map((modelId) => ({ modelId, priority: 0, weight: 1 })),
        },
      ],
    });
    const gateway = await externalGateway(f, ok, { random: () => 0.999999 });
    const answer = await gateway.chat('router/large-weighted');
    assert.equal(answer.status, 200, answer.text);
    assert.deepEqual(answer.calls, [ids[32]]);
  } finally {
    await f.close();
  }
});

test('large Jev routes shortlist deterministically in priority order, retain full local fallback, and apply eligibility before Jev limits', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    const ids = Array.from({ length: 1024 }, (_, i) => `jev-full-${String(i).padStart(4, '0')}`);
    for (let start = 0; start < ids.length; start += 256)
      await f.service.writeModel(actor, {
        action: 'activate',
        allowUnclassified: true,
        models: ids.slice(start, start + 256).map((id) => model(id)),
      });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/large-jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: ids.map((modelId, priority) => ({
            modelId,
            priority: priority < 16 ? 0 : priority,
            weight: 1,
          })),
        },
      ],
    });
    let secrets = 0;
    let network = 0;
    const seenPayloads: { options: string[]; stateLen: number }[] = [];
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => {
        secrets++;
        return 'synthetic-only';
      },
      fetcher: async (_input, init) => {
        network++;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          options: string[];
          state: string;
        };
        seenPayloads.push({ options: parsed.options, stateLen: parsed.state.length });
        if (network === 1) return new Response('{}');
        return Response.json({
          license: 'CC-BY-NC-4.0',
          commercial_use_authorized: false,
          action_authorization: false,
          truncated: false,
          index: 1,
          choice: 'B',
          probabilities: parsed.options.map((_, index) =>
            index === 1 ? 0.9 : 0.1 / (parsed.options.length - 1),
          ),
          probabilities_calibrated: false,
        });
      },
    });
    const gateway = await externalGateway(f, ok, { jevChoice });
    assert.deepEqual((await gateway.chat('router/large-jev')).calls, [ids[0]]);
    assert.equal(secrets, 1);
    assert.equal(network, 1);
    const shortlistedLen = seenPayloads[0]?.options.length ?? 0;
    assert.ok(shortlistedLen >= 2 && shortlistedLen <= 8);
    assert.ok((seenPayloads[0]?.stateLen ?? Infinity) <= 1200);
    assert.deepEqual(seenPayloads[0]?.options, [...'ABCDEFGH'].slice(0, shortlistedLen));
    // Invalid response above fell back to rank zero. B must map to the next local ID.
    assert.deepEqual((await gateway.chat('router/large-jev')).calls, [ids[1]]);
    assert.deepEqual(seenPayloads[1]?.options, seenPayloads[0]?.options);
    for (let start = 0; start < ids.length - 1; start += 256)
      await f.service.writeModel(actor, {
        action: 'deactivate',
        ids: ids.slice(start, Math.min(start + 256, ids.length - 1)),
      });
    const filtered = await gateway.chat('router/large-jev');
    assert.equal(filtered.status, 200, filtered.text);
    assert.deepEqual(filtered.calls, [ids.at(-1)]);
    // Eligibility filtering short-circuits single-candidate before contacting secret resolver or Jev transport
    assert.equal(secrets, 2);
    assert.equal(network, 2);
  } finally {
    await f.close();
  }
});

test('damaged duplicate model definition IDs preserve first-match routing', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { ...model('a-row'), upstreamModelId: 'claude/first-upstream' },
        { ...model('b-row'), upstreamModelId: 'claude/second-upstream' },
      ],
    });
    await f.connection.query(
      "UPDATE self_service_registered_models SET definition=jsonb_set(definition,'{id}',to_jsonb($1::text))",
      ['duplicate'],
    );
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/duplicate', strategy: 'priority', candidates: [{ modelId: 'duplicate' }] },
      ],
    });
    const gateway = await externalGateway(f, ok);
    const answer = await gateway.chat('router/duplicate');
    assert.equal(answer.status, 200, answer.text);
    assert.deepEqual(answer.calls, ['first-upstream']);
  } finally {
    await f.close();
  }
});
