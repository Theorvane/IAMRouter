import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntime,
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
const chatUpstream = (id: string) => (id.includes('/') ? id : `claude/${id}`);
const model = (id: string, accountId = 'a', extra: Record<string, unknown> = {}) => ({
  id,
  accountId,
  upstreamModelId: chatUpstream(id),
  ...extra,
});
const ranked = (...ids: string[]) =>
  ids.map((modelId, priority) => ({ modelId, priority, weight: 1 }));
const equalPriority = (...ids: string[]) =>
  ids.map((modelId) => ({ modelId, priority: 0, weight: 1 }));

type WireCall = {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly headers: Record<string, unknown>;
};
type Reply = (call: WireCall) => UpstreamReply;

async function gateway(
  f: Awaited<ReturnType<typeof selfServiceFixture>>,
  reply: Reply,
  options: {
    readonly now?: () => number;
    readonly jevChoice?: SelfServiceRuntimePorts['jevChoice'];
  } = {},
) {
  const now = options.now ?? (() => 1000);
  const wire: WireCall[] = [];
  const runtime: SelfServiceRuntime = createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now,
    random: () => 0,
    ...(options.jevChoice ? { jevChoice: options.jevChoice } : {}),
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticUpstream(({ options: requested, body }) => {
      const call: WireCall = {
        method: String(requested.method ?? 'POST'),
        path: String(requested.path),
        body,
        headers: requested.headers as Record<string, unknown>,
      };
      wire.push(call);
      return reply(call);
    }),
  });
  let requests = 0;
  const handler = createPostgresOwnedChatHandler({
    connection: f.connection,
    now,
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
        now,
      }).issue({
        principalId,
        actorId: principalId,
        requestId: 'issue',
        expiresAt: 100_000_000,
      });
      token = issued.token;
      tokens.set(principalId, token);
    }
    return token;
  }
  return {
    runtime,
    principals,
    tokenFor,
    async chat(
      modelId: string,
      fields: Record<string, unknown> = {},
      chatOptions: {
        readonly principal?: string;
        readonly messages?: unknown;
        readonly headers?: Record<string, string>;
        readonly signal?: AbortSignal;
      } = {},
    ) {
      wire.length = 0;
      const authorization = `Bearer ${await tokenFor(chatOptions.principal ?? 'user:reader')}`;
      const response = await handler(
        new Request('https://gateway.example.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            authorization,
            'content-type': 'application/json',
            ...chatOptions.headers,
          },
          body: JSON.stringify({
            model: modelId,
            messages: chatOptions.messages ?? [{ role: 'user', content: 'Hello' }],
            ...fields,
          }),
          ...(chatOptions.signal ? { signal: chatOptions.signal } : {}),
        }),
      );
      const text = await response.text();
      let json: Record<string, unknown> | undefined;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = undefined;
      }
      return {
        status: response.status,
        text,
        json,
        requestId: `req-${requests}`,
        headers: Object.fromEntries(response.headers),
        wire: [...wire],
      };
    },
  };
}

const okReply = (): Reply => (call) => {
  const parsed = JSON.parse(call.body) as { model?: string };
  return { body: chatCompletion(parsed.model ?? 'upstream') };
};

function sentModel(wire: readonly WireCall[]): string | undefined {
  const first = wire[0];
  if (!first) return undefined;
  const model = (JSON.parse(first.body) as { model?: string }).model;
  return model?.startsWith('claude/') ? model.slice('claude/'.length) : model;
}

