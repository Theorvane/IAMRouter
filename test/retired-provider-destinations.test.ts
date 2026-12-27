import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fetchOfficialSchema } from '../scripts/openrouter-schema.ts';
import { normalizeJevEndpointUrl } from '../src/gateway/builtin-management-jev-config.ts';
import {
  parseProviderAccountWriteAction,
  projectRedactedProviderAccount,
} from '../src/gateway/builtin-management-provider-accounts.ts';
import { createChatHandler } from '../src/gateway/chat-handler.ts';
import { createEmbeddingConfiguration } from '../src/gateway/embedding-configuration.ts';
import { parseRuntimeApproval } from '../src/gateway/owned-runtime-approval.ts';
import { createPostgresBuiltinProviderAccountsPort } from '../src/gateway/postgres-builtin-provider-accounts.ts';
import { createPostgresOwnedModelCatalog } from '../src/gateway/postgres-owned-model-catalog.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { capturePublicEndpointTarget } from '../src/providers/administrator-endpoint-binding.ts';
import {
  isExecutableProviderDestination,
  isRetiredProviderKind,
} from '../src/providers/destination-policy.ts';
import { createOpenAiCompatibleProviderAdapter } from '../src/providers/free-tier-openai-compat.ts';
import { createOpenRouterChatInvoker } from '../src/providers/openrouter-chat.ts';
import { createOpenRouterFunctionStreamInvoker } from '../src/providers/openrouter-function-stream.ts';
import { createOpenRouterTextStreamInvoker } from '../src/providers/openrouter-stream.ts';
import { listProviderCatalog } from '../src/providers/provider-catalog.ts';
import { resolvePublicEndpoint } from '../src/providers/public-endpoint-network.ts';
import { listRequest, selfServiceDialect } from '../src/providers/self-service-dialect.ts';
import { invokeDelegatedRoute } from '../src/routing/invoke-delegated-route.ts';
import { invokeOwnedRoute, type OwnedCandidate } from '../src/routing/owned-route.ts';
import {
  createValidatedJevTransport,
  executeJevConnectionTest,
} from '../src/routing/sanhouse-choice.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

const blocked = [
  'https://openrouter.ai',
  'https://api.openrouter.ai',
  'https://OPENROUTER.AI.',
  'https://openrouter.ai..',
  'https://%6fpenrouter.ai',
];
const request = { model: 'saved', messages: [{ role: 'user' as const, content: 'fixture' }] };
const attempt = { upstreamModelId: 'vendor/model', authorizedProviderSlugs: ['provider'] };

test('active catalog and new account admissions exclude retired kinds while legacy reads survive', () => {
  assert.ok(!listProviderCatalog().some((p) => p.kind === 'openrouter'));
  for (const origin of blocked) {
    assert.equal(
      parseProviderAccountWriteAction({
        action: 'create',
        accountId: 'new',
        providerKind: 'custom',
        label: 'custom',
        origin,
        enabled: true,
        credential: 'synthetic',
      }),
      undefined,
    );
  }
  assert.equal(
    parseProviderAccountWriteAction({
      action: 'create',
      accountId: 'new',
      providerKind: 'openrouter',
      label: 'retired',
      origin: blocked[0],
      enabled: true,
      credential: 'synthetic',
    }),
    undefined,
  );
  const row = {
    accountId: 'legacy',
    providerKind: 'openrouter',
    label: 'saved',
    origin: 'https://openrouter.ai',
    enabled: true,
    credentialConfigured: true,
    credentialKeyVersion: 'v1',
    credentialUpdatedAtMs: 1,
    updatedAtMs: 1,
  };
  const before = structuredClone(row);
  const read = projectRedactedProviderAccount(row);
  assert.equal(read.providerKind, 'openrouter');
  assert.equal(read.enabled, true);
  assert.equal(read.quotaLimit, 50);
  assert.deepEqual(row, before);
  assert.equal(selfServiceDialect('openrouter'), undefined);
  assert.equal(listRequest('openrouter', '/api/v1', 'synthetic'), undefined);
});

