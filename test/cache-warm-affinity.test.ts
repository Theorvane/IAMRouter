import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { GuardrailEgressPort } from '../src/gateway/guardrail-runtime.ts';
import { createNodeRequestServer } from '../src/gateway/node-request-server.ts';
import {
  createPostgresOwnedChatHandler,
  ownedHealthDestination,
} from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { createHealthCollector } from '../src/routing/automatic-health.ts';
import { createRoutingTraceStore, type RoutingTraceStore } from '../src/routing/routing-trace.ts';
import type { MigrationTransaction } from '../src/storage/postgres-migrations.ts';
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
    readonly guardrailEgress?: GuardrailEgressPort;
    readonly captureDigests?: string[];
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
    ...(options.guardrailEgress ? { guardrailEgress: options.guardrailEgress } : {}),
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
  if (options.captureDigests) {
    const digests = options.captureDigests;
    const invoke = runtime.invokeOwned;
    runtime.invokeOwned = async (input) => {
      digests.push(input.sessionDigest ?? '');
      return invoke(input);
    };
  }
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
    ...(options.guardrailEgress ? { guardrailEgress: options.guardrailEgress } : {}),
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
  async function extraTokenFor(principalId: string) {
    const issued = await createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now,
    }).issue({
      principalId,
      actorId: principalId,
      requestId: 'issue-extra',
      expiresAt: 100_000_000,
    });
    return issued.token;
  }
  return {
    runtime,
    principals,
    tokenFor,
    extraTokenFor,
    async chat(
      modelId: string,
      fields: Record<string, unknown> = {},
      chatOptions: {
        readonly principal?: string;
        readonly messages?: unknown;
        readonly headers?: Record<string, string>;
        readonly signal?: AbortSignal;
        readonly token?: string;
      } = {},
    ) {
      wire.length = 0;
      const authorization = `Bearer ${chatOptions.token ?? (await tokenFor(chatOptions.principal ?? 'user:reader'))}`;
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

function sessionAffinityPolicy(options: {
  readonly routers: readonly string[];
  readonly orgId?: string | (() => string);
  readonly enabled?: boolean;
  readonly bindingDetails?: GuardrailEgressPort['bindingDetails'];
  readonly onPolicyRead?: (count: number) => void;
}): GuardrailEgressPort {
  const org = options.orgId ?? 'org-1';
  let policyReads = 0;
  return {
    get orgId() {
      return typeof org === 'function' ? org() : org;
    },
    policyStore: {
      loadScopes: async () => {
        policyReads++;
        options.onPolicyRead?.(policyReads);
        return options.routers.map((scopeId) => ({
          scopeKind: 'router' as const,
          scopeId,
          version: 1,
          generation: 1,
          sessionAffinityEnabled: options.enabled ?? true,
        }));
      },
    },
    ...(options.bindingDetails ? { bindingDetails: options.bindingDetails } : {}),
  };
}

function revisionBindingDetails(
  revision: () => string | number | undefined,
): GuardrailEgressPort['bindingDetails'] {
  return () => {
    const credentialRevision = revision();
    return {
      region: 'us',
      tierOrPlan: 'standard',
      modelVersion: null,
      ...(credentialRevision === undefined ? {} : { credentialRevision }),
    };
  };
}

async function applyGuardrailBudgets(f: Awaited<ReturnType<typeof selfServiceFixture>>) {
  await f.exec(
    await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
  );
}

async function ownedGateway(
  options: {
    readonly stream?: boolean;
    readonly guardrailEgress?: GuardrailEgressPort;
    readonly traceStore?: RoutingTraceStore;
    readonly now?: () => number;
    readonly onUpstreamCall?: (upstream: string, body: Record<string, unknown>) => void;
  } = {},
) {
  const f = await selfServiceFixture();
  await applyGuardrailBudgets(f);
  const now = options.now ?? (() => 1000);
  const stream = options.stream === true;
  await f.exec(
    `INSERT INTO iam_principals(principal_id,kind,active) VALUES('person','service',true);
     INSERT INTO iam_policies(policy_id,version,statements) VALUES('invoke','v1','[]');
     INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES('person','invoke');
     INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked)
     VALUES('person','limit-v1','USD',100000,100,100,100000,false);`,
  );
  await f.connection.query('UPDATE iam_policies SET statements=$1::jsonb', [
    JSON.stringify(ALLOW_ALL),
  ]);
  const providers = [
    {
      id: 'direct',
      kind: 'openai' as const,
      origin: 'https://api.openai.com',
      credentialRef: 'secret:direct',
    },
    {
      id: 'router',
      kind: 'openai' as const,
      origin: 'https://api.openai.com',
      credentialRef: 'secret:router',
    },
  ];
  const candidates = [
    {
      id: 'slot-a',
      transportProviderId: 'direct',
      providerId: 'direct',
      upstreamModelId: 'gpt-a',
      providerSlug: null,
      priority: 0,
    },
    {
      id: 'slot-z',
      transportProviderId: 'router',
      providerId: 'router',
      upstreamModelId: 'gpt-z',
      providerSlug: null,
      priority: 0,
    },
  ];
  const configuration = {
    schemaVersion: 1,
    providers,
    routes: [
      {
        id: 'owned-chat',
        alias: 'chat',
        strategy: 'administrator-priority',
        candidates,
      },
    ],
  };
  await f.connection.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
     VALUES(1,$1::jsonb,'registry-v1',1000,'administrator','[]')`,
    [JSON.stringify(configuration)],
  );
  await f.connection.query(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
    [],
  );
  const policy = {
    version: 'health-v1',
    mode: 'passive' as const,
    windowMs: 10000,
    freshnessMs: 8000,
    minimumSamples: 1,
    maxSamples: 10,
    maxFailurePermille: 0,
    pollIntervalMs: 1000,
    timeoutMs: 1000,
    backoffBaseMs: 1000,
    backoffMaxMs: 4000,
  };
  const destinations = candidates.map((candidate) =>
    ownedHealthDestination(
      'chat',
      candidate,
      providers.find((provider) => provider.id === candidate.transportProviderId)?.origin ?? '',
    ),
  );
  const health = createHealthCollector({ policy, destinations, now });
  for (const destination of destinations)
    assert.equal(
      health.ingest(destination.id, { id: 'initial', observedAt: now(), outcome: 'success' }),
      true,
    );
  const approval = {
    schemaVersion: 1,
    version: 'runtime-v1',
    approvedAt: 900,
    validUntil: 10000,
    registry: {
      version: 'registry-v1',
      providers,
      mappings: candidates.map((candidate) => ({
        alias: 'chat',
        transportProviderId: candidate.transportProviderId,
        providerId: candidate.providerId,
        upstreamModelId: candidate.upstreamModelId,
        providerSlug: candidate.providerSlug,
        verified: true,
      })),
    },
    healthPolicy: policy,
    limitPolicyVersion: 'limit-v1',
    executionLeaseMs: 5000,
    providerTimeoutMs: 2000,
    entries: candidates.map((candidate) => ({
      candidateId: candidate.id,
      alias: 'chat',
      transportProviderId: candidate.transportProviderId,
      providerId: candidate.providerId,
      upstreamModelId: candidate.upstreamModelId,
      providerSlug: candidate.providerSlug,
      origin: providers.find((provider) => provider.id === candidate.transportProviderId)?.origin,
      registryVersion: 'registry-v1',
      capability: stream ? 'text-stream-v1' : 'nonstream-text-v1',
      maxInputBytes: 4096,
      maxMessages: 8,
      defaultOutputTokens: 16,
      maxOutputTokens: 32,
      liability: '1',
      currency: 'USD',
      attestationId: `bound-${candidate.id}`,
      validUntil: 10000,
    })),
  };
  const token = await createProxyTokenService({
    store: createPostgresProxyCredentialStore(f.connection),
    now,
  }).issue({
    principalId: 'person',
    actorId: 'administrator',
    requestId: 'issue',
    expiresAt: 100000,
  });
  const upstreamCalls: Array<{
    readonly url: string;
    readonly body: Record<string, unknown>;
    readonly headers: Record<string, string>;
  }> = [];
  const resolvedSecrets: string[] = [];
  const partialCancelled: string[] = [];
  const requestIds: string[] = [];
  let requestCounter = 0;
  let failModels = new Set<string>();
  let partialModels = new Set<string>();
  const chunk = (model: string, delta: object, finishReason: string | null) => ({
    id: 'stream-fixture',
    object: 'chat.completion.chunk',
    created: 1,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
  const handler = createPostgresOwnedChatHandler({
    connection: f.connection,
    now,
    newRequestId: () => {
      const requestId = `owned-req-${++requestCounter}`;
      requestIds.push(requestId);
      return requestId;
    },
    loadRuntimeApproval: async () => approval,
    readHealth: (destination) => health.evidence(destination.id),
    bindingKey: { id: 'binding-v1', key: Buffer.alloc(32, 42) },
    resolveSecret: async (reference) => {
      resolvedSecrets.push(reference);
      return `synthetic-secret-${reference}`;
    },
    fetcher: async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const upstream = String(body.model ?? '');
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      upstreamCalls.push({ url: String(input), body, headers });
      options.onUpstreamCall?.(upstream, body);
      if (failModels.has(upstream))
        return Response.json({ error: { message: 'synthetic failure' } }, { status: 503 });
      if (body.stream === true) {
        if (partialModels.has(upstream))
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    `data: ${JSON.stringify(chunk(upstream, { role: 'assistant', content: 'partial' }, null))}\n\n`,
                  ),
                );
              },
              cancel() {
                partialCancelled.push(upstream);
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        const frames = [
          chunk(upstream, { role: 'assistant', content: `served by ${upstream}` }, null),
          chunk(upstream, {}, 'stop'),
          {
            id: 'stream-fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: upstream,
            choices: [],
            usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
          },
        ]
          .map((entry) => `data: ${JSON.stringify(entry)}\n\n`)
          .join('');
        return new Response(`${frames}data: [DONE]\n\n`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return Response.json({
        id: 'fixture',
        object: 'chat.completion',
        created: 1,
        model: upstream,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: `served by ${upstream}` },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
      });
    },
    resolveEvidence: async () => undefined,
    ...(options.guardrailEgress ? { guardrailEgress: options.guardrailEgress } : {}),
    ...(options.traceStore ? { traceStore: options.traceStore } : {}),
  });
  const server = createNodeRequestServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const directPost = (
    body: Record<string, unknown>,
    requestOptions: {
      readonly headers?: Record<string, string>;
      readonly signal?: AbortSignal;
    } = {},
  ) =>
    handler(
      new Request('https://gateway.example.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.token}`,
          'content-type': 'application/json',
          ...requestOptions.headers,
        },
        body: JSON.stringify({
          model: 'chat',
          messages: [{ role: 'user', content: 'Hello' }],
          ...body,
        }),
        ...(requestOptions.signal ? { signal: requestOptions.signal } : {}),
      }),
    );
  const post = (
    body: Record<string, unknown>,
    requestOptions: {
      readonly headers?: Record<string, string>;
      readonly signal?: AbortSignal;
    } = {},
  ) =>
    fetch(`${origin}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token.token}`,
        'content-type': 'application/json',
        ...requestOptions.headers,
      },
      body: JSON.stringify({
        model: 'chat',
        messages: [{ role: 'user', content: 'Hello' }],
        ...body,
      }),
      ...(requestOptions.signal ? { signal: requestOptions.signal } : {}),
    });
  return {
    f,
    post,
    directPost,
    upstreamCalls,
    resolvedSecrets,
    partialCancelled,
    requestIds,
    setFailModels: (models: Iterable<string>) => {
      failModels = new Set(models);
    },
    setPartialModels: (models: Iterable<string>) => {
      partialModels = new Set(models);
    },
    async close() {
      health.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await f.close();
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

function lastSentModel(wire: readonly WireCall[]): string | undefined {
  const last = wire.at(-1);
  if (!last) return undefined;
  const model = (JSON.parse(last.body) as { model?: string }).model;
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

test('guarded session affinity promotes a lexicographically later equal-evidence peer despite runtime selectionRank', async () => {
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
        {
          id: 'router/tie',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/jev-fallback',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    let failA = true;
    const metadata: {
      id: string;
      selectionRank?: number | undefined;
      cacheWarm?: boolean | undefined;
    }[][] = [];
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        if (failA && parsed.model === chatUpstream('model-a')) return { status: 503, body: '{}' };
        return { body: chatCompletion(parsed.model ?? 'upstream') };
      },
      {
        guardrailEgress: sessionAffinityPolicy({
          routers: ['router/tie', 'router/jev-fallback'],
        }),
        jevChoice: {
          origin: 'https://jev.example.com',
          decide: async ({ candidates }) => {
            metadata.push(candidates.map((candidate) => ({ ...candidate })));
            return { outcome: 'error', choice: null, fallbackStrategy: 'priority' };
          },
        },
      },
    );
    const header = 'SYNTHETIC-GUARDED-TIE-SESSION';
    const cold = await g.chat('router/tie');
    assert.equal(cold.status, 200, cold.text);
    assert.equal(sentModel(cold.wire), 'model-a');

    failA = true;
    const warm = await g.chat('router/tie', {}, { headers: { 'x-session-id': header } });
    assert.equal(warm.status, 200, warm.text);
    assert.equal(lastSentModel(warm.wire), 'model-b');

    failA = false;
    const hit = await g.chat('router/tie', {}, { headers: { 'x-session-id': header } });
    assert.equal(hit.status, 200, hit.text);
    assert.equal(sentModel(hit.wire), 'model-b', 'the warm later peer leads equal evidence');
    assert.equal(
      g.runtime.trace(hit.requestId)?.plannedCandidates[0]?.candidateId,
      'model-b',
      'selectionRank assignment must not make guarded affinity inert',
    );

    const jevHeader = 'SYNTHETIC-GUARDED-JEV-FALLBACK-SESSION';
    failA = true;
    const jevWarm = await g.chat(
      'router/jev-fallback',
      {},
      { headers: { 'x-session-id': jevHeader } },
    );
    assert.equal(jevWarm.status, 200, jevWarm.text);
    assert.equal(lastSentModel(jevWarm.wire), 'model-b');
    failA = false;
    const jevHit = await g.chat(
      'router/jev-fallback',
      {},
      { headers: { 'x-session-id': jevHeader } },
    );
    assert.equal(jevHit.status, 200, jevHit.text);
    assert.equal(sentModel(jevHit.wire), 'model-b');
    assert.equal(
      g.runtime.trace(jevHit.requestId)?.plannedCandidates[0]?.candidateId,
      'model-b',
      'priority fallback after an undecided Jev still applies guarded affinity',
    );
    const lastMetadata = metadata.at(-1) ?? [];
    const rankA = lastMetadata.find((candidate) => candidate.id === 'model-a')?.selectionRank;
    const rankB = lastMetadata.find((candidate) => candidate.id === 'model-b')?.selectionRank;
    assert.equal(typeof rankA, 'number');
    assert.equal(typeof rankB, 'number');
    assert.notEqual(rankA, rankB, 'ordinal selectionRank keeps its ASCII tie ordering');
    assert.equal(
      lastMetadata.find((candidate) => candidate.id === 'model-b')?.cacheWarm,
      undefined,
      'guarded header warmth never enters strategy metadata',
    );
  } finally {
    await f.close();
  }
});

test('guarded session affinity isolates principal key model and router', async () => {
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
        {
          id: 'router/tie',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/other',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/principal',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/model',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    let failA = false;
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        if (failA && parsed.model === chatUpstream('model-a')) return { status: 503, body: '{}' };
        return { body: chatCompletion(parsed.model ?? 'upstream') };
      },
      {
        guardrailEgress: sessionAffinityPolicy({
          routers: ['router/tie', 'router/other', 'router/principal', 'router/model'],
        }),
      },
    );
    const header = { 'x-session-id': 'SYNTHETIC-GUARDED-ISOLATION-SESSION' };
    const originalToken = await g.tokenFor('user:reader');
    const extraToken = await g.extraTokenFor('user:reader');

    failA = true;
    const warm = await g.chat('router/tie', {}, { headers: header });
    assert.equal(warm.status, 200, warm.text);
    assert.equal(lastSentModel(warm.wire), 'model-b');
    failA = false;
    const keyMiss = await g.chat('router/tie', {}, { headers: header, token: extraToken });
    assert.equal(keyMiss.status, 200, keyMiss.text);
    assert.equal(sentModel(keyMiss.wire), 'model-a', 'changed key misses');
    const keyOriginalHit = await g.chat(
      'router/tie',
      {},
      { headers: header, token: originalToken },
    );
    assert.equal(keyOriginalHit.status, 200, keyOriginalHit.text);
    assert.equal(sentModel(keyOriginalHit.wire), 'model-b', 'original key entry remains intact');

    const routerMiss = await g.chat('router/other', {}, { headers: header });
    assert.equal(routerMiss.status, 200, routerMiss.text);
    assert.equal(sentModel(routerMiss.wire), 'model-a', 'changed router misses');

    failA = true;
    const principalWarm = await g.chat('router/principal', {}, { headers: header });
    assert.equal(principalWarm.status, 200, principalWarm.text);
    assert.equal(lastSentModel(principalWarm.wire), 'model-b');
    failA = false;
    const principalMiss = await g.chat(
      'router/principal',
      {},
      { headers: header, principal: 'user:other' },
    );
    assert.equal(principalMiss.status, 200, principalMiss.text);
    assert.equal(sentModel(principalMiss.wire), 'model-a', 'changed principal misses');

    failA = true;
    const modelWarm = await g.chat('router/model', {}, { headers: header });
    assert.equal(modelWarm.status, 200, modelWarm.text);
    assert.equal(lastSentModel(modelWarm.wire), 'model-b');
    failA = false;
    await f.service.writeModel(actor, {
      action: 'update',
      allowUnclassified: true,
      model: model('model-b', 'b', { upstreamModelId: 'claude/model-b-updated' }),
    });
    const modelMiss = await g.chat('router/model', {}, { headers: header });
    assert.equal(modelMiss.status, 200, modelMiss.text);
    assert.equal(sentModel(modelMiss.wire), 'model-a', 'changed model binding misses');
  } finally {
    await f.close();
  }
});