function sentGoogleModel(wire: readonly WireCall[]): string | undefined {
  for (const call of wire) {
    const match = /models\/([^:]+):generateContent/u.exec(call.path);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

const googleReply = (text: string): UpstreamReply => ({
  body: JSON.stringify({
    responseId: 'gemini-response',
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
  }),
});

test('explicit body session handle warms same-tier candidate without forwarding or leaking it', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        { id: 'router/tie', strategy: 'priority', candidates: equalPriority('model-a', 'model-b') },
        { id: 'router/jev', strategy: 'jev', candidates: equalPriority('model-a', 'model-b') },
      ],
    });
    const evidence: unknown[] = [];
    const g = await gateway(f, okReply(), {
      jevChoice: {
        origin: 'https://jev.example.com',
        decide: async ({ requestState }) => {
          const rows = requestState?.evidence;
          evidence.push([
            rows?.['model-b']?.cacheWarm,
            rows?.['model-b']?.selection?.cacheWarm,
            rows?.['model-a']?.selection?.cacheWarm,
          ]);
          return { outcome: 'selected', choice: 'model-a', fallbackStrategy: 'priority' };
        },
      },
    });
    const handle = 'private explicit session handle 思考';
    const warmed = await g.chat('router/only-b', { session_id: handle });
    assert.equal(warmed.status, 200, warmed.text);
    assert.equal(sentModel(warmed.wire), 'model-b');
    assert.equal(Object.hasOwn(JSON.parse(warmed.wire[0]?.body ?? '{}'), 'session_id'), false);
    assert.equal(warmed.text.includes(handle), false);
    const trace = g.runtime.trace(warmed.requestId);
    assert.ok(trace);
    assert.equal(JSON.stringify(trace).includes(handle), false);
    const audit = await f.connection.query(
      'SELECT kind, request_id, details::text AS details FROM gateway_audit_events',
      [],
    );
    assert.equal(JSON.stringify(audit.rows).includes(handle), false);

    const tied = await g.chat('router/tie', { session_id: handle });
    assert.equal(tied.status, 200, tied.text);
    assert.equal(sentModel(tied.wire), 'model-b', 'warm equal-tier candidate leads');

    const cold = await g.chat('router/tie', { session_id: 'another explicit handle' });
    assert.equal(cold.status, 200, cold.text);
    assert.equal(sentModel(cold.wire), 'model-a');

    const crossPrincipal = await g.chat(
      'router/tie',
      { session_id: handle },
      { principal: 'user:other' },
    );
    assert.equal(crossPrincipal.status, 200, crossPrincipal.text);
    assert.equal(sentModel(crossPrincipal.wire), 'model-a', 'same handle never crosses principals');
    const selected = await g.chat('router/jev', { session_id: handle });
    assert.deepEqual(evidence, [[true, 'yes', 'unk']]);
    assert.equal(sentModel(selected.wire), 'model-a', 'a valid Jev choice leads over a warm peer');
  } finally {
    await f.close();
  }
});

test('absent and header-only handles perform zero cache-warm writes', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        { id: 'router/tie', strategy: 'priority', candidates: equalPriority('model-a', 'model-b') },
      ],
    });
    const g = await gateway(f, okReply());
    await g.chat('router/only-b');
    assert.equal(sentModel((await g.chat('router/tie')).wire), 'model-a');

    const header = { 'x-session-id': 'private header-only session' };
    await g.chat('router/only-b', {}, { headers: header });
    assert.equal(sentModel((await g.chat('router/tie', {}, { headers: header })).wire), 'model-a');
  } finally {
    await f.close();
  }
});

test('runtime cache warm uses five-minute sliding idle expiry', async () => {
  const f = await selfServiceFixture();
  try {
    let now = 1000;
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        { id: 'router/tie', strategy: 'priority', candidates: equalPriority('model-a', 'model-b') },
      ],
    });
    const g = await gateway(f, okReply(), { now: () => now });
    const handle = 'sliding-session-handle';
    await g.chat('router/only-b', { session_id: handle });
    now += 4 * 60_000;
    assert.equal(sentModel((await g.chat('router/tie', { session_id: handle })).wire), 'model-b');
    now += 4 * 60_000;
    assert.equal(
      sentModel((await g.chat('router/tie', { session_id: handle })).wire),
      'model-b',
      'hit refreshed the sliding expiry',
    );
    now += 5 * 60_000;
    assert.equal(
      sentModel((await g.chat('router/tie', { session_id: handle })).wire),
      'model-a',
      'five idle minutes expire the warm entry',
    );
  } finally {
    await f.close();
  }
});