test('generic adapter denies retired aliases and known custom origins before secrets, DNS or fetch', async () => {
  const calls: string[] = [];
  for (const origin of blocked) {
    assert.throws(() =>
      createOpenAiCompatibleProviderAdapter({
        providerKind: 'custom',
        origin,
        credentialRef: 'saved',
        resolveSecret: async () => {
          calls.push('secret');
          return 'synthetic';
        },
        resolveHost: async () => {
          calls.push('dns');
          return [{ address: '8.8.8.8', family: 4 }];
        },
        fetcher: async () => {
          calls.push('fetch');
          return new Response('{}');
        },
      }),
    );
  }
  assert.deepEqual(calls, []);
  for (const kind of ['openrouter', 'OPENROUTER', 'open-router', 'open_router', ' OpenRouter ']) {
    assert.equal(isRetiredProviderKind(kind), true);
    assert.equal(isExecutableProviderDestination(kind, 'https://generic.example'), false);
  }
  for (const origin of [
    '',
    'not a URL',
    'http://generic.example',
    'https://user:password@generic.example',
  ]) {
    assert.equal(isExecutableProviderDestination('custom', origin), false);
  }
  for (const origin of [
    'https://notopenrouter.ai',
    'https://openrouter.ai.example',
    'https://generic.example',
  ]) {
    assert.doesNotThrow(() =>
      createOpenAiCompatibleProviderAdapter({
        providerKind: 'custom',
        origin,
        credentialRef: 'saved',
        resolveSecret: async () => 'synthetic',
        fetcher: async () => new Response('{}'),
      }),
    );
  }
});

test('pinned endpoint syntax and DNS boundary deny known origins without resolving', async () => {
  let dns = 0;
  for (const origin of blocked) {
    assert.throws(() => capturePublicEndpointTarget({ origin, path: '/v1/chat/completions' }));
    await assert.rejects(
      resolvePublicEndpoint(
        { origin, path: '/v1/chat/completions' },
        new AbortController().signal,
        async () => {
          dns++;
          return [{ address: '8.8.8.8', family: 4 }];
        },
      ),
    );
  }
  assert.equal(dns, 0);
});

test('unrelated generic transport executes without attribution headers or label-based host blocking', async () => {
  const urls: string[] = [];
  const adapter = createOpenAiCompatibleProviderAdapter({
    providerKind: 'custom',
    origin: 'https://openrouter.ai.example',
    credentialRef: 'synthetic',
    resolveSecret: async () => 'synthetic',
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    fetcher: async (url, init) => {
      urls.push(String(url));
      assert.equal(new Headers(init?.headers).has('x-title'), false);
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'openrouter-label',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'local fixture' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    },
  });
  const result = await adapter.invoke({
    modelAlias: 'local-alias',
    upstreamModelId: 'openrouter-label',
    messages: request.messages,
  });
  assert.equal(result.completion.model, 'local-alias');
  assert.deepEqual(urls, ['https://openrouter.ai.example/v1/chat/completions']);
});

