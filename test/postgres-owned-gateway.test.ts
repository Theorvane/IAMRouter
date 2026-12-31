import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay, setImmediate as immediate } from 'node:timers/promises';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { APICallError, generateText, stepCountIs, streamText, tool } from 'ai';
import OpenAI from 'openai';
import { z } from 'zod';
import {
  OPENCODE_VERSION,
  openCodeConfig,
  openCodeEnvironment,
  runBoundedProcess,
  runBoundedProcessResult,
} from '../scripts/opencode-process.ts';
import { createOwnedConfigurationHandler } from '../src/configuration/owned-configuration-http.ts';
import { createOwnedConfigurationService } from '../src/configuration/owned-configuration-service.ts';
import { createNodeRequestServer } from '../src/gateway/node-request-server.ts';
import {
  createPostgresOwnedChatHandler,
  ownedHealthDestination,
} from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresOwnedModelCatalog } from '../src/gateway/postgres-owned-model-catalog.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import type { ChatCompletion } from '../src/providers/direct-chat.ts';
import { createHealthCollector } from '../src/routing/automatic-health.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import type { MigrationTransaction } from '../src/storage/postgres-migrations.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';

const allow = [{ effect: 'Allow' as const, actions: ['llm:*'], resources: ['*'] }];
const complete: ChatCompletion = {
  id: 'fixture',
  object: 'chat.completion',
  created: 1,
  model: 'gpt-fixture',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'PRIVATE RESPONSE' },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
};
async function fixture(
  options: {
    keyByte?: number;
    fixedRequestId?: boolean;
    stream?: boolean;
    functions?: boolean;
    namedRoutes?: boolean;
    legacy?: boolean;
    sourceNamedRoutes?: boolean;
    sharedDirectRegistration?: boolean;
  } = {},
) {
  const db = await openMigrationTestDatabase();
  let now = 1000,
    request = 0,
    sources = 0;
  let failKind: string | undefined, failAction: string | undefined;
  const intercept = async (tx: MigrationTransaction, sql: string, params: readonly unknown[]) => {
    if (
      sql.includes('INSERT INTO gateway_audit_events') &&
      (params[1] === failKind ||
        (params[1] === 'reservation' &&
          failAction &&
          JSON.parse(String(params[6])).action === failAction))
    )
      throw new Error('PRIVATE SQL FAILURE');
    return tx.query(sql, params);
  };
  const client = {
    transaction: <T>(callback: (tx: MigrationTransaction) => Promise<T>) =>
      db.transaction((tx) =>
        callback({ exec: tx.exec, query: (sql, params) => intercept(tx, sql, params) }),
      ),
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => intercept(tx, sql, params)),
  };
  await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);
  await db.exec(`INSERT INTO iam_principals VALUES ('person','service',true);
    INSERT INTO iam_policies VALUES ('invoke','v1','[]');
    INSERT INTO iam_principal_policies VALUES ('person','invoke');
    INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false);`);
  await client.query('UPDATE iam_policies SET statements=$1::jsonb', [JSON.stringify(allow)]);
  const providers = options.sharedDirectRegistration
    ? [
        {
          id: 'direct',
          kind: 'openai' as const,
          origin: 'https://api.openai.com',
          credentialRef: 'secret:direct',
        },
      ]
    : [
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
  const candidates = options.sharedDirectRegistration
    ? [
        {
          id: 'direct-slot',
          transportProviderId: 'direct',
          providerId: 'direct',
          upstreamModelId: 'gpt-fixture',
          providerSlug: null,
          priority: 0,
        },
        {
          id: 'shared-direct-slot',
          transportProviderId: 'direct',
          providerId: 'direct',
          upstreamModelId: 'gpt-fixture-alt',
          providerSlug: null,
          priority: 1,
        },
      ]
    : [
        {
          id: 'direct-slot',
          transportProviderId: 'direct',
          providerId: 'direct',
          upstreamModelId: 'gpt-fixture',
          providerSlug: null,
          priority: 0,
        },
        {
          id: 'router-slot',
          transportProviderId: 'router',
          providerId: 'router',
          upstreamModelId: 'openai/gpt-fixture',
          providerSlug: null,
          priority: 1,
        },
      ];
  const configuration = {
    schemaVersion: 1,
    providers,
    routes: options.sourceNamedRoutes
      ? [
          {
            id: 'fast',
            alias: 'my-fast',
            sourceAlias: 'chat',
            strategy: 'administrator-priority',
            candidates,
          },
          {
            id: 'deep',
            alias: 'my-deep',
            sourceAlias: 'chat',
            strategy: 'administrator-priority',
            candidates: candidates.map((c) => ({
              ...c,
              id: `clone-${c.id}`,
              priority: 1 - c.priority,
            })),
          },
        ]
      : options.namedRoutes
        ? [
            { id: 'fast', alias: 'chat-fast', strategy: 'administrator-priority', candidates },
            {
              id: 'reliable',
              alias: 'chat-reliable',
              strategy: 'administrator-priority',
              candidates: candidates.map((c) => ({ ...c, priority: 1 - c.priority })),
            },
          ]
        : [{ id: 'owned-chat', alias: 'chat', strategy: 'administrator-priority', candidates }],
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
  const approvalRoutes = options.sourceNamedRoutes
    ? [{ alias: 'chat', candidates }]
    : configuration.routes;
  const destinations = approvalRoutes.flatMap((route) =>
    route.candidates.map((c) =>
      ownedHealthDestination(
        route.alias,
        c,
        providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
      ),
    ),
  );
  const health = createHealthCollector({ policy, destinations, now: () => now });
  for (const destination of destinations)
    assert.equal(
      health.ingest(destination.id, { id: 'initial', observedAt: now, outcome: 'success' }),
      true,
    );
  let approval: unknown = {
    schemaVersion: 1,
    version: 'runtime-v1',
    approvedAt: 900,
    validUntil: 10000,
    registry: {
      version: 'registry-v1',
      providers,
      mappings: approvalRoutes.flatMap((route) =>
        route.candidates.map((c) => ({
          alias: route.alias,
          transportProviderId: c.transportProviderId,
          providerId: c.providerId,
          upstreamModelId: c.upstreamModelId,
          providerSlug: c.providerSlug,
          verified: true,
        })),
      ),
    },
    healthPolicy: policy,
    limitPolicyVersion: 'limit-v1',
    executionLeaseMs: 5000,
    providerTimeoutMs: 2000,
    entries: approvalRoutes.flatMap((route) =>
      route.candidates.map((c, index) => ({
        candidateId: c.id,
        alias: route.alias,
        transportProviderId: c.transportProviderId,
        providerId: c.providerId,
        upstreamModelId: c.upstreamModelId,
        providerSlug: c.providerSlug,
        origin: providers.find((p) => p.id === c.transportProviderId)?.origin,
        registryVersion: 'registry-v1',
        capability: options.functions
          ? options.stream
            ? 'function-stream-v1'
            : 'nonstream-function-v1'
          : options.stream
            ? 'text-stream-v1'
            : 'nonstream-text-v1',
        maxInputBytes: 4096,
        maxMessages: 8,
        defaultOutputTokens: 16,
        maxOutputTokens: 32,
        liability: index === 0 ? '2' : '3',
        currency: 'USD',
        attestationId: `bound-${index}`,
        validUntil: 10000,
      })),
    ),
  };
  const tokens = createProxyTokenService({
    store: createPostgresProxyCredentialStore(client),
    now: () => now,
    random: (bytes) => Buffer.alloc(bytes, 255),
  });
  const issued = await tokens.issue({
    principalId: 'person',
    actorId: 'administrator',
    requestId: 'issue',
    expiresAt: 100000,
  });
  const contacts: { url: string; body: Record<string, unknown> }[] = [];
  const secrets: string[] = [];
  let secret: (ref: string) => Promise<string | undefined> = async () => 'PRIVATE PROVIDER SECRET';
  let fetcher: typeof fetch = async (url, init) => {
    contacts.push({
      url: String(url),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return Response.json({
      ...complete,
      ...(String(init?.body).includes('openai/gpt-fixture')
        ? { provider: 'OpenAI', model: 'openai/gpt-fixture' }
        : {}),
    });
  };
  let sourceFailure = false;
  let sourceGate: (() => Promise<void>) | undefined;
  const bindingKey = Buffer.alloc(32, options.keyByte ?? 42);
  const handler = createPostgresOwnedChatHandler({
    ...(options.legacy
      ? {
          legacy: {
            listPublishedModels: async () => [
              {
                alias: 'legacy-chat',
                created: 0,
                enabled: true,
                routes: [
                  {
                    kind: 'managed' as const,
                    candidates: [
                      {
                        id: 'legacy-slot',
                        kind: 'managed' as const,
                        providerId: 'direct',
                        upstreamModelId: 'legacy-upstream',
                      },
                    ],
                  },
                ],
              },
            ],
            resolveRoute: async (alias: string) =>
              alias === 'legacy-chat'
                ? {
                    kind: 'managed' as const,
                    version: 'legacy-v1',
                    candidates: [
                      {
                        id: 'legacy-slot',
                        kind: 'managed' as const,
                        providerId: 'direct',
                        upstreamModelId: 'legacy-upstream',
                      },
                    ],
                  }
                : undefined,
            checkLimit: async () => true,
            invokeDirect: async () => complete,
          },
        }
      : {}),
    connection: client,
    now: () => now,
    newRequestId: () => (options.fixedRequestId ? 'request-1' : `request-${++request}`),
    loadRuntimeApproval: async () => {
      sources++;
      if (sourceFailure) throw new Error('PRIVATE SOURCE FAILURE');
      await sourceGate?.();
      return approval;
    },
    readHealth: (destination) => health.evidence(destination.id),
    bindingKey: { id: 'binding-v1', key: bindingKey },
    resolveSecret: async (ref) => {
      secrets.push(ref);
      return secret(ref);
    },
    fetcher: (url, init) => fetcher(url, init),
    resolveEvidence: async () => undefined,
  });
  const server = createNodeRequestServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const call = (path: string, body?: unknown, signal?: AbortSignal, token = issued.token) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  return {
    db,
    catalogPorts: {
      connection: client,
      now: () => now,
      loadRuntimeApproval: async () => approval,
      readHealth: (destination: { readonly id: string }) => health.evidence(destination.id),
    },
    server,
    origin: `http://127.0.0.1:${address.port}`,
    configuration,
    publish: async (value: unknown) => {
      const result = await client.query(
        `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
        VALUES(1,$1::jsonb,'registry-v1',1000,'administrator','[]') RETURNING revision_id`,
        [JSON.stringify(value)],
      );
      const revision = (result.rows[0] as { revision_id: unknown }).revision_id;
      await client.query(
        'UPDATE owned_configuration_publication SET revision_id=$1,generation=generation+1 WHERE singleton=true',
        [revision],
      );
    },
    client,
    contacts,
    secrets,
    health,
    destinations,
    issued,
    tokens,
    bindingKey,
    call,
    get sources() {
      return sources;
    },
    updateApproval: (change: (value: Record<string, unknown>) => void) => {
      const next = structuredClone(approval) as Record<string, unknown>;
      change(next);
      approval = next;
    },
    setSourceFailure: () => {
      sourceFailure = true;
    },
    setSourceGate: (gate: () => Promise<void>) => {
      sourceGate = gate;
    },
    setNow: (value: number) => {
      now = value;
    },
    setSecret: (value: typeof secret) => {
      secret = value;
    },
    setFetcher: (value: typeof fetcher) => {
      fetcher = value;
    },
    failAudit: (kind?: string, action?: string) => {
      failKind = kind;
      failAction = action;
    },
    close: async () => {
      health.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}
const requestBody = () => ({
  model: 'chat',
  messages: [{ role: 'user' as const, content: 'PRIVATE PROMPT' }],
  max_tokens: 8,
});

test('indefinite proxy token authenticates owned chat until explicit revocation', async () => {
  const f = await fixture();
  try {
    let randomByte = 0;
    const extraTokens = createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.client),
      now: () => 1000,
      random: (bytes) => Buffer.alloc(bytes, ++randomByte),
    });
    const expiredFinite = await extraTokens.issue({
      principalId: 'person',
      actorId: 'administrator',
      requestId: 'finite-expired-issue',
      expiresAt: 2000,
    });
    const indefinite = await extraTokens.issue({
      principalId: 'person',
      actorId: 'administrator',
      requestId: 'indefinite-issue',
      expiresAt: 'never',
    });
    f.setNow(5000);
    assert.equal(
      (await f.call('/v1/chat/completions', requestBody(), undefined, expiredFinite.token)).status,
      401,
    );
    const accepted = await f.call(
      '/v1/chat/completions',
      requestBody(),
      undefined,
      indefinite.token,
    );
    assert.equal(accepted.status, 200);
    assert.equal(
      await extraTokens.revoke({
        credentialId: indefinite.credentialId,
        actorId: 'administrator',
        requestId: 'indefinite-revoke',
      }),
      true,
    );
    assert.equal(
      (await f.call('/v1/chat/completions', requestBody(), undefined, indefinite.token)).status,
      401,
    );
    assert.equal(
      await extraTokens.revoke({
        credentialId: indefinite.credentialId,
        actorId: 'administrator',
        requestId: 'indefinite-revoke-again',
      }),
      false,
    );
    assert.deepEqual(
      (await f.db.query('SELECT COUNT(*)::int AS count FROM proxy_credentials')).rows[0],
      { count: 3 },
    );
  } finally {
    await f.close();
  }
});

test('independent named model IDs discover and execute their own chains with role filtering and collision rejection', async () => {
  const f = await fixture({ namedRoutes: true });
  try {
    for (const base of ['/v1', '/api/v1']) {
      const discovery = await f.call(`${base}/models`);
      assert.equal(discovery.status, 200);
      const body = (await discovery.json()) as { data: { id: string }[] };
      assert.deepEqual(
        body.data.map((model) => model.id),
        ['chat-fast', 'chat-reliable'],
      );
      assert.doesNotMatch(JSON.stringify(body), /candidate|secret|priority|fallback|registry/);
      for (const [alias, upstream] of [
        ['chat-fast', 'gpt-fixture'],
        ['chat-reliable', 'openai/gpt-fixture'],
      ]) {
        const result = await f.call(`${base}/chat/completions`, { ...requestBody(), model: alias });
        assert.equal(result.status, 200);
        assert.equal(f.contacts.at(-1)?.body.model, upstream);
        const completed = (await result.json()) as { model: string };
        assert.equal(completed.model, alias);
      }
    }
    await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
      JSON.stringify([
        ...allow,
        { effect: 'Deny', actions: ['llm:InvokeModel'], resources: ['model:chat-reliable'] },
      ]),
    ]);
    const filtered = await f.call('/v1/models');
    const filteredBody = (await filtered.json()) as { data: { id: string }[] };
    assert.deepEqual(
      filteredBody.data.map((model) => model.id),
      ['chat-fast'],
    );
    const count = f.contacts.length;
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'chat-reliable' })).status,
      403,
    );
    assert.equal(f.contacts.length, count);
    const colliding = structuredClone(f.configuration);
    const first = colliding.routes[0];
    const second = colliding.routes[1];
    assert.ok(first && second);
    second.alias = first.alias;
    await f.publish(colliding);
    assert.equal((await f.call('/v1/models')).status, 503);
    assert.equal(f.contacts.length, count);
  } finally {
    await f.close();
  }
});