test('cache warm never overrides router priority or fallback tier', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        {
          id: 'router/priority',
          strategy: 'priority',
          candidates: ranked('model-a', 'model-b'),
        },
      ],
    });
    const g = await gateway(f, okReply());
    const handle = 'priority-preserving-handle';
    await g.chat('router/only-b', { session_id: handle });
    const priority = await g.chat('router/priority', { session_id: handle });
    assert.equal(priority.status, 200, priority.text);
    assert.equal(sentModel(priority.wire), 'model-a', 'explicit priority wins over warm b');
  } finally {
    await f.close();
  }

  const tierFixture = await selfServiceFixture();
  try {
    await tierFixture.addAccount({ accountId: 'a' });
    await tierFixture.addAccount({
      accountId: 'n',
      providerKind: 'nvidia',
      origin: 'https://integrate.api.nvidia.com',
      credential: 'synthetic-nvidia-secret',
    });
    await tierFixture.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        model('a-warm-chat', 'a'),
        model('z-strong-provider', 'n', { upstreamModelId: 'nvidia/cosmos-reason2-8b' }),
      ],
    });
    await tierFixture.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-warm', strategy: 'priority', candidates: ranked('a-warm-chat') },
        {
          id: 'router/tier',
          strategy: 'priority',
          candidates: equalPriority('a-warm-chat', 'z-strong-provider'),
        },
      ],
    });
    const g = await gateway(tierFixture, okReply());
    const handle = 'tier-preserving-handle';
    await g.chat('router/only-warm', { session_id: handle });
    const tier = await g.chat('router/tier', { session_id: handle });
    assert.equal(tier.status, 200, tier.text);
    assert.equal(
      sentModel(tier.wire),
      'nvidia/cosmos-reason2-8b',
      'better fallbackTier wins over warm',
    );
  } finally {
    await tierFixture.close();
  }
});

test('cache warm is suppressed by cooldown, quota shortage, disabled model and capability mismatch', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        model('model-a', 'a', { capabilities: ['text', 'tools'] }),
        model('model-b', 'b', { capabilities: ['text'] }),
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        { id: 'router/tie', strategy: 'priority', candidates: equalPriority('model-a', 'model-b') },
      ],
    });
    const g = await gateway(f, okReply());

    const cooldownHandle = 'cooldown-handle';
    await g.chat('router/only-b', { session_id: cooldownHandle });
    await f.accounts.write(actor, {
      action: 'set-cooldown',
      accountId: 'b',
      cooldownUntilMs: 90000,
    });
    const cooled = await g.chat('router/tie', { session_id: cooldownHandle });
    assert.equal(cooled.status, 200, cooled.text);
    assert.equal(sentModel(cooled.wire), 'model-a');
    await f.accounts.write(actor, {
      action: 'set-cooldown',
      accountId: 'b',
      cooldownUntilMs: null,
    });

    const quotaHandle = 'quota-handle';
    await g.chat('router/only-b', { session_id: quotaHandle });
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'b',
      label: 'b',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 1,
    });
    await f.connection.query(
      "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms) VALUES('prior','prior','user:reader','model-b','b',1,1000)",
      [],
    );
    const quota = await g.chat('router/tie', { session_id: quotaHandle });
    assert.equal(quota.status, 200, quota.text);
    assert.equal(sentModel(quota.wire), 'model-a', 'quota-blocked warm b falls back immediately');
    assert.ok(quota.wire.every((call) => !call.body.includes('model-b')));
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'b',
      label: 'b',
      enabled: true,
      quotaLimit: null,
    });

    const disabledHandle = 'disabled-handle';
    await g.chat('router/only-b', { session_id: disabledHandle });
    await f.service.writeModel(actor, { action: 'deactivate', ids: ['model-b'] });
    const disabled = await g.chat('router/tie', { session_id: disabledHandle });
    assert.equal(disabled.status, 200, disabled.text);
    assert.equal(sentModel(disabled.wire), 'model-a');
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-b', 'b', { capabilities: ['text'] })],
    });

    const capabilityHandle = 'capability-handle';
    await g.chat('router/only-b', { session_id: capabilityHandle });
    const tools = [
      { type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } },
    ];
    const mismatch = await g.chat('router/tie', { session_id: capabilityHandle, tools });
    assert.equal(mismatch.status, 200, mismatch.text);
    assert.equal(sentModel(mismatch.wire), 'model-a', 'tool-incompatible warm b is skipped');
  } finally {
    await f.close();
  }
});