test('configured decision transports reject known destinations before token, DNS and fetch', async () => {
  const calls: string[] = [];
  assert.equal(
    normalizeJevEndpointUrl('https://openrouter.ai/v1/decisions').origin,
    'https://openrouter.ai',
  );
  assert.throws(() =>
    createValidatedJevTransport({
      endpointUrl: 'https://openrouter.ai/v1/decisions',
      resolveSecret: async () => {
        calls.push('secret');
        return 'synthetic';
      },
      fetcher: async () => {
        calls.push('fetch');
        return new Response('{}');
      },
    }),
  );
  const result = await executeJevConnectionTest({
    endpointUrl: 'https://openrouter.ai/v1/decisions',
    token: 'synthetic',
    timeoutMs: 1000,
    resolveHost: async () => {
      calls.push('dns');
      return [{ address: '8.8.8.8', family: 4 }];
    },
    fetcher: async () => {
      calls.push('fetch');
      return new Response('{}');
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(calls, []);
});

test('legacy schema live-fetch entry is unavailable while offline pins remain readable', async () => {
  let fetches = 0;
  await assert.rejects(
    fetchOfficialSchema(async () => {
      fetches++;
      return new Response('{}');
    }),
  );
  assert.equal(fetches, 0);
});

test('legacy fixed-host nonstream/text/function invokers are inert before provider secrets and fetch', async () => {
  const calls: string[] = [];
  const ports = {
    credentialRef: 'saved',
    resolveSecret: async () => {
      calls.push('secret');
      return 'synthetic';
    },
    fetcher: async () => {
      calls.push('fetch');
      return new Response('{}');
    },
  };
  await assert.rejects(createOpenRouterChatInvoker(ports)(attempt, request));
  await assert.rejects(createOpenRouterTextStreamInvoker(ports)(attempt, request, () => {}));
  await assert.rejects(createOpenRouterFunctionStreamInvoker(ports)(attempt, request, () => {}));
  assert.deepEqual(calls, []);
});

test('legacy account/model/router metadata reads preserve every row and order while discovery is unavailable', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'retired' });
    await f.addAccount({ accountId: 'generic' });
    await f.exec(
      readFileSync(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'saved/retired', accountId: 'retired', upstreamModelId: 'vendor/one' },
        {
          id: 'saved/generic',
          accountId: 'generic',
          upstreamModelId: 'openrouter-label/is-not-a-destination',
        },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/mixed',
          strategy: 'priority',
          candidates: [
            { modelId: 'saved/retired', priority: 0, weight: 3 },
            { modelId: 'saved/generic', priority: 1, weight: 2 },
          ],
        },
      ],
    });
    await f.connection.query(
      "INSERT INTO self_service_model_metadata(account_id,upstream_model_id,primary_modality,classification_source,observed_at_ms) VALUES('retired','vendor/one','video','provider',1000)",
      [],
    );
    await f.connection.query(
      "INSERT INTO openrouter_provider_mappings(provider_id,upstream_model_id,provider_slug,enabled,verified) VALUES('retired','vendor/one','vendor',true,true)",
      [],
    );
    await f.connection.query(
      "UPDATE management_provider_accounts SET provider_kind='openrouter',origin='https://openrouter.ai' WHERE account_id='retired'",
      [],
    );
    const before = await f.connection.query(
      'SELECT * FROM management_provider_accounts ORDER BY account_id',
      [],
    );
    const modelsBefore = await f.service.listModels();
    const routersBefore = await f.service.listRouters();
    const metadataBefore = await f.connection.query(
      'SELECT * FROM self_service_model_metadata ORDER BY account_id,upstream_model_id',
      [],
    );
    const mappingsBefore = await f.connection.query(
      'SELECT * FROM openrouter_provider_mappings ORDER BY provider_id,upstream_model_id',
      [],
    );
    let dns = 0,
      contacts = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => {
        dns++;
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: syntheticUpstream(() => {
        contacts++;
        return { status: 200, body: '{"data":[]}' };
      }),
    });
    await assert.rejects(runtime.discover('retired'));
    await assert.rejects(f.service.synchronizeModels(actor, 'retired', [{ id: 'vendor/model' }]));
    const after = await f.connection.query(
      'SELECT * FROM management_provider_accounts ORDER BY account_id',
      [],
    );
    assert.deepEqual(after.rows, before.rows);
    assert.equal(dns, 0);
    assert.equal(contacts, 0);
    assert.equal(await f.service.account('retired'), undefined);
    await assert.rejects(
      createEmbeddingConfiguration({
        connection: f.connection,
        models: f.service,
        now: () => 1000,
        enabled: true,
      }).requireAccount('retired'),
    );
    const noCustody = createPostgresBuiltinProviderAccountsPort({
      connection: f.connection,
      wrappingKeyFile: '/nonexistent/synthetic-retired-custody',
      now: () => 1000,
    });
    assert.equal(
      (
        await noCustody.write(actor, {
          action: 'create',
          accountId: 'blocked-custom',
          providerKind: 'custom',
          origin: 'https://openrouter.ai',
          label: 'blocked',
          enabled: true,
          credential: 'synthetic',
        })
      ).status,
      'invalid',
    );
    assert.equal(
      (
        await noCustody.write(actor, {
          action: 'rotate-credential',
          accountId: 'retired',
          credential: 'synthetic-new',
        })
      ).status,
      'invalid',
    );
    assert.equal(
      (await noCustody.write(actor, { action: 'set-enabled', accountId: 'retired', enabled: true }))
        .status,
      'invalid',
    );
    assert.deepEqual(await f.service.listModels(), modelsBefore);
    assert.deepEqual(await f.service.listRouters(), routersBefore);
    assert.deepEqual(
      (
        await f.connection.query(
          'SELECT * FROM self_service_model_metadata ORDER BY account_id,upstream_model_id',
          [],
        )
      ).rows,
      metadataBefore.rows,
    );
    assert.deepEqual(
      (
        await f.connection.query(
          'SELECT * FROM openrouter_provider_mappings ORDER BY provider_id,upstream_model_id',
          [],
        )
      ).rows,
      mappingsBefore.rows,
    );
    assert.deepEqual(
      (
        await f.connection.query(
          'SELECT * FROM management_provider_accounts ORDER BY account_id',
          [],
        )
      ).rows,
      before.rows,
    );
    const principal = await f.principal('user:reader', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    const retiredRoute = await runtime.resolveRoute('saved/retired', principal);
    assert.equal(retiredRoute?.kind, 'owned');
    assert.equal(dns, 0);
    assert.equal(contacts, 0);
  } finally {
    await f.close();
  }
});

