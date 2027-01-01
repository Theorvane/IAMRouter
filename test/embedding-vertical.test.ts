import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createChatHandler } from '../src/gateway/chat-handler.ts';

test('account disable during DNS closes custody/contact and account quota denial returns 429', async () => {
  const f = await selfServiceFixture();
  try {
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    const configuration = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await configuration.writeModel(actor, { accountId: 'openai', enabled: true });
    await configuration.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['openai'],
      maxAttempts: 1,
      totalTimeoutMs: 2000,
      liabilityCeilingUsd: '0.1',
    });
    const principal = await f.principal('user:account-race', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
      [principal.id],
    );
    let calls = 0,
      dnsResolved = false;
    let strict = true;
    const guarded = createEmbeddingRuntime({
      configuration,
      connection: f.connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      guardrailEgress: {
        orgId: 'org',
        policyStore: {
          loadScopes: async () => [
            {
              scopeKind: 'key',
              scopeId: principal.credentialId,
              version: 1,
              generation: 1,
              requireZdr: strict,
              dailyTokens: 1,
            },
          ],
        },
        evidenceStore: { loadAttestations: async () => [] },
      },
      resolveHost: async () => {
        dnsResolved = true;
        return [];
      },
    });
    assert.equal(
      (
        await guarded.invoke({
          principal,
          requestId: 'embedding-zdr',
          body: { model: 'embedding/default', input: 'private' },
          signal: new AbortController().signal,
        })
      ).status,
      403,
    );
    assert.equal(dnsResolved, false);
    strict = false;
    await f.exec(
      await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
    );
    for (const [id, zdr, status] of [
      ['flag', true, 403],
      ['malformed', 'true', 400],
      ['over-budget', false, 429],
    ] as const) {
      const result = await guarded.invoke({
        principal,
        requestId: id,
        body: { model: 'embedding/default', input: 'private', provider: { zdr } },
        signal: new AbortController().signal,
      });
      assert.equal(result.status, status);
      assert.equal(dnsResolved, false);
      assert.doesNotMatch(await result.text(), /private/);
    }
    const runtime = createEmbeddingRuntime({
      configuration,
      connection: f.connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {
        if (dnsResolved)
          await f.connection.query(
            "UPDATE management_provider_accounts SET enabled=false WHERE account_id='openai'",
            [],
          );
      },
      resolveHost: async () => {
        dnsResolved = true;
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: syntheticUpstream(() => {
        calls++;
        return {
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: Array(1536).fill(0) }],
          }),
        };
      }),
    });
    const invoke = () =>
      runtime.invoke({
        principal,
        requestId: 'account-race',
        body: { model: 'embedding/default', input: 'hello' },
        signal: new AbortController().signal,
      });
    assert.equal((await invoke()).status, 503);
    assert.equal(calls, 0);
    dnsResolved = false;
    await f.connection.query(
      "UPDATE management_provider_accounts SET enabled=true,quota_unit='RPM',quota_limit=1,quota_reset_policy='rolling_1m' WHERE account_id='openai'",
      [],
    );
    const result = await runtime.invoke({
      principal,
      requestId: 'quota-denied',
      body: { model: 'embedding/default', input: 'hello' },
      signal: new AbortController().signal,
    });
    assert.equal(result.status, 429);
    assert.equal(calls, 0);
  } finally {
    await f.close();
  }
});

import { createEmbeddingConfiguration } from '../src/gateway/embedding-configuration.ts';
import { createEmbeddingRuntime } from '../src/gateway/embedding-runtime.ts';
import {
  captureEmbeddingInput,
  decodeEmbeddingOutput,
  embeddingExecutionEligibility,
} from '../src/providers/openai-embeddings.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