test('cache warm invalidates on upstream failure and credential rotation', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        {
          id: 'router/tie-once',
          strategy: 'priority',
          candidates: equalPriority('model-a', 'model-b'),
          maxAttempts: 1,
        },
      ],
    });
    let failB = false;
    const g = await gateway(f, (call) => {
      const parsed = JSON.parse(call.body) as { model?: string };
      if (failB && parsed.model === chatUpstream('model-b')) return { status: 503, body: '{}' };
      return { body: chatCompletion(parsed.model ?? 'upstream') };
    });

    const failureHandle = 'failure-handle';
    await g.chat('router/only-b', { session_id: failureHandle });
    failB = true;
    const failed = await g.chat('router/tie-once', { session_id: failureHandle });
    assert.equal(failed.status, 502, failed.text);
    failB = false;
    const recovered = await g.chat('router/tie-once', { session_id: failureHandle });
    assert.equal(recovered.status, 200, recovered.text);
    assert.equal(
      sentModel(recovered.wire),
      'model-a',
      'upstream failure invalidated the warm b entry immediately',
    );

    const rotationHandle = 'rotation-handle';
    await g.chat('router/only-b', { session_id: rotationHandle });
    await f.accounts.write(actor, {
      action: 'rotate-credential',
      accountId: 'b',
      credential: 'synthetic-rotated-secret',
    });
    const rotated = await g.chat('router/tie-once', { session_id: rotationHandle });
    assert.equal(rotated.status, 200, rotated.text);
    assert.equal(
      sentModel(rotated.wire),
      'model-a',
      'credential fingerprint change invalidates warm b',
    );
  } finally {
    await f.close();
  }
});

test('quota-exhausted warm hit is suppressed before planning and frees the only plan slot', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'b',
      label: 'b',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 1,
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        {
          id: 'router/tie-once',
          strategy: 'priority',
          candidates: equalPriority('model-a', 'model-b'),
          maxAttempts: 1,
        },
      ],
    });
    const g = await gateway(f, okReply());
    const handle = 'quota-exhausted-warm-handle';
    const warmed = await g.chat('router/only-b', { session_id: handle });
    assert.equal(warmed.status, 200, warmed.text);
    assert.equal(sentModel(warmed.wire), 'model-b');
    const tied = await g.chat('router/tie-once', { session_id: handle });
    assert.equal(tied.status, 200, tied.text);
    assert.equal(sentModel(tied.wire), 'model-a', 'quota-exhausted warm B must not consume slot');
    assert.equal(tied.wire.length, 1);
    assert.ok(tied.wire.every((call) => !call.body.includes('model-b')));
  } finally {
    await f.close();
  }
});

test('account read failure propagates and clears the previous warm winner', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a'), model('model-b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/tie', strategy: 'priority', candidates: equalPriority('model-a', 'model-b') },
      ],
    });
    const g = await gateway(f, okReply());
    const fields = { session_id: 'account-read' };
    const warm = await g.chat('model-b', fields);
    assert.equal(warm.status, 200, warm.text);
    assert.equal(sentModel(warm.wire), 'model-b');
    const principal = g.principals.get('user:reader');
    assert.ok(principal);
    const route = await g.runtime.resolveRoute('router/tie', principal);
    assert.ok(route);
    const failure = new Error('account read failed');
    t.mock.method(
      f.service,
      'account',
      async () => {
        throw failure;
      },
      { times: 1 },
    );
    await assert.rejects(
      g.runtime.invokeOwned({
        route,
        principal,
        requestId: 'failed-read',
        request: { model: 'router/tie', messages: [{ role: 'user', content: 'Hello' }], ...fields },
        signal: new AbortController().signal,
      }),
      (error) => error === failure,
    );
    const next = await g.chat('router/tie', fields);
    assert.equal(next.status, 200, next.text);
    assert.equal(sentModel(next.wire), 'model-a');
  } finally {
    await f.close();
  }
});