test('delegated core and both local HTTP/SSE aliases deny before mapping, limits, secrets or transport', async () => {
  const calls: string[] = [];
  const base = {
    principalId: 'user',
    credentialId: 'token',
    policyVersions: [],
    requestId: 'req',
    routeVersion: 'v1',
    modelAlias: 'saved',
    principalActive: true,
    statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
    candidates: [
      {
        id: 'slot',
        kind: 'delegated' as const,
        providerId: 'vendor',
        upstreamModelId: 'vendor/model',
      },
    ],
    credentialRef: 'retired-secret',
    request,
  };
  const result = await invokeDelegatedRoute({
    ...base,
    ports: {
      resolveVerifiedProviderSlug: async () => {
        calls.push('mapping');
        return 'vendor';
      },
      checkLimit: async () => {
        calls.push('limit');
        return true;
      },
      writeAudit: async () => {},
      writeUsage: async () => {
        calls.push('usage');
      },
      invokeOpenRouter: async () => {
        calls.push('invoke');
        return {};
      },
    },
  });
  assert.equal(result.status, 'denied');
  for (const path of ['/v1/chat/completions', '/api/v1/chat/completions'])
    for (const stream of [false, true]) {
      const handler = createChatHandler({
        newRequestId: () => 'req',
        authenticate: async () => ({
          id: 'user',
          active: true,
          credentialId: 'token',
          policyVersions: [],
          statements: base.statements,
        }),
        resolveRoute: async () => ({
          kind: 'delegated',
          version: 'v1',
          credentialRef: base.credentialRef,
          candidates: base.candidates,
        }),
        checkLimit: async () => {
          calls.push('limit');
          return true;
        },
        resolveSecret: async () => {
          calls.push('secret');
          return 'synthetic';
        },
        writeAudit: async () => {},
        writeUsage: async () => {},
        invokeDirect: async () => {
          calls.push('direct');
          return {};
        },
        invokeOpenRouter: async () => {
          calls.push('invoke');
          return {};
        },
        invokeOpenRouterTextStream: async () => {
          calls.push('stream');
          throw Error();
        },
      });
      const response = await handler(
        new Request(`https://gateway.example${path}`, {
          method: 'POST',
          headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
          body: JSON.stringify({ ...request, stream }),
        }),
      );
      assert.equal(response.status, 503);
    }
  assert.deepEqual(calls, []);
});