test('guarded header warmth stays out of Jev state, preserves valid winners and rejects malformed headers', async () => {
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
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/tie',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    let failA = true;
    const observations: {
      readonly candidates: readonly { id: string; cacheWarm?: boolean | undefined }[];
      readonly evidence?:
        | Record<
            string,
            { cacheWarm?: boolean | undefined; selection?: { cacheWarm?: string } | undefined }
          >
        | undefined;
    }[] = [];
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        if (failA && parsed.model === chatUpstream('model-a')) return { status: 503, body: '{}' };
        return { body: chatCompletion(parsed.model ?? 'upstream') };
      },
      {
        guardrailEgress: sessionAffinityPolicy({ routers: ['router/jev', 'router/tie'] }),
        jevChoice: {
          origin: 'https://jev.example.com',
          decide: async ({ candidates, requestState }) => {
            observations.push({
              candidates: candidates.map((candidate) => ({ ...candidate })),
              evidence: requestState?.evidence,
            });
            return { outcome: 'selected', choice: 'model-a', fallbackStrategy: 'priority' };
          },
        },
      },
    );
    const header = { 'x-session-id': 'SYNTHETIC-GUARDED-JEV-SESSION' };
    failA = true;
    const warm = await g.chat('router/jev', {}, { headers: header });
    assert.equal(warm.status, 200, warm.text);
    assert.equal(
      lastSentModel(warm.wire),
      'model-b',
      'failed selected winner falls back and records b',
    );
    failA = false;
    const selected = await g.chat('router/jev', {}, { headers: header });
    assert.equal(selected.status, 200, selected.text);
    assert.equal(sentModel(selected.wire), 'model-a', 'valid Jev winner leads over guarded warmth');
    const last = observations.at(-1);
    assert.ok(last);
    assert.equal(
      last.candidates.find((candidate) => candidate.id === 'model-b')?.cacheWarm,
      undefined,
      'strategy metadata omits guarded warmth',
    );
    assert.equal(last.evidence?.['model-b']?.cacheWarm, undefined);
    assert.notEqual(last.evidence?.['model-b']?.selection?.cacheWarm, 'yes');

    for (const bad of ['', ' ,', 'a,b', 'x'.repeat(257)]) {
      const rejected = await g.chat('router/tie', {}, { headers: { 'x-session-id': bad } });
      assert.equal(rejected.status, 400, `malformed header rejected: ${JSON.stringify(bad)}`);
      assert.equal(rejected.wire.length, 0);
    }
    const plainFixture = await selfServiceFixture();
    try {
      await plainFixture.addAccount({ accountId: 'a' });
      await plainFixture.service.writeModel(actor, {
        action: 'activate',
        allowUnclassified: true,
        models: [model('model-a', 'a')],
      });
      await plainFixture.service.saveRouters(actor, {
        expectedGeneration: 0,
        routers: [
          {
            id: 'router/plain',
            strategy: 'priority',
            candidates: equalPriority('model-a'),
          },
        ],
      });
      const plain = await gateway(plainFixture, okReply());
      const ignoredComma = await plain.chat(
        'router/plain',
        {},
        { headers: { 'x-session-id': 'comma,joined' } },
      );
      assert.equal(ignoredComma.status, 200, ignoredComma.text);
      assert.equal(sentModel(ignoredComma.wire), 'model-a');
      const ignoredLong = await plain.chat(
        'router/plain',
        {},
        { headers: { 'x-session-id': 'x'.repeat(257) } },
      );
      assert.equal(ignoredLong.status, 400, ignoredLong.text);
      assert.equal(ignoredLong.wire.length, 0);
    } finally {
      await plainFixture.close();
    }
  } finally {
    await f.close();
  }
});

