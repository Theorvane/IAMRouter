import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runGatewayService } from '../src/gateway/gateway-service.ts';
import {
  createPostgresOwnedChatHandler,
  ownedHealthDestination,
  type PostgresOwnedChatHandlerPorts,
} from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createHealthCollector } from '../src/routing/automatic-health.ts';
import { sanitizeRoutingTrace } from '../src/routing/routing-trace.ts';
import {
  InvalidGatewayAuditEvent,
  projectGatewayAuditEvent,
  validateOwnedAuditDetails,
} from '../src/shared/audit/event-projection.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';

function sanhouseResponse(choice: string, index: number, probabilities: number[]) {
  return {
    model: 'dhtocks/malkuth-2b',
    revision: '37ae1672eebcf9ee5417418bd0be49f2e53d9087',
    index,
    choice,
    probabilities,
    inference_ms: 42.5,
    server_ms: 44.1,
    queue_ms: 0.01,
    input_tokens: [32],
    state_tokens: 12,
    temperature: 1.0,
    truncated: false,
    license: 'CC-BY-NC-4.0',
    commercial_use_authorized: false,
    action_authorization: false,
    probabilities_calibrated: false,
  };
}

async function setupOwnedJevFixture(
  options: {
    readonly guardrailEgress?: PostgresOwnedChatHandlerPorts['guardrailEgress'];
    readonly jevEnvironment?: 'research' | 'production';
    readonly jevEnabled?: boolean;
    readonly sharePrompt?: boolean;
    readonly minProbability?: number;
    readonly minMargin?: number;
    readonly statements?: readonly unknown[];
    readonly jevHandler?: (url: string, init?: RequestInit) => Promise<Response>;
    readonly jevTimeoutMs?: number;
    readonly loadJevChoice?: PostgresOwnedChatHandlerPorts['loadJevChoice'];
    readonly sourceNamedRoute?: boolean;
    readonly streaming?: boolean;
    readonly functions?: boolean;
  } = {},
) {
  const db = await openMigrationTestDatabase();
  const client = {
    transaction: db.transaction,
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, params)),
  };
  const now = 1000;
  let reqCounter = 0;
  await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);
  const statements = options.statements ?? [
    { effect: 'Allow', actions: ['llm:*'], resources: ['*'] },
  ];
  await db.exec(`INSERT INTO iam_principals VALUES ('person','service',true);
    INSERT INTO iam_policies VALUES ('invoke','v1','[]');
    INSERT INTO iam_principal_policies VALUES ('person','invoke');
    INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false);`);
  await client.query('UPDATE iam_policies SET statements=$1::jsonb', [JSON.stringify(statements)]);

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
      id: 'direct-fast',
      transportProviderId: 'direct',
      providerId: 'direct',
      upstreamModelId: 'gpt-fast',
      providerSlug: null,
      priority: 0,
      description: 'Fast lowest-cost model for simple formatting and quick questions.',
    },
    {
      id: 'router-strong',
      transportProviderId: 'router',
      providerId: 'router',
      upstreamModelId: 'anthropic/claude-strong',
      providerSlug: null,
      priority: 1,
      description: 'Strong reasoning model for debugging, architecture, and hard tasks.',
    },
  ];
  const configuration = {
    schemaVersion: 1,
    providers,
    routes: [
      {
        id: 'owned-auto',
        alias: options.sourceNamedRoute ? 'my-auto' : 'auto',
        ...(options.sourceNamedRoute ? { sourceAlias: 'auto' } : {}),
        strategy: 'jev-research',
        candidates,
        research: {
          enabled: options.jevEnabled ?? true,
          environment: 'research',
          sharePrompt: options.sharePrompt ?? false,
          credentialRef: 'secret:jev-sanhouse',
          ...(options.minProbability === undefined
            ? {}
            : { minProbability: options.minProbability }),
          ...(options.minMargin === undefined ? {} : { minMargin: options.minMargin }),
        },
      },
    ],
  };
  await client.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
    VALUES(1,$1::jsonb,'registry-v1',1000,'administrator','[]')`,
    [JSON.stringify(configuration)],
  );
  await db.exec(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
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
  const destinations = candidates.map((c) =>
    ownedHealthDestination(
      'auto',
      c,
      providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
    ),
  );
  const health = createHealthCollector({ policy, destinations, now: () => now });
  for (const destination of destinations) {
    assert.equal(
      health.ingest(destination.id, { id: 'initial', observedAt: now, outcome: 'success' }),
      true,
    );
  }
  const approval = {
    schemaVersion: 1,
    version: 'runtime-v1',
    approvedAt: 900,
    validUntil: 10000,
    registry: {
      version: 'registry-v1',
      providers,
      mappings: candidates.map((c) => ({
        alias: 'auto',
        transportProviderId: c.transportProviderId,
        providerId: c.providerId,
        upstreamModelId: c.upstreamModelId,
        providerSlug: c.providerSlug,
        verified: true,
      })),
      jev: {
        origin: 'https://jev.sanhouse.kr',
        credentialRefs: ['secret:jev-sanhouse'],
      },
    },
    healthPolicy: policy,
    limitPolicyVersion: 'limit-v1',
    executionLeaseMs: 5000,
    providerTimeoutMs: 5000,
    entries: candidates.map((c) => ({
      candidateId: c.id,
      alias: 'auto',
      transportProviderId: c.transportProviderId,
      providerId: c.providerId,
      upstreamModelId: c.upstreamModelId,
      providerSlug: c.providerSlug,
      origin: providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
      registryVersion: 'registry-v1',
      capability: options.functions
        ? 'nonstream-function-v1'
        : options.streaming
          ? 'text-stream-v1'
          : 'nonstream-text-v1',
      maxInputBytes: 65536,
      maxMessages: 32,
      defaultOutputTokens: 256,
      maxOutputTokens: 4096,
      liability: '1.00',
      currency: 'USD',
      attestationId: `attest-${c.id}`,
      validUntil: 10000,
    })),
  };

  const issued = await createProxyTokenService({
    store: createPostgresProxyCredentialStore(client),
    now: () => now,
  }).issue({
    principalId: 'person',
    actorId: 'administrator',
    requestId: 'issue',
    expiresAt: now + 60000,
  });

  const jevRequests: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> =
    [];
  const upstreamCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const resolvedSecrets: string[] = [];

  const handler = createPostgresOwnedChatHandler({
    ...(options.guardrailEgress ? { guardrailEgress: options.guardrailEgress } : {}),
    ...(options.loadJevChoice ? { loadJevChoice: options.loadJevChoice } : {}),
    connection: client,
    now: () => now,
    newRequestId: () => `req-${++reqCounter}`,
    loadRuntimeApproval: async () => approval,
    readHealth: (destination) => health.evidence(destination.id),
    bindingKey: { id: 'key-1', key: Buffer.alloc(32, 7) },
    resolveSecret: async (ref) => {
      resolvedSecrets.push(ref);
      return `token-for-${ref}`;
    },
    resolveEvidence: async () => undefined,
    ...(options.jevEnvironment === undefined ? {} : { jevEnvironment: options.jevEnvironment }),
    ...(options.jevTimeoutMs === undefined ? {} : { jevTimeoutMs: options.jevTimeoutMs }),
    jevFetcher: async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      jevRequests.push({
        url,
        body,
        auth: new Headers(init?.headers).get('authorization'),
      });
      if (options.jevHandler) return options.jevHandler(url, init);
      return new Response(JSON.stringify(sanhouseResponse('router-strong', 1, [0.05, 0.95])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    fetcher: async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      upstreamCalls.push({ url, body });
      return new Response(
        JSON.stringify({
          id: 'gen-1',
          object: 'chat.completion',
          created: 1,
          model: String(body.model),
          ...(String(init?.body).includes('anthropic/claude-strong')
            ? { provider: 'Anthropic' }
            : {}),
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: `served by ${String(body.model)}` },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const postChat = (body: Record<string, unknown>) =>
    handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    );

  const auditEvents = async () =>
    (await client.query('SELECT kind, details FROM gateway_audit_events ORDER BY event_id', []))
      .rows as Array<{
      kind: string;
      details: Record<string, unknown>;
    }>;

  return { db, postChat, jevRequests, upstreamCalls, resolvedSecrets, auditEvents };
}

test('live owned inference uses configured Jev Choice and falls back deterministically when its configuration is absent or unavailable', async () => {
  let state: 'choice' | 'missing' | 'error' = 'choice';
  let choices = 0;
  const f = await setupOwnedJevFixture({
    jevEnvironment: 'research',
    loadJevChoice: async () => {
      if (state === 'error') throw new Error('synthetic custody failure');
      if (state === 'missing') return undefined;
      return {
        origin: 'https://configured.synthetic.test',
        decide: async ({ candidates, requestState }) => {
          choices++;
          assert.deepEqual(
            candidates.map((candidate) => candidate.id),
            ['direct-fast', 'router-strong'],
          );
          assert.doesNotMatch(
            JSON.stringify({ candidates, requestState }),
            /credentialRef|token-for|private routing prompt/,
          );
          return { outcome: 'selected', choice: 'router-strong', fallbackStrategy: 'priority' };
        },
      };
    },
  });
  try {
    for (const mode of ['choice', 'missing', 'error'] as const) {
      state = mode;
      const response = await f.postChat({
        model: 'auto',
        messages: [{ role: 'user', content: 'private routing prompt' }],
      });
      assert.equal(response.status, 200);
      assert.equal(
        f.upstreamCalls.at(-1)?.body.model,
        mode === 'choice' ? 'anthropic/claude-strong' : 'gpt-fast',
      );
    }
    assert.equal(choices, 1);
    assert.equal(f.jevRequests.length, 0);
    assert.ok(!f.resolvedSecrets.includes('secret:jev-sanhouse'));
  } finally {
    await f.db.close();
  }
});

test('source-bound Jev routes require source IAM before configured Choice or any fallback provider can run', async () => {
  for (const denied of [false, true]) {
    let choices = 0;
    const f = await setupOwnedJevFixture({
      sourceNamedRoute: true,
      jevEnvironment: 'research',
      statements: [
        { effect: 'Allow', actions: ['llm:*'], resources: ['*'] },
        ...(denied
          ? [{ effect: 'Deny', actions: ['llm:InvokeModel'], resources: ['model:auto'] }]
          : []),
      ],
      loadJevChoice: async () => ({
        origin: 'https://synthetic.choice.test',
        decide: async ({ candidates }) => {
          choices++;
          assert.deepEqual(
            candidates.map((candidate) => candidate.id),
            ['direct-fast', 'router-strong'],
          );
          return { outcome: 'error', choice: null, fallbackStrategy: 'priority' };
        },
      }),
    });
    try {
      const response = await f.postChat({
        model: 'my-auto',
        messages: [{ role: 'user', content: 'synthetic task' }],
      });
      assert.equal(response.status, denied ? 403 : 200);
      assert.equal(choices, denied ? 0 : 1);
      assert.equal(f.upstreamCalls.length, denied ? 0 : 1);
      if (!denied) assert.equal(f.upstreamCalls[0]?.body.model, 'gpt-fast');
      assert.equal(f.jevRequests.length, 0);
    } finally {
      await f.db.close();
    }
  }
});

test('owned gateway routes via mocked Sanhouse Jev across direct and OpenRouter candidates in research mode', async () => {
  const f = await setupOwnedJevFixture({ jevEnvironment: 'research', sharePrompt: false });
  try {
    const res = await f.postChat({
      model: 'auto',
      messages: [{ role: 'user', content: 'private prompt never shared by default' }],
      max_tokens: 512,
    });
    assert.equal(res.status, 200);
    assert.equal(f.jevRequests.length, 1);
    assert.equal(f.jevRequests[0]?.url, 'https://jev.sanhouse.kr/v1/decisions');
    assert.equal(f.jevRequests[0]?.auth, 'Bearer token-for-secret:jev-sanhouse');
    assert.deepEqual(f.jevRequests[0]?.body.options, ['direct-fast', 'router-strong']);
    assert.equal(
      JSON.stringify(f.jevRequests[0]?.body).includes('private prompt never shared by default'),
      false,
    );
    assert.equal(typeof f.jevRequests[0]?.body.state, 'string');
    const state = JSON.parse(String(f.jevRequests[0]?.body.state)) as {
      candidates: Array<{ id: string; description?: string }>;
      signals: Record<string, unknown>;
    };
    assert.equal(
      state.candidates[1]?.description,
      'Strong reasoning model for debugging, architecture, and hard tasks.',
    );
    assert.equal(state.signals.requestedMaxOutput, 512);

    assert.equal(f.upstreamCalls.length, 1);
    assert.equal(f.upstreamCalls[0]?.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(f.upstreamCalls[0]?.body.model, 'anthropic/claude-strong');

    const events = await f.auditEvents();
    const selection = events.find((event) => event.kind === 'owned-selection');
    assert.equal(selection?.details.candidateId, 'router-strong');
    assert.equal(selection?.details.selection, 'strategy');
    assert.equal(selection?.details.strategy, 'jev-research');
    assert.equal(selection?.details.modelAlias, 'auto');
    assert.equal(typeof selection?.details.routeVersion, 'string');
    assert.equal(JSON.stringify(events).includes('token-for-secret:jev-sanhouse'), false);
    assert.equal(JSON.stringify(events).includes('private prompt'), false);
  } finally {
    await f.db.close();
  }
});

test('owned gateway defaults to production gate (zero Jev calls or secret lookups) unless jevEnvironment=research', async () => {
  const f = await setupOwnedJevFixture();
  try {
    const res = await f.postChat({
      model: 'auto',
      messages: [{ role: 'user', content: 'hello' }],
    });
    assert.equal(res.status, 200);
    assert.equal(f.jevRequests.length, 0);
    assert.equal(f.resolvedSecrets.includes('secret:jev-sanhouse'), false);
    assert.equal(f.upstreamCalls[0]?.url, 'https://api.openai.com/v1/chat/completions');
    const selection = (await f.auditEvents()).find((event) => event.kind === 'owned-selection');
    assert.equal(selection?.details.candidateId, 'direct-fast');
    assert.equal(selection?.details.selection, 'deterministic-fallback');
    assert.equal(selection?.details.strategy, 'jev-research');
  } finally {
    await f.db.close();
  }
});

test('owned gateway enforces IAM before Jev and short-circuits single eligible candidate with zero Jev calls', async () => {
  const f = await setupOwnedJevFixture({
    jevEnvironment: 'research',
    statements: [
      { effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['model:auto'] },
      { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:direct'] },
      { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:router'] },
    ],
  });
  try {
    const res = await f.postChat({
      model: 'auto',
      messages: [{ role: 'user', content: 'hello' }],
    });
    assert.equal(res.status, 200);
    assert.equal(f.jevRequests.length, 0);
    assert.equal(f.resolvedSecrets.includes('secret:jev-sanhouse'), false);
    assert.equal(f.upstreamCalls[0]?.body.model, 'gpt-fast');
  } finally {
    await f.db.close();
  }
});

test('owned gateway sends sanitized redacted messages when sharePrompt is true and falls back deterministically on Jev failure', async () => {
  const apiKey = ['sk', 'liveSecretValue0123456789'].join('-');
  const f = await setupOwnedJevFixture({
    jevEnvironment: 'research',
    sharePrompt: true,
    jevHandler: async () => new Response('upstream failure', { status: 503 }),
  });
  try {
    const res = await f.postChat({
      model: 'auto',
      messages: [{ role: 'user', content: `Debug error using ${apiKey}` }],
    });
    assert.equal(res.status, 200);
    assert.equal(f.jevRequests.length, 1);
    assert.equal(typeof f.jevRequests[0]?.body.state, 'string');
    const state = JSON.parse(String(f.jevRequests[0]?.body.state)) as {
      messages?: Array<{ text: string }>;
    };
    assert.ok(state.messages);
    assert.equal(state.messages[0]?.text.includes('Debug error using'), true);
    assert.equal(state.messages[0]?.text.includes(apiKey), false);
    assert.equal(f.upstreamCalls[0]?.body.model, 'gpt-fast');
    const selection = (await f.auditEvents()).find((event) => event.kind === 'owned-selection');
    assert.equal(selection?.details.candidateId, 'direct-fast');
    assert.equal(selection?.details.selection, 'deterministic-fallback');
    assert.equal(selection?.details.strategy, 'jev-research');
  } finally {
    await f.db.close();
  }
});

test('gateway-service rejects invalid IAMROUTER_JEV_ENVIRONMENT before loading bootstrap module', async () => {
  const signals = new EventEmitter();
  const messages: string[] = [];
  const exits: number[] = [];
  let imported = 0;
  await runGatewayService({
    env: {
      IAMROUTER_BOOTSTRAP_MODULE: '/trusted/bootstrap.ts',
      IAMROUTER_ROUTING_MODE: 'owned',
      IAMROUTER_JEV_ENVIRONMENT: 'staging',
    },
    signals,
    report: (m) => messages.push(m),
    exit: (code) => exits.push(code),
    loadModule: async () => {
      imported++;
      return {};
    },
  });
  assert.equal(imported, 0);
  assert.deepEqual(exits, [1]);
  assert.deepEqual(messages, ['Gateway configuration invalid']);
});

test('owned gateway applies per-route minProbability/minMargin thresholds without re-normalizing probabilities', async () => {
  const f = await setupOwnedJevFixture({
    jevEnvironment: 'research',
    minProbability: 0.6,
    minMargin: 0.2,
    jevHandler: async () =>
      new Response(JSON.stringify(sanhouseResponse('router-strong', 1, [0.38, 0.62])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  try {
    const res = await f.postChat({
      model: 'auto',
      messages: [{ role: 'user', content: 'moderate confidence task' }],
    });
    assert.equal(res.status, 200);
    assert.equal(f.upstreamCalls[0]?.body.model, 'anthropic/claude-strong');
    const selection = (await f.auditEvents()).find((event) => event.kind === 'owned-selection');
    assert.equal(selection?.details.selection, 'strategy');
  } finally {
    await f.db.close();
  }
});

test('configured Jev timeout discards late selected choices and normalizes abort-aware failures', async () => {
  for (const mode of ['late-choice', 'abort-failure'] as const) {
    let lateStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      lateStarted = resolve;
    });
    const f = await setupOwnedJevFixture({
      jevEnvironment: 'research',
      jevTimeoutMs: 50,
      loadJevChoice: async () => ({
        origin: 'https://configured.synthetic.test',
        decide: async ({ signal }) => {
          lateStarted();
          await new Promise<void>((resolve) => {
            if (signal?.aborted) resolve();
            else signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          await Promise.resolve();
          if (mode === 'late-choice')
            return {
              outcome: 'selected',
              choice: 'router-strong',
              fallbackStrategy: 'priority',
              latencyMs: 12,
              thresholds: { minProbability: 0.7, minMargin: 0.2 },
              minProbability: 0.7,
              minMargin: 0.2,
              httpStatus: 200,
              shortlistCount: 2,
            };
          return {
            outcome: 'error',
            choice: null,
            fallbackStrategy: 'priority',
            fallbackReason: 'jev-error',
            jevFailureStage: 'abort',
            latencyMs: 23,
            thresholds: { minProbability: 0.7, minMargin: 0.2 },
            minProbability: 0.7,
            minMargin: 0.2,
            httpStatus: 200,
            shortlistCount: 2,
          };
        },
      }),
    });
    try {
      const res = await f.postChat({
        model: 'auto',
        messages: [{ role: 'user', content: 'hello' }],
      });
      await started;
      assert.equal(res.status, 200);
      assert.equal(f.upstreamCalls.at(-1)?.body.model, 'gpt-fast');
      const selection = (await f.auditEvents()).find((event) => event.kind === 'owned-selection');
      assert.equal(selection?.details.selection, 'deterministic-fallback');
      assert.equal(selection?.details.candidateId, 'direct-fast');
      assert.equal(selection?.details.jevFallbackReason, 'timeout');
      assert.equal(selection?.details.jevFailureStage, 'timeout');
      assert.equal(selection?.details.latencyMs, mode === 'late-choice' ? 12 : 23);
      assert.equal(selection?.details.minProbability, 0.7);
      assert.equal(selection?.details.minMargin, 0.2);
      assert.equal(selection?.details.jevHttpStatus, 200);
      assert.equal(selection?.details.shortlistCount, 2);
    } finally {
      await f.db.close();
    }
  }
});

test('direct configured Sanhouse gateway forwards status and failure stage reporters', async () => {
  for (const mode of ['malformed', 'thrown'] as const) {
    const f = await setupOwnedJevFixture({
      jevEnvironment: 'research',
      jevHandler: async () => {
        if (mode === 'malformed')
          return new Response('not-json', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        throw new Error('private network failure');
      },
    });
    try {
      const res = await f.postChat({
        model: 'auto',
        messages: [{ role: 'user', content: 'hello' }],
      });
      assert.equal(res.status, 200);
      assert.equal(f.upstreamCalls.at(-1)?.body.model, 'gpt-fast');
      const selection = (await f.auditEvents()).find((event) => event.kind === 'owned-selection');
      assert.equal(selection?.details.selection, 'deterministic-fallback');
      assert.equal(selection?.details.jevFallbackReason, 'jev-error');
      assert.equal(
        selection?.details.jevFailureStage,
        mode === 'malformed' ? 'response' : 'transport',
      );
      assert.equal(selection?.details.jevHttpStatus, mode === 'malformed' ? 200 : undefined);
      assert.equal(JSON.stringify(selection?.details).includes('private network failure'), false);
    } finally {
      await f.db.close();
    }
  }
});

test('selectionOptions audit JSON validates version, alignment, enums, skips and preserves legacy v2 trace reads', () => {
  const snapshot = {
    taskTier: 'high' as const,
    speed: 'fast' as const,
    reliability: 'good' as const,
    estimatedCost: 'mid' as const,
    vision: 'verified' as const,
    localRemaining: 'high' as const,
    providerRemaining: 'unk' as const,
    room: 'wide' as const,
    warmth: 'yes' as const,
  };
  const base = {
    requestId: 'req-selection-options',
    principalId: 'person',
    credentialId: 'cred-1',
    policyVersions: [],
    routeVersion: 'route-v1',
    modelAlias: 'auto',
    kind: 'owned-selection' as const,
    candidateId: 'candidate-1',
    selection: 'strategy' as const,
    strategy: 'jev-research' as const,
  };
  const detailsBase = {
    routeVersion: 'route-v1',
    modelAlias: 'auto',
    candidateId: 'candidate-1',
    selection: 'strategy',
    strategy: 'jev-research',
  };
  const valid = {
    ...base,
    jevCandidateCount: 3,
    shortlistCount: 2,
    selectionOptions: {
      version: 3,
      optionIds: ['A', 'B'],
      options: [snapshot, { ...snapshot, warmth: 'unk' }],
      selectedIndex: 1,
    },
  };
  const projected = projectGatewayAuditEvent(valid, 1000);
  assert.deepEqual(projected.details.selectionOptions, valid.selectionOptions);
  validateOwnedAuditDetails('owned-selection', {
    ...detailsBase,
    jevCandidateCount: 3,
    shortlistCount: 2,
    selectionOptions: valid.selectionOptions,
  });

  const timeoutFallback = projectGatewayAuditEvent(
    {
      ...base,
      selection: 'deterministic-fallback',
      jevFallbackReason: 'timeout',
      jevFailureStage: 'timeout',
      selectionOptions: { ...valid.selectionOptions, selectedIndex: null },
    },
    1000,
  );
  const timeoutOptions = timeoutFallback.details.selectionOptions as {
    readonly selectedIndex?: unknown;
  };
  assert.equal(timeoutOptions.selectedIndex, null);
  validateOwnedAuditDetails('owned-selection', {
    ...detailsBase,
    selection: 'deterministic-fallback',
    jevFallbackReason: 'timeout',
    jevFailureStage: 'timeout',
    selectionOptions: { ...valid.selectionOptions, selectedIndex: null },
  });

  const legacy = projectGatewayAuditEvent(
    {
      ...base,
      shortlistCount: 2,
    },
    1000,
  );
  assert.equal(legacy.details.selectionOptions, undefined);
  validateOwnedAuditDetails('owned-selection', { ...detailsBase, shortlistCount: 2 });
  const scanned = sanitizeRoutingTrace({
    requestId: 'req-v2-legacy',
    occurredAtMs: 1000,
    principalId: 'user-1',
    modelAlias: 'auto',
    routeVersion: 'v1',
    mode: 'live',
    strategy: 'jev',
    outcome: 'succeeded',
    totalDurationMs: 5,
    maxAttempts: 2,
    plannedCandidates: [],
    excluded: [],
    attempts: [],
    jev: {
      outcome: 'selected',
      choice: 'c1',
      fallbackStrategy: 'priority',
      selection: {
        version: 2,
        coverage: 'process-local',
        task: 'chat',
        tools: 'no',
        ctx: 12,
        out: 512,
        stream: false,
        rows: [
          {
            candidateId: 'c1',
            bench: 'high',
            cost: 'low',
            input: 'text',
            tools: 'no',
            room: 'wide',
            speed: 'fast',
            reliability: 'good',
            localLeft: 'high',
            provLeft: 'unk',
            cacheWarm: 'unk',
          },
          {
            candidateId: 'c2',
            bench: 'mid',
            cost: 'mid',
            input: 'text',
            tools: 'no',
            room: 'wide',
            speed: 'fast',
            reliability: 'good',
            localLeft: 'high',
            provLeft: 'unk',
            cacheWarm: 'unk',
          },
        ],
        candidateIds: ['c1', 'c2'],
        eligibleCount: 2,
        consideredCount: 2,
        shortlistedCount: 2,
        omittedCount: 0,
        maxOptions: 8,
        choice: 'c1',
        margin: 0.4,
      },
    },
  } as unknown as Parameters<typeof sanitizeRoutingTrace>[0]);
  assert.equal(scanned.jev?.selection?.version, 2);
  assert.equal(scanned.jev?.selection?.version === 2 ? scanned.jev.selection.rows.length : -1, 2);

  const invalidCases: Record<string, unknown>[] = [
    ...[
      'credential-read',
      'credential-snapshot',
      'request-setup',
      'target-resolution',
      'state',
      'shortlist',
      'config-read',
      'client-missing',
      'endpoint',
    ].map((jevFailureStage) => ({
      selection: 'deterministic-fallback',
      jevFallbackReason: 'jev-error',
      jevFailureStage,
      selectionOptions: { ...valid.selectionOptions, selectedIndex: null },
    })),
    {
      jevCandidateCount: 2,
      shortlist: { eligibleCount: 8, shortlistedCount: 2, omittedCount: 6, reason: 'state-limit' },
      selectionOptions: { ...valid.selectionOptions, selectedIndex: null },
    },
    { strategy: 'administrator-priority' },
    {
      jevCandidateCount: 8,
      shortlist: { eligibleCount: 8, shortlistedCount: 3, omittedCount: 5, reason: 'state-limit' },
    },
    {
      selection: 'deterministic-fallback',
      jevFallbackReason: 'timeout',
      jevFailureStage: 'timeout',
    },
    {
      selection: 'deterministic-fallback',
      jevFallbackReason: 'jev-error',
      jevFailureStage: 'transport',
    },
    { selectionOptions: { ...valid.selectionOptions, optionIds: ['B', 'A'] } },
    { selectionOptions: { ...valid.selectionOptions, version: 2 } },
    { selectionOptions: { ...valid.selectionOptions, version: 4 } },
    { selectionOptions: { ...valid.selectionOptions, optionIds: ['A'] } },
    { selectionOptions: { ...valid.selectionOptions, optionIds: ['A', 'A'] } },
    { selectionOptions: { ...valid.selectionOptions, optionIds: ['A', 'bad id'] } },
    {
      selectionOptions: {
        ...valid.selectionOptions,
        optionIds: ['A', 'B'],
        options: [snapshot],
      },
    },
    {
      selectionOptions: {
        ...valid.selectionOptions,
        options: [snapshot, snapshot, snapshot],
      },
    },
    {
      selectionOptions: {
        ...valid.selectionOptions,
        options: [{ ...snapshot, vision: 'inferred-from-name' }, snapshot],
      },
    },
    {
      selectionOptions: {
        ...valid.selectionOptions,
        options: [{ ...snapshot, secret: 'sk-secret' }, snapshot],
      },
    },
    { selectionOptions: { ...valid.selectionOptions, selectedIndex: 2 } },
    { selectionOptions: { ...valid.selectionOptions, selectedIndex: -1 } },
    { selectionOptions: { ...valid.selectionOptions, selectedIndex: 1.5 } },
    { selectionOptions: { ...valid.selectionOptions, prompt: 'private prompt' } },
    {
      selectionOptions: { ...valid.selectionOptions, selectedIndex: null },
      jevFallbackReason: 'single-candidate',
    },
    {
      selectionOptions: { ...valid.selectionOptions, selectedIndex: null },
      jevFallbackReason: 'tool-continuation',
    },
    {
      selectionOptions: { ...valid.selectionOptions, selectedIndex: null },
      jevFallbackReason: 'disabled',
    },
    {
      shortlistCount: 3,
    },
    { jevCandidateCount: 1 },
    {
      selectionOptions: {
        ...valid.selectionOptions,
        optionIds: Array.from({ length: 9 }, (_, index) => `O${index}`),
        options: Array.from({ length: 9 }, () => snapshot),
      },
    },
    {
      selectionOptions: {
        ...valid.selectionOptions,
        optionIds: undefined,
      },
    },
  ];
  for (const bad of invalidCases) {
    const candidate = {
      ...base,
      jevCandidateCount: 3,
      shortlistCount: 2,
      selectionOptions: valid.selectionOptions,
      ...bad,
    };
    assert.throws(
      () => projectGatewayAuditEvent(candidate, 1000),
      InvalidGatewayAuditEvent,
      JSON.stringify(bad),
    );
    const details = {
      ...detailsBase,
      jevCandidateCount: 3,
      shortlistCount: 2,
      selectionOptions: valid.selectionOptions,
      ...bad,
    };
    assert.throws(
      () => validateOwnedAuditDetails('owned-selection', details),
      InvalidGatewayAuditEvent,
      JSON.stringify(bad),
    );
  }
  const getterSnapshot = Object.defineProperty({}, 'taskTier', {
    enumerable: true,
    get: () => 'high',
  });
  assert.throws(
    () =>
      projectGatewayAuditEvent(
        {
          ...base,
          jevCandidateCount: 3,
          shortlistCount: 2,
          selectionOptions: {
            ...valid.selectionOptions,
            options: [getterSnapshot, snapshot],
          },
        },
        1000,
      ),
    InvalidGatewayAuditEvent,
  );
  const nonDense = ['A', 'B'];
  Object.defineProperty(nonDense, '0', { enumerable: false, value: 'A' });
  assert.throws(
    () =>
      projectGatewayAuditEvent(
        {
          ...base,
          jevCandidateCount: 3,
          shortlistCount: 2,
          selectionOptions: { ...valid.selectionOptions, optionIds: nonDense },
        },
        1000,
      ),
    InvalidGatewayAuditEvent,
  );
});

test('guarded owned routes deny unverified ZDR before Jev loading or provider credentials', async () => {
  let loads = 0;
  const f = await setupOwnedJevFixture({
    guardrailEgress: {
      orgId: 'org',
      policyStore: { loadScopes: async () => [] },
      evidenceStore: { loadAttestations: async () => [] },
    },
    jevEnvironment: 'research',
    loadJevChoice: async () => {
      loads++;
      return undefined;
    },
  });
  try {
    const base = { model: 'auto', messages: [{ role: 'user', content: 'private prompt' }] };
    assert.equal((await f.postChat({ ...base, provider: { zdr: true } })).status, 403);
    assert.equal((await f.postChat({ ...base, provider: { zdr: 'true' } })).status, 400);
    assert.equal((await f.postChat({ ...base, provider: { zdr: true, only: ['x'] } })).status, 400);
    assert.equal(loads, 0);
    assert.deepEqual(f.resolvedSecrets, []);
    assert.deepEqual(f.upstreamCalls, []);
    assert.doesNotMatch(JSON.stringify(await f.auditEvents()), /private prompt/);
  } finally {
    await f.db.close();
  }
});

test('strict owned streams reject before any secret or frame, even when Jev is configured', async () => {
  const f = await setupOwnedJevFixture({
    streaming: true,
    jevEnvironment: 'research',
    guardrailEgress: {
      orgId: 'org',
      policyStore: {
        loadScopes: async () => [
          { scopeKind: 'org', scopeId: 'org', version: 1, generation: 1, requireZdr: true },
        ],
      },
      evidenceStore: { loadAttestations: async () => [] },
    },
  });
  try {
    const response = await f.postChat({
      model: 'auto',
      messages: [{ role: 'user', content: 'secret-prompt' }],
      stream: true,
    });
    assert.equal(
      response.status,
      403,
      JSON.stringify([await response.clone().json(), await f.auditEvents()]),
    );
    assert.doesNotMatch(await response.text(), /secret-prompt/);
    assert.deepEqual([f.jevRequests, f.upstreamCalls, f.resolvedSecrets], [[], [], []]);
  } finally {
    await f.db.close();
  }
});

test('disabled port leaves owned Jev selection and native request validation unchanged', async () => {
  let reads = 0;
  const f = await setupOwnedJevFixture({
    jevEnvironment: 'research',
    guardrailEgress: {
      enabled: false,
      orgId: 'org',
      policyStore: {
        loadScopes: async () => {
          reads++;
          throw new Error();
        },
      },
    },
  });
  try {
    const request = { model: 'auto', messages: [{ role: 'user', content: 'hello' }] };
    assert.equal((await f.postChat({ ...request, provider: { zdr: true } })).status, 400);
    assert.equal((await f.postChat(request)).status, 200);
    assert.equal(f.jevRequests.length, 1);
    assert.equal(f.upstreamCalls.length, 1);
    assert.equal(reads, 0);
  } finally {
    await f.db.close();
  }
});

test('owned strict router uses compliant priority order and rolls back denied attempt intent', async () => {
  let loads = 0;
  const f = await setupOwnedJevFixture({
    jevEnvironment: 'research',
    loadJevChoice: async () => {
      loads++;
      return undefined;
    },
    guardrailEgress: {
      orgId: 'org',
      policyStore: {
        loadScopes: async () => [
          {
            scopeKind: 'router',
            scopeId: 'owned-auto',
            version: 1,
            generation: 1,
            requireZdr: true,
            requestsPerDay: 1,
          },
        ],
      },
      bindingDetails: () => ({
        credentialRevision: 7,
        region: 'us',
        tierOrPlan: 'standard',
        modelVersion: null,
      }),
      evidenceStore: {
        loadAttestations: async (target) => [
          {
            ...target,
            attestationId: 'verified',
            posture: 'verified_zdr',
            trainingPolicy: 'no_training',
            collectionPolicy: 'no_collection',
            cachePolicy: 'no_persistent_cache',
            evidenceUrl: 'https://vendor.example.com/legal',
            contractRevision: 'v1',
            reviewer: 'admin',
            verifiedAt: '1970-01-01T00:00:00.000Z',
            expiresAt: '2027-06-01T00:00:00.000Z',
            revokedAt: null,
            generation: 1,
          },
        ],
      },
    },
  });
  try {
    await f.db.exec(
      await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
    );
    const body = {
      model: 'auto',
      provider: { zdr: false },
      messages: [{ role: 'user', content: 'hello' }],
    };
    const first = await f.postChat(body);
    assert.equal(first.status, 200, await first.text());
    assert.equal(loads, 0);
    assert.equal(f.upstreamCalls[0]?.body.model, 'gpt-fast');
    assert.equal((await f.postChat(body)).status, 429);
    assert.deepEqual(f.resolvedSecrets, ['secret:direct']);
    assert.equal(f.upstreamCalls.length, 1);
  } finally {
    await f.db.close();
  }
});

test('strict owned function calls reject tool cache directives before shortlisting', async () => {
  let evidenceReads = 0;
  const f = await setupOwnedJevFixture({
    functions: true,
    guardrailEgress: {
      orgId: 'org',
      bindingDetails: () => ({
        credentialRevision: 7,
        region: 'us',
        tierOrPlan: 'standard',
        modelVersion: null,
      }),
      policyStore: { loadScopes: async () => [] },
      evidenceStore: {
        loadAttestations: async () => {
          evidenceReads++;
          return [];
        },
      },
    },
  });
  try {
    const response = await f.postChat({
      model: 'auto',
      provider: { zdr: true },
      messages: [{ role: 'user', content: 'canary' }],
      tools: [
        {
          type: 'function',
          function: { name: 'search', parameters: { type: 'object' } },
          cache_control: { type: 'ephemeral' },
        },
      ],
    });
    assert.equal(response.status, 403);
    assert.equal(evidenceReads, 0);
    assert.deepEqual([f.jevRequests, f.upstreamCalls, f.resolvedSecrets], [[], [], []]);
  } finally {
    await f.db.close();
  }
});