test('both local client bases keep generic labels executable while retired rows remain only in stored discovery input', async () => {
  const direct = {
    id: 'direct',
    kind: 'managed' as const,
    providerId: 'custom-account',
    upstreamModelId: 'openrouter-label',
  };
  const retired = {
    id: 'retired',
    kind: 'delegated' as const,
    providerId: 'vendor',
    upstreamModelId: 'vendor/model',
  };
  const catalog = [
    {
      alias: 'saved/retired',
      created: 0,
      enabled: true,
      routes: [{ kind: 'delegated' as const, candidates: [retired] }],
    },
    {
      alias: 'openrouter-label',
      created: 0,
      enabled: true,
      routes: [{ kind: 'managed' as const, candidates: [direct] }],
    },
  ];
  const original = structuredClone(catalog);
  let directCalls = 0,
    retiredCalls = 0;
  const handler = createChatHandler({
    newRequestId: () => 'fixture',
    authenticate: async () => ({
      id: 'user',
      credentialId: 'token',
      active: true,
      policyVersions: [],
      statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
    }),
    listPublishedModels: async () => catalog,
    resolveRoute: async () => ({ kind: 'managed' as const, version: 'v1', candidates: [direct] }),
    checkLimit: async () => true,
    resolveSecret: async () => {
      throw Error('Unexpected credential');
    },
    writeAudit: async () => {},
    writeUsage: async () => {},
    invokeDirect: async () => {
      directCalls++;
      return {
        id: 'fixture',
        object: 'chat.completion',
        created: 0,
        model: 'openrouter-label',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'fixture' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
    },
    invokeOpenRouter: async () => {
      retiredCalls++;
      throw Error('Unexpected retired provider');
    },
  });
  for (const base of ['/v1', '/api/v1']) {
    const listed = await handler(
      new Request(`https://gateway.example${base}/models`, {
        headers: { authorization: 'Bearer synthetic' },
      }),
    );
    assert.equal(listed.status, 200);
    assert.deepEqual(
      ((await listed.json()) as { data: { id: string }[] }).data.map((m) => m.id),
      ['openrouter-label'],
    );
    const response = await handler(
      new Request(`https://gateway.example${base}/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
        body: JSON.stringify({ ...request, model: 'openrouter-label' }),
      }),
    );
    assert.equal(response.status, 200);
  }
  assert.equal(directCalls, 2);
  assert.equal(retiredCalls, 0);
  assert.deepEqual(catalog, original);
});

test('retired route denial still preserves explicit IAM Deny on both client bases', async () => {
  const calls: string[] = [];
  const handler = createChatHandler({
    newRequestId: () => 'fixture',
    authenticate: async () => ({
      id: 'user',
      credentialId: 'token',
      active: true,
      policyVersions: [],
      statements: [{ effect: 'Deny' as const, actions: ['*'], resources: ['*'] }],
    }),
    resolveRoute: async () => ({
      kind: 'delegated' as const,
      version: 'v1',
      credentialRef: 'saved',
      candidates: [
        {
          id: 'retired',
          kind: 'delegated' as const,
          providerId: 'vendor',
          upstreamModelId: 'vendor/model',
        },
      ],
    }),
    checkLimit: async () => {
      calls.push('limit');
      return true;
    },
    resolveSecret: async () => {
      calls.push('secret');
      return 'synthetic';
    },
    writeAudit: async () => {},
    writeUsage: async () => {},
    invokeDirect: async () => {
      calls.push('direct');
      return {};
    },
    invokeOpenRouter: async () => {
      calls.push('retired');
      return {};
    },
  });
  for (const base of ['/v1', '/api/v1']) {
    const response = await handler(
      new Request(`https://gateway.example${base}/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
        body: JSON.stringify(request),
      }),
    );
    assert.equal(response.status, 403);
  }
  assert.deepEqual(calls, []);
});