test('shared management route catalog uses the same health, full IAM and runtime approval as inference discovery', async () => {
  const f = await fixture({ namedRoutes: true });
  try {
    const catalog = createPostgresOwnedModelCatalog(f.catalogPorts);
    const principal = { id: 'person', active: true, statements: allow };
    assert.deepEqual(
      (await catalog.listPublishedModels(principal)).map((model) => model.alias),
      ['chat-fast', 'chat-reliable'],
    );
    const denied = {
      ...principal,
      statements: [
        ...allow,
        { effect: 'Deny' as const, actions: ['llm:InvokeModel'], resources: ['model:chat-fast'] },
      ],
    };
    assert.deepEqual(
      (await catalog.listPublishedModels(denied)).map((model) => model.alias),
      ['chat-reliable'],
    );
    assert.equal(await catalog.findPublishedModel('chat-fast', denied), undefined);
    f.setNow(9500);
    assert.deepEqual(await catalog.listPublishedModels(principal), []);
    assert.equal(f.contacts.length, 0);
    f.setNow(11000);
    await assert.rejects(catalog.listPublishedModels(principal), /Owned runtime unavailable/);
  } finally {
    await f.close();
  }
});

test('explicit legacy composition keeps existing model IDs alongside independently configured routes without shadowing', async () => {
  const f = await fixture({ namedRoutes: true, legacy: true });
  try {
    const response = await f.call('/v1/models');
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: { id: string }[] };
    assert.deepEqual(body.data.map((model) => model.id).sort(), [
      'chat-fast',
      'chat-reliable',
      'legacy-chat',
    ]);
    const legacy = await f.call('/v1/chat/completions', { ...requestBody(), model: 'legacy-chat' });
    assert.equal(legacy.status, 200);
    const result = (await legacy.json()) as { model: string };
    assert.equal(result.model, 'gpt-fixture');
    assert.equal(f.contacts.length, 0);
    const owned = await f.call('/v1/chat/completions', { ...requestBody(), model: 'chat-fast' });
    assert.equal(owned.status, 200);
    assert.equal(f.contacts.length, 1);
    const collision = structuredClone(f.configuration);
    const route = collision.routes[0];
    assert.ok(route);
    route.alias = 'legacy-chat';
    await f.publish(collision);
    assert.equal((await f.call('/v1/models')).status, 503);
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'legacy-chat' })).status,
      503,
    );
  } finally {
    await f.close();
  }
});

test('source-bound named IDs execute distinct chains with exact source approvals and require both model permissions', async () => {
  const f = await fixture({ sourceNamedRoutes: true });
  try {
    const list = await f.call('/v1/models');
    assert.equal(list.status, 200);
    const body = (await list.json()) as { data: { id: string }[] };
    assert.deepEqual(
      body.data.map((model) => model.id),
      ['my-fast', 'my-deep'],
    );
    assert.doesNotMatch(JSON.stringify(body), /sourceAlias|clone-|direct-slot|router-slot/);
    for (const [alias, upstream] of [
      ['my-fast', 'gpt-fixture'],
      ['my-deep', 'openai/gpt-fixture'],
    ]) {
      const response = await f.call('/v1/chat/completions', { ...requestBody(), model: alias });
      assert.equal(response.status, 200);
      assert.equal(f.contacts.at(-1)?.body.model, upstream);
    }
    f.setFetcher(async (url, init) => {
      f.contacts.push({
        url: String(url),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return String(init?.body).includes('openai/gpt-fixture')
        ? Response.json({ error: { message: 'synthetic outage' } }, { status: 503 })
        : Response.json(complete);
    });
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'my-deep' })).status,
      200,
    );
    assert.deepEqual(
      f.contacts.slice(-2).map((contact) => contact.body.model),
      ['openai/gpt-fixture', 'gpt-fixture'],
    );
    const contacts = f.contacts.length;
    for (const resources of [['model:my-fast'], ['model:chat']]) {
      await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
        JSON.stringify([
          { effect: 'Allow', actions: ['llm:InvokeModel'], resources },
          { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:*'] },
        ]),
      ]);
      const discovery = await f.call('/v1/models');
      assert.deepEqual(((await discovery.json()) as { data: unknown[] }).data, []);
      assert.equal(
        (await f.call('/v1/chat/completions', { ...requestBody(), model: 'my-fast' })).status,
        403,
      );
    }
    await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
      JSON.stringify([
        ...allow,
        { effect: 'Deny', actions: ['llm:InvokeModel'], resources: ['model:chat'] },
      ]),
    ]);
    assert.deepEqual(((await (await f.call('/v1/models')).json()) as { data: unknown[] }).data, []);
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'my-deep' })).status,
      403,
    );
    assert.equal(f.contacts.length, contacts);
    await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [JSON.stringify(allow)]);
    f.setNow(9500);
    assert.deepEqual(((await (await f.call('/v1/models')).json()) as { data: unknown[] }).data, []);
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'my-deep' })).status,
      403,
    );
    assert.equal(f.contacts.length, contacts);
    f.setNow(1000);
    f.updateApproval((approval) => {
      const entries = approval.entries as { alias: string }[];
      approval.entries = entries.filter((entry) => entry.alias !== 'chat');
    });
    assert.equal((await f.call('/v1/models')).status, 503);
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'my-fast' })).status,
      503,
    );
    assert.equal(f.contacts.length, contacts);
  } finally {
    await f.close();
  }
});

test('explicit settings HTTP Save creates and edits named routes in the running gateway and shared catalog without restart', async () => {
  const f = await fixture({ sourceNamedRoutes: true });
  try {
    await f.db.exec(`INSERT INTO iam_principals VALUES ('routing-admin','human',true);
      INSERT INTO iam_policies VALUES ('routing-settings','v1','[{"effect":"Allow","actions":["routing:ReadConfiguration","routing:WriteConfiguration","routing:PublishConfiguration"],"resources":["routing-configuration:organization"]}]');
      INSERT INTO iam_principal_policies VALUES ('routing-admin','routing-settings');
      INSERT INTO iam_sso_identity_bindings VALUES ('https://synthetic.sso.test','admin','routing-admin');`);
    let request = 0;
    const settings = createOwnedConfigurationHandler({
      newRequestId: () => `settings-${++request}`,
      service: createOwnedConfigurationService({
        connection: f.client,
        now: () => 1000,
        loadRegistry: async () =>
          ((await f.catalogPorts.loadRuntimeApproval()) as { registry: unknown }).registry,
        verifyAccessToken: async (token) =>
          token === 'synthetic-admin'
            ? { issuer: 'https://synthetic.sso.test', subject: 'admin' }
            : undefined,
      }),
    });
    const config = structuredClone(f.configuration);
    const first = config.routes[0];
    assert.ok(first);
    config.routes.push({
      ...structuredClone(first),
      id: 'new-route',
      alias: 'new-client-model',
      sourceAlias: 'chat',
    });
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'new-client-model' }))
        .status,
      404,
    );
    const save = (generation: number, revision: number) =>
      settings(
        new Request('http://management.local/management/v1/routing-configurations/save', {
          method: 'POST',
          headers: { authorization: 'Bearer synthetic-admin', 'content-type': 'application/json' },
          body: JSON.stringify({
            configuration: config,
            expectedRevision: revision,
            expectedGeneration: generation,
          }),
        }),
      );
    const saved = await save(1, 1);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { revision: 2, generation: 2 });
    const catalog = createPostgresOwnedModelCatalog(f.catalogPorts);
    assert.deepEqual(
      (await catalog.listPublishedModels({ id: 'person', active: true, statements: allow })).map(
        (model) => model.alias,
      ),
      ['my-fast', 'my-deep', 'new-client-model'],
    );
    const discovery = await f.call('/v1/models');
    assert.deepEqual(
      ((await discovery.json()) as { data: { id: string }[] }).data.map((model) => model.id),
      ['my-fast', 'my-deep', 'new-client-model'],
    );
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'new-client-model' }))
        .status,
      200,
    );
    assert.equal(f.contacts.at(-1)?.body.model, 'gpt-fixture');
    const added = config.routes.at(-1);
    assert.ok(added);
    added.candidates = added.candidates.map((candidate) => ({
      ...candidate,
      priority: 1 - candidate.priority,
    }));
    assert.equal((await save(2, 2)).status, 200);
    assert.equal(
      (await f.call('/api/v1/chat/completions', { ...requestBody(), model: 'new-client-model' }))
        .status,
      200,
    );
    assert.equal(f.contacts.at(-1)?.body.model, 'openai/gpt-fixture');
    assert.equal((await save(2, 2)).status, 409);
  } finally {
    await f.close();
  }
});