test('embedding protocol bounds one model/dimension without broadening chat eligibility', () => {
  const request = captureEmbeddingInput({ model: 'embedding/default', input: 'hello' });
  assert.deepEqual(JSON.parse(request.wire), {
    model: 'text-embedding-3-small',
    input: ['hello'],
    dimensions: 1536,
    encoding_format: 'float',
  });
  for (const body of [
    { model: 'embedding/default', input: [] },
    { model: 'embedding/default', input: [1] },
    { model: 'embedding/default', input: 'x', dimensions: 768 },
    { model: 'embedding/default', input: 'x', encoding_format: 'base64' },
    { model: 'embedding/default', input: 'x', stream: true },
    { model: 'embedding/default', input: 'x'.repeat(8193) },
    { model: 'embedding/default', input: 'x', endpoint: 'https://evil.example' },
  ])
    assert.throws(() => captureEmbeddingInput(body));
  const response = {
    model: 'text-embedding-3-small',
    data: [{ index: 0, embedding: Array(1536).fill(0.25) }],
    usage: { prompt_tokens: 2, total_tokens: 2 },
  };
  assert.equal(
    decodeEmbeddingOutput(request, Buffer.from(JSON.stringify(response))).data[0]?.embedding.length,
    1536,
  );
  assert.throws(() =>
    decodeEmbeddingOutput(request, Buffer.from(JSON.stringify({ ...response, model: 'other' }))),
  );
  assert.throws(() =>
    decodeEmbeddingOutput(
      request,
      Buffer.from(JSON.stringify({ ...response, data: [{ index: 0, embedding: [1] }] })),
    ),
  );
  assert.equal(embeddingExecutionEligibility(false, true).liveEndpoint, null);
  assert.equal(embeddingExecutionEligibility(true, false).routingEligibility, 'model_disabled');
  assert.equal(embeddingExecutionEligibility(true, true).liveEndpoint, '/v1/embeddings');
});

test('public embeddings path is default-off, opt-in shares authentication, and never routes old chat clients to embeddings', async () => {
  let authentication = 0,
    invocation = 0;
  const base = {
    newRequestId: () => 'request-embedding',
    authenticate: async (token: string) => {
      authentication++;
      return token === 'ok'
        ? {
            id: 'user:test',
            active: true,
            credentialId: 'credential',
            policyVersions: [],
            statements: [],
          }
        : undefined;
    },
    resolveRoute: async () => undefined,
    checkLimit: async () => false,
    resolveSecret: async () => undefined,
    writeAudit: async () => {},
    writeUsage: async () => {},
    invokeDirect: async () => ({}),
  };
  const request = (token = 'ok') =>
    new Request('http://localhost/v1/embeddings', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'embedding/default', input: 'hello' }),
    });
  assert.equal((await createChatHandler(base)(request())).status, 404);
  assert.equal(authentication, 0);
  const handler = createChatHandler({
    ...base,
    invokeEmbeddings: async () => {
      invocation++;
      return Response.json({ object: 'list' });
    },
  });
  assert.equal((await handler(request('bad'))).status, 401);
  assert.equal(invocation, 0);
  assert.equal((await handler(request())).status, 200);
  assert.equal(invocation, 1);
  const old = new Request('http://localhost/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'embedding/default',
      messages: [{ role: 'user', content: 'hello' }],
    }),
  });
  assert.notEqual((await handler(old)).status, 200);
  assert.equal(invocation, 1);
});