test('pre-invocation deadline after warm lookup invalidates affinity without refreshing it', async () => {
  const f = await selfServiceFixture();
  try {
    let clock = 1000;
    let jumpOnWarmLookup = false;
    const now = () => {
      if (jumpOnWarmLookup && new Error().stack?.includes('cache-affinity.ts')) {
        jumpOnWarmLookup = false;
        clock += 1000;
      }
      return clock;
    };
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        {
          id: 'router/tie-deadline',
          strategy: 'priority',
          candidates: equalPriority('model-a', 'model-b'),
          totalTimeoutMs: 500,
        },
      ],
    });
    const g = await gateway(f, okReply(), { now });
    const handle = 'deadline-warm-handle';
    const warmed = await g.chat('router/only-b', { session_id: handle });
    assert.equal(warmed.status, 200, warmed.text);
    jumpOnWarmLookup = true;
    const expired = await g.chat('router/tie-deadline', { session_id: handle });
    assert.notEqual(expired.status, 200, expired.text);
    assert.equal(expired.wire.length, 0);
    const next = await g.chat('router/tie-deadline', { session_id: handle });
    assert.equal(next.status, 200, next.text);
    assert.equal(
      sentModel(next.wire),
      'model-a',
      'pre-invocation deadline invalidated the warm B entry',
    );
  } finally {
    await f.close();
  }
});

test('concurrency denial invalidates warm affinity', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a'), model('model-b', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-b', strategy: 'priority', candidates: ranked('model-b') },
        {
          id: 'router/tie-active',
          strategy: 'priority',
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/hang',
          strategy: 'priority',
          candidates: ranked('model-a'),
          totalTimeoutMs: 5000,
        },
      ],
    });
    let hang = false;
    let hanging = 0;
    const g = await gateway(f, (call) => {
      const parsed = JSON.parse(call.body) as { model?: string };
      if (hang && parsed.model === chatUpstream('model-a')) {
        hanging++;
        return { body: chatCompletion(parsed.model ?? 'upstream'), endDelayMs: 2000 };
      }
      return { body: chatCompletion(parsed.model ?? 'upstream') };
    });
    const handle = 'concurrency-warm-handle';
    const warmed = await g.chat('router/only-b', { session_id: handle });
    assert.equal(warmed.status, 200, warmed.text);
    hang = true;
    const pending = Array.from({ length: 4 }, () => g.chat('router/hang'));
    const deadline = Date.now() + 5000;
    while (hanging < 4) {
      if (Date.now() > deadline) throw new Error('four delayed requests did not start');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const denied = await g.chat('router/tie-active', { session_id: handle });
    assert.equal(denied.status, 429, denied.text);
    await Promise.all(pending);
    const next = await g.chat('router/tie-active', { session_id: handle });
    assert.equal(next.status, 200, next.text);
    assert.equal(sentModel(next.wire), 'model-a', 'concurrency denial invalidated warm B');
  } finally {
    await f.close();
  }
});