test('named route collisions introduced after Save fail closed in owned-only discovery and inference', async () => {
  const f = await fixture({ sourceNamedRoutes: true });
  try {
    await f.db.exec(
      "INSERT INTO catalog_models(alias, created_at_seconds, enabled) VALUES ('my-fast', 0, false)",
    );
    assert.equal((await f.call('/v1/models')).status, 503);
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), model: 'my-fast' })).status,
      503,
    );
    assert.equal(f.contacts.length, 0);
  } finally {
    await f.close();
  }
});
const firstEntry = (value: Record<string, unknown>) => {
  const entry = (value.entries as Record<string, unknown>[])[0];
  assert.ok(entry);
  return entry;
};

const functionBody = () => ({
  ...requestBody(),
  tools: [{ type: 'function', function: { name: 'weather', parameters: { type: 'object' } } }],
});

// Actual installed consumer over the owned authenticated socket, never the delegated handler.
function ownedAiSdk(f: Awaited<ReturnType<typeof fixture>>, base: string, token = f.issued.token) {
  let calls = 0;
  const provider = createOpenRouter({
    apiKey: token,
    baseURL: `${f.origin}${base}`,
    fetch: async (input, init) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      assert.equal(url.origin, f.origin);
      assert.equal(url.pathname, `${base}/chat/completions`);
      assert.ok(++calls <= 2, 'Unexpected SDK retry or continuation');
      return fetch(input, init);
    },
  });
  return { model: provider.chat('chat'), calls: () => calls };
}

async function consumeOwnedAiSdk(
  f: Awaited<ReturnType<typeof fixture>>,
  base: string,
  stream: boolean,
  token = f.issued.token,
) {
  const sdk = ownedAiSdk(f, base, token);
  const options = {
    model: sdk.model,
    prompt: 'PRIVATE SDK PROMPT',
    tools: {
      weather: tool({ inputSchema: z.object({}), execute: async () => 'PRIVATE TOOL RESULT' }),
    },
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(10000),
  };
  if (!stream) return generateText(options);
  const result = streamText({ ...options, onError: () => {} });
  for await (const part of result.fullStream) if (part.type === 'error') throw part.error;
  return result.text;
}

for (const base of ['/v1', '/api/v1'])
  for (const stream of [false, true]) {
    for (const denial of [
      'authentication',
      'default',
      'model:chat',
      'provider:direct',
      'provider:router',
      'provider:router',
      'quota',
      'capability',
      'expired',
      'audit',
    ] as const)
      test(`owned AI SDK denial ${denial} ${base} stream=${stream}`, {
        timeout: 15000,
      }, async () => {
        const f = await fixture({ functions: true, stream });
        try {
          if (denial.startsWith('provider:')) {
            const router = denial !== 'provider:direct';
            await f.publish({
              ...f.configuration,
              routes: f.configuration.routes.map((r) => ({
                ...r,
                candidates: r.candidates.filter(
                  (c) => (c.transportProviderId === 'router') === router,
                ),
              })),
            });
          }
          if (denial === 'default' || denial.includes(':'))
            await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
              JSON.stringify(
                denial === 'default'
                  ? []
                  : [...allow, { effect: 'Deny', actions: ['llm:*'], resources: [denial] }],
              ),
            ]);
          if (denial === 'quota') await f.db.exec('UPDATE reservation_principals SET blocked=true');
          if (denial === 'expired') f.setNow(10001);
          if (denial === 'capability')
            f.updateApproval((a) => {
              for (const entry of a.entries as Record<string, unknown>[])
                entry.capability = stream ? 'text-stream-v1' : 'nonstream-text-v1';
            });
          if (denial === 'audit') f.failAudit(undefined, 'intent');
          await assert.rejects(
            consumeOwnedAiSdk(
              f,
              base,
              stream,
              denial === 'authentication' ? 'fixture-invalid-token' : f.issued.token,
            ),
            (error: unknown) => {
              assert.ok(APICallError.isInstance(error));
              assert.equal(
                error.statusCode,
                denial === 'authentication'
                  ? 401
                  : denial === 'quota'
                    ? 429
                    : denial === 'capability'
                      ? 400
                      : denial === 'expired' || denial === 'audit'
                        ? 503
                        : 403,
              );
              return true;
            },
          );
          assert.equal(f.contacts.length, 0);
          assert.equal(f.secrets.length, 0);
          assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 0);
          assert.doesNotMatch(
            JSON.stringify((await f.db.query('SELECT * FROM gateway_audit_events')).rows),
            /PRIVATE|fixture-invalid-token|secret:/,
          );
        } finally {
          await f.close();
        }
      });

    for (const failure of ['audit', 'expiry', 'malformed'] as const)
      test(`owned AI SDK post-response ${failure} ${base} stream=${stream} never replays`, {
        timeout: 15000,
      }, async () => {
        const f = await fixture({ functions: true, stream });
        try {
          f.setFetcher(async (url, init) => {
            f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
            if (failure === 'expiry') f.setNow(10001);
            if (failure === 'malformed') {
              if (!stream) return Response.json({ ...functionCompletion(), choices: [] });
              const valid = await functionResponse().text();
              return new Response(
                valid.slice(0, valid.indexOf('\n\n') + 2) + 'data: {"invalid":true}\n\n',
                { headers: { 'content-type': 'text/event-stream' } },
              );
            }
            return stream ? functionResponse() : Response.json(functionCompletion());
          });
          if (failure === 'audit') f.failAudit(undefined, 'completed');
          await assert.rejects(consumeOwnedAiSdk(f, base, stream));
          assert.equal(f.contacts.length, 1);
          const usage = (await f.db.query('SELECT record FROM usage_records')).rows as {
            record: { outcome: string };
          }[];
          assert.equal(usage.length, 1);
          if (failure === 'malformed') assert.equal(usage[0]?.record.outcome, 'unknown');
          assert.ok(
            (
              await f.db.query(
                'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
              )
            ).rows.length,
          );
        } finally {
          await f.close();
        }
      });
  }

for (const base of ['/v1', '/api/v1']) {
  for (const functions of [false, true])
    test(`owned AI SDK cancellation ${base} functions=${functions} preserves unknown without replay`, {
      timeout: 15000,
    }, async () => {
      const f = await fixture({ stream: true, functions });
      try {
        let cancelled = false;
        const valid = await (functions ? functionResponse() : textResponse()).text();
        f.setFetcher(async (url, init) => {
          f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
          return new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode(valid.slice(0, valid.indexOf('\n\n') + 2)));
              },
              cancel() {
                cancelled = true;
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        });
        const cancellation = new AbortController();
        const sdk = ownedAiSdk(f, base);
        const result = streamText({
          model: sdk.model,
          prompt: 'PRIVATE SDK PROMPT',
          maxRetries: 0,
          abortSignal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(10000)]),
          onError: () => {},
          ...(functions
            ? {
                tools: {
                  weather: tool({
                    inputSchema: z.object({}),
                    execute: async (): Promise<string> =>
                      assert.fail('Incomplete call must not execute'),
                  }),
                },
              }
            : {}),
        });
        let delivered = false;
        for await (const part of result.fullStream) {
          if (part.type === 'text-delta' || part.type === 'tool-input-start') {
            delivered = true;
            cancellation.abort();
          }
        }
        assert.equal(delivered, true);
        for (
          let i = 0;
          i < 100 && !(await f.db.query('SELECT record FROM usage_records')).rows.length;
          i++
        )
          await delay(10);
        const usage = (await f.db.query('SELECT record FROM usage_records')).rows as {
          record: { outcome: string };
        }[];
        assert.equal(usage.length, 1);
        assert.equal(usage[0]?.record.outcome, 'unknown');
        assert.equal(cancelled, true);
        assert.equal(sdk.calls(), 1);
        assert.equal(f.contacts.length, 1);
        assert.ok(
          (
            await f.db.query(
              'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
            )
          ).rows.length,
        );
      } finally {
        await f.close();
      }
    });

  for (const stream of [false, true])
    test(`owned AI SDK continuation reauth ${base} stream=${stream}`, {
      timeout: 15000,
    }, async () => {
      const f = await fixture({ stream, functions: true });
      try {
        f.setFetcher(async (url, init) => {
          f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
          return stream ? functionResponse() : Response.json(functionCompletion());
        });
        const sdk = ownedAiSdk(f, base);
        let executions = 0;
        const options = {
          model: sdk.model,
          prompt: 'PRIVATE SDK PROMPT',
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(10000),
          stopWhen: stepCountIs(2),
          tools: {
            weather: tool({
              inputSchema: z.object({}),
              execute: async () => {
                executions++;
                await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', ['[]']);
                return 'PRIVATE TOOL RESULT';
              },
            }),
          },
        };
        await assert.rejects(async () => {
          if (!stream) return generateText(options);
          const result = streamText({ ...options, onError: () => {} });
          for await (const part of result.fullStream) if (part.type === 'error') throw part.error;
        });
        assert.equal(executions, 1);
        assert.equal(sdk.calls(), 2);
        assert.equal(f.contacts.length, 1);
        assert.equal(f.secrets.length, 1);
        assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 1);
        assert.equal(
          (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
          1,
        );
      } finally {
        await f.close();
      }
    });
}