test('embedding opt-in runtime authenticates IAM, reserves before contact and never replays contacted failure', async () => {
  const f = await selfServiceFixture();
  try {
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    const configuration = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await configuration.writeModel(actor, { accountId: 'openai', enabled: true });
    await configuration.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['openai'],
      maxAttempts: 1,
      totalTimeoutMs: 500,
      liabilityCeilingUsd: '0.1',
    });
    let calls = 0,
      failure = false,
      missingUsage = false,
      hang = false,
      rejectUsage = false;
    const guarded: typeof f.connection = {
      query: f.connection.query,
      transaction: (callback) =>
        f.connection.transaction((tx) =>
          callback({
            exec: tx.exec,
            query: (sql, params) => {
              if (rejectUsage && sql.includes('INSERT INTO usage_records'))
                throw new Error('Synthetic usage storage failure');
              return tx.query(sql, params);
            },
          }),
        ),
    };
    const runtime = createEmbeddingRuntime({
      configuration,
      connection: guarded,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(({ options, body }) => {
        calls++;
        assert.equal(options.hostname, 'api.openai.com');
        assert.equal(options.path, '/v1/embeddings');
        assert.equal(JSON.parse(body).model, 'text-embedding-3-small');
        if (hang) return { hang: true };
        if (failure) return { status: 500, body: '{"error":"private text"}' };
        return {
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: Array(1536).fill(0.5) }],
            ...(missingUsage ? {} : { usage: { prompt_tokens: 2, total_tokens: 2 } }),
          }),
        };
      }),
    });
    const denied = await f.principal('user:denied', []);
    const result = await runtime.invoke({
      principal: denied,
      requestId: 'denied',
      body: { model: 'embedding/default', input: 'secret input' },
      signal: new AbortController().signal,
    });
    assert.equal(result.status, 403);
    assert.equal(calls, 0);
    const allowed = await f.principal('user:allowed', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    const noBudget = await runtime.invoke({
      principal: allowed,
      requestId: 'no-budget',
      body: { model: 'embedding/default', input: 'secret input' },
      signal: new AbortController().signal,
    });
    assert.equal(noBudget.status, 429);
    assert.equal(calls, 0);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
      [allowed.id],
    );
    const success = await runtime.invoke({
      principal: allowed,
      requestId: 'success',
      body: { model: 'embedding/default', input: 'private input' },
      signal: new AbortController().signal,
    });
    assert.equal(
      success.status,
      200,
      JSON.stringify({
        calls,
        audit: (await f.connection.query('SELECT kind,details FROM gateway_audit_events', [])).rows,
      }),
    );
    assert.equal(calls, 1);
    const json = (await success.json()) as { data: { embedding: number[] }[] };
    assert.equal(json.data[0]?.embedding.length, 1536);
    const stored = await f.connection.query(
      'SELECT record FROM usage_records WHERE request_id=$1',
      ['success'],
    );
    assert.equal(stored.rows.length, 1);
    assert.doesNotMatch(
      JSON.stringify(stored.rows),
      /private input|synthetic-provider-secret|embedding.*0\.5/u,
    );
    failure = true;
    const failed = await runtime.invoke({
      principal: allowed,
      requestId: 'failure',
      body: { model: 'embedding/default', input: 'private input' },
      signal: new AbortController().signal,
    });
    assert.equal(failed.status, 503);
    assert.equal(calls, 2);
    assert.doesNotMatch(
      await failed.text(),
      /private text|private input|synthetic-provider-secret/u,
    );
    failure = false;
    missingUsage = true;
    assert.equal(
      (
        await runtime.invoke({
          principal: allowed,
          requestId: 'missing',
          body: { model: 'embedding/default', input: 'private input' },
          signal: new AbortController().signal,
        })
      ).status,
      200,
    );
    const missing = await f.connection.query(
      'SELECT record FROM usage_records WHERE request_id=$1',
      ['missing'],
    );
    assert.match(JSON.stringify(missing.rows), /missing/u);
    hang = true;
    const started = Date.now();
    assert.equal(
      (
        await runtime.invoke({
          principal: allowed,
          requestId: 'timeout',
          body: { model: 'embedding/default', input: 'private input' },
          signal: new AbortController().signal,
        })
      ).status,
      503,
    );
    assert.ok(Date.now() - started < 3000);
    hang = false;
    missingUsage = false;
    rejectUsage = true;
    const priorCalls = calls;
    const accounting = await runtime.invoke({
      principal: allowed,
      requestId: 'accounting-failure',
      body: { model: 'embedding/default', input: 'private input' },
      signal: new AbortController().signal,
    });
    assert.equal(
      accounting.status,
      503,
      'provider success is not acknowledged without durable usage',
    );
    assert.equal(calls, priorCalls + 1);
    assert.equal(
      (
        await f.connection.query('SELECT record FROM usage_records WHERE request_id=$1', [
          'accounting-failure',
        ])
      ).rows.length,
      0,
    );
    assert.equal(
      (
        await f.connection.query(
          'SELECT attempt_id FROM self_service_attempt_liabilities WHERE request_id=$1',
          ['accounting-failure'],
        )
      ).rows.length,
      1,
      'started liability remains recoverable',
    );
  } finally {
    await f.close();
  }
});

test('embedding configuration is default-off and isolated; Models activation never edits Routing', async () => {
  const f = await selfServiceFixture();
  try {
    const off = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
    });
    assert.deepEqual(await off.read(), { available: false, models: [], routing: null });
    await assert.rejects(off.writeModel(actor, { accountId: 'openai', enabled: true }));
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    const service = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await service.writeModel(actor, { accountId: 'openai', enabled: true });
    const state = await service.read();
    assert.equal(state.models[0]?.execution.liveEndpoint, '/v1/embeddings');
    assert.deepEqual(state.routing?.candidates, []);
    await service.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['openai'],
      maxAttempts: 2,
      totalTimeoutMs: 5000,
      liabilityCeilingUsd: '0.1',
    });
    await service.writeModel(actor, { accountId: 'openai', enabled: false });
    assert.deepEqual((await service.read()).routing?.candidates, ['openai']);
    const changes = await f.connection.query(
      "SELECT operation,resource_id FROM self_service_management_audit WHERE operation LIKE 'embeddings:%' ORDER BY event_id",
      [],
    );
    assert.deepEqual(changes.rows, [
      { operation: 'embeddings:model:activate', resource_id: 'embedding/openai' },
      { operation: 'embeddings:routing:save', resource_id: 'embedding/default' },
      { operation: 'embeddings:model:deactivate', resource_id: 'embedding/openai' },
    ]);
    assert.deepEqual(await f.service.listModels(), []);
    assert.deepEqual((await f.service.listRouters()).routers, []);
    await assert.rejects(
      service.writeModel(actor, {
        accountId: 'openai',
        enabled: true,
        execution: { liveEndpoint: '/v1/embeddings' },
      }),
    );
    await f.addAccount({ accountId: 'custom' });
    await assert.rejects(service.writeModel(actor, { accountId: 'custom', enabled: true }));
    await f.connection.query('DELETE FROM self_service_embedding_routing', []);
    await assert.rejects(service.writeModel(actor, { accountId: 'custom', enabled: false }));
    assert.equal(
      (
        await f.connection.query(
          "SELECT account_id FROM self_service_embedding_models WHERE account_id='custom'",
          [],
        )
      ).rows.length,
      0,
      'missing inventory lock must not commit a binding',
    );
  } finally {
    await f.close();
  }
});