test('ranking an unrelated disabled generic account retains its existing configuration-only behavior', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'future-generic' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'future-model', accountId: 'future-generic', upstreamModelId: 'future-model' },
      ],
    });
    assert.equal(
      (
        await f.accounts.write(actor, {
          action: 'set-enabled',
          accountId: 'future-generic',
          enabled: false,
        })
      ).status,
      'ok',
    );
    const saved = await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/future',
          strategy: 'priority',
          candidates: [{ modelId: 'future-model', priority: 0 }],
        },
      ],
    });
    assert.equal(saved.routers[0]?.candidates[0]?.modelId, 'future-model');
    assert.equal(await f.service.account('future-generic'), undefined);
  } finally {
    await f.close();
  }
});

test('owned mixed routing removes retired candidates before reservation without editing the ordered input', async () => {
  const retired: OwnedCandidate = {
    id: 'retired',
    registrationId: 'hub',
    providerId: 'vendor',
    upstreamModelId: 'vendor/model',
    providerSlug: 'vendor',
    priority: 0,
    capabilityEligible: true,
    healthy: true,
    quotaEligible: true,
  };
  const direct: OwnedCandidate = {
    ...retired,
    id: 'direct',
    registrationId: 'native',
    providerId: 'native',
    priority: 1,
  };
  delete (direct as { providerSlug?: string }).providerSlug;
  const candidates = [retired, direct];
  const before = structuredClone(candidates);
  const seen: string[][] = [];
  let retiredCalls = 0;
  const input = {
    principalId: 'user',
    credentialId: 'token',
    policyVersions: [],
    requestId: 'req',
    routeVersion: 'v1',
    modelAlias: 'saved',
    principalActive: true,
    statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
    candidates,
    registrations: [
      { id: 'hub', providerId: 'hub', kind: 'openrouter' as const, credentialRef: 'old' },
      { id: 'native', providerId: 'native', kind: 'direct' as const },
    ],
    ports: {
      now: () => 1000,
      reserve: async (r: { candidates: readonly OwnedCandidate[] }) => {
        seen.push(r.candidates.map((c) => c.id));
        return { complete: async () => {} };
      },
      writeAudit: async () => {},
      writeUsage: async () => {},
      invokeDirect: async () => 'local-compatible-result',
      invokeOpenRouter: async () => {
        retiredCalls++;
        return 'forbidden';
      },
    },
  };
  assert.equal((await invokeOwnedRoute(input)).status, 'invoked');
  assert.deepEqual(seen, [['direct']]);
  assert.equal(retiredCalls, 0);
  assert.deepEqual(candidates, before);
  seen.length = 0;
  assert.equal((await invokeOwnedRoute({ ...input, candidates: [retired] })).status, 'denied');
  assert.deepEqual(seen, []);
});

