import assert from 'node:assert/strict';
import {
  createPostgresOwnedChatHandler,
  ownedHealthDestination,
  type PostgresOwnedChatHandlerPorts,
} from '../../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../../src/gateway/proxy-tokens.ts';
import { createHealthCollector } from '../../src/routing/automatic-health.ts';
import { loadPostgresMigrationSources } from '../../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './migration-test-database.ts';

export function sanhouseResponse(choice: string, index: number, probabilities: number[]) {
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

export async function setupOwnedJevFixture(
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
    readonly executionLeaseMs?: number;
    readonly providerTimeoutMs?: number;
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
    executionLeaseMs: options.executionLeaseMs ?? 5000,
    providerTimeoutMs: options.providerTimeoutMs ?? 5000,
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
      if (body.stream === true) {
        const chunk = (delta: object, finishReason: string | null) =>
          `data: ${JSON.stringify({
            id: 'gen-1',
            created: 1,
            object: 'chat.completion.chunk',
            model: String(body.model),
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })}\n\n`;
        return new Response(
          chunk({ role: 'assistant', content: `served by ${String(body.model)}` }, null) +
            chunk({}, 'stop') +
            `data: ${JSON.stringify({
              id: 'gen-1',
              created: 1,
              object: 'chat.completion.chunk',
              model: String(body.model),
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
            })}\n\n` +
            'data: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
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