test('explicit body session precedence overrides screened guarded header affinity', async () => {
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
        {
          id: 'router/tie',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    let failA = true;
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        if (failA && parsed.model === chatUpstream('model-a')) return { status: 503, body: '{}' };
        return { body: chatCompletion(parsed.model ?? 'upstream') };
      },
      { guardrailEgress: sessionAffinityPolicy({ routers: ['router/tie'] }) },
    );
    const header = { 'x-session-id': 'SYNTHETIC-GUARDED-PRECEDENCE-SESSION' };
    const warm = await g.chat('router/tie', {}, { headers: header });
    assert.equal(warm.status, 200, warm.text);
    assert.equal(lastSentModel(warm.wire), 'model-b');
    failA = false;
    const explicit = await g.chat(
      'router/tie',
      { session_id: 'explicit-cold-session' },
      { headers: header },
    );
    assert.equal(explicit.status, 200, explicit.text);
    assert.equal(
      sentModel(explicit.wire),
      'model-a',
      'a cold explicit body handle wins over warm guarded header affinity',
    );
  } finally {
    await f.close();
  }
});

test('guarded affinity records only reconciled success and never refreshes on failure timeout or reconciliation failure', {
  timeout: 15000,
}, async () => {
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
        {
          id: 'router/failure',
          strategy: 'priority',
          maxAttempts: 2,
          totalTimeoutMs: 500,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/timeout',
          strategy: 'priority',
          maxAttempts: 2,
          totalTimeoutMs: 500,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/reconcile',
          strategy: 'priority',
          maxAttempts: 2,
          totalTimeoutMs: 500,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES('user:reader','limit-v1','USD',60000,1000,1000,100000,false)",
      [],
    );
    let mode: 'ok' | 'failA' | 'failAll' | 'failATimeoutB' = 'ok';
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        const upstream = parsed.model ?? '';
        if (mode === 'failAll') return { status: 503, body: '{}' };
        if ((mode === 'failA' || mode === 'failATimeoutB') && upstream === chatUpstream('model-a'))
          return { status: 503, body: '{}' };
        if (mode === 'failATimeoutB' && upstream === chatUpstream('model-b'))
          return { body: '', endDelayMs: 1500 };
        return { body: chatCompletion(upstream) };
      },
      {
        guardrailEgress: sessionAffinityPolicy({
          routers: ['router/failure', 'router/timeout', 'router/reconcile'],
        }),
      },
    );
    const header = { 'x-session-id': 'SYNTHETIC-GUARDED-FAILURE-SESSION' };
    mode = 'failA';
    const warm = await g.chat('router/failure', {}, { headers: header });
    assert.equal(warm.status, 200, warm.text);
    assert.equal(lastSentModel(warm.wire), 'model-b');
    mode = 'failAll';
    const failed = await g.chat('router/failure', {}, { headers: header });
    assert.notEqual(failed.status, 200, failed.text);
    mode = 'ok';
    const afterFailure = await g.chat('router/failure', {}, { headers: header });
    assert.equal(afterFailure.status, 200, afterFailure.text);
    assert.equal(sentModel(afterFailure.wire), 'model-a', 'failed request cleared the warm winner');

    const freshHeader = { 'x-session-id': 'SYNTHETIC-GUARDED-FAILURE-FRESH-SESSION' };
    mode = 'failAll';
    const failedCold = await g.chat('router/failure', {}, { headers: freshHeader });
    assert.notEqual(failedCold.status, 200, failedCold.text);
    mode = 'ok';
    const afterFailedCold = await g.chat('router/failure', {}, { headers: freshHeader });
    assert.equal(afterFailedCold.status, 200, afterFailedCold.text);
    assert.equal(
      sentModel(afterFailedCold.wire),
      'model-a',
      'failed request never recorded guarded affinity',
    );

    const timeoutHeader = { 'x-session-id': 'SYNTHETIC-GUARDED-TIMEOUT-SESSION' };
    mode = 'failA';
    const timeoutWarm = await g.chat('router/timeout', {}, { headers: timeoutHeader });
    assert.equal(timeoutWarm.status, 200, timeoutWarm.text);
    assert.equal(lastSentModel(timeoutWarm.wire), 'model-b');
    mode = 'failATimeoutB';
    const timedOut = await g.chat('router/timeout', {}, { headers: timeoutHeader });
    assert.notEqual(timedOut.status, 200, timedOut.text);
    mode = 'ok';
    const afterTimeout = await g.chat('router/timeout', {}, { headers: timeoutHeader });
    assert.equal(afterTimeout.status, 200, afterTimeout.text);
    assert.equal(
      sentModel(afterTimeout.wire),
      'model-a',
      'timeout cleared the warm winner without refreshing it',
    );

    const originalTransaction = f.connection.transaction;
    let failReconciliation = false;
    f.connection.transaction = (work) =>
      originalTransaction((tx: MigrationTransaction) =>
        work({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => {
            if (
              failReconciliation &&
              sql.includes('UPDATE routing_reservations SET owner_token=NULL')
            ) {
              failReconciliation = false;
              throw new Error('synthetic reconciliation failure');
            }
            return tx.query(sql, params);
          },
        }),
      );
    const reconciledHeader = { 'x-session-id': 'SYNTHETIC-GUARDED-RECONCILE-SESSION' };
    mode = 'failA';
    failReconciliation = true;
    const reconcileFailed = await g.chat('router/reconcile', {}, { headers: reconciledHeader });
    assert.notEqual(reconcileFailed.status, 200, reconcileFailed.text);
    mode = 'ok';
    const afterReconcile = await g.chat('router/reconcile', {}, { headers: reconciledHeader });
    assert.equal(afterReconcile.status, 200, afterReconcile.text);
    assert.equal(
      sentModel(afterReconcile.wire),
      'model-a',
      'failed reconciliation never recorded guarded affinity',
    );
  } finally {
    await f.close();
  }
});