for (const base of ['/v1', '/api/v1'])
  for (const router of [false, true])
    for (const stream of [false, true])
      for (const functions of [false, true])
        test(`owned AI SDK ${base} router=${router} stream=${stream} functions=${functions}`, {
          timeout: 15000,
        }, async () => {
          const f = await fixture({ stream, functions });
          try {
            if (router)
              await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
                JSON.stringify([
                  ...allow,
                  { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:direct'] },
                ]),
              ]);
            f.setFetcher(async (url, init) => {
              const body = JSON.parse(String(init?.body));
              f.contacts.push({ url: String(url), body });
              const model = router ? 'openai/gpt-fixture' : 'gpt-fixture';
              const provider = router ? 'OpenAI' : undefined;
              const firstFunction = functions && f.contacts.length === 1;
              return stream
                ? firstFunction
                  ? functionResponse(model, provider)
                  : textResponse(model, provider)
                : Response.json({
                    ...(firstFunction ? functionCompletion() : complete),
                    model,
                    ...(provider ? { provider } : {}),
                  });
            });
            const sdk = ownedAiSdk(f, base);
            let executions = 0;
            const options = {
              model: sdk.model,
              prompt: 'PRIVATE SDK PROMPT',
              maxRetries: 0,
              abortSignal: AbortSignal.timeout(10000),
              stopWhen: stepCountIs(2),
              ...(functions
                ? {
                    tools: {
                      weather: tool({
                        inputSchema: z.object({}),
                        execute: async () => {
                          executions++;
                          return 'PRIVATE TOOL RESULT';
                        },
                      }),
                    },
                  }
                : {}),
            };
            if (stream) {
              const result = streamText({ ...options, onError: () => {} });
              for await (const part of result.fullStream)
                if (part.type === 'error') throw part.error;
              assert.equal(await result.text, 'hello');
              assert.equal((await result.steps).length, functions ? 2 : 1);
              assert.equal((await result.totalUsage).totalTokens, functions ? 10 : 5);
            } else {
              const result = await generateText(options);
              assert.equal(result.text, 'PRIVATE RESPONSE');
              assert.equal(result.steps.length, functions ? 2 : 1);
              assert.equal(result.totalUsage.totalTokens, functions ? 10 : 5);
            }
            const count = functions ? 2 : 1;
            assert.equal(executions, functions ? 1 : 0);
            assert.equal(sdk.calls(), count);
            assert.equal(f.contacts.length, count);
            assert.deepEqual(
              f.secrets,
              Array(count).fill(router ? 'secret:router' : 'secret:direct'),
            );
            if (functions) {
              const continuation = f.contacts[1];
              assert.ok(continuation);
              assert.deepEqual((continuation.body.messages as Record<string, unknown>[]).at(-1), {
                role: 'tool',
                content: 'PRIVATE TOOL RESULT',
                tool_call_id: 'call-1',
              });
            }
            if (router)
              for (const contact of f.contacts) assert.equal(contact.body.provider, undefined);
            const usage = (await f.db.query('SELECT record FROM usage_records')).rows as {
              record: { outcome: string; usage: { totalTokens: number } };
            }[];
            assert.equal(usage.length, count);
            assert.ok(
              usage.every(
                (r) => r.record.outcome === 'succeeded' && r.record.usage.totalTokens === 5,
              ),
            );
            const reservations = (await f.db.query('SELECT request_id FROM routing_reservations'))
              .rows;
            assert.equal(reservations.length, count);
            assert.doesNotMatch(
              JSON.stringify([
                usage,
                (await f.db.query('SELECT * FROM gateway_audit_events')).rows,
              ]),
              /PRIVATE|secret:|Bearer/,
            );
          } finally {
            await f.close();
          }
        });

for (const stream of [false, true]) {
  for (const capability of [
    'nonstream-text-v1',
    'text-stream-v1',
    stream ? 'nonstream-function-v1' : 'function-stream-v1',
  ]) {
    test(`owned function capability ${capability} cannot authorize stream=${stream}`, async () => {
      const f = await fixture({ functions: true, stream });
      try {
        f.updateApproval((a) => {
          for (const entry of a.entries as Record<string, unknown>[]) entry.capability = capability;
        });
        const response = await f.call('/v1/chat/completions', {
          ...functionBody(),
          ...(stream ? { stream: true } : {}),
        });
        assert.equal(response.status, 400);
        assert.equal(f.secrets.length, 0);
        assert.equal(f.contacts.length, 0);
        assert.equal(
          (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
          0,
        );
      } finally {
        await f.close();
      }
    });
  }
  for (const resource of ['model:chat', 'provider:direct', 'provider:router', 'provider:router']) {
    test(`owned function IAM ${resource} denial stream=${stream} never reaches denied destination`, async () => {
      const f = await fixture({ functions: true, stream });
      try {
        await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
          JSON.stringify([...allow, { effect: 'Deny', actions: ['llm:*'], resources: [resource] }]),
        ]);
        f.setFetcher(async (url, init) => {
          const router = String(init?.body).includes('openai/gpt-fixture');
          f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
          return stream
            ? functionResponse(
                router ? 'openai/gpt-fixture' : 'gpt-fixture',
                router ? 'OpenAI' : undefined,
              )
            : Response.json({
                ...functionCompletion(),
                ...(router ? { model: 'openai/gpt-fixture', provider: 'OpenAI' } : {}),
              });
        });
        const response = await f.call('/api/v1/chat/completions', {
          ...functionBody(),
          ...(stream ? { stream: true } : {}),
        });
        await response.text();
        if (resource === 'model:chat') {
          assert.equal(f.contacts.length, 0);
          assert.equal(f.secrets.length, 0);
        } else if (resource === 'provider:direct') {
          assert.equal(response.status, 200);
          assert.deepEqual(f.secrets, ['secret:router']);
        } else {
          assert.equal(response.status, 200);
          assert.deepEqual(f.secrets, ['secret:direct']);
        }
      } finally {
        await f.close();
      }
    });
  }
  test(`owned function DefaultDeny and malformed continuation stream=${stream} fail before contact`, async () => {
    const f = await fixture({ functions: true, stream });
    try {
      const malformed = await f.call('/v1/chat/completions', {
        ...functionBody(),
        ...(stream ? { stream: true } : {}),
        messages: [{ role: 'tool', tool_call_id: 'unknown', content: 'result' }],
      });
      assert.equal(malformed.status, 400);
      await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', ['[]']);
      const denied = await f.call('/api/v1/chat/completions', {
        ...functionBody(),
        ...(stream ? { stream: true } : {}),
      });
      assert.notEqual(denied.status, 200);
      assert.equal(f.secrets.length, 0);
      assert.equal(f.contacts.length, 0);
      assert.equal(
        (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
        0,
      );
    } finally {
      await f.close();
    }
  });
  test(`owned function pre-contact fallback stream=${stream} stays singleton bounded`, async () => {
    const f = await fixture({ functions: true, stream });
    try {
      f.updateApproval((a) => {
        a.providerTimeoutMs = 100;
      });
      f.setSecret(async (ref) =>
        ref === 'secret:direct' ? new Promise<string>(() => {}) : 'PRIVATE PROVIDER SECRET',
      );
      f.setFetcher(async (url, init) => {
        f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return stream
          ? functionResponse('openai/gpt-fixture', 'OpenAI')
          : Response.json({
              ...functionCompletion(),
              model: 'openai/gpt-fixture',
              provider: 'OpenAI',
            });
      });
      const response = await f.call('/api/v1/chat/completions', {
        ...functionBody(),
        ...(stream ? { stream: true } : {}),
      });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /weather/);
      assert.equal(f.contacts.length, 1);
      assert.equal(f.contacts[0]?.body.provider, undefined);
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 2);
    } finally {
      await f.close();
    }
  });
}

for (const [kind, action] of [
  ['attempt', undefined],
  [undefined, 'handoff'],
  [undefined, 'completed'],
] as const) {
  test(`owned function stream mandatory ${kind ?? action} withholds final usage and DONE`, async () => {
    const f = await fixture({ functions: true, stream: true });
    try {
      let contacts = 0;
      f.setFetcher(async () => {
        contacts++;
        return functionResponse();
      });
      f.failAudit(kind, action);
      const response = await f.call('/v1/chat/completions', { ...functionBody(), stream: true });
      const body = await response.text();
      assert.match(body, /weather/);
      assert.match(body, /error/);
      assert.doesNotMatch(body, /\[DONE\]|prompt_tokens|PRIVATE/);
      assert.equal(contacts, 1);
      assert.ok(
        (
          await f.db.query(
            'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
          )
        ).rows.length,
      );
    } finally {
      await f.close();
    }
  });
}

test('owned function malformed response after first delta never replays or acknowledges', async () => {
  const f = await fixture({ functions: true, stream: true });
  try {
    let contacts = 0;
    const valid = await functionResponse().text();
    f.setFetcher(async () => {
      contacts++;
      return new Response(
        valid.slice(0, valid.indexOf('\n\n') + 2) + 'data: {"invalid":true}\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const body = await (
      await f.call('/api/v1/chat/completions', { ...functionBody(), stream: true })
    ).text();
    assert.match(body, /weather/);
    assert.match(body, /error/);
    assert.doesNotMatch(body, /\[DONE\]|prompt_tokens/);
    assert.equal(contacts, 1);
    const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
      record: { outcome: string };
    }[];
    assert.equal(rows[0]?.record.outcome, 'unknown');
  } finally {
    await f.close();
  }
});

test('owned function cancellation after first delta aborts upstream and retains unknown usage', {
  timeout: 15000,
}, async () => {
  const f = await fixture({ functions: true, stream: true });
  try {
    let contacts = 0,
      cancelled = false;
    const valid = await functionResponse().text();
    f.setFetcher(async () => {
      contacts++;
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(valid.slice(0, valid.indexOf('\n\n') + 2)));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const cancellation = new AbortController();
    const response = await f.call(
      '/v1/chat/completions',
      { ...functionBody(), stream: true },
      cancellation.signal,
    );
    const reader = response.body?.getReader();
    assert.ok(reader);
    assert.match(new TextDecoder().decode((await reader.read()).value), /weather/);
    cancellation.abort();
    await reader.cancel().catch(() => {});
    for (
      let i = 0;
      i < 100 && !(await f.db.query('SELECT record FROM usage_records')).rows.length;
      i++
    )
      await delay(10);
    const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
      record: { outcome: string };
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.record.outcome, 'unknown');
    assert.equal(contacts, 1);
    assert.equal(cancelled, true);
  } finally {
    await f.close();
  }
});
const functionCompletion = (name = 'weather', args = '{}') => ({
  ...complete,
  choices: [
    {
      index: 0,
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call-1', type: 'function', function: { name, arguments: args } }],
      },
      finish_reason: 'tool_calls',
    },
  ],
});
function functionResponse(model = 'gpt-fixture', provider?: string, name = 'weather', args = '{}') {
  const chunk = (delta: object, finish_reason: string | null) => ({
    id: 'function-fixture',
    object: 'chat.completion.chunk',
    created: 1,
    model,
    ...(provider ? { provider } : {}),
    choices: [{ index: 0, delta, finish_reason }],
  });
  return new Response(
    [
      chunk(
        {
          role: 'assistant',
          tool_calls: [
            { index: 0, id: 'call-1', type: 'function', function: { name, arguments: args } },
          ],
        },
        null,
      ),
      chunk({}, 'tool_calls'),
      {
        id: 'function-fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model,
        ...(provider ? { provider } : {}),
        choices: [],
        usage: complete.usage,
      },
    ]
      .map((c) => `data: ${JSON.stringify(c)}\n\n`)
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

test('pinned SDK consumes owned function streams on both bases and registered transports', async () => {
  for (const router of [false, true]) {
    const f = await fixture({ functions: true, stream: true });
    try {
      if (router)
        await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
          JSON.stringify([
            ...allow,
            { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:direct'] },
          ]),
        ]);
      f.setFetcher(async () =>
        functionResponse(
          router ? 'openai/gpt-fixture' : 'gpt-fixture',
          router ? 'OpenAI' : undefined,
        ),
      );
      for (const base of ['/v1', '/api/v1']) {
        const sdk = new OpenAI({
          apiKey: f.issued.token,
          baseURL: `${f.origin}${base}`,
          maxRetries: 0,
        });
        const stream = await sdk.chat.completions.create({
          model: 'chat',
          messages: [{ role: 'user', content: 'PRIVATE SDK PROMPT' }],
          tools: [
            { type: 'function', function: { name: 'weather', parameters: { type: 'object' } } },
          ],
          stream: true,
          stream_options: { include_usage: true },
        });
        let name = '',
          usage = 0;
        for await (const chunk of stream) {
          assert.equal(chunk.model, 'chat');
          name += chunk.choices[0]?.delta.tool_calls?.[0]?.function?.name ?? '';
          usage += chunk.usage?.total_tokens ?? 0;
        }
        assert.equal(name, 'weather');
        assert.equal(usage, 5);
      }
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 2);
    } finally {
      await f.close();
    }
  }
});