test('identical opaque string keeps Google cache and body session warm bindings separate through deletion and expiry pruning', async (t) => {
  const f = await selfServiceFixture();
  try {
    let clock = 1000;
    const now = () => clock;
    await f.addAccount({
      accountId: 'google',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-secret',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        model('gem-a', 'google', { upstreamModelId: 'gemini-a' }),
        model('gem-c', 'google', { upstreamModelId: 'gemini-c' }),
        model('gem-z', 'google', { upstreamModelId: 'gemini-c' }),
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-c', strategy: 'priority', candidates: ranked('gem-c') },
        { id: 'router/only-z', strategy: 'priority', candidates: ranked('gem-z') },
        {
          id: 'router/tie-google',
          strategy: 'priority',
          candidates: equalPriority('gem-a', 'gem-c'),
        },
        {
          id: 'router/tie-same-target',
          strategy: 'priority',
          candidates: equalPriority('gem-c', 'gem-z'),
        },
      ],
    });
    let creates = 0;
    const createdNames = [
      'cachedContents/shared',
      'cachedContents/shared-two',
      'cachedContents/shared-two',
      'cachedContents/shared-two',
    ];
    const g = await gateway(
      f,
      (call) => {
        if (call.method === 'POST' && call.path === '/v1beta/cachedContents') {
          const parsed = JSON.parse(call.body) as { model?: string };
          const name = createdNames[creates] ?? `cachedContents/extra-${creates}`;
          creates++;
          return { body: JSON.stringify({ name, model: parsed.model }) };
        }
        if (call.method === 'DELETE' && call.path.startsWith('/v1beta/cachedContents/')) {
          return { status: 204, body: '' };
        }
        if (call.path.includes(':generateContent')) return googleReply('Google answer');
        return { status: 503, body: '{}' };
      },
      { now },
    );
    const createMessages = [
      { role: 'system', content: 'Static instructions' },
      { role: 'user', content: 'Question' },
    ];
    const first = await g.chat(
      'router/only-c',
      { google_cache: { mode: 'create', ttl_seconds: 60 } },
      { messages: createMessages },
    );
    assert.equal(first.status, 200, first.text);
    const reference = await g.chat('router/only-c', {
      google_cache: { mode: 'reference', name: 'cachedContents/shared' },
    });
    assert.equal(reference.status, 200, reference.text);
    assert.equal(sentGoogleModel(reference.wire), 'gemini-c');
    const shared = 'cachedContents/shared';
    const crossKind = await g.chat('router/tie-google', { session_id: shared });
    assert.equal(crossKind.status, 200, crossKind.text);
    assert.equal(
      sentGoogleModel(crossKind.wire),
      'gemini-a',
      'Google cache warm binding does not leak into a body session with the same string',
    );
    const sessionWarm = await g.chat('router/only-c', { session_id: shared });
    assert.equal(sessionWarm.status, 200, sessionWarm.text);
    assert.equal(sentGoogleModel(sessionWarm.wire), 'gemini-c');
    const owner = g.principals.get('user:reader');
    assert.ok(owner);
    assert.deepEqual(
      await g.runtime.deleteGoogleCachedContent({ principal: owner, name: shared }),
      { deleted: true },
    );
    const afterDelete = await g.chat('router/tie-google', { session_id: shared });
    assert.equal(afterDelete.status, 200, afterDelete.text);
    assert.equal(
      sentGoogleModel(afterDelete.wire),
      'gemini-c',
      'Google cache deletion invalidates only the Google cache handle kind',
    );

    const secondCreate = await g.chat(
      'router/only-c',
      { google_cache: { mode: 'create', ttl_seconds: 60 } },
      { messages: createMessages },
    );
    assert.equal(secondCreate.status, 200, secondCreate.text);
    const secondReference = await g.chat('router/only-z', {
      google_cache: { mode: 'reference', name: 'cachedContents/shared-two' },
    });
    assert.equal(secondReference.status, 200, secondReference.text);
    assert.equal(sentGoogleModel(secondReference.wire), 'gemini-c');
    clock = 62_000;
    const pruningCreate = await g.chat(
      'router/only-c',
      { google_cache: { mode: 'create', ttl_seconds: 60 } },
      { messages: createMessages },
    );
    assert.equal(pruningCreate.status, 200, pruningCreate.text);
    const afterPruneReference = await g.chat('router/tie-same-target', {
      google_cache: { mode: 'reference', name: 'cachedContents/shared-two' },
    });
    assert.equal(afterPruneReference.status, 200, afterPruneReference.text);
    assert.equal(
      g.runtime.trace(afterPruneReference.requestId)?.plannedCandidates[0]?.candidateId,
      'gem-c',
      'expired Google scope pruning invalidates the stored principal/name warm binding',
    );
    const afterPrune = await g.chat('router/tie-google', { session_id: shared });
    assert.equal(afterPrune.status, 200, afterPrune.text);
    assert.equal(
      sentGoogleModel(afterPrune.wire),
      'gemini-c',
      'expiry pruning invalidates only the expired Google cache handle kind',
    );

    await t.test('lazy expiry clears both bindings before same-name recreation', async () => {
      const name = 'cachedContents/shared-two';
      const reference = { google_cache: { mode: 'reference', name } };
      const session = { session_id: name };
      for (const fields of [reference, session]) {
        const warm = await g.chat('router/only-z', fields);
        assert.equal(warm.status, 200, warm.text);
      }
      clock += 61_000;
      const expired = await g.chat('router/tie-same-target', { ...session, ...reference });
      assert.equal(expired.status, 400, expired.text);
      assert.equal(expired.wire.length, 0);
      const recreated = await g.chat(
        'router/only-c',
        { google_cache: { mode: 'create', ttl_seconds: 60 } },
        { messages: createMessages },
      );
      assert.equal(recreated.status, 200, recreated.text);
      for (const fields of [session, reference]) {
        const cold = await g.chat('router/tie-same-target', fields);
        assert.equal(cold.status, 200, cold.text);
        assert.equal(g.runtime.trace(cold.requestId)?.plannedCandidates[0]?.candidateId, 'gem-c');
      }
    });
  } finally {
    await f.close();
  }
});