test('guarded affinity replaces the winner on successful fallback and seeds account diversity deferral', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.addAccount({ accountId: 'b' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('rr-a1', 'a'), model('rr-a2', 'a'), model('rr-b1', 'b')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/rr',
          strategy: 'priority',
          maxAttempts: 3,
          candidates: equalPriority('rr-a1', 'rr-a2', 'rr-b1'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    const failing = new Set<string>();
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        const upstream = parsed.model ?? '';
        if ([...failing].some((modelId) => upstream === chatUpstream(modelId)))
          return { status: 503, body: '{}' };
        return { body: chatCompletion(upstream) };
      },
      { guardrailEgress: sessionAffinityPolicy({ routers: ['router/rr'] }) },
    );
    const header = { 'x-session-id': 'SYNTHETIC-GUARDED-ROUNDROBIN-SESSION' };
    const cold = await g.chat('router/rr');
    assert.equal(cold.status, 200, cold.text);
    assert.deepEqual(
      g.runtime.trace(cold.requestId)?.plannedCandidates.map((candidate) => candidate.candidateId),
      ['rr-a1', 'rr-b1', 'rr-a2'],
    );

    failing.clear();
    failing.add('rr-a1');
    failing.add('rr-b1');
    const warmLater = await g.chat('router/rr', {}, { headers: header });
    assert.equal(warmLater.status, 200, warmLater.text);
    assert.equal(lastSentModel(warmLater.wire), 'rr-a2');
    failing.clear();
    const seeded = await g.chat('router/rr', {}, { headers: header });
    assert.equal(seeded.status, 200, seeded.text);
    assert.equal(sentModel(seeded.wire), 'rr-a2');
    assert.deepEqual(
      g.runtime
        .trace(seeded.requestId)
        ?.plannedCandidates.map((candidate) => candidate.candidateId),
      ['rr-a2', 'rr-b1', 'rr-a1'],
      'preferred same-account peer seeds account round-robin without breaking deferral',
    );

    const replacementHeader = { 'x-session-id': 'SYNTHETIC-GUARDED-REPLACEMENT-SESSION' };
    failing.add('rr-b1');
    failing.add('rr-a2');
    const warmFirst = await g.chat('router/rr', {}, { headers: replacementHeader });
    assert.equal(warmFirst.status, 200, warmFirst.text);
    assert.equal(lastSentModel(warmFirst.wire), 'rr-a1');
    failing.clear();
    failing.add('rr-a1');
    failing.add('rr-b1');
    const fallback = await g.chat('router/rr', {}, { headers: replacementHeader });
    assert.equal(fallback.status, 200, fallback.text);
    assert.equal(lastSentModel(fallback.wire), 'rr-a2');
    failing.clear();
    const replaced = await g.chat('router/rr', {}, { headers: replacementHeader });
    assert.equal(replaced.status, 200, replaced.text);
    assert.equal(
      sentModel(replaced.wire),
      'rr-a2',
      'completed fallback replaces the former winner',
    );
    assert.equal(g.runtime.trace(replaced.requestId)?.plannedCandidates[0]?.candidateId, 'rr-a2');
  } finally {
    await f.close();
  }
});

