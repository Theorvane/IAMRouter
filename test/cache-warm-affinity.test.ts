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
const model = (id: string, accountId = 'a', extra: Record<string, unknown> = {}) => ({
  id,
  accountId,
  upstreamModelId: id,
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
  options: { readonly now?: () => number } = {},
) {
  const now = options.now ?? (() => 1000);
  const wire: WireCall[] = [];
  const runtime: SelfServiceRuntime = createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now,
    random: () => 0,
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
  return (JSON.parse(first.body) as { model?: string }).model;
}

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
      ],
    });
    const g = await gateway(f, okReply());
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
    await tierFixture.addAccount({ accountId: 'b' });
    await tierFixture.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        model('a-warm-unknown', 'a', { upstreamModelId: 'unknown-model' }),
        model('z-strong-chat', 'b', { upstreamModelId: 'gpt-4o-mini' }),
      ],
    });
    await tierFixture.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/only-warm', strategy: 'priority', candidates: ranked('a-warm-unknown') },
        {
          id: 'router/tier',
          strategy: 'priority',
          candidates: equalPriority('a-warm-unknown', 'z-strong-chat'),
        },
      ],
    });
    const g = await gateway(tierFixture, okReply());
    const handle = 'tier-preserving-handle';
    await g.chat('router/only-warm', { session_id: handle });
    const tier = await g.chat('router/tier', { session_id: handle });
    assert.equal(tier.status, 200, tier.text);
    assert.equal(sentModel(tier.wire), 'gpt-4o-mini', 'better fallbackTier wins over warm');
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
      if (failB && parsed.model === 'model-b') return { status: 503, body: '{}' };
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