for (const stream of [false, true]) {
  test(`owned function runtime expiry after response start stream=${stream} withholds success`, async () => {
    const f = await fixture({ functions: true, stream });
    try {
      let contacts = 0;
      f.setFetcher(async () => {
        contacts++;
        f.setNow(10001);
        return stream ? functionResponse() : Response.json(functionCompletion());
      });
      const response = await f.call('/v1/chat/completions', {
        ...functionBody(),
        ...(stream ? { stream: true } : {}),
      });
      const body = await response.text();
      if (stream) {
        assert.match(body, /error/);
        assert.doesNotMatch(body, /\[DONE\]|prompt_tokens/);
      } else assert.equal(response.status, 503);
      assert.equal(contacts, 1);
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 1);
    } finally {
      await f.close();
    }
  });
  test(`owned function exhausted real quota stream=${stream} denies before secret lookup`, async () => {
    const f = await fixture({ functions: true, stream });
    try {
      await f.db.exec("UPDATE reservation_principals SET blocked=true WHERE principal_id='person'");
      const response = await f.call('/v1/chat/completions', {
        ...functionBody(),
        ...(stream ? { stream: true } : {}),
      });
      assert.equal(response.status, 429);
      assert.equal(f.contacts.length, 0);
      assert.equal(f.secrets.length, 0);
    } finally {
      await f.close();
    }
  });
}

for (const stream of [false, true]) {
  test(`owned functions both bases and continuation (${stream}) preserve durable controls`, async () => {
    const f = await fixture({ functions: true, stream });
    try {
      f.setFetcher(async (url, init) => {
        f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return stream ? functionResponse() : Response.json(functionCompletion());
      });
      for (const path of ['/v1/chat/completions', '/api/v1/chat/completions']) {
        const response = await f.call(path, {
          ...functionBody(),
          ...(stream ? { stream: true } : {}),
        });
        assert.equal(response.status, 200);
        const body = await response.text();
        assert.match(body, /weather/);
        assert.match(body, /call-1/);
        if (stream) assert.match(body, /\[DONE\]/);
      }
      const response = await f.call('/v1/chat/completions', {
        ...functionBody(),
        ...(stream ? { stream: true } : {}),
        messages: [
          ...requestBody().messages,
          functionCompletion().choices[0]?.message,
          { role: 'tool', tool_call_id: 'call-1', content: 'sunny' },
        ],
      });
      assert.equal(response.status, 200);
      await response.text();
      assert.equal(f.contacts.length, 3);
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 3);
      assert.equal(
        (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
        3,
      );
      assert.match(JSON.stringify(f.contacts[2]?.body.messages), /tool_call_id/);
    } finally {
      await f.close();
    }
  });
}

test('pinned OpenAI SDK reaches both owned bases and discovery without implicit retry or budget admission', async () => {
  const f = await fixture();
  try {
    for (const base of ['/v1', '/api/v1']) {
      const sdk = new OpenAI({
        apiKey: f.issued.token,
        baseURL: `${f.origin}${base}`,
        maxRetries: 0,
        organization: null,
        project: null,
      });
      assert.equal((await sdk.models.list()).data[0]?.id, 'chat');
      const result = await sdk.chat.completions.create({
        model: 'chat',
        messages: [{ role: 'user', content: 'PRIVATE SDK PROMPT' }],
      });
      assert.equal(result.model, 'chat');
      assert.equal(result.choices[0]?.message.content, 'PRIVATE RESPONSE');
    }
    assert.equal(f.contacts.length, 2);
    assert.ok(f.contacts.every((c) => c.body.max_tokens === 16));
    assert.equal((await f.db.query('SELECT request_id FROM routing_reservations')).rows.length, 2);
  } finally {
    await f.close();
  }
});

test('server binding depends on bounded request and private key while caller key-buffer mutation has no effect', async () => {
  const bindings: string[] = [];
  for (const mode of ['original', 'caller-mutation', 'different-key', 'different-request']) {
    const f = await fixture({ keyByte: mode === 'different-key' ? 43 : 42 });
    try {
      if (mode === 'caller-mutation') f.bindingKey.fill(99);
      const body = requestBody();
      if (mode === 'different-request')
        body.messages[0] = { role: 'user', content: 'DIFFERENT PRIVATE PROMPT' };
      assert.equal((await f.call('/v1/chat/completions', body)).status, 200);
      const row = (await f.db.query('SELECT binding FROM routing_reservations')).rows[0] as {
        binding: { requestBinding: string };
      };
      bindings.push(row.binding.requestBinding);
    } finally {
      await f.close();
    }
  }
  assert.equal(bindings[0], bindings[1]);
  assert.notEqual(bindings[0], bindings[2]);
  assert.notEqual(bindings[0], bindings[3]);
});

test('an existing server request identity never obtains another execution token', async () => {
  const f = await fixture({ fixedRequestId: true });
  try {
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 200);
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
    assert.equal(
      (await f.call('/v1/chat/completions', { ...requestBody(), max_tokens: 9 })).status,
      503,
    );
    assert.equal(f.contacts.length, 1);
  } finally {
    await f.close();
  }
});

test('same-version runtime changes during secret resolution cannot redirect an admitted request', async () => {
  const f = await fixture();
  try {
    f.setSecret(async () => {
      f.updateApproval((a) => {
        firstEntry(a).liability = '9';
      });
      return 'PRIVATE PROVIDER SECRET';
    });
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
    assert.deepEqual(f.contacts, []);
  } finally {
    await f.close();
  }
});

test('malformed stored registry provenance denies instead of substituting current approval', async () => {
  const f = await fixture();
  try {
    await f.db.exec("UPDATE owned_configuration_revisions SET registry_version=''");
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
    assert.deepEqual(f.secrets, []);
    assert.deepEqual(f.contacts, []);
  } finally {
    await f.close();
  }
});

test('observed upstream status and safe retry hint fail over across admitted candidates and retain both-base protocol', async () => {
  const f = await fixture();
  try {
    f.setFetcher(async (url) => {
      f.contacts.push({ url: String(url), body: {} });
      return new Response('PRIVATE UPSTREAM ERROR', {
        status: 429,
        headers: { 'retry-after': '7' },
      });
    });
    for (const [path, status] of [
      ['/v1/chat/completions', 502],
      ['/api/v1/chat/completions', 429],
    ] as const) {
      const response = await f.call(path, requestBody());
      assert.equal(response.status, status);
      assert.equal(response.headers.get('retry-after'), '7');
      assert.equal((await response.text()).includes('PRIVATE'), false);
    }
    // Two admitted candidates attempted per request across two requests (owner approval bb31ad4d).
    assert.equal(f.contacts.length, 4);
  } finally {
    await f.close();
  }
});

test('missing server credential is private infrastructure failure before provider contact', async () => {
  const f = await fixture();
  try {
    f.setSecret(async () => undefined);
    const response = await f.call('/v1/chat/completions', requestBody());
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes('PRIVATE'), false);
    assert.deepEqual(f.contacts, []);
  } finally {
    await f.close();
  }
});

for (const mode of ['credential', 'credential-expiry', 'iam', 'inactive']) {
  test(`in-flight ${mode} revocation denies before actual provider contact`, async () => {
    const f = await fixture();
    try {
      f.setSecret(async () => {
        if (mode === 'credential')
          await f.tokens.revoke({
            credentialId: f.issued.credentialId,
            actorId: 'administrator',
            requestId: 'revoke-during-secret',
          });
        else if (mode === 'credential-expiry') {
          await f.db.exec('UPDATE proxy_credentials SET expires_at_ms=1100');
          f.setNow(1200);
        } else if (mode === 'inactive') await f.db.exec('UPDATE iam_principals SET active=false');
        else
          await f.db.exec(
            `UPDATE iam_policies SET version='v2',statements='[{"effect":"Deny","actions":["llm:*"],"resources":["*"]}]'`,
          );
        return 'PRIVATE PROVIDER SECRET';
      });
      assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
      assert.deepEqual(f.contacts, []);
    } finally {
      await f.close();
    }
  });
}

test('credential revoked during final runtime-source await denies before contact', async () => {
  const f = await fixture();
  try {
    f.setSourceGate(async () => {
      if (f.sources === 4)
        await f.tokens.revoke({
          credentialId: f.issued.credentialId,
          actorId: 'administrator',
          requestId: 'final-source-revoke',
        });
    });
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
    assert.deepEqual(f.contacts, []);
  } finally {
    await f.close();
  }
});

for (const mode of ['publication', 'runtime', 'health']) {
  test(`late ${mode} authority closure withholds terminal success and retains usage`, async () => {
    const f = await fixture();
    try {
      f.setFetcher(async (url) => {
        f.contacts.push({ url: String(url), body: {} });
        if (mode === 'publication')
          await f.db.exec(
            'UPDATE owned_configuration_publication SET revision_id=NULL,generation=generation+1 WHERE singleton=true',
          );
        else if (mode === 'runtime') f.setSourceFailure();
        else f.health.close();
        return Response.json(complete);
      });
      assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
      assert.equal(f.contacts.length, 1);
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 1);
      assert.deepEqual(
        (
          await f.db.query(
            'SELECT count(*)::int AS count FROM routing_reservation_attempts WHERE debit IS NULL',
          )
        ).rows,
        [{ count: 2 }],
      );
    } finally {
      await f.close();
    }
  });
}

for (const mode of ['credential', 'iam']) {
  test(`late ${mode} revocation cannot acknowledge an old authorization snapshot`, async () => {
    const f = await fixture();
    try {
      f.setFetcher(async (url) => {
        f.contacts.push({ url: String(url), body: {} });
        if (mode === 'credential')
          await f.tokens.revoke({
            credentialId: f.issued.credentialId,
            actorId: 'administrator',
            requestId: 'revoke-after-contact',
          });
        else
          await f.db.exec(
            `UPDATE iam_policies SET version='v2',statements='[{"effect":"Deny","actions":["llm:*"],"resources":["*"]}]'`,
          );
        return Response.json(complete);
      });
      assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
      assert.equal(f.contacts.length, 1);
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 1);
    } finally {
      await f.close();
    }
  });
}

for (const action of ['admitted', 'intent']) {
  test(`required ${action} commit failure prevents even provider secret resolution`, async () => {
    const f = await fixture();
    try {
      f.failAudit(undefined, action);
      assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
      assert.deepEqual(f.secrets, []);
      assert.deepEqual(f.contacts, []);
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 0);
      if (action === 'admitted')
        assert.equal(
          (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
          0,
        );
      else
        assert.ok(
          (await f.db.query('SELECT attempt_id FROM routing_reservation_attempts')).rows.every(
            (row) => (row as { attempt_id: unknown }).attempt_id === null,
          ),
        );
    } finally {
      await f.close();
    }
  });
}

test('late lease expiry or limit revocation cannot turn cleanup acknowledgement into successful execution', async () => {
  for (const mode of ['expiry', 'policy']) {
    const f = await fixture();
    try {
      f.setFetcher(async (url, init) => {
        f.contacts.push({
          url: String(url),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        if (mode === 'expiry') f.setNow(7000);
        else await f.db.exec("UPDATE reservation_principals SET version='limit-v2',blocked=true");
        return Response.json(complete);
      });
      assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503, mode);
      assert.equal(f.contacts.length, 1);
      assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 1);
      assert.ok(
        (
          await f.db.query(
            'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
          )
        ).rows.length > 0,
      );
    } finally {
      await f.close();
    }
  }
});