test('guarded header and digest never leak into wire audit trace strategy metadata or responses', async () => {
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
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
        {
          id: 'router/tie',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    let failA = true;
    const digests: string[] = [];
    const strategyMetadata: unknown[] = [];
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        if (failA && parsed.model === chatUpstream('model-a')) return { status: 503, body: '{}' };
        return { body: chatCompletion(parsed.model ?? 'upstream') };
      },
      {
        guardrailEgress: sessionAffinityPolicy({ routers: ['router/jev', 'router/tie'] }),
        captureDigests: digests,
        jevChoice: {
          origin: 'https://jev.example.com',
          decide: async ({ candidates, requestState }) => {
            strategyMetadata.push(candidates, requestState?.evidence);
            return { outcome: 'selected', choice: 'model-a', fallbackStrategy: 'priority' };
          },
        },
      },
    );
    const sentinel = 'SYNTHETIC-RAW-HEADER-CANARY-VALUE';
    const header = { 'x-session-id': sentinel };
    const responses: Awaited<ReturnType<typeof g.chat>>[] = [];
    failA = true;
    responses.push(await g.chat('router/tie', {}, { headers: header }));
    failA = false;
    responses.push(await g.chat('router/tie', {}, { headers: header }));
    failA = true;
    responses.push(await g.chat('router/jev', {}, { headers: header }));
    failA = false;
    const jevSelected = await g.chat('router/jev', {}, { headers: header });
    responses.push(jevSelected);
    assert.equal(jevSelected.status, 200, jevSelected.text);
    assert.equal(sentModel(jevSelected.wire), 'model-a');
    for (const response of responses) assert.equal(response.status, 200, response.text);
    assert.equal(sentModel(responses[1]?.wire ?? []), 'model-b');
    const uniqueDigests = [...new Set(digests)];
    assert.ok(uniqueDigests.length >= 2);
    for (const digest of uniqueDigests) assert.match(digest, /^[0-9a-f]{64}$/u);
    const wires = responses.flatMap((response) => response.wire);
    assert.ok(wires.length > 0);
    const traces = responses.map((response) => g.runtime.trace(response.requestId));
    const audits = await f.connection.query(
      'SELECT kind, details::text AS details FROM gateway_audit_events',
      [],
    );
    const usage = await f.connection.query('SELECT record::text AS record FROM usage_records', []);
    const artifactText = JSON.stringify({
      wires,
      responses: responses.map((response) => response.text),
      traces,
      audits: audits.rows,
      usage: usage.rows,
      strategyMetadata,
    });
    assert.equal(artifactText.includes(sentinel), false, 'raw header never leaks');
    for (const digest of uniqueDigests)
      assert.equal(artifactText.includes(digest), false, 'session digest never leaks');
    const evidence = strategyMetadata.at(-1) as
      | Record<string, { cacheWarm?: boolean; selection?: { cacheWarm?: string } }>
      | undefined;
    assert.equal(evidence?.['model-b']?.cacheWarm, undefined);
    assert.notEqual(evidence?.['model-b']?.selection?.cacheWarm, 'yes');
  } finally {
    await f.close();
  }
});

