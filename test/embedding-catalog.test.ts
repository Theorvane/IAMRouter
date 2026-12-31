import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createChatHandler, type PublishedModel } from '../src/gateway/chat-handler.ts';
import { createEmbeddingConfiguration } from '../src/gateway/embedding-configuration.ts';
import { createEmbeddingRuntime } from '../src/gateway/embedding-runtime.ts';
import { createNodeRequestServer } from '../src/gateway/node-request-server.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

const principal = {
  id: 'user:embedding-catalog',
  active: true,
  credentialId: 'credential',
  policyVersions: [{ id: 'policy', version: 'v1' }],
  statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
};

function basePorts(overrides: Record<string, unknown> = {}) {
  return {
    newRequestId: () => 'request-embedding-catalog',
    authenticate: async () => principal,
    resolveRoute: async () => undefined,
    checkLimit: async () => false,
    resolveSecret: async () => undefined,
    writeAudit: async () => {},
    writeUsage: async () => {},
    invokeDirect: async () => ({}),
    ...overrides,
  };
}

function catalogModel(
  alias: string,
  output: readonly string[] | undefined = ['text'],
): PublishedModel {
  return {
    alias,
    created: 1,
    enabled: true,
    ...(output === undefined ? {} : { modalities: { output } }),
    routes: [
      {
        kind: 'managed',
        candidates: [
          {
            id: `candidate-${alias}`,
            kind: 'managed',
            providerId: 'provider',
            upstreamModelId: 'up',
          },
        ],
      },
    ],
  };
}

function catalogRequest(path = '/v1/embeddings/models', token = 'ok'): Request {
  return new Request(`http://localhost${path}`, {
    method: 'GET',
    ...(token === '' ? {} : { headers: { authorization: `Bearer ${token}` } }),
  });
}

async function embeddingFixture(options: { accountId?: string; origin?: string } = {}) {
  const f = await selfServiceFixture();
  await f.connection.transaction(async (tx) =>
    tx.exec(
      await readFile(
        new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
        'utf8',
      ),
    ),
  );
  const accountId = options.accountId ?? 'acct-secret-123';
  await f.addAccount({
    accountId,
    providerKind: 'openai',
    origin: options.origin ?? 'https://api.openai.com',
    credential: 'secret-key-value',
  });
  const configuration = createEmbeddingConfiguration({
    connection: f.connection,
    models: f.service,
    now: () => 1000,
    enabled: true,
  });
  await configuration.writeModel(actor, { accountId, enabled: true });
  await configuration.saveRouting(actor, {
    expectedGeneration: 0,
    candidates: [accountId],
    maxAttempts: 1,
    totalTimeoutMs: 2000,
    liabilityCeilingUsd: '0.1',
  });
  return { f, configuration, accountId };
}

test('GET /v1/embeddings/models is default-off with pre-auth 404 and no-store', async () => {
  for (const extra of [{}, { invokeEmbeddings: async () => Response.json({ object: 'list' }) }]) {
    let authenticated = 0;
    let audited = 0;
    const handler = createChatHandler(
      basePorts({
        authenticate: async () => {
          authenticated++;
          return principal;
        },
        writeAudit: async () => {
          audited++;
        },
        ...extra,
      }),
    );
    const response = await handler(catalogRequest());
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(authenticated, 0);
    assert.equal(audited, 0);
  }
});