test('identical embedding model fallback is precontact-only, and provider denial prevents its contact', async () => {
  const f = await selfServiceFixture();
  try {
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    const configuration = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    for (const accountId of ['first', 'second']) {
      await f.addAccount({ accountId, providerKind: 'openai', origin: 'https://api.openai.com' });
      await configuration.writeModel(actor, { accountId, enabled: true });
    }
    await configuration.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['first', 'second'],
      maxAttempts: 2,
      totalTimeoutMs: 2000,
      liabilityCeilingUsd: '0.1',
    });
    const principal = await f.principal('user:fallback', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
      [principal.id],
    );
    let resolutions = 0,
      calls = 0,
      failAfterContact = false;
    const runtime = createEmbeddingRuntime({
      configuration,
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      assertPrincipal: async () => {},
      resolveHost: async () => {
        if (++resolutions === 1) throw new Error('synthetic DNS failure');
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: syntheticUpstream(() => {
        calls++;
        return failAfterContact
          ? { status: 500, body: 'private' }
          : {
              body: JSON.stringify({
                model: 'text-embedding-3-small',
                data: [{ index: 0, embedding: Array(1536).fill(0) }],
              }),
            };
      }),
    });
    const result = await runtime.invoke({
      principal,
      requestId: 'fallback',
      body: { model: 'embedding/default', input: 'hello' },
      signal: new AbortController().signal,
    });
    assert.equal(result.status, 200);
    assert.equal(calls, 1);
    const records = await f.connection.query(
      'SELECT record FROM usage_records WHERE request_id=$1 ORDER BY attempt_id',
      ['fallback'],
    );
    assert.equal(records.rows.length, 2);
    assert.match(JSON.stringify(records.rows[0]), /first/u);
    assert.match(JSON.stringify(records.rows[1]), /second/u);
    failAfterContact = true;
    assert.equal(
      (
        await runtime.invoke({
          principal,
          requestId: 'stop',
          body: { model: 'embedding/default', input: 'hello' },
          signal: new AbortController().signal,
        })
      ).status,
      503,
    );
    assert.equal(calls, 2, 'one contacted failure must not try the second account');
    const providerDenied = {
      ...principal,
      statements: [
        ...principal.statements,
        { effect: 'Deny' as const, actions: ['llm:UseProvider'], resources: ['provider:*'] },
      ],
    };
    assert.equal(
      (
        await runtime.invoke({
          principal: providerDenied,
          requestId: 'provider-denied',
          body: { model: 'embedding/default', input: 'hello' },
          signal: new AbortController().signal,
        })
      ).status,
      403,
    );
    assert.equal(calls, 2);
  } finally {
    await f.close();
  }
});

test('embedding account admission keeps exact OpenAI kind and pinned canonical origin through models.account', async () => {
  const f = await selfServiceFixture();
  try {
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    await f.addAccount({
      accountId: 'groq-exact',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
    });
    await f.addAccount({
      accountId: 'openai-pinned',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    await f.addAccount({
      accountId: 'openai-tampered',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    await f.connection.query(
      "UPDATE management_provider_accounts SET origin='https://evil.example.com' WHERE account_id='openai-tampered'",
      [],
    );
    const configuration = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await assert.rejects(
      configuration.requireAccount('groq-exact'),
      (error: unknown) => (error as { status?: number }).status === 400,
    );
    await assert.rejects(
      configuration.requireAccount('openai-tampered'),
      (error: unknown) => (error as { status?: number }).status === 400,
    );
    assert.equal(
      (await configuration.requireAccount('openai-pinned')).origin,
      'https://api.openai.com',
    );
    await assert.rejects(
      configuration.writeModel(actor, { accountId: 'groq-exact', enabled: true }),
      (error: unknown) => (error as { status?: number }).status === 400,
    );
  } finally {
    await f.close();
  }
});