test('expired retired runtime evidence does not make an unrelated direct destination unavailable', async () => {
  const entry = {
    candidateId: 'direct',
    alias: 'saved',
    transportProviderId: 'direct',
    providerId: 'direct',
    upstreamModelId: 'model',
    providerSlug: null,
    origin: 'https://api.openai.com',
    registryVersion: 'v1',
    capability: 'nonstream-text-v1',
    maxInputBytes: 1024,
    maxMessages: 8,
    defaultOutputTokens: 8,
    maxOutputTokens: 16,
    liability: '1',
    currency: 'USD',
    attestationId: 'fixture',
    validUntil: 5000,
  };
  const approval = {
    schemaVersion: 1,
    version: 'v1',
    approvedAt: 0,
    validUntil: 5000,
    registry: {},
    healthPolicy: {
      version: 'v1',
      mode: 'passive',
      windowMs: 10000,
      freshnessMs: 8000,
      minimumSamples: 1,
      maxSamples: 10,
      maxFailurePermille: 0,
      pollIntervalMs: 1000,
      timeoutMs: 1000,
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
    },
    limitPolicyVersion: 'v1',
    executionLeaseMs: 1000,
    providerTimeoutMs: 1000,
    entries: [
      {
        ...entry,
        candidateId: 'retired',
        transportProviderId: 'retired',
        origin: 'https://openrouter.ai',
        validUntil: 0,
      },
      entry,
    ],
  };
  const before = structuredClone(approval);
  const parsed = parseRuntimeApproval(approval, 1000);
  assert.deepEqual(
    parsed.entries.map((e) => e.candidateId),
    ['direct'],
  );
  assert.deepEqual(approval, before);
  const directProvider = {
    id: 'direct',
    kind: 'openai',
    origin: 'https://api.openai.com',
    credentialRef: 'secret/direct',
  };
  const retiredProvider = {
    id: 'retired',
    kind: 'openrouter',
    origin: 'https://openrouter.ai',
    credentialRef: 'secret/retired',
  };
  const directCandidate = {
    id: 'direct',
    transportProviderId: 'direct',
    providerId: 'direct',
    upstreamModelId: 'model',
    providerSlug: null,
    priority: 1,
  };
  const retiredCandidate = {
    id: 'retired',
    transportProviderId: 'retired',
    providerId: 'vendor',
    upstreamModelId: 'vendor/model',
    providerSlug: 'vendor',
    priority: 0,
  };
  const configuration = {
    schemaVersion: 1,
    providers: [retiredProvider, directProvider],
    routes: [
      {
        id: 'route',
        alias: 'saved',
        strategy: 'priority',
        candidates: [retiredCandidate, directCandidate],
        research: { enabled: false, environment: 'research', sharePrompt: false },
      },
    ],
  };
  const original = structuredClone(configuration);
  const healthCalls: string[] = [];
  const catalog = createPostgresOwnedModelCatalog({
    connection: {
      query: async () => ({
        rows: [
          {
            revision_id: '1',
            generation: '1',
            schema_version: 1,
            configuration,
            registry_version: 'v1',
            created_at_ms: '1000',
          },
        ],
      }),
    },
    now: () => 1000,
    loadRuntimeApproval: async () => ({
      ...approval,
      registry: {
        version: 'v1',
        providers: [directProvider],
        mappings: [
          {
            alias: 'saved',
            transportProviderId: 'direct',
            providerId: 'direct',
            upstreamModelId: 'model',
            providerSlug: null,
            verified: true,
          },
        ],
      },
    }),
    readHealth: async (destination) => {
      healthCalls.push(destination.transportProviderId);
      return {
        destination,
        policyVersion: 'v1',
        healthy: true,
        reason: 'healthy',
        passiveObservedAt: 1000,
        statusObservedAt: null,
      };
    },
  });
  const principal = {
    id: 'reader',
    active: true,
    statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
  };
  const snapshot = await catalog.snapshot(principal);
  assert.ok(snapshot);
  assert.deepEqual(
    snapshot.configuration.routes[0]?.candidates.map((c) => c.id),
    ['retired', 'direct'],
  );
  const route = snapshot.configuration.routes[0];
  assert.ok(route);
  assert.deepEqual(
    (await catalog.destinations(snapshot, route, principal)).map((d) => d.candidate.id),
    ['direct'],
  );
  assert.deepEqual(healthCalls, ['direct']);
  assert.deepEqual(configuration, original);
});