test('GET /v1/embeddings/models authenticates before catalog lookup and fails closed on auth/audit faults', async () => {
  let queried = 0;
  const unauthenticated = createChatHandler(
    basePorts({
      authenticate: async () => undefined,
      listEmbeddingModels: async () => {
        queried++;
        return [];
      },
    }),
  );
  const audit: unknown[] = [];
  const denied = createChatHandler(
    basePorts({
      authenticate: async () => undefined,
      writeAudit: async (event: unknown) => {
        audit.push(event);
      },
      listEmbeddingModels: async () => {
        queried++;
        return [];
      },
    }),
  );
  for (const [token, expected] of [
    ['wrong', 401],
    ['', 401],
  ] as const) {
    const response = await (token === '' ? denied : unauthenticated)(
      catalogRequest(undefined, token),
    );
    assert.equal(response.status, expected);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(queried, 0);
  assert.deepEqual(audit, [{ kind: 'auth-denied', requestId: 'request-embedding-catalog' }]);

  const auditDown = createChatHandler(
    basePorts({
      writeAudit: async () => {
        throw new Error('private audit detail');
      },
      listEmbeddingModels: async () => [],
    }),
  );
  const failed = await auditDown(catalogRequest());
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(await failed.text(), /private audit detail/u);
});

test('embedding catalog returns only safe alias metadata, audits listing and never calls providers or usage', async () => {
  const { f, configuration, accountId } = await embeddingFixture();
  try {
    let upstream = 0;
    let dns = 0;
    const runtime = createEmbeddingRuntime({
      configuration,
      connection: f.connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      resolveHost: async () => {
        dns++;
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: () => {
        upstream++;
        throw new Error('provider must not be called');
      },
    });
    assert.equal(runtime.enabled, true);
    const authenticated = await f.principal('user:catalog-success', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    const audit: unknown[] = [];
    const handler = createChatHandler(
      basePorts({
        authenticate: async () => authenticated,
        writeAudit: async (event: unknown) => {
          audit.push(event);
        },
        listEmbeddingModels: (input: { principal: typeof authenticated; signal: AbortSignal }) =>
          runtime.listModels(input),
      }),
    );
    const response = await handler(catalogRequest());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const bodyText = await response.text();
    assert.deepEqual(JSON.parse(bodyText), {
      object: 'list',
      data: [{ id: 'embedding/default', object: 'model', created: 0, owned_by: 'iamrouter' }],
    });
    assert.doesNotMatch(
      bodyText,
      new RegExp(`${accountId}|secret-key-value|api\\.openai\\.com`, 'u'),
    );
    assert.equal(upstream, 0);
    assert.equal(dns, 0);
    assert.deepEqual(audit, [
      {
        kind: 'models-listed',
        requestId: 'request-embedding-catalog',
        count: 1,
        principalId: authenticated.id,
        credentialId: authenticated.credentialId,
        policyVersions: authenticated.policyVersions,
      },
    ]);
    assert.equal(
      (
        (await f.connection.query('SELECT count(*)::int AS count FROM usage_records', []))
          .rows[0] as { count?: number } | undefined
      )?.count,
      0,
    );
    assert.equal(
      (
        (
          await f.connection.query(
            'SELECT count(*)::int AS count FROM self_service_attempt_liabilities',
            [],
          )
        ).rows[0] as { count?: number } | undefined
      )?.count,
      0,
    );
  } finally {
    await f.close();
  }
});

test('embedding catalog is empty without authorized current bindings and rejects wrong origin or disabled binding', async () => {
  const { f, configuration, accountId } = await embeddingFixture();
  try {
    const runtime = createEmbeddingRuntime({
      configuration,
      connection: f.connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      resolveHost: async () => assert.fail('catalog listing must not resolve DNS'),
      httpsRequest: () => assert.fail('catalog listing must not contact upstream'),
    });
    const modelOnly = await f.principal('user:catalog-model-only', [
      { effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['model:embedding/default'] },
    ]);
    const providerDenied = await f.principal('user:catalog-provider-denied', [
      { effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['model:embedding/default'] },
      { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:other'] },
    ]);
    for (const caller of [modelOnly, providerDenied]) {
      assert.deepEqual(
        await runtime.listModels({ principal: caller, signal: new AbortController().signal }),
        [],
      );
    }
    const providedDeniedAudit: unknown[] = [];
    const handler = createChatHandler(
      basePorts({
        authenticate: async () => providerDenied,
        writeAudit: async (event: unknown) => {
          providedDeniedAudit.push(event);
        },
        listEmbeddingModels: (input: { principal: typeof providerDenied; signal: AbortSignal }) =>
          runtime.listModels(input),
      }),
    );
    const empty = await handler(catalogRequest());
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await empty.json(), { object: 'list', data: [] });
    assert.equal((providedDeniedAudit[0] as { count?: number }).count, 0);

    await f.connection.query(
      'UPDATE self_service_embedding_models SET enabled=false WHERE account_id=$1',
      [accountId],
    );
    const allowAll = await f.principal('user:catalog-disabled', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    assert.deepEqual(
      await runtime.listModels({ principal: allowAll, signal: new AbortController().signal }),
      [],
    );

    await f.connection.query(
      'UPDATE self_service_embedding_models SET enabled=true WHERE account_id=$1',
      [accountId],
    );
    await f.connection.query(
      "UPDATE management_provider_accounts SET origin='https://evil.example' WHERE account_id=$1",
      [accountId],
    );
    assert.deepEqual(
      await runtime.listModels({ principal: allowAll, signal: new AbortController().signal }),
      [],
    );
  } finally {
    await f.close();
  }
});

test('embedding catalog authority fault, malicious port output and audit failure fail closed', async () => {
  for (const scenario of ['authority', 'port-throw', 'extra-fields', 'alias-other'] as const) {
    const audit: unknown[] = [];
    const handler = createChatHandler(
      basePorts({
        writeAudit: async (event: unknown) => {
          audit.push(event);
        },
        listEmbeddingModels: async () => {
          if (scenario === 'authority')
            throw new Error('revoked credential or unavailable authority');
          if (scenario === 'port-throw') throw new Error('private provider detail');
          if (scenario === 'extra-fields')
            return [
              {
                id: 'embedding/default',
                object: 'model',
                created: 0,
                owned_by: 'iamrouter',
                accountId: 'acct-secret',
              },
            ];
          return [{ id: 'other/model', object: 'model', created: 0, owned_by: 'iamrouter' }];
        },
      }),
    );
    const response = await handler(catalogRequest());
    assert.equal(response.status, 503, scenario);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    assert.doesNotMatch(text, /acct-secret|private provider detail|revoked credential/u);
    assert.equal((audit[0] as { kind?: string }).kind, 'model-list-unavailable');
  }

  const successEntry = {
    id: 'embedding/default',
    object: 'model',
    created: 0,
    owned_by: 'iamrouter',
  };
  const auditDown = createChatHandler(
    basePorts({
      writeAudit: async () => {
        throw new Error('private audit failure');
      },
      listEmbeddingModels: async () => [successEntry],
    }),
  );
  const failed = await auditDown(catalogRequest());
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(await failed.text(), /private audit failure/u);
});

test('embedding catalog rejects changed created metadata and sparse list arrays before success audit', async () => {
  for (const value of [
    [{ id: 'embedding/default', object: 'model', created: 123, owned_by: 'iamrouter' }],
    Array(1),
  ]) {
    const audit: unknown[] = [];
    const handler = createChatHandler(
      basePorts({
        writeAudit: async (event: unknown) => {
          audit.push(event);
        },
        listEmbeddingModels: async () => value,
      }),
    );
    const response = await handler(catalogRequest());
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(
      audit.some((event) => (event as { kind?: string }).kind === 'models-listed'),
      false,
      'invalid catalog shape must never record a successful models-listed audit',
    );
    assert.equal((audit[0] as { kind?: string }).kind, 'model-list-unavailable');
    assert.doesNotMatch(await response.text(), /created|123|null/u);
  }
});

test('embedding catalog no-store holds across Node HTTP success and fallback responses', async () => {
  const server = createNodeRequestServer(async (request) => {
    if (new URL(request.url).pathname !== '/v1/embeddings/models') {
      return Response.json(
        { object: 'list', data: [] },
        { headers: { 'cache-control': 'public, max-age=3600' } },
      );
    }
    if (request.headers.get('x-fail') === 'throw') throw new Error('private node failure');
    return Response.json(
      { object: 'list', data: [] },
      { headers: { 'cache-control': 'public, max-age=3600' } },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const normal = await fetch(`${base}/v1/embeddings/models`);
    assert.equal(normal.status, 200);
    assert.equal(normal.headers.get('cache-control'), 'no-store');
    const fallback = await fetch(`${base}/v1/embeddings/models`, {
      headers: { 'x-fail': 'throw' },
    });
    assert.equal(fallback.status, 500);
    assert.equal(fallback.headers.get('cache-control'), 'no-store');
    const other = await fetch(`${base}/v1/embeddings/models-extra`);
    assert.equal(other.headers.get('cache-control'), 'public, max-age=3600');
    await other.body?.cancel();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('public chat GET /v1/models remains strictly chat-only and never calls Jev or inference', async () => {
  for (const output of [
    ['image'],
    ['audio'],
    ['video'],
    ['moderation'],
    ['unknown'],
    ['text', 'image'],
  ]) {
    let jev = 0;
    let invoked = 0;
    const audit: unknown[] = [];
    const handler = createChatHandler(
      basePorts({
        resolveRoute: async () => {
          invoked++;
          return undefined;
        },
        invokeDirect: async () => {
          invoked++;
          return {};
        },
        fetchJev: async () => {
          jev++;
          throw new Error('listing must not call Jev');
        },
        writeAudit: async (event: unknown) => {
          audit.push(event);
        },
        listPublishedModels: async () => [
          catalogModel('chat-ok'),
          catalogModel('non-chat', output),
        ],
      }),
    );
    const response = await handler(catalogRequest('/v1/models'));
    assert.equal(response.status, 200, output.join(','));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      object: 'list',
      data: [{ id: 'chat-ok', object: 'model', created: 1, owned_by: 'iamrouter' }],
    });
    assert.equal(jev, 0);
    assert.equal(invoked, 0);
    assert.equal((audit[0] as { count?: number }).count, 1);
  }
});

test('public chat catalog rejects reserved embedding alias collisions and chat routing refuses embedding/default', async () => {
  const collidedAudit: unknown[] = [];
  let jev = 0;
  let routeCalls = 0;
  const collided = createChatHandler(
    basePorts({
      listPublishedModels: async () => [catalogModel('chat-ok'), catalogModel('embedding/default')],
      resolveRoute: async () => {
        routeCalls++;
        return undefined;
      },
      fetchJev: async () => {
        jev++;
        throw new Error('unexpected Jev');
      },
      writeAudit: async (event: unknown) => {
        collidedAudit.push(event);
      },
    }),
  );
  const response = await collided(catalogRequest('/v1/models'));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((collidedAudit[0] as { kind?: string }).kind, 'model-list-unavailable');

  const chatAudit: unknown[] = [];
  const chatHandler = createChatHandler(
    basePorts({
      resolveRoute: async () => {
        routeCalls++;
        return {
          version: 'v1',
          candidates: [
            { id: 'one', kind: 'managed' as const, upstreamModelId: 'gpt', providerId: 'provider' },
          ],
          jev: { credentialRef: 'secret/jev', minimumConfidence: 0.6, sendPrompt: false },
        };
      },
      fetchJev: async () => {
        jev++;
        throw new Error('embedding alias must not reach Jev');
      },
      writeAudit: async (event: unknown) => {
        chatAudit.push(event);
      },
    }),
  );
  const chat = await chatHandler(
    new Request('http://localhost/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'embedding/default',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    }),
  );
  assert.equal(chat.status, 404);
  assert.equal(routeCalls, 0);
  assert.equal(jev, 0);
  assert.deepEqual(chatAudit, [
    {
      kind: 'request-denied',
      requestId: 'request-embedding-catalog',
      reason: 'unknown-model',
      modelAlias: 'embedding/default',
      principalId: principal.id,
      credentialId: principal.credentialId,
      policyVersions: principal.policyVersions,
    },
  ]);
});

test('chat resolution and listing reserve embedding/default while the separate embedding catalog stays untouched', async () => {
  const { f, configuration } = await embeddingFixture();
  try {
    await f.addAccount({ accountId: 'chat-account' });
    for (const alias of ['embedding/default', 'chat-ok']) {
      await f.connection.query(
        'INSERT INTO self_service_registered_models(model_id, account_id, definition, updated_at_ms) VALUES($1,$2,$3::jsonb,1000)',
        [
          alias,
          'chat-account',
          JSON.stringify({
            id: alias,
            accountId: 'chat-account',
            upstreamModelId: 'meta/llama-3.3-70b-instruct',
            basePath: '/v1',
            enabled: true,
            capabilities: ['text'],
            maxInputTokens: 32768,
            maxOutputTokens: 4096,
            liabilityCeilingUsd: '1',
            timeoutMs: 30000,
          }),
        ],
      );
    }
    const collisionPrincipal = await f.principal('user:embedding-alias-collision', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(() => ({ body: '{}' })),
    });
    await assert.rejects(
      runtime.resolveRoute('embedding/default', collisionPrincipal),
      (error: unknown) => (error as { status?: number }).status === 503,
    );
    await assert.rejects(
      runtime.listPublishedModels(collisionPrincipal),
      (error: unknown) => (error as { status?: number }).status === 503,
    );
    const embedding = createEmbeddingRuntime({
      configuration,
      connection: f.connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      resolveHost: async () => assert.fail('embedding catalog must not resolve DNS'),
      httpsRequest: () => assert.fail('embedding catalog must not contact upstream'),
    });
    assert.deepEqual(
      await embedding.listModels({
        principal: collisionPrincipal,
        signal: new AbortController().signal,
      }),
      [{ id: 'embedding/default', object: 'model', created: 0, owned_by: 'iamrouter' }],
    );
  } finally {
    await f.close();
  }
});