test('Postgres-owned guarded affinity resolves trusted credential revision and suppresses null revision', async () => {
  const traceStore = createRoutingTraceStore();
  let revision: number | undefined = 7;
  let duringUpstream: ((upstream: string) => void) | undefined;
  const trusted = await ownedGateway({
    traceStore,
    onUpstreamCall: (upstream) => duringUpstream?.(upstream),
    guardrailEgress: sessionAffinityPolicy({
      routers: ['owned-chat'],
      orgId: 'org-owned',
      bindingDetails: revisionBindingDetails(() => revision),
    }),
  });
  try {
    const sentinel = 'SYNTHETIC-PG-RAW-HEADER-CANARY';
    const header = { 'x-session-id': sentinel };
    trusted.setFailModels(['gpt-a']);
    const warm = await trusted.post({}, { headers: header });
    const warmText = await warm.text();
    assert.equal(warm.status, 200, warmText);
    assert.deepEqual(
      trusted.upstreamCalls.map((call) => call.body.model),
      ['gpt-a', 'gpt-z'],
    );
    trusted.setFailModels([]);
    trusted.upstreamCalls.length = 0;
    const hit = await trusted.post({}, { headers: header });
    const hitText = await hit.text();
    assert.equal(hit.status, 200, hitText);
    assert.deepEqual(
      trusted.upstreamCalls.map((call) => call.body.model),
      ['gpt-z'],
      'warm later peer leads Postgres-owned priority route',
    );
    const audit = await trusted.f.connection.query(
      'SELECT kind, details::text AS details FROM gateway_audit_events',
      [],
    );
    const traces = trusted.requestIds.map((requestId) => traceStore.get(requestId));
    assert.equal(
      JSON.stringify({ upstream: trusted.upstreamCalls, audit: audit.rows, traces }).includes(
        sentinel,
      ),
      false,
    );

    revision = 8;
    trusted.upstreamCalls.length = 0;
    const rotated = await trusted.post({}, { headers: header });
    const rotatedText = await rotated.text();
    assert.equal(rotated.status, 200, rotatedText);
    assert.deepEqual(
      trusted.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'changed trusted credential revision invalidates stale binding',
    );

    revision = 7;
    duringUpstream = (upstream) => {
      if (upstream === 'gpt-z') revision = 8;
    };
    const inFlightHeader = { 'x-session-id': 'SYNTHETIC-PG-IN-FLIGHT-REVISION-SESSION' };
    trusted.upstreamCalls.length = 0;
    trusted.setFailModels(['gpt-a']);
    const inFlight = await trusted.post({}, { headers: inFlightHeader });
    const inFlightText = await inFlight.text();
    assert.equal(inFlight.status, 200, inFlightText);
    assert.deepEqual(
      trusted.upstreamCalls.map((call) => call.body.model),
      ['gpt-a', 'gpt-z'],
    );
    duringUpstream = undefined;
    trusted.setFailModels([]);
    trusted.upstreamCalls.length = 0;
    const afterInFlight = await trusted.post({}, { headers: inFlightHeader });
    const afterInFlightText = await afterInFlight.text();
    assert.equal(afterInFlight.status, 200, afterInFlightText);
    assert.deepEqual(
      trusted.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'revision changing 7 -> 8 during dispatch must not warm revision 8',
    );

    revision = undefined;
    duringUpstream = (upstream) => {
      if (upstream === 'gpt-z') revision = 7;
    };
    const absentHeader = { 'x-session-id': 'SYNTHETIC-PG-ABSENT-THEN-APPEARS-SESSION' };
    trusted.upstreamCalls.length = 0;
    trusted.setFailModels(['gpt-a']);
    const absent = await trusted.post({}, { headers: absentHeader });
    const absentText = await absent.text();
    assert.equal(absent.status, 200, absentText);
    assert.deepEqual(
      trusted.upstreamCalls.map((call) => call.body.model),
      ['gpt-a', 'gpt-z'],
    );
    duringUpstream = undefined;
    trusted.setFailModels([]);
    trusted.upstreamCalls.length = 0;
    const afterAbsent = await trusted.post({}, { headers: absentHeader });
    const afterAbsentText = await afterAbsent.text();
    assert.equal(afterAbsent.status, 200, afterAbsentText);
    assert.deepEqual(
      trusted.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'revision absent at dispatch must not warm after appearing in flight',
    );
  } finally {
    await trusted.close();
  }

  const suppressed = await ownedGateway({
    guardrailEgress: sessionAffinityPolicy({ routers: ['owned-chat'], orgId: 'org-owned' }),
  });
  try {
    const header = { 'x-session-id': 'SYNTHETIC-PG-NULL-REVISION-SESSION' };
    suppressed.setFailModels(['gpt-a']);
    const warm = await suppressed.post({}, { headers: header });
    const warmText = await warm.text();
    assert.equal(warm.status, 200, warmText);
    assert.deepEqual(
      suppressed.upstreamCalls.map((call) => call.body.model),
      ['gpt-a', 'gpt-z'],
    );
    suppressed.setFailModels([]);
    suppressed.upstreamCalls.length = 0;
    const next = await suppressed.post({}, { headers: header });
    const nextText = await next.text();
    assert.equal(next.status, 200, nextText);
    assert.deepEqual(
      suppressed.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'null credentialRevision suppresses affinity lookup and recording',
    );
  } finally {
    await suppressed.close();
  }
});