test('native revision model labels retain the client alias without fallback', async () => {
  const f = await fixture();
  try {
    const published = structuredClone(f.configuration);
    published.routes[0]?.candidates.forEach((c) => {
      c.priority = c.transportProviderId === 'router' ? 0 : 1;
    });
    await f.publish(published);
    f.setFetcher(async (url) => {
      f.contacts.push({ url: String(url), body: {} });
      return Response.json({ ...complete, model: 'wrong-model', provider: 'OpenAI' });
    });
    const response = await f.call('/api/v1/chat/completions', requestBody());
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { model: string }).model, 'chat');
    assert.equal(f.contacts.length, 1);
    assert.equal(f.contacts[0]?.url, 'https://api.openai.com/v1/chat/completions');
    const row = (await f.db.query('SELECT record FROM usage_records')).rows[0] as {
      record: { outcome: string };
    };
    assert.equal(row.record.outcome, 'succeeded');
  } finally {
    await f.close();
  }
});

test('owned HTTP both bases use real publication, IAM, approval, intent, usage/audit and private binding', async () => {
  const f = await fixture();
  try {
    for (const path of ['/v1/chat/completions', '/api/v1/chat/completions']) {
      const response = await f.call(path, requestBody());
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
    assert.equal(f.contacts.length, 2);
    assert.ok(f.contacts.every((c) => c.url === 'https://api.openai.com/v1/chat/completions'));
    assert.equal(f.contacts[0]?.body.max_tokens, 8);
    const rows = await f.db.query('SELECT record FROM usage_records');
    assert.equal(rows.rows.length, 2);
    const state = await f.db.query('SELECT owner_token,binding FROM routing_reservations');
    assert.ok(state.rows.every((row) => (row as { owner_token: unknown }).owner_token === null));
    assert.match(
      String((state.rows[0] as { binding: { requestBinding: string } }).binding.requestBinding),
      /^hmac-sha256\/v1\/binding-v1\/[a-f0-9]{64}$/u,
    );
    const operational = JSON.stringify([
      state.rows,
      rows.rows,
      (await f.db.query('SELECT * FROM gateway_audit_events')).rows,
    ]);
    assert.equal(operational.includes('PRIVATE'), false);
    assert.equal(operational.includes(f.issued.token), false);
  } finally {
    await f.close();
  }
});

test('discovery remains visible with exhausted quota and consumes no admission on all shapes', async () => {
  const f = await fixture();
  try {
    await f.db.exec('UPDATE reservation_principals SET budget=0,request_limit=0');
    for (const path of [
      '/v1/models',
      '/api/v1/models',
      '/api/v1/models/count',
      '/api/v1/models/user',
      '/v1/models/chat',
      '/api/v1/models/chat',
    ]) {
      const response = await f.call(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      await response.arrayBuffer();
    }
    assert.equal((await f.db.query('SELECT request_id FROM routing_reservations')).rows.length, 0);
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 429);
    assert.deepEqual(f.secrets, []);
    assert.deepEqual(f.contacts, []);
  } finally {
    await f.close();
  }
});

test('fresh credential and complete model/transport/final IAM denial precede provider authority', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('/v1/models', undefined, undefined, 'invalid')).status, 401);
    assert.equal(f.sources, 0);
    for (const resource of [
      'model:chat',
      'provider:direct',
      'provider:router',
      'provider:router',
    ]) {
      const statements =
        resource === 'model:chat'
          ? []
          : [
              ...allow,
              {
                effect: 'Deny',
                actions: ['llm:*'],
                resources:
                  resource === 'provider:direct'
                    ? ['provider:direct', 'provider:router']
                    : ['provider:direct', resource],
              },
            ];
      await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
        JSON.stringify(statements),
      ]);
      assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 403, resource);
    }
    await f.tokens.revoke({
      credentialId: f.issued.credentialId,
      actorId: 'administrator',
      requestId: 'revoke',
    });
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 401);
    assert.deepEqual(f.secrets, []);
    assert.deepEqual(f.contacts, []);
  } finally {
    await f.close();
  }
});

for (const [name, change] of [
  [
    'wrong final provider',
    (a: Record<string, unknown>) => {
      firstEntry(a).providerId = 'other-provider';
    },
  ],
  [
    'wrong upstream model',
    (a: Record<string, unknown>) => {
      firstEntry(a).upstreamModelId = 'other-model';
    },
  ],
  [
    'unknown capability',
    (a: Record<string, unknown>) => {
      firstEntry(a).capability = 'unknown-profile';
    },
  ],
  [
    'missing entry',
    (a: Record<string, unknown>) => {
      a.entries = [];
    },
  ],
  [
    'expired approval',
    (a: Record<string, unknown>) => {
      a.validUntil = 1000;
    },
  ],
  [
    'future approval',
    (a: Record<string, unknown>) => {
      a.approvedAt = 1001;
    },
  ],
  [
    'wrong registry version',
    (a: Record<string, unknown>) => {
      firstEntry(a).registryVersion = 'wrong';
    },
  ],
  [
    'wrong origin',
    (a: Record<string, unknown>) => {
      firstEntry(a).origin = 'https://unapproved.example';
    },
  ],
  [
    'missing output bound',
    (a: Record<string, unknown>) => {
      delete firstEntry(a).maxOutputTokens;
    },
  ],
  [
    'expired candidate',
    (a: Record<string, unknown>) => {
      firstEntry(a).validUntil = 1000;
    },
  ],
  [
    'wrong limit version',
    (a: Record<string, unknown>) => {
      a.limitPolicyVersion = 'wrong';
    },
  ],
] as const) {
  test(`owned authority ${name} denies before secret or provider contact`, async () => {
    const f = await fixture();
    try {
      f.updateApproval(change);
      const response = await f.call('/api/v1/chat/completions', requestBody());
      assert.notEqual(response.status, 200);
      assert.equal((await response.text()).includes('PRIVATE'), false);
      assert.deepEqual(f.secrets, []);
      assert.deepEqual(f.contacts, []);
    } finally {
      await f.close();
    }
  });
}

test('unsupported capability, tools, streams, caller authority and output bounds deny before admission', async () => {
  const f = await fixture();
  try {
    for (const body of [
      { ...requestBody(), stream: true },
      {
        ...requestBody(),
        tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }],
      },
      { ...requestBody(), capabilityEligible: true },
      { ...requestBody(), max_tokens: 33 },
      { ...requestBody(), temperature: 0.5 },
    ]) {
      assert.equal((await f.call('/v1/chat/completions', body)).status, 400);
    }
    assert.deepEqual(f.secrets, []);
    assert.deepEqual(f.contacts, []);
    assert.equal((await f.db.query('SELECT request_id FROM routing_reservations')).rows.length, 0);
  } finally {
    await f.close();
  }
});

test('missing health and private infrastructure failure never fabricate eligibility', async () => {
  const f = await fixture();
  try {
    f.health.close();
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 403);
    f.setSourceFailure();
    const response = await f.call('/v1/models');
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes('PRIVATE'), false);
    assert.deepEqual(f.secrets, []);
    assert.deepEqual(f.contacts, []);
  } finally {
    await f.close();
  }
});

test('actual OpenRouter contact has one approved final-provider slug and one usage identity', async () => {
  const f = await fixture();
  try {
    await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
      JSON.stringify([
        ...allow,
        { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:direct'] },
      ]),
    ]);
    assert.equal((await f.call('/api/v1/chat/completions', requestBody())).status, 200);
    assert.equal(f.contacts.length, 1);
    assert.equal(f.contacts[0]?.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(f.contacts[0]?.body.provider, undefined);
    const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
      record: { attemptId: string; selectedCandidateId: string; routeKind: string };
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.record.routeKind, 'managed');
    assert.equal(rows[0]?.record.selectedCandidateId, 'router-slot');
    assert.equal(rows[0]?.record.attemptId, 'request-1/managed/1');
  } finally {
    await f.close();
  }
});

test('competing real HTTP admissions preserve aggregate monetary holds', async () => {
  const f = await fixture();
  try {
    await f.db.exec('UPDATE reservation_principals SET budget=5');
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => f.call('/v1/chat/completions', requestBody())),
    );
    assert.equal(responses.filter((r) => r.status === 200).length, 1);
    assert.equal(responses.filter((r) => r.status === 429).length, 7);
    assert.equal(f.contacts.length, 1);
    assert.equal((await f.db.query('SELECT request_id FROM routing_reservations')).rows.length, 1);
    for (const response of responses) await response.arrayBuffer();
  } finally {
    await f.close();
  }
});

test('expiry or policy revocation during secret resolution denies before fetch and keeps started hold', async () => {
  for (const revoke of ['expiry', 'policy']) {
    const f = await fixture();
    try {
      f.setSecret(async () => {
        if (revoke === 'expiry') f.setNow(10001);
        else await f.db.exec('UPDATE reservation_principals SET blocked=true');
        return 'PRIVATE PROVIDER SECRET';
      });
      assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 503);
      assert.deepEqual(f.contacts, []);
      assert.ok(
        (
          await f.db.query(
            'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
          )
        ).rows.length > 0,
      );
    } finally {
      await f.close();
    }
  }
});

test('non-self-service owned gateway keeps pre-delivery HTTP 402 terminal on one shared direct registration', async () => {
  const f = await fixture({ sharedDirectRegistration: true });
  try {
    f.setFetcher(async (url, init) => {
      f.contacts.push({
        url: String(url),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ error: { message: 'payment required' } }), {
        status: 402,
        headers: { 'content-type': 'application/json' },
      });
    });
    const response = await f.call('/v1/chat/completions', requestBody());
    assert.equal(response.status, 502);
    assert.equal(f.contacts.length, 1);
    const rows = (await f.db.query('SELECT record FROM usage_records ORDER BY attempt_id'))
      .rows as {
      record: { attemptId: string; possiblyBilled: boolean; possibleDuplicate: boolean };
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.record.attemptId, 'request-1/managed/1');
    assert.equal(rows[0]?.record.possiblyBilled, true);
    assert.equal(rows[0]?.record.possibleDuplicate, false);
  } finally {
    await f.close();
  }
});

test('proven pre-contact timeout can use another admitted slot, uncertain dispatch cannot replay', async () => {
  const f = await fixture();
  try {
    f.updateApproval((a) => {
      a.providerTimeoutMs = 500;
    });
    f.setSecret(async (ref) =>
      ref === 'secret:direct' ? new Promise<string>(() => {}) : 'PRIVATE ROUTER SECRET',
    );
    assert.equal((await f.call('/v1/chat/completions', requestBody())).status, 200);
    assert.equal(f.contacts.length, 1);
    assert.equal(f.contacts[0]?.url, 'https://api.openai.com/v1/chat/completions');
    const rows = (await f.db.query('SELECT record FROM usage_records ORDER BY attempt_id'))
      .rows as { record: { selectedCandidateId: string; attemptId: string } }[];
    assert.deepEqual(
      rows.map((r) => r.record.selectedCandidateId),
      ['direct-slot', 'router-slot'],
    );
    assert.deepEqual(
      rows.map((r) => r.record.attemptId),
      ['request-1/managed/1', 'request-1/managed/2'],
    );
  } finally {
    await f.close();
  }
  const uncertain = await fixture();
  try {
    uncertain.setFetcher(async () => {
      uncertain.contacts.push({ url: 'fixture-dispatch', body: {} });
      throw new DOMException('PRIVATE TIMEOUT', 'TimeoutError');
    });
    assert.equal((await uncertain.call('/v1/chat/completions', requestBody())).status, 502);
    // Timeout before content delivery fails over to the remaining admitted candidate while retaining unknown liability.
    assert.equal(uncertain.contacts.length, 2);
    const rows = (await uncertain.db.query('SELECT record FROM usage_records ORDER BY attempt_id'))
      .rows as {
      record: {
        outcome: string;
        latencyMs: unknown;
        actualInferenceProviderId: unknown;
        possiblyBilled: boolean;
        possibleDuplicate: boolean;
      };
    }[];
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.record.outcome, 'unknown');
    assert.equal(rows[0]?.record.latencyMs, null);
    assert.equal(rows[0]?.record.actualInferenceProviderId, null);
    assert.equal(rows[0]?.record.possiblyBilled, true);
    assert.equal(rows[1]?.record.possibleDuplicate, true);
  } finally {
    await uncertain.close();
  }
});