test('Postgres-owned guarded affinity records final stream success and clears on partial stream', {
  timeout: 15000,
}, async () => {
  const gatewayFixture = await ownedGateway({
    stream: true,
    guardrailEgress: sessionAffinityPolicy({
      routers: ['owned-chat'],
      orgId: 'org-owned',
      bindingDetails: revisionBindingDetails(() => 7),
    }),
  });
  try {
    const header = { 'x-session-id': 'SYNTHETIC-PG-STREAM-SESSION' };
    gatewayFixture.setFailModels(['gpt-a']);
    const warm = await gatewayFixture.post({ stream: true }, { headers: header });
    const warmText = await warm.text();
    assert.equal(warm.status, 200, warmText);
    assert.match(warmText, /served by gpt-z/u);
    assert.match(warmText, /\[DONE\]/u);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a', 'gpt-z'],
    );
    gatewayFixture.setFailModels([]);
    gatewayFixture.upstreamCalls.length = 0;
    const hit = await gatewayFixture.post({ stream: true }, { headers: header });
    const hitText = await hit.text();
    assert.equal(hit.status, 200, hitText);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-z'],
      'final stream success recorded the warm winner',
    );

    gatewayFixture.setPartialModels(['gpt-z']);
    gatewayFixture.upstreamCalls.length = 0;
    const controller = new AbortController();
    const partial = await gatewayFixture.post(
      { stream: true },
      { headers: header, signal: controller.signal },
    );
    assert.equal(partial.status, 200);
    const reader = partial.body?.getReader();
    assert.ok(reader);
    const first = await reader.read();
    assert.match(new TextDecoder().decode(first.value), /partial/u);
    controller.abort();
    await reader.cancel().catch(() => {});
    const partialDeadline = Date.now() + 2000;
    while (!gatewayFixture.partialCancelled.includes('gpt-z') && Date.now() < partialDeadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const interruptedDeadline = Date.now() + 2000;
    for (;;) {
      const interrupted = await gatewayFixture.f.connection.query(
        "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind='stream-interrupted'",
        [],
      );
      if (
        (interrupted.rows[0] as { count?: number } | undefined)?.count !== 0 ||
        Date.now() >= interruptedDeadline
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    gatewayFixture.setPartialModels([]);
    gatewayFixture.setFailModels([]);
    gatewayFixture.upstreamCalls.length = 0;
    const afterPartial = await gatewayFixture.post({ stream: true }, { headers: header });
    const afterPartialText = await afterPartial.text();
    assert.equal(afterPartial.status, 200, afterPartialText);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'partial stream never records or refreshes and clears the stale winner',
    );
  } finally {
    await gatewayFixture.close();
  }
});

test('Postgres-owned interrupted stream before DONE never warms fallback affinity', {
  timeout: 15000,
}, async () => {
  const gatewayFixture = await ownedGateway({
    stream: true,
    guardrailEgress: sessionAffinityPolicy({
      routers: ['owned-chat'],
      orgId: 'org-owned',
      bindingDetails: revisionBindingDetails(() => 7),
    }),
  });
  try {
    const header = { 'x-session-id': 'SYNTHETIC-PG-INTERRUPTED-STREAM-SESSION' };
    gatewayFixture.setFailModels(['gpt-a']);
    const controller = new AbortController();
    const response = await gatewayFixture.directPost(
      { stream: true },
      { headers: header, signal: controller.signal },
    );
    assert.equal(response.status, 200);
    const reader = response.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let frames = '';
    const deadline = Date.now() + 4000;
    for (;;) {
      const chunk: { readonly done: boolean; readonly value?: Uint8Array } = await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error('usage frame not delivered')), 1000),
        ),
      ]);
      assert.equal(chunk.done, false);
      frames += decoder.decode(chunk.value, { stream: true });
      if (frames.includes('"usage"')) break;
      assert.ok(Date.now() < deadline);
    }
    assert.match(frames, /served by gpt-z/u);
    assert.equal(frames.includes('[DONE]'), false, 'cancel before DONE');
    controller.abort();
    await reader.cancel().catch(() => {});
    const interruptionDeadline = Date.now() + 3000;
    for (;;) {
      const interrupted = await gatewayFixture.f.connection.query(
        "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind='stream-interrupted'",
        [],
      );
      if (
        (interrupted.rows[0] as { count?: number } | undefined)?.count === 1 ||
        Date.now() >= interruptionDeadline
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const interruptions = await gatewayFixture.f.connection.query(
      "SELECT details::text AS details FROM gateway_audit_events WHERE kind='stream-interrupted'",
      [],
    );
    assert.equal(interruptions.rows.length, 1);
    const interrupted = JSON.parse((interruptions.rows[0] as { details: string }).details) as {
      outcome?: string;
    };
    assert.equal(interrupted.outcome, 'cancelled');
    const usage = await gatewayFixture.f.connection.query(
      'SELECT record::text AS record FROM usage_records',
      [],
    );
    const succeeded = usage.rows
      .map((row) => JSON.parse((row as { record: string }).record) as { outcome?: string })
      .filter((record) => record.outcome === 'succeeded');
    assert.equal(succeeded.length, 1, 'usage settlement stays independent of client cancellation');
    gatewayFixture.setFailModels([]);
    gatewayFixture.upstreamCalls.length = 0;
    const next = await gatewayFixture.directPost({ stream: true }, { headers: header });
    const nextText = await next.text();
    assert.equal(next.status, 200, nextText);
    assert.match(nextText, /served by gpt-a/u);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'stream-interrupted response must not warm the fallback winner',
    );
  } finally {
    await gatewayFixture.close();
  }
});

test('self-service client abort during successful fallback usage insert never warms affinity', async () => {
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
        {
          id: 'router/tie',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    let failA = true;
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        if (failA && parsed.model === chatUpstream('model-a')) return { status: 503, body: '{}' };
        return { body: chatCompletion(parsed.model ?? 'upstream') };
      },
      { guardrailEgress: sessionAffinityPolicy({ routers: ['router/tie'] }) },
    );
    const controller = new AbortController();
    const originalQuery = f.connection.query;
    let abortOnSuccessUsage = false;
    f.connection.query = async (sql, params) => {
      const result = await originalQuery(sql, params);
      if (abortOnSuccessUsage && sql.includes('INSERT INTO usage_records')) {
        const payload = typeof params[4] === 'string' ? params[4] : '';
        if (
          payload.includes('"selectedCandidateId":"model-b"') &&
          payload.includes('"succeeded"')
        ) {
          abortOnSuccessUsage = false;
          controller.abort();
        }
      }
      return result;
    };
    const header = { 'x-session-id': 'SYNTHETIC-SELF-SERVICE-ABORT-DURING-USAGE' };
    abortOnSuccessUsage = true;
    const aborted = await g.chat('router/tie', {}, { headers: header, signal: controller.signal });
    assert.equal(aborted.status, 200, aborted.text);
    assert.equal(lastSentModel(aborted.wire), 'model-b');
    failA = false;
    const next = await g.chat('router/tie', {}, { headers: header });
    assert.equal(next.status, 200, next.text);
    assert.equal(
      sentModel(next.wire),
      'model-a',
      'late client abort must not warm guarded affinity',
    );
  } finally {
    await f.close();
  }
});