for (const [kind, action] of [
  ['attempt', undefined],
  [undefined, 'handoff'],
  [undefined, 'completed'],
] as const) {
  test(`required accounting/audit barrier ${kind ?? action} withholds final success`, async () => {
    const f = await fixture();
    try {
      f.failAudit(kind, action);
      const response = await f.call('/v1/chat/completions', requestBody());
      assert.equal(response.status, 503);
      assert.equal((await response.text()).includes('PRIVATE'), false);
      assert.equal(f.contacts.length, 1);
      assert.ok(
        (
          await f.db.query(
            'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
          )
        ).rows.length > 0,
      );
    } finally {
      await f.close();
    }
  });
}

for (const stream of [false, true]) {
  test(`real client cancellation before intent (${stream}) cannot let late configuration create an admission`, {
    timeout: 15000,
  }, async () => {
    const f = await fixture({ stream });
    let enter: (() => void) | undefined,
      release: (() => void) | undefined,
      closed: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const disconnected = new Promise<void>((resolve) => {
      closed = resolve;
    });
    try {
      f.server.on('request', (_request, response) => response.once('close', () => closed?.()));
      f.setSourceGate(async () => {
        enter?.();
        await gate;
      });
      const controller = new AbortController();
      const pending = f
        .call(
          '/v1/chat/completions',
          { ...requestBody(), ...(stream ? { stream: true } : {}) },
          controller.signal,
        )
        .catch((error: unknown) => error);
      await Promise.race([
        entered,
        pending.then(() => {
          throw new Error('Request ended before configuration entry');
        }),
      ]);
      controller.abort();
      await pending;
      await disconnected;
      release?.();
      for (
        let i = 0;
        i < 100 &&
        (await f.db.query("SELECT event_id FROM gateway_audit_events WHERE request_id='request-1'"))
          .rows.length === 0;
        i++
      )
        await delay(10);
      assert.equal(
        (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
        0,
      );
      assert.deepEqual(f.secrets, []);
      assert.deepEqual(f.contacts, []);
    } finally {
      release?.();
      await f.close();
    }
  });
}

test('real client cancellation after provider start persists unknown and never retries a late response', {
  timeout: 15000,
}, async () => {
  const f = await fixture();
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  try {
    f.setFetcher(async () => {
      f.contacts.push({ url: 'fixture-response-started', body: {} });
      started?.();
      return new Response(
        new ReadableStream({
          start(controller) {
            release = () => {
              try {
                controller.enqueue(new TextEncoder().encode(JSON.stringify(complete)));
                controller.close();
              } catch {}
            };
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    const controller = new AbortController();
    const pending = f
      .call('/v1/chat/completions', requestBody(), controller.signal)
      .catch((error: unknown) => error);
    await Promise.race([
      entered,
      pending.then(() => {
        throw new Error('Request ended before provider entry');
      }),
    ]);
    controller.abort();
    await pending;
    for (
      let i = 0;
      i < 100 && (await f.db.query('SELECT record FROM usage_records')).rows.length === 0;
      i++
    )
      await delay(10);
    const row = (await f.db.query('SELECT record FROM usage_records')).rows[0] as
      | { record: { outcome: string } }
      | undefined;
    assert.equal(row?.record.outcome, 'unknown');
    assert.equal(f.contacts.length, 1);
    release?.();
    await immediate();
    assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 1);
  } finally {
    release?.();
    await f.close();
  }
});

function textResponse(model = 'gpt-fixture', provider?: string) {
  const chunk = (delta: object, finish_reason: string | null) => ({
    id: 'stream-fixture',
    object: 'chat.completion.chunk',
    created: 1,
    model,
    ...(provider ? { provider } : {}),
    choices: [{ index: 0, delta, finish_reason }],
  });
  return new Response(
    `${[
      chunk({ role: 'assistant', content: 'hello' }, null),
      chunk({}, 'stop'),
      {
        id: 'stream-fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model,
        ...(provider ? { provider } : {}),
        choices: [],
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      },
    ]
      .map((c) => `data: ${JSON.stringify(c)}\n\n`)
      .join('')}data: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

for (const change of ['credential', 'publication', 'runtime', 'health']) {
  test(`owned stream ${change} revocation after delivered data withholds terminal success`, async () => {
    const f = await fixture({ stream: true });
    let release: (() => void) | undefined;
    try {
      const valid = await textResponse().text();
      const split = valid.indexOf('\n\n') + 2;
      let contacts = 0;
      f.setFetcher(async () => {
        contacts++;
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(valid.slice(0, split)));
              release = () => {
                c.enqueue(new TextEncoder().encode(valid.slice(split)));
                c.close();
              };
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      const response = await f.call('/api/v1/chat/completions', { ...requestBody(), stream: true });
      const reader = response.body?.getReader();
      assert.ok(reader);
      assert.match(new TextDecoder().decode((await reader.read()).value), /hello/);
      if (change === 'credential')
        await f.db.exec('UPDATE proxy_credentials SET revoked_at_ms=1001');
      if (change === 'publication')
        await f.db.exec('UPDATE owned_configuration_publication SET generation=generation+1');
      if (change === 'runtime')
        f.updateApproval((a) => {
          a.version = 'revoked';
        });
      if (change === 'health') f.health.close();
      release?.();
      release = undefined;
      let text = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value);
      }
      assert.doesNotMatch(text, /\[DONE\]|prompt_tokens/);
      assert.match(text, /error/);
      assert.equal(contacts, 1);
      const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
        record: { outcome: string };
      }[];
      assert.equal(rows[0]?.record.outcome, 'succeeded');
    } finally {
      release?.();
      await f.close();
    }
  });
}

test('owned stream pre-contact timeout falls back only within admitted destinations', async () => {
  const f = await fixture({ stream: true });
  try {
    f.updateApproval((a) => {
      a.providerTimeoutMs = 500;
    });
    f.setSecret(async (ref) =>
      ref === 'secret:direct' ? new Promise<string>(() => {}) : 'PRIVATE ROUTER SECRET',
    );
    f.setFetcher(async (url, init) => {
      f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return textResponse('openai/gpt-fixture', 'OpenAI');
    });
    const response = await f.call('/v1/chat/completions', { ...requestBody(), stream: true });
    assert.match(await response.text(), /\[DONE\]/);
    assert.equal(f.contacts.length, 1);
    const rows = (await f.db.query('SELECT attempt_id FROM usage_records ORDER BY attempt_id'))
      .rows as { attempt_id: string }[];
    assert.deepEqual(
      rows.map((r) => r.attempt_id),
      ['request-1/managed/1', 'request-1/managed/2'],
    );
  } finally {
    await f.close();
  }
});

test('owned stream without reported tokens preserves missing usage and liability', async () => {
  const f = await fixture({ stream: true });
  try {
    const text = (await textResponse().text()).replace(/"usage":\{[^}]+\}/u, '"usage":null');
    f.setFetcher(
      async () => new Response(text, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const response = await f.call('/v1/chat/completions', { ...requestBody(), stream: true });
    const output = await response.text();
    assert.match(output, /\[DONE\]/);
    assert.doesNotMatch(output, /prompt_tokens/);
    const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
      record: { usage: { status: string; promptTokens: unknown } };
    }[];
    assert.equal(rows[0]?.record.usage.status, 'missing');
    assert.equal(rows[0]?.record.usage.promptTokens, null);
    assert.ok(
      (
        await f.db.query(
          'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
        )
      ).rows.length > 0,
    );
  } finally {
    await f.close();
  }
});

test('owned text streams cross both HTTP bases after durable completion', async () => {
  const f = await fixture({ stream: true });
  try {
    let contacts = 0;
    f.setFetcher(async () => {
      contacts++;
      return textResponse();
    });
    for (const path of ['/v1/chat/completions', '/api/v1/chat/completions']) {
      const response = await f.call(path, { ...requestBody(), stream: true });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
      const text = await response.text();
      assert.match(text, /hello/);
      assert.match(text, /data: \[DONE\]/);
      assert.match(text, /prompt_tokens/);
    }
    assert.equal(contacts, 2);
    const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
      record: { outcome: string };
    }[];
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.record.outcome === 'succeeded'));
  } finally {
    await f.close();
  }
});

test('pinned OpenAI SDK consumes owned text SSE and final usage on both bases', async () => {
  const f = await fixture({ stream: true });
  try {
    f.setFetcher(async () => textResponse());
    for (const base of ['/v1', '/api/v1']) {
      const sdk = new OpenAI({
        apiKey: f.issued.token,
        baseURL: `${f.origin}${base}`,
        maxRetries: 0,
        organization: null,
        project: null,
      });
      const stream = await sdk.chat.completions.create({
        ...requestBody(),
        stream: true,
        stream_options: { include_usage: true },
      });
      let content = '',
        total: number | undefined;
      for await (const chunk of stream) {
        content += chunk.choices[0]?.delta.content ?? '';
        if (chunk.usage) total = chunk.usage.total_tokens;
      }
      assert.equal(content, 'hello');
      assert.equal(total, 5);
    }
    assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 2);
  } finally {
    await f.close();
  }
});

test('owned stream capability does not authorize tools, continuations or richer controls', async () => {
  const f = await fixture({ stream: true });
  try {
    for (const body of [
      {
        ...requestBody(),
        stream: true,
        tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }],
      },
      {
        ...requestBody(),
        stream: true,
        messages: [{ role: 'tool', tool_call_id: 'call-1', content: 'result' }],
      },
      { ...requestBody(), stream: true, temperature: 0.5 },
      requestBody(),
    ])
      assert.equal((await f.call('/v1/chat/completions', body)).status, 400);
    assert.deepEqual(f.secrets, []);
    assert.deepEqual(f.contacts, []);
    assert.equal((await f.db.query('SELECT request_id FROM routing_reservations')).rows.length, 0);
  } finally {
    await f.close();
  }
});

test('owned OpenRouter text streaming enforces one final-provider slug and one usage row', async () => {
  const f = await fixture({ stream: true });
  try {
    await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
      JSON.stringify([
        ...allow,
        { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:direct'] },
      ]),
    ]);
    f.setFetcher(async (url, init) => {
      f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return textResponse('openai/gpt-fixture', 'OpenAI');
    });
    const response = await f.call('/api/v1/chat/completions', { ...requestBody(), stream: true });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /data: \[DONE\]/);
    assert.equal(f.contacts.length, 1);
    assert.equal(f.contacts[0]?.body.provider, undefined);
    const rows = (await f.db.query('SELECT attempt_id,record FROM usage_records')).rows as {
      attempt_id: string;
      record: { actualInferenceProviderId: string };
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.attempt_id, 'request-1/managed/1');
    assert.equal(rows[0]?.record.actualInferenceProviderId, 'router');
  } finally {
    await f.close();
  }
});

for (const [kind, action] of [
  ['attempt', undefined],
  [undefined, 'handoff'],
  [undefined, 'completed'],
] as const) {
  test(`owned stream mandatory ${kind ?? action} failure withholds usage and DONE`, async () => {
    const f = await fixture({ stream: true });
    try {
      let contacts = 0;
      f.setFetcher(async () => {
        contacts++;
        return textResponse();
      });
      f.failAudit(kind, action);
      const response = await f.call('/api/v1/chat/completions', { ...requestBody(), stream: true });
      const text = await response.text();
      assert.match(text, /hello/);
      assert.doesNotMatch(text, /\[DONE\]|prompt_tokens|PRIVATE/);
      assert.match(text, /error/);
      assert.equal(contacts, 1);
      const interruption = (
        await f.db.query("SELECT details FROM gateway_audit_events WHERE kind='stream-interrupted'")
      ).rows as { details: { upstreamCompleted: boolean } }[];
      assert.equal(interruption[0]?.details.upstreamCompleted, true);
      assert.ok(
        (
          await f.db.query(
            'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
          )
        ).rows.length > 0,
      );
    } finally {
      await f.close();
    }
  });
}

for (const resource of ['model:chat', 'provider:router', 'provider:router', 'default-deny']) {
  test(`owned stream ${resource} denial contacts no provider or secret`, async () => {
    const f = await fixture({ stream: true });
    try {
      const statements =
        resource === 'default-deny'
          ? []
          : [
              ...allow,
              { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:direct'] },
              { effect: 'Deny', actions: ['llm:*'], resources: [resource] },
            ];
      await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
        JSON.stringify(statements),
      ]);
      const response = await f.call('/v1/chat/completions', { ...requestBody(), stream: true });
      assert.equal(response.status, 403);
      assert.deepEqual(f.contacts, []);
      assert.deepEqual(f.secrets, []);
      assert.equal(
        (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
        0,
      );
    } finally {
      await f.close();
    }
  });
}

test('owned stream malformed response after delta stays unknown without fallback', async () => {
  const f = await fixture({ stream: true });
  try {
    let contacts = 0;
    const valid = await textResponse().text();
    f.setFetcher(async () => {
      contacts++;
      return new Response(`${valid.slice(0, valid.indexOf('\n\n') + 2)}data: INVALID\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const response = await f.call('/api/v1/chat/completions', { ...requestBody(), stream: true });
    const text = await response.text();
    assert.match(text, /hello/);
    assert.doesNotMatch(text, /\[DONE\]|prompt_tokens|INVALID/);
    assert.equal(contacts, 1);
    const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
      record: { outcome: string; latencyMs: unknown; actualInferenceProviderId: unknown };
    }[];
    assert.equal(rows[0]?.record.outcome, 'unknown');
    assert.equal(rows[0]?.record.latencyMs, null);
    assert.equal(rows[0]?.record.actualInferenceProviderId, null);
  } finally {
    await f.close();
  }
});

test('owned streaming cancellation after delivered delta retains unknown and aborts upstream', {
  timeout: 15000,
}, async () => {
  const f = await fixture({ stream: true });
  let upstreamCancelled = false;
  try {
    let contacts = 0;
    const valid = await textResponse().text();
    f.setFetcher(async () => {
      contacts++;
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(valid.slice(0, valid.indexOf('\n\n') + 2)));
          },
          cancel() {
            upstreamCancelled = true;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const cancellation = new AbortController();
    const response = await f.call(
      '/v1/chat/completions',
      { ...requestBody(), stream: true },
      cancellation.signal,
    );
    const reader = response.body?.getReader();
    assert.ok(reader);
    assert.match(new TextDecoder().decode((await reader.read()).value), /hello/);
    cancellation.abort();
    await reader.cancel().catch(() => {});
    for (
      let i = 0;
      i < 100 && !(await f.db.query('SELECT record FROM usage_records')).rows.length;
      i++
    )
      await delay(10);
    const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
      record: { outcome: string };
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.record.outcome, 'unknown');
    assert.equal(contacts, 1);
    assert.equal(upstreamCancelled, true);
  } finally {
    await f.close();
  }
});

// Explicit installed-client gate; default CI does not acquire a global application.
for (const base of ['/v1', '/api/v1'])
  for (const router of [false, true])
    for (const mode of [
      'text',
      'default-deny',
      'model-deny',
      'transport-deny',
      'final-deny',
      'completion-audit',
    ] as const)
      test(`owned OpenCode ${mode} ${base} router=${router}`, {
        skip: !process.env.IAMROUTER_OPENCODE,
        timeout: 90000,
      }, async () => {
        const executable = process.env.IAMROUTER_OPENCODE;
        assert.ok(executable);
        const f = await fixture({ stream: true });
        const root = await realpath(await mkdtemp('/tmp/og-owned-opencode-'));
        const paths: string[] = [];
        f.server.on('request', (request) => paths.push(`${request.method} ${request.url}`));
        try {
          const env = openCodeEnvironment(root, f.issued.token);
          assert.equal(
            (await runBoundedProcess(executable, ['--version'], root, env)).trim(),
            OPENCODE_VERSION,
          );
          await runBoundedProcess('git', ['init', '--quiet'], root, env);
          await f.publish({
            ...f.configuration,
            routes: f.configuration.routes.map((r) => ({
              ...r,
              candidates: r.candidates.filter(
                (c) => (c.transportProviderId === 'router') === router,
              ),
            })),
          });
          f.updateApproval((a) => {
            for (const entry of a.entries as Record<string, unknown>[]) {
              entry.maxInputBytes = 131072;
              entry.maxMessages = 32;
              entry.maxOutputTokens = 1000;
            }
          });
          f.setFetcher(async (url, init) => {
            assert.equal(
              String(url),
              router
                ? 'https://api.openai.com/v1/chat/completions'
                : 'https://api.openai.com/v1/chat/completions',
            );
            f.contacts.push({
              url: String(url),
              body: JSON.parse(String(init?.body)) as Record<string, unknown>,
            });
            assert.equal(f.contacts.length, 1, 'No client retry or auxiliary inference');
            return textResponse(
              router ? 'openai/gpt-fixture' : 'gpt-fixture',
              router ? 'OpenAI' : undefined,
            );
          });
          await writeFile(
            join(root, 'opencode.json'),
            JSON.stringify(openCodeConfig(`${f.origin}${base}`)),
          );
          const models = await runBoundedProcess(executable, ['models', 'iamrouter'], root, env);
          assert.ok(models.includes('iamrouter/chat'));
          assert.deepEqual(
            paths,
            [],
            'Configured listing must not be mistaken for gateway discovery',
          );
          assert.equal((await f.db.query('SELECT record FROM usage_records')).rows.length, 0);
          const discovery = await f.call(`${base}/models`);
          assert.equal(discovery.status, 200);
          const catalog = (await discovery.json()) as { data: { id: string }[] };
          assert.deepEqual(
            catalog.data.map((model) => model.id),
            ['chat'],
          );
          assert.equal((await f.db.query('SELECT * FROM routing_reservations')).rows.length, 0);
          if (mode.endsWith('-deny')) {
            const resource =
              mode === 'model-deny'
                ? 'model:chat'
                : mode === 'transport-deny'
                  ? `provider:${router ? 'router' : 'direct'}`
                  : `provider:${router ? 'router' : 'direct'}`;
            await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
              JSON.stringify(
                mode === 'default-deny'
                  ? []
                  : [...allow, { effect: 'Deny', actions: ['llm:*'], resources: [resource] }],
              ),
            ]);
          }
          if (mode === 'completion-audit') f.failAudit(undefined, 'completed');
          const result = await runBoundedProcessResult(
            executable,
            [
              'run',
              '--pure',
              '--format',
              'json',
              '--model',
              'iamrouter/chat',
              '--title',
              'Owned offline fixture',
              'Reply hello',
            ],
            root,
            env,
          );
          const events = result.output
            .trim()
            .split('\n')
            .map(
              (line) =>
                JSON.parse(line) as {
                  type: string;
                  part?: { text?: string; reason?: string };
                  error?: { data?: { statusCode?: number } };
                },
            );
          assert.deepEqual(paths, [`GET ${base}/models`, `POST ${base}/chat/completions`]);
          const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
            record: { outcome: string };
          }[];
          if (mode.endsWith('-deny')) {
            assert.equal(result.code, 1);
            assert.ok(events.some((e) => e.type === 'error' && e.error?.data?.statusCode === 403));
            assert.ok(!events.some((e) => e.type === 'step_finish' && e.part?.reason === 'stop'));
            assert.equal(f.contacts.length, 0);
            assert.equal(f.secrets.length, 0);
            assert.equal(rows.length, 0);
          } else if (mode === 'completion-audit') {
            assert.ok(events.some((e) => e.type === 'error'));
            assert.ok(!events.some((e) => e.type === 'step_finish' && e.part?.reason === 'stop'));
            assert.equal(f.contacts.length, 1);
            assert.equal(rows.length, 1);
            assert.ok(
              (
                await f.db.query(
                  'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL AND debit IS NULL',
                )
              ).rows.length > 0,
            );
          } else {
            assert.equal(result.code, 0);
            assert.ok(events.some((e) => e.type === 'text' && e.part?.text === 'hello'));
            assert.ok(events.some((e) => e.type === 'step_finish' && e.part?.reason === 'stop'));
            assert.equal(f.contacts.length, 1);
            assert.equal(rows.length, 1);
            assert.equal(rows[0]?.record.outcome, 'succeeded');
            assert.equal(
              (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
              1,
            );
          }
          const operational = JSON.stringify([
            (await f.db.query('SELECT * FROM gateway_audit_events')).rows,
            rows,
          ]);
          assert.ok(!operational.includes(f.issued.token));
          assert.doesNotMatch(operational, /Reply hello|hello|PRIVATE|secret:/);
        } finally {
          await f.close();
          await rm(root, { recursive: true, force: true });
        }
      });

test('THE-263: owned streaming handler fails over on verified direct OpenAI 404 and stops on duplicate-key 404', async () => {
  // 1. Verified direct OpenAI 404 before SSE fails over cleanly to backup without possibleDuplicate
  const okFixture = await fixture({ stream: true });
  try {
    okFixture.setFetcher(async (url, init) => {
      okFixture.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      if (okFixture.contacts.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              code: 'model_not_found',
              message: 'missing',
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        );
      }
      return textResponse('openai/gpt-fixture', 'OpenAI');
    });
    const res = await okFixture.call('/api/v1/chat/completions', {
      model: 'chat',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(res.status, 200);
    const sse = await res.text();
    assert.match(sse, /data: \[DONE\]/u);
    assert.equal(okFixture.contacts.length, 2);
    const usageRows = (await okFixture.db.query('SELECT record FROM usage_records')).rows as {
      record: { possiblyBilled: boolean; possibleDuplicate: boolean };
    }[];
    assert.equal(usageRows.length, 2);
    assert.equal(usageRows[0]?.record.possiblyBilled, false);
    assert.equal(usageRows[1]?.record.possibleDuplicate, false);
  } finally {
    await okFixture.close();
  }

  // 2. Duplicate-key 404 on direct OpenAI stream stops immediately without contacting backup
  const stopFixture = await fixture({ stream: true });
  try {
    stopFixture.setFetcher(async (url, init) => {
      stopFixture.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(
        '{"error":{"type":"invalid_request_error","code":"server_error","code":"model_not_found"}}',
        { status: 404, headers: { 'content-type': 'application/json' } },
      );
    });
    const res = await stopFixture.call('/api/v1/chat/completions', {
      model: 'chat',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(res.status, 502);
    assert.equal(stopFixture.contacts.length, 1);
  } finally {
    await stopFixture.close();
  }
});