test('self-service deadline reached during successful fallback usage insert never warms affinity', async () => {
  const f = await selfServiceFixture();
  try {
    let clock = 1000;
    const now = () => clock;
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
        {
          id: 'router/tie',
          strategy: 'priority',
          maxAttempts: 2,
          totalTimeoutMs: 500,
          candidates: equalPriority('model-a', 'model-b'),
        },
      ],
    });
    await applyGuardrailBudgets(f);
    let failA = true;
    const g = await gateway(
      f,
      (call) => {
        const parsed = JSON.parse(call.body) as { model?: string };
        if (failA && parsed.model === chatUpstream('model-a')) return { status: 503, body: '{}' };
        return { body: chatCompletion(parsed.model ?? 'upstream') };
      },
      {
        now,
        guardrailEgress: sessionAffinityPolicy({ routers: ['router/tie'] }),
      },
    );
    const originalQuery = f.connection.query;
    let advanceOnSuccessUsage = false;
    f.connection.query = async (sql, params) => {
      const result = await originalQuery(sql, params);
      if (advanceOnSuccessUsage && sql.includes('INSERT INTO usage_records')) {
        const payload = typeof params[4] === 'string' ? params[4] : '';
        if (
          payload.includes('"selectedCandidateId":"model-b"') &&
          payload.includes('"succeeded"')
        ) {
          advanceOnSuccessUsage = false;
          clock = 1500;
        }
      }
      return result;
    };
    const header = { 'x-session-id': 'SYNTHETIC-SELF-SERVICE-DEADLINE-DURING-USAGE' };
    advanceOnSuccessUsage = true;
    const atDeadline = await g.chat('router/tie', {}, { headers: header });
    assert.equal(atDeadline.status, 200, atDeadline.text);
    assert.equal(lastSentModel(atDeadline.wire), 'model-b');
    failA = false;
    const next = await g.chat('router/tie', {}, { headers: header });
    assert.equal(next.status, 200, next.text);
    assert.equal(sentModel(next.wire), 'model-a', 'route deadline must not warm guarded affinity');
  } finally {
    await f.close();
  }
});

test('cold explicit body session handle performs zero cache-warm quota reads per metered account', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'a' });
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'a',
      label: 'a',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 100,
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('model-a', 'a')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/only',
          strategy: 'priority',
          candidates: ranked('model-a'),
        },
      ],
    });
    const g = await gateway(f, okReply());
    const originalQuery = f.connection.query;
    let quotaReads = 0;
    f.connection.query = async (sql, params) => {
      if (
        sql.includes(
          'SELECT count(*)::text AS requests,COALESCE(sum(quota_units),0)::text AS tokens FROM self_service_attempt_liabilities WHERE provider_id=$1',
        )
      )
        quotaReads++;
      return originalQuery(sql, params);
    };
    const cold = await g.chat('router/only', { session_id: 'first-use-explicit-cold-handle' });
    assert.equal(cold.status, 200, cold.text);
    assert.equal(sentModel(cold.wire), 'model-a');
    assert.equal(quotaReads, 0, 'cold explicit handle must miss before quota reads');
  } finally {
    await f.close();
  }
});

test('Postgres-owned guarded affinity ignores revision changed 7 -> 8 during final policy read', async () => {
  let revision: number | undefined = 7;
  let policyReads = 0;
  const gatewayFixture = await ownedGateway({
    guardrailEgress: sessionAffinityPolicy({
      routers: ['owned-chat'],
      orgId: 'org-owned',
      bindingDetails: revisionBindingDetails(() => revision),
      onPolicyRead: (count) => {
        policyReads = count;
        if (count === 7) revision = 8;
      },
    }),
  });
  try {
    const header = { 'x-session-id': 'SYNTHETIC-PG-POLICY-READ-CHANGE-SESSION' };
    gatewayFixture.setFailModels(['gpt-a']);
    const first = await gatewayFixture.post({}, { headers: header });
    const firstText = await first.text();
    assert.equal(first.status, 200, firstText);
    assert.equal(policyReads, 7);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a', 'gpt-z'],
    );
    gatewayFixture.setFailModels([]);
    gatewayFixture.upstreamCalls.length = 0;
    const next = await gatewayFixture.post({}, { headers: header });
    const nextText = await next.text();
    assert.equal(next.status, 200, nextText);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'revision changed during final policy read must not warm revision 8',
    );
  } finally {
    await gatewayFixture.close();
  }
});

test('Postgres-owned guarded affinity ignores revision appearing during final policy read', async () => {
  let revision: number | undefined;
  let policyReads = 0;
  const gatewayFixture = await ownedGateway({
    guardrailEgress: sessionAffinityPolicy({
      routers: ['owned-chat'],
      orgId: 'org-owned',
      bindingDetails: revisionBindingDetails(() => revision),
      onPolicyRead: (count) => {
        policyReads = count;
        if (count === 7) revision = 8;
      },
    }),
  });
  try {
    const header = { 'x-session-id': 'SYNTHETIC-PG-POLICY-READ-APPEAR-SESSION' };
    gatewayFixture.setFailModels(['gpt-a']);
    const first = await gatewayFixture.post({}, { headers: header });
    const firstText = await first.text();
    assert.equal(first.status, 200, firstText);
    assert.equal(policyReads, 7);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a', 'gpt-z'],
    );
    gatewayFixture.setFailModels([]);
    gatewayFixture.upstreamCalls.length = 0;
    const next = await gatewayFixture.post({}, { headers: header });
    const nextText = await next.text();
    assert.equal(next.status, 200, nextText);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
      'revision absent at target resolution must not warm when it appears during policy read',
    );
  } finally {
    await gatewayFixture.close();
  }
});

test('Postgres-owned guardrail preserves object port bindingDetails receiver with affinity off and no session', async () => {
  const port = {
    orgId: 'org-owned',
    revision: 7,
    policyStore: { loadScopes: async () => [] },
    bindingDetails() {
      return {
        region: 'us',
        tierOrPlan: 'standard',
        modelVersion: null,
        credentialRevision: this.revision,
      };
    },
  };
  const gatewayFixture = await ownedGateway({ guardrailEgress: port });
  try {
    const response = await gatewayFixture.post({}, {});
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
    );
  } finally {
    await gatewayFixture.close();
  }
});

test('Postgres-owned guardrail preserves class-instance prototype inTransaction with affinity off and no session', async () => {
  class TransactionalGuardrailPort {
    readonly orgId = 'org-owned';
    readonly policyStore = { loadScopes: async () => [] };
    #transactionCalls = 0;
    get transactionCalls() {
      return this.#transactionCalls;
    }
    inTransaction() {
      this.#transactionCalls++;
      return { policyStore: this.policyStore };
    }
  }
  const port = new TransactionalGuardrailPort();
  const gatewayFixture = await ownedGateway({ guardrailEgress: port });
  try {
    const response = await gatewayFixture.post({}, {});
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.equal(port.transactionCalls, 1);
    assert.deepEqual(
      gatewayFixture.upstreamCalls.map((call) => call.body.model),
      ['gpt-a'],
    );
  } finally {
    await gatewayFixture.close();
  }
});
