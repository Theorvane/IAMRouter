import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import {
  type ClientRequest,
  createServer,
  request as httpRequest,
  type IncomingMessage,
} from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import OpenAI from 'openai';
import { createNodeRequestServer } from '../src/gateway/node-request-server.ts';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import { createDurableReservations } from '../src/usage/durable-reservations.ts';

test('embedding invocation deadline bounds native database waits and fences late contact', {
  skip: !process.env.IAMROUTER_MIGRATION_TEST_SOCKET,
}, async (t) => {
  for (const stage of [
    'configuration',
    'account',
    'late-account',
    'never-account',
    'reservation',
    'admission',
    'finalization',
    'cleanup-stall',
    'cancel',
  ] as const)
    await t.test(stage, async () => {
      const f = await executionFixture();
      try {
        await f.db.exec(
          await readFile(
            new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
            'utf8',
          ),
        );
        await f.accounts.write(actor, {
          action: 'create',
          accountId: 'deadline-openai',
          providerKind: 'openai',
          origin: 'https://api.openai.com',
          label: 'Deadline',
          enabled: true,
          credential: 'synthetic-deadline-key',
        });
        await f.db.query(
          "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
          [f.principal.id],
        );
        let armed = false,
          delayed = false,
          accountReads = 0,
          calls = 0;
        const connection: typeof f.connection = {
          query: async (sql, params) => {
            if (
              armed &&
              stage === 'configuration' &&
              !delayed &&
              sql.includes('FROM self_service_embedding_models')
            ) {
              delayed = true;
              await f.connection.query('SELECT pg_sleep(1.2)', []);
            }
            return f.connection.query(sql, params);
          },
          transaction: (callback) =>
            f.connection.transaction((tx) =>
              callback({
                exec: tx.exec,
                query: async (sql, params) => {
                  if (
                    armed &&
                    !delayed &&
                    ((stage === 'configuration' &&
                      sql.includes('FROM self_service_embedding_models')) ||
                      (stage === 'reservation' &&
                        sql.includes('FROM reservation_principals') &&
                        sql.includes('FOR UPDATE')) ||
                      (stage === 'admission' && sql.includes('pg_advisory_xact_lock')) ||
                      ((stage === 'finalization' || stage === 'cleanup-stall') &&
                        sql.includes('INSERT INTO usage_records')))
                  ) {
                    delayed = true;
                    await tx.query(
                      stage === 'cleanup-stall' ? 'SELECT pg_sleep(3)' : 'SELECT pg_sleep(1.2)',
                      [],
                    );
                  }
                  return tx.query(sql, params);
                },
              }),
            ),
        };
        const models = {
          ...f.service,
          account: async (...args: Parameters<typeof f.service.account>) => {
            if (
              armed &&
              (stage === 'account' ||
                stage === 'cancel' ||
                stage === 'late-account' ||
                stage === 'never-account') &&
              ++accountReads === 4
            ) {
              delayed = true;
              if (stage === 'never-account')
                return new Promise<Awaited<ReturnType<typeof f.service.account>>>(() => {});
              if (stage === 'late-account') {
                await f.connection.query('SELECT pg_sleep(1.2)', []);
                return f.service.account(...args);
              }
              await (args[1] ?? f.connection).query('SELECT pg_sleep(1.2)', []);
            }
            return f.service.account(...args);
          },
        };
        const runtime = f.runtime({
          connection,
          models,
          embeddingsEnabled: true,
          httpsRequest: syntheticHttps(() => {
            calls++;
            return {
              status: 200,
              body: JSON.stringify({
                model: 'text-embedding-3-small',
                data: [{ index: 0, embedding: Array(1536).fill(0) }],
                usage: { prompt_tokens: 1, total_tokens: 1 },
              }),
            };
          }),
        });
        await runtime.embeddings.configuration.writeModel(actor, {
          accountId: 'deadline-openai',
          enabled: true,
        });
        await runtime.embeddings.configuration.saveRouting(actor, {
          expectedGeneration: 0,
          candidates: ['deadline-openai'],
          maxAttempts: 1,
          totalTimeoutMs: 500,
          liabilityCeilingUsd: '0.1',
        });
        let requestSerial = 0;
        const gateway = createPostgresOwnedChatHandler({
          connection: f.connection,
          now: () => 1000,
          newRequestId: () =>
            ++requestSerial === 1 ? `deadline-${stage}` : `deadline-${stage}-${requestSerial}`,
          bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
          resolveSecret: async () => undefined,
          loadRuntimeApproval: async () => undefined,
          readHealth: () => {
            throw new Error('legacy');
          },
          resolveEvidence: async () => undefined,
          selfServiceRuntime: runtime,
        });
        const tokens = createProxyTokenService({
          store: createPostgresProxyCredentialStore(f.connection),
          now: () => 1000,
        });
        const token = await tokens.issue({
          principalId: f.principal.id,
          actorId: f.principal.id,
          requestId: 'issue',
          expiresAt: 100000,
        });
        armed = true;
        const abort = new AbortController();
        const cancellation = stage === 'cancel' ? setTimeout(() => abort.abort(), 100) : undefined;
        const started = performance.now();
        const result = await gateway(
          new Request('https://gateway.example.com/v1/embeddings', {
            method: 'POST',
            headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ model: 'embedding/default', input: 'private deadline input' }),
            signal: abort.signal,
          }),
        );
        if (cancellation) clearTimeout(cancellation);
        const elapsed = performance.now() - started;
        assert.equal(result.status, 503);
        assert.ok(
          elapsed < (stage === 'cancel' ? 450 : 900),
          `${stage} exceeded deadline: ${elapsed} ms`,
        );
        assert.equal(delayed, true);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        assert.equal(
          calls,
          stage === 'finalization' || stage === 'cleanup-stall' ? 1 : 0,
          'late SQL must never cause later contact or replay',
        );
        const reservations = await f.connection.query(
          'SELECT owner_token FROM routing_reservations WHERE request_id=$1',
          [`deadline-${stage}`],
        );
        if (stage === 'cleanup-stall') {
          const pending = await createDurableReservations({
            connection: f.connection,
            now: () => 3000,
            resolveEvidence: async () => undefined,
          }).recover(f.principal.id);
          assert.deepEqual(
            pending,
            [`deadline-${stage}/managed/1`],
            'unsettled billing remains fenced and recoverable',
          );
          const closed = await f.connection.query(
            'SELECT owner_token FROM routing_reservations WHERE request_id=$1',
            [`deadline-${stage}`],
          );
          assert.ok(
            closed.rows.every((row) => (row as { owner_token: unknown }).owner_token === null),
          );
        } else
          assert.ok(
            reservations.rows.every(
              (row) => (row as { owner_token: unknown }).owner_token === null,
            ),
            'cleanup releases owned reservations',
          );
        const audit = await f.connection.query(
          'SELECT kind FROM gateway_audit_events WHERE request_id=$1',
          [`deadline-${stage}`],
        );
        assert.ok(audit.rows.length > 0);
        const usage = await f.connection.query(
          'SELECT record FROM usage_records WHERE request_id=$1',
          [`deadline-${stage}`],
        );
        if (
          stage === 'account' ||
          stage === 'cancel' ||
          stage === 'finalization' ||
          stage === 'late-account' ||
          stage === 'never-account'
        )
          assert.equal(usage.rows.length, 1, 'started attempts retain mandatory usage handoff');
        assert.doesNotMatch(
          JSON.stringify([...audit.rows, ...usage.rows]),
          /private deadline input|synthetic-deadline-key/u,
        );
        if (stage === 'never-account') {
          const again = () =>
            gateway(
              new Request('https://gateway.example.com/v1/embeddings', {
                method: 'POST',
                headers: {
                  authorization: `Bearer ${token.token}`,
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ model: 'embedding/default', input: 'recovered capacity' }),
              }),
            );
          for (let n = 0; n < 3; n++) {
            accountReads = 0;
            assert.equal((await again()).status, 503);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          assert.equal(calls, 0);
          armed = false;
          assert.equal(
            (await again()).status,
            200,
            'four abandoned account reads do not permanently consume runtime slots',
          );
          assert.equal(calls, 1);
        }
      } finally {
        await f.close();
      }
    });
});

test('legacy 129 embedding bindings remain manageable and new binding creation is bounded', async () => {
  const f = await executionFixture();
  try {
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
        'utf8',
      ),
    );
    for (let n = 0; n < 130; n++)
      await f.accounts.write(actor, {
        action: 'create',
        accountId: `binding-${n}`,
        providerKind: 'openai',
        origin: 'https://api.openai.com',
        label: `Binding ${n}`,
        enabled: true,
        credential: 'synthetic-binding-key',
      });
    await f.connection.query(
      "INSERT INTO self_service_embedding_models(account_id,enabled) SELECT account_id,false FROM management_provider_accounts WHERE account_id LIKE 'binding-%' AND account_id <> 'binding-129'",
      [],
    );
    const runtime = f.runtime({ embeddingsEnabled: true });
    const session = await managementFixture(f, { runtime, socket: true });
    try {
      const listed = await session.get('/management/v1/registered-models');
      const state = (await listed.json()) as {
        embeddings: { models: unknown[]; bindingLimit: number };
      };
      assert.equal(state.embeddings.models.length, 129);
      assert.equal(state.embeddings.bindingLimit, 128);
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'embedding-activation',
            accountId: 'binding-128',
            enabled: true,
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await session.post('/management/v1/router-models/save', {
            action: 'embedding-routing',
            expectedGeneration: 0,
            candidates: ['binding-128'],
            maxAttempts: 1,
            totalTimeoutMs: 500,
            liabilityCeilingUsd: '0.1',
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'embedding-activation',
            accountId: 'binding-129',
            enabled: true,
          })
        ).status,
        409,
      );
      assert.equal((await runtime.embeddings.configuration.read()).models.length, 129);
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'embedding-activation',
            accountId: 'binding-128',
            enabled: false,
          })
        ).status,
        200,
      );
    } finally {
      await session.close();
    }
  } finally {
    await f.close();
  }
});

test('opt-in embeddings executes through issued proxy identity and revocation closes it', async () => {
  const f = await executionFixture();
  try {
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'embedding-openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      label: 'Embedding account',
      enabled: true,
      credential: 'synthetic-embedding-key',
    });
    let calls = 0;
    const runtime = f.runtime({
      embeddingsEnabled: true,
      httpsRequest: syntheticHttps(() => {
        calls++;
        return {
          status: 200,
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: Array(1536).fill(0) }],
            usage: { prompt_tokens: 1, total_tokens: 1 },
          }),
        };
      }),
    });
    await runtime.embeddings.configuration.writeModel(actor, {
      accountId: 'embedding-openai',
      enabled: true,
    });
    await runtime.embeddings.configuration.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['embedding-openai'],
      maxAttempts: 1,
      totalTimeoutMs: 2000,
      liabilityCeilingUsd: '0.1',
    });
    await f.db.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
      [f.principal.id],
    );
    const gateway = createPostgresOwnedChatHandler({
      connection: f.connection,
      now: () => 1000,
      newRequestId: () => randomUUID(),
      bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
      resolveSecret: async () => undefined,
      loadRuntimeApproval: async () => undefined,
      readHealth: () => {
        throw new Error('legacy health used');
      },
      resolveEvidence: async () => undefined,
      selfServiceRuntime: runtime,
    });
    const tokens = createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => 1000,
    });
    const issued = await tokens.issue({
      principalId: f.principal.id,
      actorId: f.principal.id,
      requestId: 'issue',
      expiresAt: 100000,
    });
    const request = () =>
      new Request('https://gateway.example.com/v1/embeddings', {
        method: 'POST',
        headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'embedding/default', input: 'hello' }),
      });
    assert.equal((await gateway(request())).status, 200);
    assert.equal(calls, 1);
    const socket = createNodeRequestServer(gateway);
    await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve));
    try {
      const address = socket.address();
      assert.ok(address && typeof address === 'object');
      const sdk = new OpenAI({
        apiKey: issued.token,
        baseURL: `http://127.0.0.1:${address.port}/v1`,
        maxRetries: 0,
      });
      const embedded = await sdk.embeddings.create({
        model: 'embedding/default',
        input: 'SDK input',
        encoding_format: 'float',
      });
      assert.equal(embedded.data[0]?.embedding.length, 1536);
      assert.equal(calls, 2);
      // This pinned SDK requests base64 by default; unsupported encoding is denied before contact.
      await assert.rejects(
        sdk.embeddings.create({ model: 'embedding/default', input: 'SDK default encoding' }),
        (error) => error instanceof OpenAI.APIError && error.status === 400,
      );
      assert.equal(calls, 2);
    } finally {
      await new Promise<void>((resolve, reject) =>
        socket.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await tokens.revoke({
      credentialId: issued.credentialId,
      actorId: f.principal.id,
      requestId: 'revoke',
    });
    assert.equal((await gateway(request())).status, 401);
    assert.equal(calls, 2);
  } finally {
    await f.close();
  }
});

test('embedding activation and routing cross authenticated management boundaries without changing chat storage', async () => {
  const f = await executionFixture();
  try {
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'embedding-openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      label: 'Embedding account',
      enabled: true,
      credential: 'synthetic-embedding-key',
    });
    const runtime = f.runtime({ embeddingsEnabled: true });
    const beforeModels = await f.service.listModels(),
      beforeRouters = await f.service.listRouters();
    const session = await managementFixture(f, { runtime, socket: true });
    try {
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'embedding-activation',
            accountId: 'embedding-openai',
            enabled: true,
          })
        ).status,
        200,
      );
      const listed = await session.get('/management/v1/registered-models');
      assert.equal(listed.status, 200);
      assert.match(await listed.text(), /\/v1\/embeddings/u);
      assert.equal(
        (
          await session.post('/management/v1/router-models/save', {
            action: 'embedding-routing',
            expectedGeneration: 0,
            candidates: ['embedding-openai'],
            maxAttempts: 1,
            totalTimeoutMs: 1000,
            liabilityCeilingUsd: '0.1',
          })
        ).status,
        200,
      );
      assert.deepEqual(await f.service.listModels(), beforeModels);
      assert.deepEqual(await f.service.listRouters(), beforeRouters);
      const config = await runtime.embeddings.configuration.read();
      await f.db.query("UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id='admin'", [
        JSON.stringify([
          { effect: 'Allow', actions: ['routing:ReadConfiguration'], resources: ['*'] },
        ]),
      ]);
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'embedding-activation',
            accountId: 'embedding-openai',
            enabled: false,
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await session.post('/management/v1/router-models/save', {
            action: 'embedding-routing',
            expectedGeneration: 1,
            candidates: [],
            maxAttempts: 1,
            totalTimeoutMs: 1000,
            liabilityCeilingUsd: '0.1',
          })
        ).status,
        403,
      );
      assert.deepEqual(await runtime.embeddings.configuration.read(), config);
    } finally {
      await session.close();
    }
  } finally {
    await f.close();
  }
});

import { createPostgresGatewayAuditStore } from '../src/audit/postgres-gateway-audit.ts';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import { createPostgresBuiltinJevConfigStore } from '../src/gateway/postgres-builtin-jev-config.ts';
import { createPostgresBuiltinProviderAccountsPort } from '../src/gateway/postgres-builtin-provider-accounts.ts';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createSelfServiceModels, SelfServiceError } from '../src/gateway/self-service-models.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import type { HttpsRequestPort } from '../src/providers/public-endpoint-network.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
import { serializeJevDecisionWireBody } from '../src/routing/sanhouse-choice.ts';
import { createRoutingTargetStateStore } from '../src/routing/target-state.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import type { MigrationConnection } from '../src/storage/postgres-migrations.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';
import { privateManagementSocket } from './helpers/private-management-socket.ts';
import { selfServiceFixture as baseSelfServiceFixture } from './helpers/self-service-fixture.ts';

const actor = { actorId: 'user:admin', requestId: 'setup', policyVersions: [] };
test('maximum-width discovery and complete selection audit cross the real authenticated socket', async () => {
  const f = await executionFixture();
  try {
    const data = Array.from({ length: 5000 }, (_, n) => ({
      id: `chat-catalog-${n}`.padEnd(256, 'x'),
      modality: 'chat' as const,
      inputModalities: ['text'],
      outputModalities: ['text'],
      supportedEndpoints: ['/v1/chat/completions'] as const,
      classificationSource: 'provider' as const,
    }));
    const runtime = { ...f.runtime(), discover: async () => ({ object: 'list' as const, data }) };
    const session = await managementFixture(f, { runtime, socket: true });
    try {
      const response = await session.post('/management/v1/provider-accounts/discover-models', {
        accountId: 'synthetic',
        refresh: true,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(((await response.json()) as { data: { id: string }[] }).data, data);
      assert.equal((await f.service.listModels()).length, 5002);
      const candidateIds = Array.from({ length: 8192 }, (_, n) => `audit-${n}`.padEnd(256, 'x'));
      const writer = createPostgresGatewayAuditStore(f.connection, () => 1000);
      for (let n = 0; n < 3; n++)
        await writer.append({
          kind: 'owned-selection-started',
          requestId: 'large-audit',
          principalId: 'user:admin',
          credentialId: 'management-session',
          policyVersions: [],
          routeVersion: 'v1',
          modelAlias: 'router/large',
          candidateIds,
        });
      const audit = await session.get('/management/v1/audit?request_id=large-audit&limit=1');
      assert.equal(audit.status, 200);
      const page = (await audit.json()) as {
        data: { details: { candidateIds: string[] } }[];
        next_cursor: string;
      };
      assert.deepEqual(page.data[0]?.details.candidateIds, candidateIds);
      assert.ok(page.next_cursor);
      const csv = await session.get(
        '/management/v1/audit?request_id=large-audit&limit=50&format=csv',
      );
      assert.equal(csv.status, 200);
      assert.equal(csv.headers.get('x-has-more'), 'true');
      const text = await csv.text();
      assert.ok(Buffer.byteLength(text) > 2 * 1024 * 1024);
      assert.ok(text.includes(candidateIds.at(-1) ?? 'missing'));
    } finally {
      await session.close();
    }
  } finally {
    await f.close();
  }
});
test('automatic account discovery uses the same per-principal admission as explicit discovery', async () => {
  const f = await executionFixture();
  try {
    let admitted = 0;
    let contacted = 0;
    const runtime = {
      ...f.runtime(),
      admitDiscovery: () => {
        admitted++;
        throw new Error('Synthetic admission refusal');
      },
      discover: async () => {
        contacted++;
        return { object: 'list' as const, data: [] };
      },
    };
    const session = await managementFixture(f, { runtime });
    const response = await session.post('/management/v1/provider-accounts/write', {
      action: 'update',
      accountId: 'synthetic',
      label: 'Changed',
      enabled: true,
      origin: 'https://api.cerebras.ai',
    });
    assert.equal(response.status, 200);
    assert.equal(admitted, 1);
    assert.equal(contacted, 0);
    assert.equal(
      ((await response.json()) as { modelDiscovery: { status: string } }).modelDiscovery.status,
      'retry',
    );
  } finally {
    await f.close();
  }
});
test('automatic inventory rolls back on audit failure and OpenRouter requires an explicit final provider before activation', async () => {
  const f = await executionFixture();
  try {
    const broken = createSelfServiceModels({
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      connection: {
        ...f.connection,
        transaction: (callback) =>
          f.connection.transaction((tx) =>
            callback({
              ...tx,
              query: (sql, params) => {
                if (sql.startsWith('INSERT INTO self_service_management_audit'))
                  throw new Error('Synthetic unavailable audit');
                return tx.query(sql, params);
              },
            }),
          ),
      },
    });
    await assert.rejects(broken.synchronizeModels(actor, 'synthetic', [{ id: 'chat-new' }]));
    assert.equal((await f.service.listModels()).length, 2);
    const rejected = await f.accounts.write(actor, {
      action: 'create',
      accountId: 'openrouter',
      providerKind: 'openrouter',
      label: 'Retired fixture',
      origin: 'https://openrouter.ai',
      enabled: true,
      credential: 'synthetic-retired-key',
    });
    assert.equal(rejected.status, 'invalid');
    const created = await f.accounts.write(actor, {
      action: 'create',
      accountId: 'openrouter',
      providerKind: 'cerebras',
      label: 'Later retired fixture',
      origin: 'https://api.cerebras.ai',
      enabled: true,
      credential: 'synthetic-legacy-key',
    });
    assert.equal(created.status, 'ok');
    await f.service.writeModel(actor, {
      action: 'discovery-policy',
      accountId: 'openrouter',
      policy: 'all',
    });
    await f.service.synchronizeModels(actor, 'openrouter', [{ id: 'vendor/chat' }]);
    await f.db.query(
      "UPDATE management_provider_accounts SET provider_kind='openrouter',origin='https://openrouter.ai' WHERE account_id='openrouter'",
    );
    const models = await f.service.listModels();
    const model = models.find((row) => row.accountId === 'openrouter');
    assert.ok(model);
    const accounts = await f.accounts.list(actor);
    assert.equal(model.enabled, false);
    await assert.rejects(
      f.service.writeModel(actor, { action: 'set-enabled', id: model.id, enabled: true }),
    );
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'activate',
        models: [{ ...model, providerSlug: 'groq' }],
      }),
    );
    assert.ok(
      !(await f.runtime().listPublishedModels(f.principal)).some((row) => row.alias === model.id),
    );
    assert.deepEqual(await f.service.listModels(), models);
    assert.deepEqual(await f.accounts.list(actor), accounts);
  } finally {
    await f.close();
  }
});

test('monetary admission indexes 8192 models while preserving every liability and one attempt', async () => {
  const f = await executionFixture();
  try {
    const count = 8190;
    await f.service.synchronizeModels(
      actor,
      'synthetic',
      Array.from({ length: count }, (_, n) => ({ id: `chat-scope-${n}` })),
    );
    const all = await f.service.listModels();
    for (let n = 0; n < all.length; n += 256)
      await f.service.writeModel(actor, {
        action: 'activate',
        allowUnclassified: true,
        models: all.slice(n, n + 256).map(({ chatOptIn: _serverDerived, ...written }) => written),
      });
    const current = await f.service.listRouters();
    await f.service.saveRouters(actor, {
      expectedGeneration: current.generation,
      routers: [
        {
          id: 'router/complete',
          strategy: 'weighted',
          maxAttempts: 1,
          candidates: all.map((m) => ({ modelId: m.id, priority: 0, weight: 1 })),
        },
      ],
    });
    await f.db.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES('user:admin','large-limits','USD',100000,100,10000,100000,false)",
      [],
    );
    let reads = 0;
    let accountReads = 0;
    const accountReadsById = new Map<string, number>();
    const models = {
      ...f.service,
      account: async (...args: Parameters<typeof f.service.account>) => {
        accountReads++;
        accountReadsById.set(args[0], (accountReadsById.get(args[0]) ?? 0) + 1);
        return f.service.account(...args);
      },
      listModels: async () =>
        (await f.service.listModels()).map((m) => ({
          ...m,
          get id() {
            reads++;
            return m.id;
          },
        })),
    };
    const startedAt = performance.now();
    const result = await f.invoke(f.runtime({ models, random: () => 0.999 }), 'router/complete');
    const elapsedMs = performance.now() - startedAt;
    console.log(
      JSON.stringify({
        case: 'monetary-linear',
        modelIdReads: reads,
        accountReads,
        uniqueAccountsRead: accountReadsById.size,
        elapsedMs,
      }),
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.ok(reads < 8192 * 100, `model-ID reads must be linear: ${reads}`);
    assert.deepEqual([...accountReadsById.keys()], ['synthetic']);
    // 1 deduplicated compatibility pass read plus 12 fixed route/execution reads (13 total).
    assert.ok(accountReads <= 13, `account reads must be bounded per pass: ${accountReads}`);
    const stored = await f.db.query('SELECT binding FROM routing_reservations');
    assert.equal(
      (stored.rows[0] as { binding: { candidates: unknown[] } }).binding.candidates.length,
      8192,
    );
    assert.equal(
      (
        await f.db.query(
          'SELECT attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL',
        )
      ).rows.length,
      1,
    );
    assert.equal(
      (await f.db.query('SELECT candidate_id FROM routing_reservation_attempts')).rows.length,
      8192,
    );
  } finally {
    await f.close();
  }
});

test('a missing compatibility account is read once per pass and refreshed on the next request', async () => {
  const f = await executionFixture();
  try {
    let accountReads = 0;
    let readsThisRequest = 0;
    const models = {
      ...f.service,
      account: async (...args: Parameters<typeof f.service.account>) => {
        accountReads++;
        // Route resolution caches the first read; later reads simulate the account
        // disappearing before the compatibility pass.
        if (readsThisRequest++ > 0) return undefined;
        return f.service.account(...args);
      },
    };
    const runtime = f.runtime({ models });
    const first = await f.invoke(runtime, 'router/priority');
    assert.equal(first.status, 400, JSON.stringify(first.body));
    assert.equal((first.body as { error?: { code?: string } }).error?.code, 'invalid_request');
    // 1 resolve read + 1 deduplicated compatibility-pass read.
    assert.equal(accountReads, 2);
    readsThisRequest = 0;
    const second = await f.invoke(runtime, 'router/priority');
    assert.equal(second.status, 400, JSON.stringify(second.body));
    assert.equal((second.body as { error?: { code?: string } }).error?.code, 'invalid_request');
    // The second request performs fresh reads rather than reusing a cross-pass cache.
    assert.equal(accountReads, 4);
  } finally {
    await f.close();
  }
});

for (const count of [2000, 5000])
  test(`bulk lifecycle and Playground preserve bounds at ${count} models`, async () => {
    const f = await executionFixture();
    try {
      const start = performance.now();
      await f.service.synchronizeModels(
        actor,
        'synthetic',
        Array.from({ length: count }, (_, n) => ({ id: `chat-bulk-${n}` })),
      );
      const discovered = (await f.service.listModels()).filter((row) =>
        row.upstreamModelId.startsWith('chat-bulk-'),
      );
      for (let offset = 0; offset < count; offset += 128) {
        await f.service.writeModel(actor, {
          action: 'activate',
          models: discovered.slice(offset, offset + 128),
        });
      }
      assert.equal((await f.service.listModels()).filter((row) => row.enabled).length, count + 2);
      const { generation } = await f.service.listRouters();
      await f.service.saveRouters(actor, {
        expectedGeneration: generation,
        routers: [
          {
            id: 'router/bulk',
            strategy: 'priority',
            candidates: discovered.map((row, priority) => ({ modelId: row.id, priority })),
            maxAttempts: 32,
          },
        ],
      });
      await f.db.query(
        "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES('user:admin','large-limits','USD',100000,100,$1,100000,false)",
        [String(count + 10)],
      );
      const result = await f.invoke(f.runtime(), 'router/bulk');
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal((result.body as { selectedModel: string }).selectedModel, discovered[0]?.id);
      for (let offset = 0; offset < count; offset += 128)
        await f.service.writeModel(actor, {
          action: 'deactivate',
          ids: discovered.slice(offset, offset + 128).map((row) => row.id),
        });
      assert.equal((await f.service.listModels()).filter((row) => row.enabled).length, 2);
      await assert.rejects(
        f.service.writeModel(actor, { action: 'remove', ids: [discovered[0]?.id] }),
        (error: unknown) => (error as { code: string }).code === 'model_in_router',
      );
      const stored = await f.service.listRouters();
      await f.service.saveRouters(actor, { expectedGeneration: stored.generation, routers: [] });
      for (let offset = 0; offset < count; offset += 128)
        await f.service.writeModel(actor, {
          action: 'remove',
          ids: discovered.slice(offset, offset + 128).map((row) => row.id),
        });
      assert.equal((await f.service.listModels()).length, 2);
      console.log(
        JSON.stringify({ case: 'bulk-lifecycle', count, elapsedMs: performance.now() - start }),
      );
    } finally {
      await f.close();
    }
  });
for (const count of [2000, 5000])
  test(`public discovery includes every caller-eligible model at ${count} entries within 4 MiB`, async () => {
    const f = await executionFixture();
    try {
      const ids = Array.from({ length: count }, (_, n) =>
        `public-${String(n).padStart(5, '0')}`.padEnd(256, 'x'),
      );
      await f.db.query(
        `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
      SELECT n,account_id,definition||jsonb_build_object('id',n),updated_at_ms
      FROM self_service_registered_models, unnest($1::text[]) n WHERE model_id='a'`,
        [ids],
      );
      const gateway = createPostgresOwnedChatHandler({
        connection: f.connection,
        now: () => 1000,
        newRequestId: () => randomUUID(),
        bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
        resolveSecret: async () => undefined,
        loadRuntimeApproval: async () => undefined,
        readHealth: () => {
          throw new Error('Legacy health must not be read');
        },
        resolveEvidence: async () => undefined,
        selfServiceRuntime: f.runtime(),
      });
      const issued = await createProxyTokenService({
        store: createPostgresProxyCredentialStore(f.connection),
        now: () => 1000,
      }).issue({
        principalId: f.principal.id,
        actorId: f.principal.id,
        requestId: 'issue',
        expiresAt: 100000,
      });
      assert.equal(
        (await gateway(new Request('https://gateway.example.com/v1/models'))).status,
        401,
      );
      const started = performance.now();
      const response = await gateway(
        new Request('https://gateway.example.com/v1/models', {
          headers: { authorization: `Bearer ${issued.token}` },
        }),
      );
      assert.equal(response.status, 200);
      const text = await response.text();
      const data = (JSON.parse(text) as { data: { id: string }[] }).data;
      assert.equal(data.length, count + 6);
      assert.deepEqual(
        data
          .filter((row) => row.id.startsWith('public-'))
          .map((row) => row.id)
          .sort(),
        ids,
      );
      assert.ok(Buffer.byteLength(text) < 4 * 1024 * 1024);
      console.log(
        JSON.stringify({
          case: 'public-model-list',
          count,
          bytes: Buffer.byteLength(text),
          elapsedMs: performance.now() - started,
        }),
      );
      await f.db.query("UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id='admin'", [
        JSON.stringify([
          { effect: 'Allow', actions: ['*'], resources: ['*'] },
          { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:synthetic'] },
        ]),
      ]);
      const denied = await gateway(
        new Request('https://gateway.example.com/v1/models', {
          headers: { authorization: `Bearer ${issued.token}` },
        }),
      );
      assert.equal(denied.status, 200);
      assert.deepEqual(((await denied.json()) as { data: unknown[] }).data, []);
    } finally {
      await f.close();
    }
  });
test('discovery persists 5000 disabled models, preserves enablement and retains disappeared rows', async () => {
  const f = await executionFixture();
  try {
    const entries = Array.from({ length: 5000 }, (_, n) => ({ id: `chat-${n}` }));
    await f.service.synchronizeModels(actor, 'synthetic', entries);
    const saved = await f.service.listModels();
    assert.equal(saved.length, 5002);
    const discovered = saved.find((row) => row.upstreamModelId === 'chat-0');
    assert.ok(discovered);
    assert.equal(discovered.enabled, false);
    await f.service.writeModel(actor, { action: 'set-enabled', id: discovered.id, enabled: true });
    await f.service.synchronizeModels(actor, 'synthetic', entries.slice(1));
    const refreshed = await f.service.listModels();
    assert.equal(refreshed.length, 5002);
    assert.equal(refreshed.find((row) => row.id === discovered.id)?.enabled, true);
    assert.equal((await f.service.listRouters()).routers[0]?.candidates.length, 2);
  } finally {
    await f.close();
  }
});
test('saved model pages bound responses and search disabled entries without losing long definitions', async () => {
  const f = await executionFixture();
  try {
    const ids = Array.from({ length: 5000 }, (_, n) => `large-${String(n).padStart(5, '0')}`);
    await f.db.query(
      `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
       SELECT n,account_id,definition||jsonb_build_object('id',n,'displayName',repeat('한',256),'enabled',false),updated_at_ms
       FROM self_service_registered_models, unnest($1::text[]) n WHERE model_id='a'`,
      [ids],
    );
    await f.service.listModelPage(new URLSearchParams('pageSize=100&search=large-&enabled=false'));
    const session = await managementFixture(f, { socket: true });
    try {
      const seen: string[] = [];
      const pageTimes: number[] = [];
      let cursor = '';
      do {
        const started = performance.now();
        const response = await session.get(
          `/management/v1/registered-models?pageSize=100&search=large-&enabled=false${cursor ? `&after=${cursor}` : ''}`,
        );
        assert.equal(response.status, 200);
        const text = await response.text();
        pageTimes.push(performance.now() - started);
        assert.ok(Buffer.byteLength(text) < 1024 * 1024);
        const page = JSON.parse(text) as { data: { id: string }[]; next?: string };
        assert.ok(page.data.length <= 100);
        seen.push(...page.data.map((row) => row.id));
        cursor = page.next ?? '';
      } while (cursor);
      assert.deepEqual(seen, ids);
      const legacy = await session.get('/management/v1/registered-models');
      assert.equal(legacy.status, 200);
      assert.equal(((await legacy.json()) as { data: unknown[] }).data.length, 5002);
      console.log(
        JSON.stringify({
          case: 'saved-model-pages',
          models: ids.length,
          pages: pageTimes.length,
          maxPageMs: Math.max(...pageTimes),
          totalPageMs: pageTimes.reduce((sum, value) => sum + value, 0),
        }),
      );
      assert.equal((await session.get('/management/v1/registered-models?pageSize=0')).status, 400);
      assert.equal(
        (await session.get('/management/v1/registered-models?pageSize=101')).status,
        400,
      );
    } finally {
      await session.close();
    }
  } finally {
    await f.close();
  }
});
test('credential metadata denies unsupported keyless mode and preserves genuine supported keyless accounts', async () => {
  const f = await fixture();
  const roles = process.env.IAMROUTER_MIGRATION_TEST_SOCKET ? await splitRoleFixture(f) : undefined;
  const reader = createSelfServiceModels({
    connection: roles?.reader ?? f.connection,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  try {
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'contradictory',
      providerKind: 'openai',
      label: 'OpenAI',
      origin: 'https://api.openai.com',
      enabled: true,
      credential: 'synthetic-key',
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { id: 'saved', accountId: 'contradictory', upstreamModelId: 'claude/upstream' },
    });
    await f.db.exec(
      "UPDATE management_provider_accounts SET credential_configured=false WHERE account_id='contradictory'",
    );
    await assert.rejects(
      reader.requireAccount('contradictory'),
      (error: unknown) =>
        error instanceof Error && 'code' in error && error.code === 'account_credential_missing',
    );
    assert.equal(
      (await reader.listAccountEligibility()).find((a) => a.accountId === 'contradictory')
        ?.eligible,
      false,
    );
    const unsupportedKeyless = await f.accounts.write(actor, {
      action: 'create',
      accountId: 'keyless',
      providerKind: 'cerebras',
      label: 'Closed keyless',
      origin: 'https://api.cerebras.ai',
      enabled: true,
      keyless: true,
    });
    assert.equal(unsupportedKeyless.status, 'invalid');
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'historical-keyless',
      providerKind: 'cerebras',
      label: 'Closed free-only keyless',
      origin: 'https://api.cerebras.ai',
      enabled: true,
      credential: 'synthetic-key',
    });
    await f.db.exec(
      "UPDATE management_provider_accounts SET provider_kind='kilo',origin='https://api.kilo.ai',auth_mechanism='keyless_or_api_key',credential_configured=false WHERE account_id='historical-keyless'",
    );
    await assert.rejects(
      reader.requireAccount('historical-keyless'),
      (error: unknown) =>
        error instanceof Error && 'code' in error && error.code === 'account_provider_retired',
    );
    assert.equal(
      (await reader.listAccountEligibility()).find((a) => a.accountId === 'historical-keyless')
        ?.eligible,
      false,
    );
    assert.equal((await reader.listModels()).length, 1);
    assert.equal((await reader.registry()).mappings.length, 0);
  } finally {
    await roles?.close();
    await f.close();
  }
});
test('management audit failure reports a bounded grant-recovery reason without confirming success', async () => {
  const f = await executionFixture();
  try {
    const session = await managementFixture(f, {
      models: {
        ...f.service,
        audit: async () => {
          throw new Error('private database diagnostic');
        },
      },
    });
    const response = await session.get('/management/v1/registered-models');
    assert.equal(response.status, 503);
    const body = (await response.json()) as { reason: string };
    assert.equal(body.reason, 'management_audit_unavailable');
    assert.ok(!JSON.stringify(body).includes('private database diagnostic'));
    assert.equal(
      (await f.db.query("SELECT event_id FROM management_auth_audit WHERE outcome='unavailable'"))
        .rows.length,
      1,
    );
  } finally {
    await f.close();
  }
});
test('provider accounts created before migration 021 remain usable without key rotation or re-registration', async () => {
  const f = await fixture(true);
  try {
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'existing',
      providerKind: 'openai',
      label: 'Existing account',
      origin: 'https://api.openai.com',
      enabled: true,
      credential: 'synthetic-existing-secret',
    });
    await applyPostgresMigrations(f.connection, await loadPostgresMigrationSources(), () => 1000);
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'existing-model',
        accountId: 'existing',
        upstreamModelId: 'claude/upstream',
      },
    });
    assert.equal((await f.service.registry()).mappings[0]?.alias, 'existing-model');
  } finally {
    await f.close();
  }
});
test('management discovery returns bounded actionable reasons for account and upstream failures', async () => {
  const f = await executionFixture();
  try {
    let upstream = { status: 401, body: 'private upstream body' };
    let address = '8.8.8.8';
    const runtime = f.runtime({
      httpsRequest: syntheticHttps(() => upstream),
      resolveHost: async () => [{ address, family: 4 }],
    });
    const session = await managementFixture(f, { runtime });
    for (const [accountId, reason] of [
      ['missing', 'account_not_found'],
      ['synthetic', 'discovery_unauthorized'],
    ]) {
      const result = await session.post('/management/v1/provider-accounts/discover-models', {
        accountId,
      });
      const body = (await result.json()) as { reason: string };
      assert.equal(result.status, accountId === 'missing' ? 404 : 503);
      assert.equal(body.reason, reason);
      assert.ok(!JSON.stringify(body).includes('private upstream body'));
    }
    for (const body of ['invalid JSON', '{"data":[{"id":"private upstream body"}]}']) {
      upstream = { status: 200, body };
      const result = await session.post('/management/v1/provider-accounts/discover-models', {
        accountId: 'synthetic',
        refresh: true,
      });
      assert.equal(result.status, 503);
      assert.equal(
        ((await result.json()) as { reason: string }).reason,
        'discovery_response_invalid',
      );
    }
    address = '127.0.0.1';
    const blocked = await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
      refresh: true,
    });
    assert.equal(blocked.status, 503);
    assert.equal(
      ((await blocked.json()) as { reason: string }).reason,
      'discovery_address_blocked',
    );
    address = '8.8.8.8';
    upstream = { status: 200, body: '{"data":[{"id":"available"}]}' };
    const success = await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
      refresh: true,
    });
    assert.equal(success.status, 200);
    await f.db.exec('DELETE FROM provider_credential_envelopes');
    const custody = await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
      refresh: true,
    });
    assert.equal(custody.status, 503);
    assert.equal(
      ((await custody.json()) as { reason: string }).reason,
      'discovery_credential_unavailable',
    );
  } finally {
    await f.close();
  }
});
test('self-service account diagnostics explain incompatible protocols, canonical origins and closed kinds without exposing custody', async () => {
  const f = await fixture();
  try {
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'native',
      providerKind: 'anthropic',
      origin: 'https://api.anthropic.com',
      label: 'native',
      enabled: true,
      credential: 'synthetic-private-secret',
    });
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'compatible',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      label: 'compatible',
      enabled: true,
      credential: 'synthetic-private-secret',
    });
    for (const [accountId, origin, providerKind] of [
      ['port', 'https://api.cerebras.ai:8443', 'cerebras'],
      ['literal', 'https://8.8.8.8', 'cerebras'],
      ['dot', 'https://api.cerebras.ai.', 'cerebras'],
      ['oauth', 'https://chatgpt.com', 'codex'],
      ['oauth-override', 'https://chatgpt.com', 'codex'],
      ['custom-closed', 'https://provider.example.com', 'custom'],
    ] as const) {
      await f.accounts.write(actor, {
        action: 'create',
        accountId,
        providerKind: 'cerebras',
        origin: 'https://api.cerebras.ai',
        label: accountId,
        enabled: true,
        credential: 'synthetic-private-secret',
      });
      await f.db.query(
        'UPDATE management_provider_accounts SET provider_kind=$2,origin=$3 WHERE account_id=$1',
        [accountId, providerKind, origin],
      );
    }
    const cases: readonly [string, string][] = [
      ['native', 'account_protocol_unsupported'],
      ['port', 'account_origin_unsupported'],
      ['literal', 'account_origin_unsupported'],
      ['dot', 'account_origin_unsupported'],
      ['oauth', 'account_provider_retired'],
      ['oauth-override', 'account_provider_retired'],
      ['custom-closed', 'account_provider_retired'],
    ];
    for (const [accountId, code] of cases) {
      const write = () =>
        f.service.writeModel(actor, {
          action: 'create',
          allowUnclassified: true,
          model: { id: accountId, accountId, upstreamModelId: 'claude/upstream' },
        });
      await assert.rejects(
        write,
        (error: unknown) => error instanceof Error && 'code' in error && error.code === code,
      );
    }
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { id: 'compatible', accountId: 'compatible', upstreamModelId: 'claude/upstream' },
    });
    const accounts = await f.service.listAccountEligibility();
    assert.equal(accounts.find((a) => a.accountId === 'compatible')?.eligible, true);
    assert.equal(
      accounts.find((a) => a.accountId === 'native')?.reason,
      'account_protocol_unsupported',
    );
    assert.equal(
      accounts.find((a) => a.accountId === 'custom-closed')?.reason,
      'account_provider_retired',
    );
    assert.ok(!JSON.stringify(accounts).includes('synthetic-private-secret'));
    assert.ok(!JSON.stringify(accounts).includes('credentialRef'));
  } finally {
    await f.close();
  }
});
async function managementFixture(
  f: Awaited<ReturnType<typeof executionFixture>>,
  options: {
    models?: typeof f.service;
    runtime?: ReturnType<typeof f.runtime>;
    send?: (request: Request) => Promise<Response>;
    socket?: boolean;
  } = {},
) {
  await f.db.query(
    "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('admin','user:admin',$1,'r1',true)",
    [await hashManagementPassword('StrongPass!2026#Review')],
  );
  const origin = 'https://management.example.com';
  const handler = createBuiltinManagementHandler({
    client: f.connection,
    connection: f.connection,
    origin,
    now: () => 1000,
    providerAccounts: f.accounts,
    selfService: { models: options.models ?? f.service, runtime: options.runtime ?? f.runtime() },
  });
  const socket = options.socket ? await privateManagementSocket(origin, handler) : undefined;
  const send = socket?.send ?? options.send ?? handler;
  const headers = {
    host: 'management.example.com',
    origin,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'same-origin',
    'sec-fetch-dest': 'empty',
    'x-iamrouter-management': '1',
    accept: 'application/json',
  };
  const bootstrap = await send(new Request(`${origin}/management/auth/bootstrap`, { headers }));
  const boot = (await bootstrap.json()) as { csrf: string };
  const login = await send(
    new Request(`${origin}/management/auth/login`, {
      method: 'POST',
      headers: {
        ...headers,
        cookie: bootstrap.headers.getSetCookie()[0]?.split(';')[0] ?? '',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        account: 'admin',
        password: 'StrongPass!2026#Review',
        csrf: boot.csrf,
      }),
    }),
  );
  assert.equal(login.status, 200, await login.clone().text());
  const session = (await login.json()) as { csrf: string };
  const authenticated = {
    ...headers,
    cookie: login.headers.getSetCookie()[0]?.split(';')[0] ?? '',
    'x-csrf-token': session.csrf,
    'content-type': 'application/json',
  };
  return {
    close: async () => {
      await socket?.close();
    },
    post: (path: string, body: unknown) =>
      send(
        new Request(`${origin}${path}`, {
          method: 'POST',
          headers: authenticated,
          body: JSON.stringify(body),
        }),
      ),
    get: (path: string) => send(new Request(`${origin}${path}`, { headers: authenticated })),
  };
}

test('discovery override requires authorized management write and every account lifecycle scan uses reviewed sync', async () => {
  const f = await executionFixture();
  const data =
    parseModelCatalog('openai', {
      data: [
        { id: 'gpt-4o-free', pricing: { prompt: 0, completion: 0 } },
        { id: 'gpt-4o-paid', pricing: { prompt: 1, completion: 2 } },
        { id: 'gpt-4o-unknown' },
      ],
    })?.models ?? [];
  const session = await managementFixture(f, {
    runtime: { ...f.runtime(), discover: async () => ({ object: 'list' as const, data }) },
  });
  try {
    const before = await f.service.listRouters();
    const actions = [
      {
        action: 'create',
        providerKind: 'cerebras',
        origin: 'https://api.cerebras.ai',
        label: 'Mixed',
        enabled: true,
        credential: 'synthetic-mixed-secret',
      },
      { action: 'update', label: 'Updated', enabled: true },
      { action: 'rotate-credential', credential: 'synthetic-rotated-secret' },
      { action: 'set-enabled', enabled: true },
    ];
    for (const action of actions) {
      const response = await session.post('/management/v1/provider-accounts/write', {
        ...action,
        accountId: 'policy-mixed',
      });
      assert.ok(response.status < 300, await response.clone().text());
      const saved = (await f.service.listModels()).filter((m) => m.accountId === 'policy-mixed');
      assert.deepEqual(
        saved.map((m) => m.upstreamModelId),
        ['gpt-4o-free'],
      );
      assert.equal(saved[0]?.enabled, false);
    }
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'discovery-policy',
          accountId: 'policy-mixed',
          policy: 'all',
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await session.post('/management/v1/provider-accounts/discover-models', {
          accountId: 'policy-mixed',
        })
      ).status,
      200,
    );
    assert.equal(
      (await f.service.listModels()).filter((m) => m.accountId === 'policy-mixed').length,
      3,
    );
    assert.deepEqual(await f.service.listRouters(), before);
    await f.db.query(
      "UPDATE iam_policies SET statements=$1::jsonb,version='denied' WHERE policy_id='admin'",
      [JSON.stringify([{ effect: 'Deny', actions: ['*'], resources: ['*'] }])],
    );
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'discovery-policy',
          accountId: 'policy-mixed',
          policy: 'reviewed',
        })
      ).status,
      403,
    );
    assert.deepEqual(
      (
        await f.db.query(
          "SELECT policy FROM self_service_discovery_policy WHERE account_id='policy-mixed'",
        )
      ).rows,
      [{ policy: 'all' }],
    );
    assert.equal(
      (
        await session.post('/management/v1/provider-accounts/discover-models', {
          accountId: 'policy-mixed',
          policyOnly: true,
        })
      ).status,
      403,
    );
  } finally {
    await session.close();
    await f.close();
  }
});

test('policy-only read remains available when inventory discovery fails without contacting providers', async () => {
  const f = await executionFixture();
  let contacts = 0;
  const session = await managementFixture(f, {
    runtime: {
      ...f.runtime(),
      discover: async () => {
        contacts++;
        throw new Error('Synthetic unavailable discovery');
      },
    },
  });
  try {
    const before = await f.service.listModels();
    const result = await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
      policyOnly: true,
    });
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal(
      ((await result.json()) as { policy: { override: string } }).policy.override,
      'all',
    );
    assert.equal(contacts, 0);
    assert.deepEqual(await f.service.listModels(), before);
  } finally {
    await session.close();
    await f.close();
  }
});

test('policy-only recovery reads existing account identity while real discovery keeps execution gates', async (t) => {
  for (const state of ['cooldown', 'disabled', 'unsupported'] as const)
    await t.test(state, async () => {
      const f = await executionFixture();
      let contacts = 0;
      const runtime = f.runtime({
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticHttps(() => {
          contacts++;
          return { status: 200, body: '{"data":[]}' };
        }),
      });
      const session = await managementFixture(f, { runtime });
      try {
        const accountId = state === 'unsupported' ? 'anthropic-policy' : 'synthetic';
        if (state === 'unsupported')
          await f.accounts.write(actor, {
            action: 'create',
            accountId,
            providerKind: 'anthropic',
            origin: 'https://api.anthropic.com',
            label: 'Unsupported',
            enabled: true,
            credential: 'synthetic-anthropic-key',
          });
        if (state === 'cooldown')
          await f.accounts.write(actor, {
            action: 'set-cooldown',
            accountId,
            cooldownUntilMs: 2000,
          });
        if (state === 'disabled')
          await f.accounts.write(actor, { action: 'set-enabled', accountId, enabled: false });
        const before = await f.service.listModels();
        const routers = await f.service.listRouters();
        assert.equal(
          (
            await session.post('/management/v1/registered-models/write', {
              action: 'discovery-policy',
              accountId,
              policy: 'reviewed',
            })
          ).status,
          200,
        );
        const read = await session.post('/management/v1/provider-accounts/discover-models', {
          accountId,
          policyOnly: true,
        });
        assert.equal(read.status, 200, await read.clone().text());
        assert.equal(
          ((await read.json()) as { policy: { override: string } }).policy.override,
          'reviewed',
        );
        const discovery = await session.post('/management/v1/provider-accounts/discover-models', {
          accountId,
        });
        assert.equal(discovery.status, 400);
        assert.equal(
          ((await discovery.json()) as { reason: string }).reason,
          state === 'cooldown'
            ? 'account_cooldown'
            : state === 'disabled'
              ? 'account_disabled'
              : 'account_protocol_unsupported',
        );
        assert.equal(contacts, 0);
        assert.deepEqual(await f.service.listModels(), before);
        assert.deepEqual(await f.service.listRouters(), routers);
        if (state === 'cooldown')
          assert.deepEqual(
            (
              await f.db.query(
                'SELECT cooldown_until_ms::integer AS cooldown_until_ms FROM management_provider_accounts WHERE account_id=$1',
                [accountId],
              )
            ).rows,
            [{ cooldown_until_ms: 2000 }],
          );
        assert.equal(
          (
            await session.post('/management/v1/provider-accounts/discover-models', {
              accountId: 'missing-policy',
              policyOnly: true,
            })
          ).status,
          404,
        );
      } finally {
        await session.close();
        await f.close();
      }
    });
});

test('raw numeric JSON underflow cannot create free evidence or reviewed registrations', async () => {
  const f = await executionFixture();
  const body =
    '{"data":[{"id":"gpt-4o-underflow","pricing":{"prompt":1e-9999,"completion":1e-9999}},{"id":"gpt-4o-negative-underflow","pricing":{"prompt":-1e-9999,"completion":0}},{"id":"gpt-4o-zero","pricing":{"prompt":0,"completion":0}},{"id":"gpt-4o-zero-exp","pricing":{"prompt":0e-9999,"completion":0}},{"id":"gpt-4o-string-underflow","pricing":{"prompt":"1e-9999","completion":"0"}},{"id":"gpt-4o-small","pricing":{"prompt":1e-308,"completion":0}},{"id":"gpt-4o-mixed-underflow","pricing":{"prompt":0,"completion":0,"request":1e-9999}},{"id":"gpt-4o-duplicate","pricing":{"prompt":0,"completion":0}},{"id":"gpt-4o-duplicate","pricing":{"prompt":1e-9999,"completion":0}},{"id":1e-9999,"pricing":{"prompt":0,"completion":0}}]}';
  const runtime = f.runtime({
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticHttps(() => ({ status: 200, body })),
  });
  const session = await managementFixture(f, { runtime });
  try {
    for (const [accountId, providerKind, origin] of [
      ['reviewed-price', 'cerebras', 'https://api.cerebras.ai'],
      ['official-price', 'openai', 'https://api.openai.com'],
    ] as const)
      await f.accounts.write(actor, {
        action: 'create',
        accountId,
        providerKind,
        origin,
        label: accountId,
        enabled: true,
        credential: 'synthetic-price-key',
      });
    const beforeRouters = await f.service.listRouters();
    const response = await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'reviewed-price',
    });
    assert.equal(response.status, 200, await response.clone().text());
    const data = (
      (await response.json()) as {
        data: { id: string; recommended: boolean; freeEvidence?: true }[];
      }
    ).data;
    assert.deepEqual(
      data.filter((row) => row.recommended).map((row) => row.id),
      ['gpt-4o-zero', 'gpt-4o-zero-exp'],
    );
    assert.equal(data.find((row) => row.id === 'gpt-4o-underflow')?.freeEvidence, undefined);
    assert.equal(
      data.some((row) => row.id === '0'),
      false,
    );
    assert.deepEqual(
      (await f.service.listModels())
        .filter((row) => row.accountId === 'reviewed-price')
        .map((row) => row.upstreamModelId)
        .sort(),
      ['gpt-4o-zero', 'gpt-4o-zero-exp'],
    );
    const direct = await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'official-price',
    });
    assert.equal(direct.status, 200);
    const all = ((await direct.json()) as { data: { id: string; recommended: boolean }[] }).data;
    assert.equal(all.length, data.length);
    assert.ok(all.every((row) => row.recommended));
    assert.ok(
      (await f.service.listModels())
        .filter((row) => row.accountId === 'official-price')
        .every((row) => !row.enabled),
    );
    assert.deepEqual(await f.service.listRouters(), beforeRouters);
  } finally {
    await session.close();
    await f.close();
  }
});

test('review P1 discovery binds rotated/disabled accounts to the pinned origin and aborts secret resolution', async (t) => {
  for (const mutation of ['rotate', 'disable'] as const)
    await t.test(mutation, async () => {
      const f = await executionFixture();
      try {
        let contacts = 0;
        const runtime = f.runtime({
          resolveHost: async () => {
            if (mutation === 'rotate') {
              await f.accounts.write(actor, {
                action: 'update',
                accountId: 'synthetic',
                label: 'Changed',
                enabled: true,
                origin: 'https://new.example.com',
              });
              await f.accounts.write(actor, {
                action: 'rotate-credential',
                accountId: 'synthetic',
                credential: 'synthetic-rotated-secret',
              });
            } else
              await f.accounts.write(actor, {
                action: 'set-enabled',
                accountId: 'synthetic',
                enabled: false,
              });
            return [{ address: '8.8.8.8', family: 4 }];
          },
          httpsRequest: syntheticHttps(() => {
            contacts++;
            return { status: 200, body: '{"data":[]}' };
          }),
        });
        await assert.rejects(runtime.discover('synthetic'));
        assert.equal(contacts, 0);
      } finally {
        await f.close();
      }
    });
  await t.test('secret timeout', async () => {
    const f = await executionFixture();
    try {
      const query = (sql: string, params: readonly unknown[]) =>
        sql.includes('FROM provider_credential_envelopes')
          ? new Promise<{ rows: unknown[] }>(() => {})
          : f.connection.query(sql, params);
      const runtime = f.runtime({
        connection: {
          query,
          transaction: (callback) =>
            f.connection.transaction((tx) =>
              callback({
                ...tx,
                query: (sql, params) =>
                  sql.includes('FROM provider_credential_envelopes')
                    ? new Promise(() => {})
                    : tx.query(sql, params),
              }),
            ),
        },
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await assert.rejects(
          Promise.race([
            runtime.discover('synthetic', { signal: AbortSignal.timeout(20) }),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('watchdog')), 300);
            }),
          ]),
          (error: unknown) => error instanceof Error && error.message !== 'watchdog',
        );
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await f.close();
    }
  });
});

test('review P1 quota skips release unstarted reservation liability and network failures permit fallback', async (t) => {
  const f = await executionFixture();
  try {
    await f.service.saveRouters(actor, {
      expectedGeneration: 1,
      routers: [
        {
          id: 'router/priority',
          strategy: 'priority',
          enabled: true,
          candidates: [
            { modelId: 'a', priority: 0, weight: 1 },
            { modelId: 'b', priority: 1, weight: 1000 },
          ],
        },
      ],
    });
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'secondary',
      providerKind: 'groq',
      label: 'Secondary',
      origin: 'https://api.groq.com',
      enabled: true,
      credential: 'synthetic-secondary-secret',
    });
    await f.service.writeModel(actor, {
      action: 'update',
      allowUnclassified: true,
      model: { id: 'b', accountId: 'secondary', upstreamModelId: 'claude/b', timeoutMs: 500 },
    });
    await f.db.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES('user:admin','limits','USD',100000,100,100,100000,false)",
    );
    await t.test('quota skip', async () => {
      await f.accounts.write(actor, {
        action: 'update',
        accountId: 'synthetic',
        label: 'Limited',
        enabled: true,
        quotaUnit: 'RPD',
        quotaLimit: 1,
      });
      await f.db.query(
        "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms) VALUES('prior','prior','user:admin','a','synthetic',1,1000)",
      );
      const targets = createRoutingTargetStateStore();
      let releasedProbes = 0;
      const result = await f.invoke(
        f.runtime({
          targetStateStore: {
            ...targets,
            acquireProbe: () => ({ allowed: true, halfOpenProbe: true }),
            releaseProbe: (key, now) => {
              releasedProbes++;
              targets.releaseProbe(key, now);
            },
          },
        }),
        'router/priority',
      );
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal((result.body as { selectedModel: string }).selectedModel, 'b');
      const skipped = await f.db.query(
        "SELECT attempt_id,debit::text FROM routing_reservation_attempts WHERE candidate_id='a'",
      );
      assert.deepEqual(skipped.rows, [{ attempt_id: null, debit: '0' }]);
      assert.equal(releasedProbes, 1, 'quota-skipped half-open probe releases before fallback');
    });
    await t.test('network fallback', async () => {
      await f.accounts.write(actor, {
        action: 'update',
        accountId: 'synthetic',
        label: 'Ready',
        enabled: true,
        quotaLimit: null,
      });
      const success = syntheticHttps((wire) => ({
        status: 200,
        body: f.completion((JSON.parse(wire) as { model: string }).model),
      }));
      const runtime = f.runtime({
        httpsRequest: (options, receive) => {
          if (options.hostname !== 'api.cerebras.ai') return success(options, receive);
          const req = new EventEmitter() as ClientRequest;
          req.destroy = () => req;
          req.end = (() => {
            queueMicrotask(() => req.emit('error', new Error('synthetic network failure')));
            return req;
          }) as ClientRequest['end'];
          return req;
        },
      });
      const result = await f.invoke(runtime, 'router/priority');
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal((result.body as { selectedModel: string }).selectedModel, 'b');
    });
  } finally {
    await f.close();
  }
});

test('Google accounts default to uncapped PAYG, honor explicit caps, and route paid Gemini models', async () => {
  const f = await executionFixture();
  try {
    const createGoogle = (accountId: string, extra: Record<string, unknown> = {}) =>
      f.accounts.write(actor, {
        action: 'create',
        accountId,
        providerKind: 'google',
        origin: 'https://generativelanguage.googleapis.com',
        label: accountId,
        enabled: true,
        credential: `synthetic-${accountId}-secret`,
        ...extra,
      });
    const stored = async (accountId: string) =>
      (
        await f.db.query(
          `SELECT billing_tier, quota_unit, quota_limit::text AS quota_limit, quota_reset_policy
           FROM management_provider_accounts WHERE account_id=$1`,
          [accountId],
        )
      ).rows[0];
    assert.equal((await createGoogle('google-main')).status, 'ok');
    assert.equal((await createGoogle('google-payg', { billingTier: 'payg' })).status, 'ok');
    assert.equal(
      (
        await createGoogle('google-capped', {
          quotaUnit: 'RPD',
          quotaLimit: 1500,
          quotaResetPolicy: 'midnight_pt',
        })
      ).status,
      'ok',
    );
    assert.deepEqual(await stored('google-main'), {
      billing_tier: 'payg',
      quota_unit: null,
      quota_limit: null,
      quota_reset_policy: null,
    });
    assert.deepEqual(await stored('google-payg'), {
      billing_tier: 'payg',
      quota_unit: null,
      quota_limit: null,
      quota_reset_policy: null,
    });
    assert.deepEqual(await stored('google-capped'), {
      billing_tier: 'capped',
      quota_unit: 'RPD',
      quota_limit: '1500',
      quota_reset_policy: 'midnight_pt',
    });

    // Paid/unpriced Gemini models still sync, enable, and route with the uncapped default account.
    assert.deepEqual(
      await f.service.synchronizeModels(actor, 'google-main', [
        {
          id: 'gemini-3-flash',
          modality: 'chat',
          inputModalities: ['text'],
          outputModalities: ['text'],
          supportedEndpoints: ['/v1/chat/completions'],
          classificationSource: 'provider',
        },
      ]),
      { added: 1 },
    );
    const syncedModel = (await f.service.listModels()).find(
      (model) => model.accountId === 'google-main' && model.upstreamModelId === 'gemini-3-flash',
    );
    assert.ok(syncedModel);
    assert.equal(syncedModel.enabled, false);
    await f.service.writeModel(actor, {
      action: 'set-enabled',
      id: syncedModel.id,
      enabled: true,
    });
    for (const [id, accountId] of [
      ['gemini-payg', 'google-payg'],
      ['gemini-capped', 'google-capped'],
    ] as const) {
      await f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: {
          id,
          accountId,
          upstreamModelId: 'gemini-3-flash',
          enabled: true,
          timeoutMs: 30000,
        },
      });
    }

    for (const [providerId, modelId] of [
      ['google-main', syncedModel.id],
      ['google-payg', 'gemini-payg'],
      ['google-capped', 'gemini-capped'],
    ] as const) {
      await f.db.query(
        `INSERT INTO self_service_attempt_liabilities
           (attempt_id, request_id, principal_id, model_id, provider_id, ceiling_usd, occurred_at_ms, quota_units)
         SELECT $1 || '-' || g, $1 || '-' || g, 'user:admin', $2, $1, 1, 900, 1
         FROM generate_series(1, 1500) AS g`,
        [providerId, modelId],
      );
    }

    const upstreamCalls: string[] = [];
    const geminiResponse = JSON.stringify({
      candidates: [
        { content: { role: 'model', parts: [{ text: 'Answer gemini' }] }, finishReason: 'STOP' },
      ],
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
    });
    const runtime = f.runtime({
      httpsRequest: syntheticHttps((_body, path) => {
        upstreamCalls.push(path);
        return { status: 200, body: geminiResponse };
      }),
    });
    const defaultUncapped = await f.invoke(runtime, syncedModel.id);
    assert.equal(defaultUncapped.status, 200, JSON.stringify(defaultUncapped.body));
    const paygUncapped = await f.invoke(runtime, 'gemini-payg');
    assert.equal(paygUncapped.status, 200, JSON.stringify(paygUncapped.body));
    assert.equal(upstreamCalls.length, 2);
    assert.ok(
      upstreamCalls.every((path) => path.includes('/v1beta/models/gemini-3-flash:generateContent')),
    );
    assert.ok(JSON.stringify(defaultUncapped.body).includes('Answer gemini'));
    assert.ok(JSON.stringify(paygUncapped.body).includes('Answer gemini'));

    const capped = await f.invoke(runtime, 'gemini-capped');
    assert.equal(capped.status, 502, JSON.stringify(capped.body));
    const cappedBody = capped.body as unknown as {
      error?: { code?: string };
      trace?: { attempts?: readonly { status?: string; fallbackReason?: string }[] };
    };
    assert.equal(cappedBody.error?.code, 'upstream_failed');
    assert.deepEqual(
      cappedBody.trace?.attempts?.map((attempt) => [attempt.status, attempt.fallbackReason]),
      [['skipped', 'quota']],
    );
    assert.equal(upstreamCalls.length, 2);
  } finally {
    await f.close();
  }
});

test('review P2 external IAM and concurrency denials append gateway audit and cleanup releases local slots', async () => {
  const f = await executionFixture();
  try {
    const runtime = f.runtime();
    const denied = { ...f.principal, statements: [] };
    const route = await runtime.resolveRoute('a', denied);
    assert.ok(route);
    await runtime.invokeOwned({
      route,
      principal: denied,
      requestId: 'iam-denied',
      request: { model: 'a', messages: [{ role: 'user', content: 'Hello' }] },
      signal: new AbortController().signal,
    });
    assert.equal(
      (await f.db.query("SELECT kind FROM gateway_audit_events WHERE request_id='iam-denied'")).rows
        .length,
      1,
    );
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocked = f.runtime({
      loadJevChoice: async () => {
        await gate;
        return undefined;
      },
    });
    const pending = Array.from({ length: 4 }, () => f.invoke(blocked, 'router/jev'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const limited = await f.invoke(blocked, 'a');
    assert.equal(limited.status, 429);
    const deniedAudit = await f.db.query(
      "SELECT details FROM gateway_audit_events WHERE kind='owned-denied'",
    );
    assert.ok(deniedAudit.rows.length >= 2);
    release?.();
    await Promise.all(pending);
    await f.db.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES('user:admin','limits','USD',100000,100,100,100000,false)",
    );
    const bad = f.runtime({
      connection: {
        query: f.connection.query,
        transaction: (callback) =>
          f.connection.transaction((tx) =>
            callback({
              ...tx,
              query: (sql, params) => {
                if (sql.startsWith('UPDATE routing_reservations SET owner_token=NULL'))
                  throw new Error('cleanup unavailable');
                return tx.query(sql, params);
              },
            }),
          ),
      },
    });
    for (let n = 0; n < 5; n++) {
      const result = await f.invoke(bad, 'b');
      assert.notEqual(result.status, 429, 'failed cleanup must not exhaust process-local slots');
    }
  } finally {
    await f.close();
  }
});

test('review P2 collided registrations can be disabled and deleted; registration uses exact egress origins', async () => {
  const f = await executionFixture();
  try {
    const registry = {
      version: 'static',
      providers: [
        { id: 'p', kind: 'openai', origin: 'https://api.openai.com', credentialRef: 'p' },
      ],
      mappings: [
        {
          alias: 'a',
          transportProviderId: 'p',
          providerId: 'p',
          upstreamModelId: 'claude/a',
          providerSlug: null,
          verified: true,
        },
      ],
    };
    const collided = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      loadStaticRegistry: async () => registry,
    });
    await collided.writeModel(actor, { action: 'set-enabled', id: 'a', enabled: false });
    // A model leaves its router first; a collision does not get in the way of that either.
    await collided.saveRouters(actor, { expectedGeneration: 1, routers: [] });
    await collided.writeModel(actor, { action: 'delete', id: 'a' });
    for (const [index, origin] of [
      'https://openrouter.ai.',
      'https://provider.example.com.',
      'https://8.8.8.8',
      'https://provider.example.com:8443',
    ].entries()) {
      const accountId = `invalid-${index}`;
      await f.accounts.write(actor, {
        action: 'create',
        accountId,
        providerKind: 'custom',
        label: 'Invalid egress',
        origin,
        enabled: true,
        credential: 'synthetic-secret',
      });
      await assert.rejects(
        f.service.writeModel(actor, {
          action: 'create',
          allowUnclassified: true,
          model: { id: accountId, accountId, upstreamModelId: 'claude/a' },
        }),
      );
    }
  } finally {
    await f.close();
  }
});

test('review P2 function controls and continuation history require tools capability before contact', async () => {
  const f = await executionFixture();
  try {
    let contacts = 0;
    const runtime = f.runtime({
      httpsRequest: syntheticHttps(() => {
        contacts++;
        return { status: 200, body: f.completion('a') };
      }),
    });
    for (const extra of [
      { tool_choice: 'none' },
      { parallel_tool_calls: false },
      {
        messages: [
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'call1', type: 'function', function: { name: 'f', arguments: '{}' } },
            ],
          },
          { role: 'tool', tool_call_id: 'call1', content: 'done' },
        ],
      },
    ]) {
      const result = await runtime.playground(
        f.principal,
        { model: 'a', messages: [{ role: 'user', content: 'Hello' }], ...extra },
        new AbortController().signal,
        randomUUID(),
      );
      assert.equal(result.status, 400);
    }
    assert.equal(contacts, 0);
  } finally {
    await f.close();
  }
});

test('review P2 management mutations audit once, audit denials accurately, and listed model details resolve', async () => {
  const f = await executionFixture();
  try {
    let duplicate = 0;
    const models = {
      ...f.service,
      audit: async (...args: Parameters<typeof f.service.audit>) => {
        if (['registered-models-write', 'router-models-save'].includes(args[1])) {
          duplicate++;
          throw new Error('duplicate audit must not run after commit');
        }
        await f.service.audit(...args);
      },
    };
    const session = await managementFixture(f, { models });
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'create',
          allowUnclassified: true,
          model: { id: 'c', accountId: 'synthetic', upstreamModelId: 'claude/c' },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await session.post('/management/v1/router-models/save', {
          expectedGeneration: 1,
          routers: [],
        })
      ).status,
      200,
    );
    assert.equal(duplicate, 0);
    assert.equal((await session.get('/management/v1/models/a')).status, 200);
  } finally {
    await f.close();
  }
});

for (const phase of ['second attempt', 'management audit'] as const) {
  test(`Playground guard retains completed attempts during ${phase}`, async (t) => {
    const f = await executionFixture();
    let finish = () => {};
    const audited = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let calls = 0;
    const runtime = f.runtime({
      httpsRequest: syntheticHttps(() => {
        if (++calls === 2 && phase === 'second attempt') t.mock.timers.tick(25_000);
        return { status: 503, body: 'private upstream text' };
      }),
    });
    try {
      const session = await managementFixture(f, {
        runtime,
        models: {
          ...f.service,
          audit: async (...args) => {
            if (args[1] === 'playground-test' && phase === 'management audit')
              t.mock.timers.tick(25_000);
            await f.service.audit(...args);
            if (args[1] === 'playground-test') finish();
          },
        },
      });
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const result = await session.post('/management/v1/playground/test', {
        model: 'router/priority',
        messages: [{ role: 'user', content: 'private prompt' }],
      });
      await audited;
      assert.equal(result.status, 504);
      const text = await result.text();
      assert.doesNotMatch(text, /private upstream text|private prompt/);
      const body = JSON.parse(text);
      assert.equal(body.error.code, 'playground_timeout');
      assert.ok(body.request_id);
      assert.equal(body.trace?.requestId, body.request_id);
      assert.equal(body.trace.attempts.length, phase === 'second attempt' ? 1 : 2);
      assert.equal(body.trace.attempts[0].candidateId, 'a');
    } finally {
      t.mock.timers.reset();
      await f.close();
    }
  });
}

test('a failed Playground request returns its sanitized attempts and reasons', async () => {
  const f = await executionFixture();
  try {
    const runtime = f.runtime({
      httpsRequest: syntheticHttps((body) => ({
        status: (JSON.parse(body) as { model: string }).model === 'a' ? 429 : 503,
        body: 'private upstream detail',
      })),
    });
    const session = await managementFixture(f, { runtime });
    const failed = await session.post('/management/v1/playground/test', {
      model: 'router/priority',
      messages: [{ role: 'user', content: 'private prompt text' }],
    });
    assert.equal(failed.status, 502);
    const text = await failed.text();
    const body = JSON.parse(text) as {
      error: { code: string };
      trace: { attempts: { candidateId: string; httpStatus: number; errorClass: string }[] };
    };
    assert.equal(body.error.code, 'upstream_failed');
    assert.deepEqual(
      body.trace.attempts.map((a) => [a.candidateId, a.httpStatus, a.errorClass]),
      [
        ['a', 429, 'rate-limit'],
        ['b', 503, 'server-error'],
      ],
    );
    assert.doesNotMatch(text, /private upstream detail|private prompt text|synthetic-secret/u);
  } finally {
    await f.close();
  }
});

test('a Playground conversation above 32 KiB reaches the model limit check', async () => {
  const f = await executionFixture();
  try {
    const session = await managementFixture(f, {});
    const send = (model: string) =>
      session.post('/management/v1/playground/test', {
        model,
        messages: [{ role: 'user', content: 'x'.repeat(40000) }],
      });
    await f.service.writeModel(actor, {
      action: 'update',
      model: {
        id: 'b',
        accountId: 'synthetic',
        upstreamModelId: 'claude/b',
        enabled: true,
        maxInputTokens: 100000,
      },
    });
    assert.equal((await send('a')).status, 400);
    assert.equal((await send('b')).status, 200);
  } finally {
    await f.close();
  }
});

test('catalogue loading never consumes the shared live-test allowance', async () => {
  const f = await executionFixture();
  let catalogCalls = 0;
  try {
    const runtime = f.runtime({
      httpsRequest: syntheticHttps((body) => {
        if (!body) {
          catalogCalls++;
          return { status: 200, body: JSON.stringify({ data: [{ id: 'a' }] }) };
        }
        return {
          status: 200,
          body: JSON.stringify({
            ...JSON.parse(f.completion('a')),
            usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
          }),
        };
      }),
    });
    const session = await managementFixture(f, { runtime });
    for (let index = 0; index < 13; index++)
      assert.equal(
        (
          await session.post('/management/v1/provider-accounts/discover-models', {
            accountId: 'synthetic',
          })
        ).status,
        200,
      );
    assert.equal(catalogCalls, 1);
    for (let index = 0; index < 12; index++)
      assert.equal(
        (
          await session.post('/management/v1/playground/test', {
            model: 'a',
            messages: [{ role: 'user', content: 'Hello' }],
          })
        ).status,
        200,
      );
    assert.equal(
      (
        await session.post('/management/v1/playground/test', {
          model: 'a',
          messages: [{ role: 'user', content: 'Hello' }],
        })
      ).status,
      429,
    );
    f.advance(60001);
    assert.equal(
      (
        await session.post('/management/v1/provider-accounts/discover-models', {
          accountId: 'synthetic',
        })
      ).status,
      200,
    );
  } finally {
    await f.close();
  }
});
test('review P2 management audit records invalid input, upstream failure, rate limiting and Publish denial', async () => {
  const f = await executionFixture();
  try {
    const runtime = f.runtime({ httpsRequest: syntheticHttps(() => ({ status: 500, body: '' })) });
    const session = await managementFixture(f, { runtime });
    assert.equal((await session.post('/management/v1/playground/test', {})).status, 400);
    let events = await f.db.query(
      "SELECT outcome FROM self_service_management_audit WHERE operation='playground-test' ORDER BY event_id DESC LIMIT 1",
    );
    assert.deepEqual(events.rows, [{ outcome: 'invalid' }]);
    assert.equal(
      (
        await session.post('/management/v1/playground/test', {
          model: 'a',
          messages: [{ role: 'user', content: 'Hello' }],
        })
      ).status,
      502,
    );
    events = await f.db.query(
      "SELECT outcome FROM self_service_management_audit WHERE operation='playground-test' ORDER BY event_id DESC LIMIT 1",
    );
    assert.deepEqual(events.rows, [{ outcome: 'unavailable' }]);
    for (let n = 0; n < 240; n++) runtime.admitDiscovery('user:admin');
    assert.equal(
      (
        await session.post('/management/v1/provider-accounts/discover-models', {
          accountId: 'synthetic',
        })
      ).status,
      429,
    );
    assert.deepEqual(
      (
        await f.db.query(
          "SELECT outcome FROM self_service_management_audit WHERE operation='provider-models-discover' ORDER BY event_id DESC LIMIT 1",
        )
      ).rows,
      [{ outcome: 'denied' }],
    );
    await f.db.query("UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id='admin'", [
      JSON.stringify([
        { effect: 'Allow', actions: ['routing:WriteConfiguration'], resources: ['*'] },
      ]),
    ]);
    assert.equal(
      (
        await session.post('/management/v1/router-models/save', {
          expectedGeneration: 1,
          routers: [],
        })
      ).status,
      403,
    );
    assert.deepEqual(
      (await f.db.query('SELECT outcome FROM management_auth_audit ORDER BY event_id DESC LIMIT 1'))
        .rows,
      [{ outcome: 'denied' }],
    );
  } finally {
    await f.close();
  }
});

test('review P3 Retry-After survives the fetch bridge, null-body statuses are handled, and keyless anonymous text is valid', async () => {
  const f = await executionFixture();
  try {
    let first = true;
    const response = syntheticHttps((wire) => {
      const model = (JSON.parse(wire) as { model: string }).model;
      if (model === 'a' && first) {
        first = false;
        return { status: 429, body: '' };
      }
      return { status: 200, body: f.completion(model) };
    });
    const runtime = f.runtime({
      httpsRequest: (options, receive) =>
        response(options, (res) => {
          res.headers['retry-after'] = '120';
          receive(res);
        }),
    });
    assert.equal((await f.invoke(runtime, 'router/priority')).status, 200);
    f.advance(31000);
    const stillCooling = await f.invoke(runtime, 'router/priority');
    assert.equal((stillCooling.body as { selectedModel: string }).selectedModel, 'b');
    const noBody = f.runtime({ httpsRequest: syntheticHttps(() => ({ status: 204, body: '' })) });
    const nullStatus = await noBody.playground(
      f.principal,
      { model: 'a', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'null-status',
    );
    assert.equal(nullStatus.status, 502);
    assert.equal(noBody.trace('null-status')?.attempts[0]?.errorClass, 'other');
    await f.accounts.write(actor, {
      action: 'rotate-credential',
      accountId: 'synthetic',
      keyless: true,
    });
    const anonymous = await f.invoke(
      f.runtime({
        httpsRequest: syntheticHttps(() => ({ status: 200, body: f.completion('anonymous') })),
      }),
      'a',
    );
    assert.equal(anonymous.status, 200, JSON.stringify(anonymous.body));
  } finally {
    await f.close();
  }
});
test('review P3 management bootstrap shares target state, traces and configured Jev fallback', async () => {
  const f = await executionFixture();
  let running: Awaited<ReturnType<typeof startBuiltinManagementRuntime>> | undefined;
  try {
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'synthetic',
      label: 'Limited',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 1,
    });
    await f.db.query(
      "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms) VALUES('prior','prior','user:admin','a','synthetic',1,1000)",
    );
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    assert.ok(address && typeof address !== 'string');
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const traces = createRoutingTraceStore();
    const targets = createRoutingTargetStateStore();
    let snapshots = 0;
    let decisions = 0;
    const connection = { ...f.connection, close: async () => {} };
    running = await startBuiltinManagementRuntime({
      origin: 'https://management.example.com',
      host: '127.0.0.1',
      port: address.port,
      now: () => 1000,
      openConnection: () => connection,
      providerAccounts: { openConnection: () => connection, wrappingKeyFile: f.keyFile },
      traceStore: traces,
      targetStateStore: {
        ...targets,
        snapshotMap: (now) => {
          snapshots++;
          return targets.snapshotMap(now);
        },
      },
      jevChoice: {
        origin: 'https://jev.sanhouse.kr',
        decide: async () => {
          decisions++;
          return { outcome: 'selected', choice: 'b', fallbackStrategy: 'priority' };
        },
      },
    });
    const send = async (request: Request) => {
      const body = request.body ? await request.text() : undefined;
      return new Promise<Response>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port: address.port,
            path: new URL(request.url).pathname,
            method: request.method,
            headers: {
              ...Object.fromEntries(request.headers),
              ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('error', reject);
            res.on('end', () => {
              const headers = new Headers();
              for (const [name, value] of Object.entries(res.headers)) {
                for (const entry of Array.isArray(value)
                  ? value
                  : value === undefined
                    ? []
                    : [value])
                  headers.append(name, entry);
              }
              resolve(
                new Response(Buffer.concat(chunks), { status: res.statusCode ?? 500, headers }),
              );
            });
          },
        );
        req.on('error', reject);
        req.end(body);
      });
    };
    const session = await managementFixture(f, { send });
    const live = await session.post('/management/v1/playground/test', {
      model: 'router/jev',
      messages: [{ role: 'user', content: 'Hello' }],
    });
    assert.equal(decisions, 1, await live.text());
    assert.ok(snapshots > 0);
    assert.equal(traces.list().length, 1);
  } finally {
    await running?.close();
    await f.close();
  }
});

function syntheticHttps(
  reply: (body: string, path: string) => { status: number; body: string; hang?: boolean },
): HttpsRequestPort {
  return (options, receive) => {
    const req = new EventEmitter() as ClientRequest;
    req.destroy = () => req;
    req.end = ((chunk: Uint8Array) => {
      const normalized = Buffer.from(chunk)
        .toString('utf8')
        .replace(/"model":"claude\/([^"]+)"/gu, '"model":"$1"');
      const result = reply(normalized, String(options.path));
      if (result.hang) return req;
      const res = new EventEmitter() as IncomingMessage;
      res.statusCode = result.status;
      res.headers = {};
      res.destroy = () => res;
      queueMicrotask(() => {
        receive(res);
        res.emit('data', Buffer.from(result.body));
        res.emit('end');
      });
      return req;
    }) as ClientRequest['end'];
    return req;
  };
}

test('THE-276 authenticated router ID calls preserve alternate-account and fallback bounds', async (t) => {
  for (const scenario of [
    'quota',
    'cooldown',
    'disabled',
    '429',
    'verified-404',
    'ambiguous-404',
    'deny-alternate',
    'attempt-cap',
    'deadline',
    'reservation-denied',
  ] as const) {
    await t.test(scenario, async () => {
      const f = await executionFixture();
      try {
        await f.accounts.write(actor, {
          action: 'create',
          accountId: 'alternate',
          providerKind: 'groq',
          origin: 'https://api.groq.com',
          label: 'Alternate',
          enabled: true,
          credential: 'synthetic-alternate-secret',
        });
        await f.service.writeModel(actor, {
          action: 'update',
          allowUnclassified: true,
          model: { id: 'b', accountId: 'alternate', upstreamModelId: 'claude/b', timeoutMs: 30000 },
        });
        await f.service.writeModel(actor, {
          action: 'update',
          allowUnclassified: true,
          model: { id: 'a', accountId: 'synthetic', upstreamModelId: 'claude/a', timeoutMs: 30000 },
        });
        if (scenario === 'verified-404') {
          await f.accounts.write(actor, {
            action: 'create',
            accountId: 'direct-openai',
            providerKind: 'openai',
            origin: 'https://api.openai.com',
            label: 'Direct OpenAI synthetic',
            enabled: true,
            credential: 'synthetic-openai-secret',
          });
          await f.service.writeModel(actor, {
            action: 'update',
            allowUnclassified: true,
            model: {
              id: 'a',
              accountId: 'direct-openai',
              upstreamModelId: 'claude/a',
              timeoutMs: 30000,
            },
          });
        }
        await f.service.saveRouters(actor, {
          expectedGeneration: 1,
          routers: [
            {
              id: 'router/custom-1',
              strategy: 'priority',
              candidates: [
                { modelId: 'a', priority: 0 },
                { modelId: 'b', priority: 1 },
              ],
              maxAttempts: scenario === 'attempt-cap' ? 1 : 2,
              totalTimeoutMs: scenario === 'deadline' ? 10000 : 60000,
            },
          ],
        });
        const saved = await f.service.listRouters();
        if (scenario === 'quota') {
          await f.accounts.write(actor, {
            action: 'update',
            accountId: 'synthetic',
            label: 'Limited',
            enabled: true,
            quotaUnit: 'RPD',
            quotaLimit: 1,
          });
          await f.db.query(
            "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms) VALUES('prior','prior','user:admin','a','synthetic',1,1000)",
          );
        }
        if (scenario === 'cooldown')
          await f.accounts.write(actor, {
            action: 'set-cooldown',
            accountId: 'synthetic',
            cooldownUntilMs: 90000,
          });
        if (scenario === 'disabled')
          await f.accounts.write(actor, {
            action: 'set-enabled',
            accountId: 'synthetic',
            enabled: false,
          });
        if (scenario === 'deny-alternate')
          await f.db.query('UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id=$2', [
            JSON.stringify([
              ...f.principal.statements,
              { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:alternate'] },
            ]),
            'admin',
          ]);
        await f.db.query(
          "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES('user:admin','limits','USD',100000,100,100,100000,$1)",
          [scenario === 'reservation-denied'],
        );
        const contacts: string[] = [];
        const makeRuntime = () =>
          f.runtime({
            httpsRequest: syntheticHttps((wire) => {
              const { model } = JSON.parse(wire) as { model: string };
              contacts.push(model);
              if (model === 'b') return { status: 200, body: f.completion(model) };
              if (scenario === 'deadline') f.advance(11000);
              return {
                status: scenario.endsWith('404') ? 404 : 429,
                body:
                  scenario === 'verified-404'
                    ? JSON.stringify({
                        error: { type: 'invalid_request_error', code: 'model_not_found' },
                      })
                    : 'private synthetic error',
              };
            }),
          });
        const session = await managementFixture(f, { runtime: makeRuntime(), socket: true });
        try {
          // Independent runtime per API request isolates each boundary's first-failure case;
          // persistent cooldown behavior is exercised by the existing strategy tests.
          const gateway = (request: Request) =>
            createPostgresOwnedChatHandler({
              connection: f.connection,
              now: () => 1000,
              newRequestId: randomUUID,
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
              selfServiceRuntime: makeRuntime(),
            })(request);
          const tokens = createProxyTokenService({
            store: createPostgresProxyCredentialStore(f.connection),
            now: () => 1000,
          });
          const issued = await tokens.issue({
            principalId: f.principal.id,
            actorId: f.principal.id,
            requestId: 'issue',
            expiresAt: 100000,
          });
          const socket = createNodeRequestServer(gateway);
          await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve));
          try {
            const address = socket.address();
            assert.ok(address && typeof address === 'object');
            const request = {
              model: 'router/custom-1',
              messages: [{ role: 'user', content: 'Hello' }],
            };
            for (const path of ['playground', '/v1/chat/completions', '/api/v1/chat/completions']) {
              contacts.length = 0;
              const answer: Response =
                path === 'playground'
                  ? await session.post('/management/v1/playground/test', request)
                  : await fetch(`http://127.0.0.1:${address.port}${path}`, {
                      method: 'POST',
                      headers: {
                        authorization: `Bearer ${issued.token}`,
                        'content-type': 'application/json',
                      },
                      body: JSON.stringify(request),
                    });
              const body = await answer.text();
              // Keep the next independent request aligned with the authentication clock.
              if (scenario === 'deadline' && contacts.includes('a')) f.advance(-11000);
              const success = ['quota', 'cooldown', 'disabled', '429', 'verified-404'].includes(
                scenario,
              );
              assert.equal(answer.status === 200, success, `${path}: ${body}`);
              assert.deepEqual(
                contacts,
                scenario === 'reservation-denied'
                  ? []
                  : ['quota', 'cooldown', 'disabled'].includes(scenario)
                    ? ['b']
                    : success
                      ? ['a', 'b']
                      : ['a'],
                `${path}: ${body}`,
              );
              assert.doesNotMatch(
                body,
                /private synthetic error|synthetic-(?:alternate|openai|provider)-secret/u,
              );
              if (success) assert.match(body, /Answer b/u);
            }
          } finally {
            await new Promise<void>((resolve, reject) =>
              socket.close((e) => (e ? reject(e) : resolve())),
            );
          }
        } finally {
          await session.close();
        }
        assert.deepEqual(
          await f.service.listRouters(),
          saved,
          'execution preserves saved order and budgets',
        );
        if (scenario === 'quota') {
          const slots = await f.db.query(
            "SELECT attempt_id,debit::text FROM routing_reservation_attempts WHERE candidate_id='a'",
          );
          assert.equal(slots.rows.length, 3);
          assert.deepEqual(
            slots.rows,
            Array.from({ length: 3 }, () => ({ attempt_id: null, debit: '0' })),
          );
        }
        if (scenario === 'reservation-denied')
          assert.equal(
            (await f.db.query('SELECT * FROM self_service_attempt_liabilities')).rows.length,
            0,
          );
      } finally {
        await f.close();
      }
    });
  }
});

test('self-service runtime accepts and revokes an indefinite proxy credential', async () => {
  const f = await executionFixture();
  try {
    const gateway = createPostgresOwnedChatHandler({
      connection: f.connection,
      now: () => 1000,
      newRequestId: () => randomUUID(),
      bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
      resolveSecret: async () => undefined,
      loadRuntimeApproval: async () => undefined,
      readHealth: () => {
        throw new Error('Legacy health must not be read');
      },
      resolveEvidence: async () => undefined,
      selfServiceRuntime: f.runtime(),
    });
    const tokens = createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => 1000,
    });
    const issued = await tokens.issue({
      principalId: f.principal.id,
      actorId: f.principal.id,
      requestId: 'indefinite-issue',
      expiresAt: 'never',
    });
    f.advance(9000);
    const models = await gateway(
      new Request('https://gateway.example.com/v1/models', {
        headers: { authorization: `Bearer ${issued.token}` },
      }),
    );
    assert.equal(models.status, 200, await models.clone().text());
    assert.equal(
      await tokens.revoke({
        credentialId: issued.credentialId,
        actorId: f.principal.id,
        requestId: 'indefinite-revoke',
      }),
      true,
    );
    assert.equal(
      (
        await gateway(
          new Request('https://gateway.example.com/v1/models', {
            headers: { authorization: `Bearer ${issued.token}` },
          }),
        )
      ).status,
      401,
    );
  } finally {
    await f.close();
  }
});
async function executionFixture() {
  const f = await fixture();
  let time = 1000;
  const statements = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];
  await f.db.query(
    "INSERT INTO iam_principals(principal_id,kind,active) VALUES('user:admin','human',true)",
  );
  await f.db.query(
    "INSERT INTO iam_policies(policy_id,version,statements) VALUES('admin','v1',$1::jsonb)",
    [JSON.stringify(statements)],
  );
  await f.db.query(
    "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES('user:admin','admin')",
  );
  await f.accounts.write(actor, {
    action: 'create',
    accountId: 'synthetic',
    providerKind: 'cerebras',
    origin: 'https://api.cerebras.ai',
    label: 'Synthetic',
    enabled: true,
    credential: 'synthetic-provider-secret',
  });
  // These existing capacity/transport cases exercise explicit broad inventory. Default reviewed
  // selection and missing-store behavior have separate discovery-policy integration cases.
  await f.db.exec(
    await readFile(
      new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
      'utf8',
    ),
  );
  await f.db.query(
    "INSERT INTO self_service_discovery_policy(account_id,version,policy,updated_at_ms) VALUES('synthetic',1,'all',1000)",
  );
  for (const id of ['a', 'b'])
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id,
        accountId: 'synthetic',
        upstreamModelId: `claude/${id}`,
        enabled: true,
        timeoutMs: 500,
      },
    });
  await f.service.saveRouters(actor, {
    expectedGeneration: 0,
    routers: ['priority', 'weighted', 'latency', 'jev'].map((strategy) => ({
      id: `router/${strategy}`,
      strategy,
      enabled: true,
      candidates: [
        { modelId: 'a', priority: 0, weight: 1 },
        { modelId: 'b', priority: 0, weight: 1000 },
      ],
    })),
  });
  const principal = {
    id: 'user:admin',
    active: true,
    credentialId: 'management-session',
    statements,
    policyVersions: [{ id: 'admin', version: 'v1' }],
  };
  const completion = (model: string) =>
    JSON.stringify({
      id: 'response',
      object: 'chat.completion',
      created: 1,
      model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: `Answer ${model}` },
          finish_reason: 'stop',
        },
      ],
    });
  const runtime = (extra: Partial<SelfServiceRuntimePorts> = {}) =>
    createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => time,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticHttps((body) => ({
        status: 200,
        body: completion((JSON.parse(body) as { model: string }).model),
      })),
      ...extra,
    });
  let request = 0;
  const invoke = (executor: ReturnType<typeof runtime>, model: string) =>
    executor.playground(
      principal,
      { model, messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      `test-${++request}`,
    );
  return {
    ...f,
    runtime,
    invoke,
    principal,
    completion,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
async function fixture(deferSelfServiceMigration = false) {
  const database = await openMigrationTestDatabase();
  const db = {
    exec: database.exec,
    close: database.close,
    query: (sql: string, params: readonly unknown[] = []) =>
      database.transaction((tx) => tx.query(sql, params)),
  };
  const connection = {
    query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
    transaction: database.transaction as MigrationConnection['transaction'],
  };
  const sources = await loadPostgresMigrationSources();
  await applyPostgresMigrations(
    connection,
    deferSelfServiceMigration
      ? sources.filter((source) => !['021', '022', '023'].includes(source.version))
      : sources,
    () => 1000,
  );
  await db.exec(
    await readFile(
      new URL('../contracts/sql/encrypted-provider-storage.sql', import.meta.url),
      'utf8',
    ),
  );
  await db.exec(
    await readFile(
      new URL('../contracts/sql/management-provider-accounts.sql', import.meta.url),
      'utf8',
    ),
  );
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-self-service-'));
  const keyFile = join(dir, 'keys.json');
  await writeFile(
    keyFile,
    JSON.stringify({ version: 1, activeKeyId: 'k1', keys: { k1: '11'.repeat(32) } }),
    { mode: 0o600 },
  );
  await chmod(keyFile, 0o600);
  const accounts = createPostgresBuiltinProviderAccountsPort({
    connection,
    wrappingKeyFile: keyFile,
    now: () => 1000,
  });
  const service = createSelfServiceModels({
    connection,
    wrappingKeyFile: keyFile,
    now: () => 1000,
  });
  return {
    db,
    connection,
    accounts,
    service,
    keyFile,
    close: async () => {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function splitRoleFixture(f: Awaited<ReturnType<typeof fixture>>) {
  const suffix = randomUUID().replaceAll('-', '');
  const runtimeRole = `flow_rt_${suffix}`;
  const writerRole = `flow_wr_${suffix}`;
  const readerRole = `flow_rd_${suffix}`;
  const schema = (await f.db.query('SELECT current_schema() AS name')).rows[0] as { name: string };
  for (const contract of ['management-jev-config', 'live-gateway-authorities'])
    await f.db.exec(
      await readFile(new URL(`../contracts/sql/${contract}.sql`, import.meta.url), 'utf8'),
    );
  await f.db.exec(
    (
      await readFile(
        new URL('../contracts/sql/lxc125-inference-grants.sql', import.meta.url),
        'utf8',
      )
    )
      .replaceAll('iamrouter_lxc125_inference', runtimeRole)
      .replaceAll('SCHEMA public', `SCHEMA ${schema.name}`),
  );
  await f.db.exec(`CREATE ROLE ${writerRole} NOLOGIN; CREATE ROLE ${readerRole} NOLOGIN;
    GRANT USAGE ON SCHEMA ${schema.name} TO ${writerRole},${readerRole};
    GRANT SELECT ON management_credentials, iam_principals, iam_roles, iam_policies,
      iam_principal_policies, iam_principal_roles, iam_role_policies, iam_groups,
      iam_group_members, iam_group_policies, iam_inline_policies,
      owned_configuration_revisions, owned_configuration_publication TO ${readerRole};
    GRANT INSERT, SELECT(event_id) ON management_auth_audit TO ${readerRole};
    GRANT USAGE ON SEQUENCE management_auth_audit_event_id_seq TO ${readerRole};
    GRANT INSERT, SELECT(event_id) ON owned_configuration_audit TO ${readerRole};
    GRANT USAGE ON SEQUENCE owned_configuration_audit_event_id_seq TO ${readerRole};
    GRANT SELECT, INSERT, UPDATE, DELETE ON management_provider_accounts,
      provider_credential_envelopes TO ${writerRole};
    GRANT INSERT, SELECT(event_id) ON management_provider_account_audit TO ${writerRole};
    GRANT USAGE ON SEQUENCE management_provider_account_audit_event_id_seq TO ${writerRole};`);
  await f.db.exec(
    (
      await readFile(
        new URL('../contracts/sql/self-service-model-grants.sql', import.meta.url),
        'utf8',
      )
    )
      .replaceAll('iamrouter_self_service_runtime', runtimeRole)
      .replaceAll('iamrouter_self_service_management', writerRole)
      .replaceAll('iamrouter_self_service_reader', readerRole),
  );
  function connection(role: string) {
    const transaction: MigrationConnection['transaction'] = (callback) =>
      f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${role}`);
        return callback(tx);
      });
    return {
      transaction,
      query: (sql: string, params: readonly unknown[]) =>
        transaction((tx) => tx.query(sql, params)),
    };
  }
  return {
    reader: connection(readerRole),
    writer: connection(writerRole),
    runtime: connection(runtimeRole),
    close: () =>
      f.db.exec(
        `DROP OWNED BY ${writerRole},${readerRole},${runtimeRole}; DROP ROLE ${writerRole}; DROP ROLE ${readerRole}; DROP ROLE ${runtimeRole}`,
      ),
  };
}

test('registered models become a live registry; router Save is atomic and revocation removes execution choices', async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.service.listModels(), []);
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'synthetic',
      providerKind: 'cerebras',
      label: 'Synthetic',
      origin: 'https://api.cerebras.ai',
      enabled: true,
      credential: 'synthetic-provider-secret',
    });
    for (const id of ['model-a', 'model-b']) {
      await f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: {
          id,
          accountId: 'synthetic',
          upstreamModelId: `claude/upstream-${id}`,
          enabled: true,
        },
      });
    }
    assert.deepEqual(
      (await f.service.listModels()).map((m) => m.id),
      ['model-a', 'model-b'],
    );
    assert.deepEqual(
      (await f.service.registry()).mappings.map((m) => m.alias),
      ['model-a', 'model-b'],
    );
    const routers = ['priority', 'weighted', 'latency', 'jev'].map((strategy) => ({
      id: `router/${strategy}`,
      strategy,
      enabled: true,
      candidates: [
        { modelId: 'model-a', priority: 0 },
        { modelId: 'model-b', priority: 1 },
      ],
    }));
    const saved = await f.service.saveRouters(actor, { expectedGeneration: 0, routers });
    assert.equal(saved.generation, 1);
    await assert.rejects(
      f.service.saveRouters(actor, {
        expectedGeneration: 1,
        routers: [
          ...routers,
          {
            id: 'router/bad',
            strategy: 'priority',
            enabled: true,
            candidates: [{ modelId: 'missing' }],
          },
        ],
      }),
    );
    assert.equal((await f.service.listRouters()).generation, 1);
    await assert.rejects(f.service.saveRouters(actor, { expectedGeneration: 0, routers }));
    await f.service.writeModel(actor, { action: 'set-enabled', id: 'model-a', enabled: false });
    assert.deepEqual(
      (await f.service.registry()).mappings.map((m) => m.alias),
      ['model-b'],
    );
    await f.accounts.write(actor, {
      action: 'set-enabled',
      accountId: 'synthetic',
      enabled: false,
    });
    assert.deepEqual((await f.service.registry()).mappings, []);
    assert.ok(!JSON.stringify(await f.service.listModels()).includes('synthetic-provider-secret'));
  } finally {
    await f.close();
  }
});

test('Jev wire serializer omits blank and whitespace models and preserves explicit overrides', () => {
  for (const model of [undefined, null, '', ' \t\n ']) {
    assert.equal(
      Object.hasOwn(
        JSON.parse(
          serializeJevDecisionWireBody({
            state: { candidates: [] },
            instruction: 'Choose',
            options: ['a', 'b'],
            model,
          }),
        ),
        'model',
      ),
      false,
    );
  }
  assert.equal(
    JSON.parse(
      serializeJevDecisionWireBody({
        state: { candidates: [] },
        instruction: 'Choose',
        options: ['a', 'b'],
        model: ' custom-decision-model ',
      }),
    ).model,
    'custom-decision-model',
  );
});

test('delegated OpenRouter accounts cannot silently enter the direct self-service authority path', async () => {
  const f = await fixture();
  try {
    for (const providerKind of ['openrouter', 'custom'] as const) {
      await f.accounts.write(actor, {
        action: 'create',
        accountId: providerKind,
        providerKind,
        origin: 'https://openrouter.ai',
        label: 'Delegated',
        enabled: true,
        credential: 'synthetic-openrouter-secret',
      });
      await assert.rejects(
        f.service.writeModel(actor, {
          action: 'create',
          model: {
            id: `delegated-${providerKind}`,
            accountId: providerKind,
            upstreamModelId: 'vendor/model',
            basePath: '/api/v1',
            enabled: true,
          },
        }),
      );
    }
  } finally {
    await f.close();
  }
});

test('empty self-service runtime is deny-only and never loads legacy approval or provider credentials', async () => {
  const f = await fixture();
  try {
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: 'unused',
      now: () => 1000,
    });
    const principal = {
      id: 'user:admin',
      active: true,
      credentialId: 'token',
      statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
      policyVersions: [],
    };
    assert.deepEqual(await runtime.listPublishedModels(principal), []);
    assert.equal(await runtime.resolveRoute('router/priority', principal), undefined);
    for (let n = 0; n < 12; n++) runtime.admitManagement(principal.id);
    assert.throws(() => runtime.admitManagement(principal.id), /Self-service/u);
  } finally {
    await f.close();
  }
});

test('management registration, atomic router Save, external owned HTTP and live Playground execute encrypted DB models', async () => {
  const f = await fixture();
  const roles = process.env.IAMROUTER_MIGRATION_TEST_SOCKET ? await splitRoleFixture(f) : undefined;
  const writer = roles?.writer ?? f.connection;
  const managementModels = createSelfServiceModels({
    connection: writer,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  const providerAccounts = createPostgresBuiltinProviderAccountsPort({
    connection: writer,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  const contacts: { path: string; model?: string; authorization?: string }[] = [];
  let failA = false;
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = body ? (JSON.parse(body) as { model: string }) : undefined;
    contacts.push({
      path: req.url ?? '',
      ...(payload ? { model: payload.model } : {}),
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
    });
    if (req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          data: [
            { id: 'claude/upstream-a', api_key: 'must-not-return' },
            { id: 'claude/upstream-b' },
          ],
        }),
      );
      return;
    }
    if (failA && payload?.model === 'claude/upstream-a') {
      res.writeHead(429);
      res.end('private upstream failure');
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'synthetic',
        object: 'chat.completion',
        created: 1,
        model: payload?.model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: `Answer from ${payload?.model}` },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      }),
    );
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  assert.ok(address && typeof address !== 'string');
  const httpsRequest: HttpsRequestPort = (options, receive) => {
    assert.equal(options.servername, 'api.cerebras.ai');
    assert.equal(options.rejectUnauthorized, true);
    return httpRequest(
      {
        ...options,
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: address.port,
        lookup: undefined,
        agent: false,
      },
      receive,
    );
  };
  try {
    const principalId = 'user:admin';
    await f.db.query(
      "INSERT INTO iam_principals(principal_id,kind,active) VALUES($1,'human',true)",
      [principalId],
    );
    await f.db.query(
      "INSERT INTO iam_policies(policy_id,version,statements) VALUES('admin','v1',$1::jsonb)",
      [JSON.stringify([{ effect: 'Allow', actions: ['*'], resources: ['*'] }])],
    );
    await f.db.query(
      "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES($1,'admin')",
      [principalId],
    );
    await f.db.query(
      "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('admin',$1,$2,'r1',true)",
      [principalId, await hashManagementPassword('StrongPass!2026#Model')],
    );
    const runtime = createSelfServiceRuntime({
      connection: writer,
      models: managementModels,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      httpsRequest,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    });
    const origin = 'https://management.example.com';
    const handler = createBuiltinManagementHandler({
      client: roles?.reader ?? f.connection,
      connection: roles?.reader ?? f.connection,
      origin,
      now: () => 1000,
      providerAccounts,
      selfService: { models: managementModels, runtime },
    });
    const headers = {
      host: 'management.example.com',
      origin,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    };
    const bootstrap = await handler(
      new Request(`${origin}/management/auth/bootstrap`, { headers }),
    );
    const boot = (await bootstrap.json()) as { csrf: string };
    const login = await handler(
      new Request(`${origin}/management/auth/login`, {
        method: 'POST',
        headers: {
          ...headers,
          cookie: bootstrap.headers.getSetCookie()[0]?.split(';')[0] ?? '',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          account: 'admin',
          password: 'StrongPass!2026#Model',
          csrf: boot.csrf,
        }),
      }),
    );
    assert.equal(login.status, 200);
    const session = (await login.json()) as { csrf: string };
    const authHeaders = {
      ...headers,
      cookie: login.headers.getSetCookie()[0]?.split(';')[0] ?? '',
      'x-csrf-token': session.csrf,
      'content-type': 'application/json',
    };
    const post = (path: string, body: unknown) =>
      handler(
        new Request(`${origin}${path}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(body),
        }),
      );
    assert.equal(
      (
        await post('/management/v1/provider-accounts/write', {
          action: 'create',
          accountId: 'synthetic',
          providerKind: 'cerebras',
          label: 'Synthetic',
          origin: 'https://api.cerebras.ai',
          enabled: true,
          credential: 'synthetic-provider-secret',
        })
      ).status,
      201,
    );
    for (const id of ['a', 'b']) {
      const registered = await post('/management/v1/registered-models/write', {
        action: 'create',
        allowUnclassified: true,
        model: {
          id: `model-${id}`,
          accountId: 'synthetic',
          upstreamModelId: `claude/upstream-${id}`,
          enabled: true,
        },
      });
      assert.equal(registered.status, 201, await registered.text());
    }
    const approved = await post('/management/v1/routing-configurations/read', {
      view: 'approved-registry',
    });
    assert.equal(approved.status, 200, await approved.clone().text());
    assert.equal(
      ((await approved.json()) as { registry: { mappings: unknown[] } }).registry.mappings.length,
      2,
    );
    const managementCatalog = await handler(
      new Request(`${origin}/management/v1/models`, { headers: authHeaders }),
    );
    assert.equal(managementCatalog.status, 200);
    assert.equal(((await managementCatalog.json()) as { data: unknown[] }).data.length, 2);
    const discovered = await post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
    });
    assert.equal(discovered.status, 200);
    assert.deepEqual(
      ((await discovered.json()) as { data: { id: string; modality: string }[] }).data.map(
        ({ id, modality }) => ({ id, modality }),
      ),
      [
        { id: 'claude/upstream-a', modality: 'chat' },
        { id: 'claude/upstream-b', modality: 'chat' },
      ],
    );
    const routers = ['priority', 'weighted', 'latency', 'jev', 'custom'].map((strategy) => ({
      id: `router/${strategy}`,
      strategy: strategy === 'custom' ? 'priority' : strategy,
      enabled: true,
      candidates: [
        { modelId: 'model-a', priority: 0 },
        { modelId: 'model-b', priority: 1 },
      ],
    }));
    const save = await post('/management/v1/router-models/save', {
      expectedGeneration: 0,
      routers,
    });
    assert.equal(save.status, 200, await save.text());
    const gateway = createPostgresOwnedChatHandler({
      connection: roles?.runtime ?? f.connection,
      now: () => 1000,
      newRequestId: (() => {
        let n = 0;
        return () => `http-${++n}`;
      })(),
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
        connection: roles?.runtime ?? f.connection,
        models: createSelfServiceModels({
          connection: roles?.runtime ?? f.connection,
          wrappingKeyFile: f.keyFile,
          now: () => 1000,
        }),
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        httpsRequest,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      }),
    });
    const tokens = createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => 1000,
    });
    const issued = await tokens.issue({
      principalId,
      actorId: principalId,
      requestId: 'issue',
      expiresAt: 100000,
    });
    const catalog = await gateway(
      new Request('https://gateway.example.com/v1/models', {
        headers: { authorization: `Bearer ${issued.token}` },
      }),
    );
    assert.equal(catalog.status, 200, await catalog.clone().text());
    assert.equal(((await catalog.json()) as { data: unknown[] }).data.length, 7);
    for (const router of routers) {
      const answer = await gateway(
        new Request('https://gateway.example.com/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: router.id,
            messages: [{ role: 'user', content: 'Hello' }],
          }),
        }),
      );
      assert.equal(answer.status, 200, await answer.clone().text());
      assert.match(await answer.text(), /Answer from claude\/upstream-a/u);
    }
    failA = true;
    const live = await post('/management/v1/playground/test', {
      model: 'router/priority',
      messages: [{ role: 'user', content: 'Hello' }],
    });
    assert.equal(live.status, 200, await live.clone().text());
    const telemetry = (await live.json()) as {
      selectedModel: string;
      trace: { attempts: { status: string }[] };
      billingStatus: string;
    };
    assert.equal(telemetry.selectedModel, 'model-b');
    assert.deepEqual(
      telemetry.trace.attempts.map((a) => a.status),
      ['failed', 'succeeded'],
    );
    assert.equal(telemetry.billingStatus, 'unverified');
    assert.ok(!JSON.stringify(telemetry).includes('synthetic-provider-secret'));
    assert.ok(!JSON.stringify(telemetry).includes('provider-account:'));
    assert.ok(contacts.every((call) => call.authorization === 'Bearer synthetic-provider-secret'));
    assert.ok(
      (await f.db.query('SELECT * FROM self_service_attempt_liabilities')).rows.length >= 7,
    );
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'synthetic',
      label: 'Synthetic',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 1,
    });
    const contactCount = contacts.length;
    const quotaDenied = await runtime.playground(
      {
        id: principalId,
        active: true,
        credentialId: 'management-session',
        statements: [{ effect: 'Allow', actions: ['*'], resources: ['*'] }],
        policyVersions: [{ id: 'admin', version: 'v1' }],
      },
      { model: 'model-b', messages: [{ role: 'user', content: 'Quota' }] },
      new AbortController().signal,
      'quota-test',
    );
    assert.ok(quotaDenied.status >= 400);
    assert.equal(contacts.length, contactCount);
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'synthetic',
      label: 'Synthetic',
      enabled: true,
      quotaLimit: null,
    });
    await f.db.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limits-v1','USD',100000,1,10,100000,false)",
      [principalId],
    );
    const limitedCall = () =>
      gateway(
        new Request('https://gateway.example.com/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: 'model-b',
            messages: [{ role: 'user', content: 'Budgeted' }],
          }),
        }),
      );
    const budgeted = await limitedCall();
    assert.equal(budgeted.status, 200, await budgeted.clone().text());
    assert.equal((await limitedCall()).status, 429);
    assert.deepEqual((await f.db.query('SELECT debit FROM routing_reservation_attempts')).rows, [
      { debit: null },
    ]);
    const noCsrf = await handler(
      new Request(`${origin}/management/v1/playground/test`, {
        method: 'POST',
        headers: { ...authHeaders, 'x-csrf-token': 'wrong' },
        body: '{}',
      }),
    );
    assert.equal(noCsrf.status, 403);
    assert.equal((await gateway(new Request('https://gateway.example.com/v1/models'))).status, 401);
    assert.equal(
      (
        await post('/management/v1/registered-models/write', {
          action: 'set-enabled',
          id: 'model-b',
          enabled: false,
        })
      ).status,
      200,
    );
    await tokens.revoke({
      credentialId: issued.credentialId,
      actorId: principalId,
      requestId: 'revoke',
    });
    assert.equal(
      (
        await gateway(
          new Request('https://gateway.example.com/v1/models', {
            headers: { authorization: `Bearer ${issued.token}` },
          }),
        )
      ).status,
      401,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      upstream.close((error) => (error ? reject(error) : resolve())),
    );
    await roles?.close();
    await f.close();
  }
});

test('self-service strategies use actual weights, measured latency and the eligible Jev choice', async () => {
  const f = await executionFixture();
  try {
    const weighted = await f.invoke(f.runtime({ random: () => 0.99 }), 'router/weighted');
    assert.equal((weighted.body as { selectedModel: string }).selectedModel, 'b');
    let failA = false;
    const latency = f.runtime({
      random: () => 0.99,
      httpsRequest: syntheticHttps((wire) => {
        const model = (JSON.parse(wire) as { model: string }).model;
        if (failA && model === 'a') return { status: 429, body: '' };
        f.advance(model === 'a' ? 100 : 1);
        return { status: 200, body: f.completion(model) };
      }),
    });
    for (let n = 0; n < 5; n++)
      assert.equal((await f.invoke(latency, 'router/latency')).status, 200);
    failA = true;
    for (let n = 0; n < 5; n++)
      assert.equal((await f.invoke(latency, 'router/latency')).status, 200);
    failA = false;
    f.advance(31000);
    const fast = await f.invoke(latency, 'router/latency');
    assert.equal((fast.body as { selectedModel: string }).selectedModel, 'b');
    let jevCalls = 0;
    const jev = f.runtime({
      loadJevChoice: async () => ({
        origin: 'https://jev.example.com',
        decide: async ({ candidates }) => {
          jevCalls++;
          assert.deepEqual(
            candidates.map((c) => c.id),
            ['a', 'b'],
          );
          return { outcome: 'selected', choice: 'b', fallbackStrategy: 'priority' };
        },
      }),
    });
    const chosen = await f.invoke(jev, 'router/jev');
    assert.equal(chosen.status, 200);
    assert.equal((chosen.body as { selectedModel: string }).selectedModel, 'b');
    assert.equal(jevCalls, 1);
  } finally {
    await f.close();
  }
});

test('429, 5xx, timeout and Jev errors fall back through the shared real execution pipeline', async (t) => {
  const f = await executionFixture();
  try {
    for (const failure of [429, 500, 503, 'timeout', 'jev-error'] as const) {
      await t.test(String(failure), async () => {
        const runtime = f.runtime({
          random: () => 0,
          loadJevChoice: async () => {
            throw new Error('synthetic private Jev failure');
          },
          httpsRequest: syntheticHttps((wire) => {
            const model = (JSON.parse(wire) as { model: string }).model;
            if (model === 'a' && failure !== 'jev-error')
              return {
                status: typeof failure === 'number' ? failure : 200,
                body: '',
                ...(failure === 'timeout' ? { hang: true } : {}),
              };
            return { status: 200, body: f.completion(model) };
          }),
        });
        const result = await f.invoke(
          runtime,
          failure === 'jev-error' ? 'router/jev' : 'router/priority',
        );
        assert.equal(result.status, 200, JSON.stringify(result.body));
        const telemetry = result.body as {
          selectedModel: string;
          trace: { attempts: readonly { status: string }[]; jev?: { outcome: string } };
        };
        assert.equal(telemetry.selectedModel, failure === 'jev-error' ? 'a' : 'b');
        if (failure === 'jev-error') assert.equal(telemetry.trace.jev?.outcome, 'error');
        else
          assert.deepEqual(
            telemetry.trace.attempts.map((a) => a.status),
            ['failed', 'succeeded'],
          );
      });
    }
  } finally {
    await f.close();
  }
});

test('THE-263 / e23045: verified OpenAI 404 is nonbillable failover; non-OpenAI 404 without usage/content retries unverified; usage/content/faults stop', async (t) => {
  const f = await executionFixture();
  try {
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'openai-direct',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      label: 'OpenAI Direct',
      enabled: true,
      credential: 'synthetic-openai-secret',
    });
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'nvidia-nim',
      providerKind: 'nvidia',
      origin: 'https://integrate.api.nvidia.com',
      label: 'NVIDIA NIM',
      enabled: true,
      credential: 'synthetic-nvidia-secret',
    });
    for (const entry of [
      { id: 'oa-missing', accountId: 'openai-direct', upstreamModelId: 'gpt-4o-retired' },
      { id: 'oa-backup', accountId: 'openai-direct', upstreamModelId: 'gpt-4o-mini' },
      {
        id: 'nv-missing',
        accountId: 'nvidia-nim',
        upstreamModelId: 'nvidia/llama-3.1-8b-instruct',
      },
    ]) {
      await f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: { ...entry, enabled: true, timeoutMs: 500 },
      });
    }
    const existing = await f.service.listRouters();
    await f.service.saveRouters(actor, {
      expectedGeneration: existing.generation,
      routers: [
        ...existing.routers,
        {
          id: 'router/openai-404',
          strategy: 'priority',
          enabled: true,
          candidates: [
            { modelId: 'oa-missing', priority: 0, weight: 1 },
            { modelId: 'oa-backup', priority: 1, weight: 1 },
          ],
        },
        {
          id: 'router/nvidia-404',
          strategy: 'priority',
          enabled: true,
          candidates: [
            { modelId: 'nv-missing', priority: 0, weight: 1 },
            { modelId: 'oa-backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });

    // 1. OpenAI direct structured invalid_request_error + model_not_found -> fails over with possiblyBilled=false
    const openaiModelNotFound = JSON.stringify({
      error: {
        message: 'The model `gpt-4o-retired` does not exist or you do not have access to it.',
        type: 'invalid_request_error',
        param: 'model',
        code: 'model_not_found',
      },
    });
    const okRuntime = f.runtime({
      httpsRequest: syntheticHttps((wire) => {
        const model = (JSON.parse(wire) as { model: string }).model;
        if (model === 'gpt-4o-retired') return { status: 404, body: openaiModelNotFound };
        return { status: 200, body: f.completion(model) };
      }),
    });
    const okRes = await f.invoke(okRuntime, 'router/openai-404');
    assert.equal(okRes.status, 200, JSON.stringify(okRes.body));
    const okBody = okRes.body as {
      selectedModel: string;
      trace: {
        attempts: readonly {
          status: string;
          httpStatus?: number;
          errorClass?: string;
          possiblyBilled?: boolean;
          billingGuarantee?: string;
          diagnosticReason?: string;
          disposition?: string;
        }[];
      };
    };
    assert.equal(okBody.selectedModel, 'oa-backup');
    assert.equal(okBody.trace.attempts.length, 2);
    assert.equal(okBody.trace.attempts[0]?.httpStatus, 404);
    assert.equal(okBody.trace.attempts[0]?.errorClass, 'model-not-found');
    assert.equal(okBody.trace.attempts[0]?.possiblyBilled, false);
    assert.equal(okBody.trace.attempts[0]?.billingGuarantee, 'verified-nonbillable');
    assert.equal(okBody.trace.attempts[0]?.diagnosticReason, 'openai-model-not-found');
    assert.equal(okBody.trace.attempts[0]?.disposition, 'failover');
    assert.equal(okBody.trace.attempts[1]?.status, 'succeeded');

    const missing = { type: 'invalid_request_error', code: 'model_not_found' };
    for (const [route, primary, prefix] of [
      ['router/openai-404', 'gpt-4o-retired', 'gpt-'],
      ['router/nvidia-404', 'nvidia/llama-3.1-8b-instruct', 'org/'],
    ] as const) {
      for (const envelope of [
        { error: { ...missing, reason: 'amount_paid: EUR 0.02' } },
        { error: { ...missing, reason: 'balance reduced by EUR 0.02' } },
        { error: { ...missing, reason: 'custom_provider_state' } },
        { error: { ...missing, param: 'amount_paid' } },
        { error: missing, reason: 'custom_provider_state' },
        { error: missing, type: 'server_error' },
        { error: missing, code: 'provider_conflict' },
        { error: { ...missing, details: [{ reason: 'custom_provider_state' }] } },
        { error: { ...missing, http_status: 'settled' } },
        { error: missing, status_code: '402' },
        { error: missing, request_id: 'payment_received' },
        { error: { ...missing, id: 'usage_reported' } },
        { error: missing, requestId: 'settlement' },
        { error: { ...missing, message: 'amount_paid: EUR 0.02' } },
        { error: missing, detail: 'balance reduced by GBP 0.02' },
        { error: missing, title: 'unexpected_receipt' },
        { error: { ...missing, message: 'The request was invoiced.' } },
        { error: { ...missing, message: 'Surcharge applied' } },
        { error: { ...missing, message: 'APIUsage: 42' } },
        { error: { ...missing, message: 'Tariff settled' } },
        { error: { ...missing, message: 'Tariff applied' } },
        { error: missing, title: 'Not Found: 42' },
        { error: missing, detail: 'No such model. Wallet adjusted.' },
        { error: { ...missing, details: [{ message: 'Model not found. Extra sentence.' }] } },
        { error: missing, message: 'The model org/name does not exist.\n42' },
        { error: missing, message: 'The model org/name extra does not exist.' },
        { error: missing, message: 'Model `org/name not found' },
        { error: missing, message: 'Model org/APIUsage-chat not found' },
        { error: missing, message: 'Model org/invoiced-chat not found' },
        { error: missing, message: 'Model org/surcharge-chat not found' },
        { error: missing, message: 'settlement' },
        { error: missing, message: 'billed—tokens' },
        { error: missing, message: 'usageMetadata' },
        { error: missing, message: 'totalTokenCount' },
        { error: missing, message: 'generated_text' },
        { error: missing, message: 'chargedAmount: 0.02' },
        { error: missing, message: 'tokensUsed: 1' },
        { error: missing, message: 'cost: USD 0.02' },
        { error: missing, message: 'charge_applied' },
        { error: missing, reason: 'amount_paid: EUR 0.02' },
        { error: missing, details: { type: 'conflict' } },
      ]) {
        // Isolate each 404 from the preceding cases' provider capacity window.
        f.advance(60_001);
        const body = JSON.stringify(envelope);
        await t.test(`${route} stops on ${body}`, async () => {
          const calls: string[] = [];
          const runtime = f.runtime({
            httpsRequest: syntheticHttps((wire) => {
              calls.push((JSON.parse(wire) as { model: string }).model);
              return { status: 404, body };
            }),
          });
          const res = await f.invoke(runtime, route);
          assert.deepEqual(calls, [primary]);
          assert.equal(res.status, 502);
          const { trace } = res.body as typeof okBody;
          assert.equal(trace.attempts.length, 1);
          assert.equal(trace.attempts[0]?.httpStatus, 404);
          assert.equal(trace.attempts[0]?.possiblyBilled, true);
          assert.notEqual(trace.attempts[0]?.billingGuarantee, 'verified-nonbillable');
          assert.equal(trace.attempts[0]?.disposition, 'stop');
        });
      }
      for (const error of [
        { ...missing, message: '', detail: null },
        { ...missing, message: 'No such model.' },
        { ...missing, message: 'Model org/v1.2-chat:free@beta not found' },
        { ...missing, title: 'Not Found', detail: 'Function not found for account' },
        { ...missing, message: 'missing', details: [{ message: 'Model not found.' }] },
        ...['feedback', 'billboard', 'coffee'].map((word) => ({
          ...missing,
          message: `The model ${prefix}${word}-chat does not exist.`,
        })),
        {
          ...missing,
          reason: 'model_not_found',
          param: null,
          request_id: 'req_0123456789abcdef0123456789abcdef',
        },
        {
          ...missing,
          reason: 'MODEL_NOT_FOUND',
          requestId: 'd39129f6-6b0e-432a-b4ff-c94f5c7fea7f',
        },
        { ...missing, reason: null, details: [{ reason: 'NOT_FOUND', code: '404' }] },
      ]) {
        await t.test(`${route} retries ${JSON.stringify(error)}`, async () => {
          const calls: string[] = [];
          const runtime = f.runtime({
            httpsRequest: syntheticHttps((wire) => {
              const model = (JSON.parse(wire) as { model: string }).model;
              calls.push(model);
              if (model === primary) return { status: 404, body: JSON.stringify({ error }) };
              return { status: 200, body: f.completion(model) };
            }),
          });
          const res = await f.invoke(runtime, route);
          assert.deepEqual(calls, [primary, 'gpt-4o-mini']);
          assert.equal(res.status, 200);
          const { trace } = res.body as typeof okBody;
          assert.equal(trace.attempts[0]?.disposition, 'failover');
          assert.equal(trace.attempts[0]?.possiblyBilled, route === 'router/nvidia-404');
          assert.equal(
            trace.attempts[0]?.billingGuarantee,
            route === 'router/nvidia-404' ? 'unverified' : 'verified-nonbillable',
          );
        });
      }
    }

    // Start a fresh capacity window for the original matrix.
    f.advance(60_001);

    // 2. Ambiguous OpenAI 404s (phrase-only message without code, plain text, usage present/null, duplicate keys, oversized) MUST STOP
    for (const ambiguousBody of [
      '404 page not found',
      JSON.stringify({
        error: {
          message: 'The model `gpt-4o-retired` does not exist',
          type: 'invalid_request_error',
          code: null,
        },
      }),
      JSON.stringify({
        error: { type: 'server_error', code: 'model_not_found', message: 'unexpected type' },
      }),
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'model_not_found', message: 'billed' },
        usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 },
      }),
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'model_not_found' },
        usage: null,
      }),
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'model_not_found' },
        meta: { billed_tokens: 3 },
      }),
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'model_not_found' },
        meta: { billedTokens: 12 },
      }),
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'model_not_found' },
        usagemetadata: { totaltokencount: 42 },
      }),
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'model_not_found' },
        unexpected_receipt: { n: 1 },
      }),
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          status: 'QUOTA_EXCEEDED',
        },
      }),
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          metadata: { generated_output: 'partial' },
        },
      }),
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          metadata: { unexpected_receipt: 1 },
        },
      }),
      JSON.stringify({
        status: 200,
        object: 'chat.completion',
        message: 'partial',
      }),
      JSON.stringify({
        status: 404,
        error: 'insufficient_quota',
      }),
      JSON.stringify({
        status: 404,
        errors: ['billing:disabled'],
      }),
      JSON.stringify({
        error: { status: 404, details: ['insufficient_quota'] },
      }),
      JSON.stringify({
        error: { type: 'invalid_request_error', code: 'model_not_found' },
        errors: ['billing:disabled'],
      }),
      JSON.stringify({
        error: { status: 'NOT_FOUND', code: '200', message: 'model not found' },
      }),
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          reason: 'charge_applied',
        },
      }),
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          reason: 'cost: USD 0.02',
        },
      }),
      '{"error":{"type":"invalid_request_error","code":"server_error","code":"model_not_found"}}',
      '{"error":{"type":"invalid_request_error","code":"model_not_found","code":"model_not_found"}}',
      '{"error":{"type":"server_error","type":"invalid_request_error","code":"model_not_found"}}',
      '{"error":{"type":"invalid_request_error","code":"model_not_found"},"error":{"type":"invalid_request_error","code":"model_not_found"}}',
      '{"error":{"type":"invalid_request_error","code":"model_not_found","\\u0063ode":"model_not_found"}}',
      '{"error":{"type":"invalid_request_error","code":"model_not_found","meta":{"a":1,"a":2}}}',
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          message: 'x'.repeat(20000),
        },
      }),
    ]) {
      const calls: string[] = [];
      const stopRuntime = f.runtime({
        httpsRequest: syntheticHttps((wire) => {
          const model = (JSON.parse(wire) as { model: string }).model;
          calls.push(model);
          return { status: 404, body: ambiguousBody };
        }),
      });
      const stopRes = await f.invoke(stopRuntime, 'router/openai-404');
      assert.equal(stopRes.status, 502);
      assert.deepEqual(calls, ['gpt-4o-retired']);
      const stopTrace = (
        stopRes.body as {
          trace: {
            attempts: readonly {
              httpStatus?: number;
              possiblyBilled?: boolean;
              disposition?: string;
            }[];
          };
        }
      ).trace;
      assert.equal(stopTrace.attempts.length, 1);
      assert.equal(stopTrace.attempts[0]?.httpStatus, 404);
      assert.equal(stopTrace.attempts[0]?.possiblyBilled, true);
      assert.equal(stopTrace.attempts[0]?.disposition, 'stop');
    }

    // 2b. OpenAI 404 body read error and body read stall/timeout MUST preserve HTTP 404, possiblyBilled=true, and NEVER contact backup
    for (const faultMode of ['read-error', 'body-stall'] as const) {
      const faultCalls: string[] = [];
      const faultHttps: HttpsRequestPort = (_options, receive) => {
        const req = new EventEmitter() as ClientRequest;
        req.destroy = () => req;
        req.end = ((chunk: Uint8Array) => {
          const model = (JSON.parse(Buffer.from(chunk).toString('utf8')) as { model: string })
            .model;
          faultCalls.push(model);
          const res = new EventEmitter() as IncomingMessage;
          res.statusCode = 404;
          res.headers = { 'content-type': 'application/json' };
          res.destroy = () => res;
          queueMicrotask(() => {
            receive(res);
            res.emit('data', Buffer.from('{"error":{"type":"invalid_request_error",'));
            if (faultMode === 'read-error') {
              queueMicrotask(() => {
                res.emit('error', new Error('ECONNRESET'));
              });
            }
          });
          return req;
        }) as ClientRequest['end'];
        return req;
      };
      const faultRuntime = f.runtime({ httpsRequest: faultHttps });
      const faultRes = await f.invoke(faultRuntime, 'router/openai-404');
      assert.equal(faultRes.status, 502);
      assert.deepEqual(faultCalls, ['gpt-4o-retired']);
      const faultTrace = (
        faultRes.body as {
          trace: {
            attempts: readonly {
              httpStatus?: number;
              possiblyBilled?: boolean;
              disposition?: string;
            }[];
          };
        }
      ).trace;
      assert.equal(faultTrace.attempts.length, 1);
      assert.equal(faultTrace.attempts[0]?.httpStatus, 404);
      assert.equal(faultTrace.attempts[0]?.possiblyBilled, true);
      assert.equal(faultTrace.attempts[0]?.disposition, 'stop');
    }

    // 3. Owner decision e23045: NVIDIA NIM / non-OpenAI 404 WITHOUT usage or generated content retries next candidate
    // with honest non-guaranteed billing provenance (possiblyBilled=true, billingGuarantee='unverified') and enum reason.
    f.advance(60_001);
    for (const retryableBody of [
      JSON.stringify({ status: 404, title: 'Not Found', detail: 'Function not found for account' }),
      JSON.stringify({ error: { status: 'NOT_FOUND', code: 404, message: 'model not found' } }),
      openaiModelNotFound,
      '',
      'Not Found',
      '404 page not found',
      JSON.stringify({ detail: 'Not Found' }),
      JSON.stringify({ message: 'Not Found' }),
      JSON.stringify({ code: 404, message: 'Not Found' }),
      JSON.stringify({ error: 'Not Found' }),
    ]) {
      const nvidiaCalls: string[] = [];
      const nvidiaRuntime = f.runtime({
        httpsRequest: syntheticHttps((wire) => {
          const model = (JSON.parse(wire) as { model: string }).model;
          nvidiaCalls.push(model);
          if (model === 'nvidia/llama-3.1-8b-instruct') return { status: 404, body: retryableBody };
          return { status: 200, body: f.completion(model) };
        }),
      });
      const nvidiaRes = await f.invoke(nvidiaRuntime, 'router/nvidia-404');
      assert.equal(nvidiaRes.status, 200, JSON.stringify(nvidiaRes.body));
      assert.deepEqual(nvidiaCalls, ['nvidia/llama-3.1-8b-instruct', 'gpt-4o-mini']);
      const nvBody = nvidiaRes.body as {
        selectedModel: string;
        trace: {
          attempts: readonly {
            httpStatus?: number;
            possiblyBilled?: boolean;
            billingGuarantee?: string;
            diagnosticReason?: string;
            disposition?: string;
          }[];
        };
      };
      assert.equal(nvBody.selectedModel, 'oa-backup');
      assert.equal(nvBody.trace.attempts[0]?.httpStatus, 404);
      assert.equal(nvBody.trace.attempts[0]?.possiblyBilled, true);
      assert.equal(nvBody.trace.attempts[0]?.billingGuarantee, 'unverified');
      assert.equal(nvBody.trace.attempts[0]?.diagnosticReason, 'non-openai-no-usage-404');
      assert.equal(nvBody.trace.attempts[0]?.disposition, 'failover');
      assert.equal(
        JSON.stringify(nvBody.trace).includes('Function not found'),
        false,
        'raw upstream 404 body must never appear in trace',
      );
    }

    // 4. Non-OpenAI 404 WITH usage, choices, content, output, candidates, or SSE stream data MUST ABORT and never retry
    f.advance(60_001);
    for (const [body, expectedReason] of [
      [
        JSON.stringify({
          error: { message: 'not found' },
          usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 },
        }),
        'usage-present',
      ],
      [JSON.stringify({ billing: { billed_tokens: 12 } }), 'usage-present'],
      [JSON.stringify({ billedTokens: 12 }), 'usage-present'],
      [JSON.stringify({ totalTokenCount: 42 }), 'usage-present'],
      [JSON.stringify({ usagemetadata: { totaltokencount: 42 } }), 'usage-present'],
      [JSON.stringify({ meta: { 'billed\u2013tokens': 12 } }), 'usage-present'],
      [JSON.stringify({ generated_text: 'partial' }), 'content-present'],
      [JSON.stringify({ generatedText: 'partial' }), 'content-present'],
      [JSON.stringify({ 'generated\u2013text': 'partial' }), 'content-present'],
      [JSON.stringify({ error: { code: 'insufficient_quota' } }), 'billing-or-quota-error'],
      [JSON.stringify({ error: { code: 'quota.exceeded' } }), 'billing-or-quota-error'],
      [JSON.stringify({ error: { code: 'billing:disabled' } }), 'billing-or-quota-error'],
      [
        JSON.stringify({ error: { message: 'not found' }, unexpected_receipt: { n: 1 } }),
        'usage-present',
      ],
      [JSON.stringify({ error: { status: 'QUOTA_EXCEEDED' } }), 'billing-or-quota-error'],
      [JSON.stringify({ error: { metadata: { generated_output: 'partial' } } }), 'content-present'],
      [JSON.stringify({ error: { metadata: { unexpected_receipt: 1 } } }), 'usage-present'],
      [
        JSON.stringify({ status: 200, object: 'chat.completion', message: 'partial' }),
        'unrecognized-envelope',
      ],
      [JSON.stringify({ status: 404, error: 'insufficient_quota' }), 'billing-or-quota-error'],
      [JSON.stringify({ status: 404, errors: ['billing:disabled'] }), 'billing-or-quota-error'],
      [
        JSON.stringify({ error: { status: 404, details: ['insufficient_quota'] } }),
        'billing-or-quota-error',
      ],
      [
        JSON.stringify({
          error: { type: 'invalid_request_error', code: 'model_not_found' },
          errors: ['billing:disabled'],
        }),
        'billing-or-quota-error',
      ],
      [
        JSON.stringify({ error: { status: 'NOT_FOUND', code: '200', message: 'model not found' } }),
        'unrecognized-envelope',
      ],
      [
        JSON.stringify({
          error: {
            type: 'invalid_request_error',
            code: 'model_not_found',
            reason: 'charge_applied',
          },
        }),
        'billing-or-quota-error',
      ],
      [
        JSON.stringify({
          error: {
            type: 'invalid_request_error',
            code: 'model_not_found',
            reason: 'cost: USD 0.02',
          },
        }),
        'billing-or-quota-error',
      ],
      [
        JSON.stringify({ error: { details: [{ code: 'insufficient_quota' }] } }),
        'billing-or-quota-error',
      ],
      [
        JSON.stringify({
          error: { type: 'invalid_request_error', code: 'model_not_found' },
          meta: { billed_tokens: 3 },
        }),
        'usage-present',
      ],
      [
        JSON.stringify({
          error: { type: 'invalid_request_error', code: 'model_not_found' },
          meta: { billedTokens: 12 },
        }),
        'usage-present',
      ],
      [
        JSON.stringify({
          error: { message: 'not found' },
          choices: [{ index: 0, message: { role: 'assistant', content: 'hi' } }],
        }),
        'choices-present',
      ],
      [JSON.stringify({ error: { message: 'not found' }, content: 'partial' }), 'content-present'],
      [JSON.stringify({ error: { message: 'not found' }, output: 'partial' }), 'content-present'],
      ['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', 'stream-data-present'],
      ['Not Found.', 'non-json'],
      [
        '{"error":{"type":"invalid_request_error","code":"model_not_found","code":"model_not_found"}}',
        'duplicate-json-key',
      ],
    ] as const) {
      const blockedCalls: string[] = [];
      const blockedRuntime = f.runtime({
        httpsRequest: syntheticHttps((wire) => {
          const model = (JSON.parse(wire) as { model: string }).model;
          blockedCalls.push(model);
          return { status: 404, body };
        }),
      });
      const blockedRes = await f.invoke(blockedRuntime, 'router/nvidia-404');
      assert.equal(blockedRes.status, 502);
      assert.deepEqual(
        blockedCalls,
        ['nvidia/llama-3.1-8b-instruct'],
        `${body} ${JSON.stringify(blockedRes.body)}`,
      );
      const blockedTrace = (
        blockedRes.body as {
          trace: {
            attempts: readonly {
              httpStatus?: number;
              possiblyBilled?: boolean;
              diagnosticReason?: string;
              disposition?: string;
            }[];
          };
        }
      ).trace;
      assert.equal(blockedTrace.attempts[0]?.httpStatus, 404);
      assert.equal(blockedTrace.attempts[0]?.possiblyBilled, true);
      assert.equal(blockedTrace.attempts[0]?.diagnosticReason, expectedReason);
      assert.equal(blockedTrace.attempts[0]?.disposition, 'stop');
    }

    // 5. Non-OpenAI 404 body read error and stall MUST preserve HTTP 404, possiblyBilled=true, and NEVER retry
    for (const faultMode of ['read-error', 'body-stall'] as const) {
      const faultCalls: string[] = [];
      const faultHttps: HttpsRequestPort = (_options, receive) => {
        const req = new EventEmitter() as ClientRequest;
        req.destroy = () => req;
        req.end = ((chunk: Uint8Array) => {
          const model = (JSON.parse(Buffer.from(chunk).toString('utf8')) as { model: string })
            .model;
          faultCalls.push(model);
          const res = new EventEmitter() as IncomingMessage;
          res.statusCode = 404;
          res.headers = { 'content-type': 'application/json' };
          res.destroy = () => res;
          queueMicrotask(() => {
            receive(res);
            res.emit('data', Buffer.from('{"detail":'));
            if (faultMode === 'read-error') {
              queueMicrotask(() => {
                res.emit('error', new Error('ECONNRESET'));
              });
            }
          });
          return req;
        }) as ClientRequest['end'];
        return req;
      };
      const faultRuntime = f.runtime({ httpsRequest: faultHttps });
      const faultRes = await f.invoke(faultRuntime, 'router/nvidia-404');
      assert.equal(faultRes.status, 502);
      assert.deepEqual(faultCalls, ['nvidia/llama-3.1-8b-instruct']);
      const faultTrace = (
        faultRes.body as {
          trace: {
            attempts: readonly {
              httpStatus?: number;
              possiblyBilled?: boolean;
              disposition?: string;
            }[];
          };
        }
      ).trace;
      assert.equal(faultTrace.attempts[0]?.httpStatus, 404);
      assert.equal(faultTrace.attempts[0]?.possiblyBilled, true);
      assert.equal(faultTrace.attempts[0]?.disposition, 'stop');
    }
  } finally {
    await f.close();
  }
});

test('upstream discovery rejects private/mixed DNS, redirects, oversized bodies, leaked credentials and timeouts', async (t) => {
  const f = await executionFixture();
  try {
    for (const addresses of [
      [{ address: '127.0.0.1', family: 4 }],
      [
        { address: '8.8.8.8', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    ]) {
      let contacted = false;
      const runtime = f.runtime({
        resolveHost: async () => addresses,
        httpsRequest: syntheticHttps(() => {
          contacted = true;
          return { status: 200, body: '{}' };
        }),
      });
      await assert.rejects(runtime.discover('synthetic'));
      assert.equal(contacted, false);
    }
    for (const [name, response] of [
      ['redirect', { status: 302, body: '' }],
      ['oversize', { status: 200, body: 'x'.repeat(8 * 1024 * 1024 + 1) }],
      [
        'credential',
        { status: 200, body: JSON.stringify({ data: [{ id: 'synthetic-provider-secret' }] }) },
      ],
      ['malformed', { status: 200, body: '{}' }],
      ['timeout', { status: 200, body: '', hang: true }],
    ] as const) {
      await t.test(name, async () => {
        const runtime = f.runtime({ httpsRequest: syntheticHttps(() => response) });
        await assert.rejects(runtime.discover('synthetic', { signal: AbortSignal.timeout(200) }));
      });
    }
    await assert.rejects(f.runtime().discover('synthetic', { basePath: '/../private' }));
  } finally {
    await f.close();
  }
});

test('explicit model/provider Deny and disabled models remove candidates before Jev or network', async () => {
  const f = await executionFixture();
  try {
    const statements = [
      ...f.principal.statements,
      { effect: 'Deny' as const, actions: ['llm:InvokeModel'], resources: ['model:b'] },
    ];
    await f.db.query("UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id='admin'", [
      JSON.stringify(statements),
    ]);
    let called = '';
    const runtime = f.runtime({
      httpsRequest: syntheticHttps((wire) => {
        called = (JSON.parse(wire) as { model: string }).model;
        return { status: 200, body: f.completion(called) };
      }),
    });
    const result = await runtime.playground(
      { ...f.principal, statements },
      { model: 'router/weighted', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'denied-destination',
    );
    assert.equal(result.status, 200);
    assert.equal(called, 'a');
    await f.service.writeModel(actor, { action: 'set-enabled', id: 'a', enabled: false });
    called = '';
    assert.deepEqual(await runtime.listPublishedModels({ ...f.principal, statements }), []);
    assert.equal(
      (
        await runtime.playground(
          { ...f.principal, statements },
          { model: 'router/priority', messages: [{ role: 'user', content: 'Hello' }] },
          new AbortController().signal,
          'disabled',
        )
      ).status,
      403,
    );
    assert.equal(called, '');
    const providerDeny = [
      ...f.principal.statements,
      { effect: 'Deny' as const, actions: ['llm:UseProvider'], resources: ['provider:synthetic'] },
    ];
    await f.db.query("UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id='admin'", [
      JSON.stringify(providerDeny),
    ]);
    assert.deepEqual(
      await runtime.listPublishedModels({ ...f.principal, statements: providerDeny }),
      [],
    );
    assert.equal(
      (
        await runtime.playground(
          { ...f.principal, statements: providerDeny },
          { model: 'router/priority', messages: [{ role: 'user', content: 'Hello' }] },
          new AbortController().signal,
          'provider-deny',
        )
      ).status,
      403,
    );
    assert.equal(called, '');
  } finally {
    await f.close();
  }
});

test('model input/output bounds exclude only incapable router candidates and reject oversized direct calls', async () => {
  const f = await executionFixture();
  try {
    await f.service.writeModel(actor, {
      action: 'update',
      model: {
        id: 'a',
        accountId: 'synthetic',
        upstreamModelId: 'claude/a',
        enabled: true,
        maxInputTokens: 1,
      },
    });
    const runtime = f.runtime();
    const routed = await f.invoke(runtime, 'router/priority');
    assert.equal(routed.status, 200, JSON.stringify(routed.body));
    assert.equal((routed.body as { selectedModel: string }).selectedModel, 'b');
    assert.equal((await f.invoke(runtime, 'a')).status, 400);
    assert.equal(
      (
        await runtime.playground(
          f.principal,
          { model: 'b', max_tokens: 32769, messages: [{ role: 'user', content: 'Hello' }] },
          new AbortController().signal,
          'too-much-output',
        )
      ).status,
      400,
    );
  } finally {
    await f.close();
  }
});

test('independent self-service discovery remains usable when an unrelated attested route is unavailable', async () => {
  const f = await executionFixture();
  try {
    const configuration = {
      schemaVersion: 1,
      providers: [
        {
          id: 'enterprise',
          kind: 'openai',
          origin: 'https://api.openai.com',
          credentialRef: 'enterprise-key',
        },
      ],
      routes: [
        {
          id: 'enterprise',
          alias: 'enterprise/chat',
          strategy: 'priority',
          candidates: [
            {
              id: 'enterprise',
              transportProviderId: 'enterprise',
              providerId: 'enterprise',
              upstreamModelId: 'enterprise',
              providerSlug: null,
              priority: 0,
            },
          ],
        },
      ],
    };
    await f.db.query(
      "INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions) VALUES(1,$1::jsonb,'static-v1',1000,'owner','[]')",
      [JSON.stringify(configuration)],
    );
    await f.db.exec(
      'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
    );
    const gateway = createPostgresOwnedChatHandler({
      connection: f.connection,
      now: () => 1000,
      newRequestId: () => randomUUID(),
      bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
      resolveSecret: async () => {
        throw new Error('Static key must not be resolved');
      },
      loadRuntimeApproval: async () => {
        throw new Error('No enterprise approval for this self-service principal');
      },
      readHealth: () => {
        throw new Error('No enterprise health');
      },
      resolveEvidence: async () => undefined,
      selfServiceRuntime: f.runtime(),
    });
    const issued = await createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => 1000,
    }).issue({
      principalId: f.principal.id,
      actorId: f.principal.id,
      requestId: 'issue',
      expiresAt: 100000,
    });
    const headers = { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' };
    const catalog = await gateway(
      new Request('https://gateway.example.com/v1/models', { headers }),
    );
    assert.equal(catalog.status, 200, await catalog.clone().text());
    assert.equal(((await catalog.json()) as { data: unknown[] }).data.length, 6);
    const attested = await gateway(
      new Request('https://gateway.example.com/v1/chat/completions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: 'enterprise/chat',
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      }),
    );
    assert.equal(attested.status, 503);
  } finally {
    await f.close();
  }
});

test('a nonresponsive Jev client is bounded and falls back to actual inference', {
  timeout: 15000,
}, async () => {
  const f = await executionFixture();
  try {
    const runtime = f.runtime({
      loadJevChoice: async () => ({
        origin: 'https://jev.example.com',
        decide: () => new Promise(() => {}),
      }),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        f.invoke(runtime, 'router/jev'),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Jev deadline was not enforced')), 6000);
        }),
      ]);
      assert.equal(result.status, 200);
      assert.equal((result.body as { selectedModel: string }).selectedModel, 'a');
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await f.close();
  }
});

test('Jev endpoint/token rotation cannot send a newly configured token to the previous endpoint', async () => {
  const f = await executionFixture();
  try {
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/management-jev-config.sql', import.meta.url),
        'utf8',
      ),
    );
    const store = createPostgresBuiltinJevConfigStore({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    const base = { enabled: true, model: null, timeoutMs: 1000, defaultSharePrompt: false };
    await store.put(actor, {
      ...base,
      endpointUrl: 'https://jev-a.example.com/v1/decisions',
      token: 'synthetic-jev-token-a',
    });
    let changed = false;
    let jevContacts = 0;
    const transport = syntheticHttps((wire, path) =>
      path === '/v1/decisions'
        ? {
            status: 200,
            body: JSON.stringify({ choice: 'b', index: 1, probabilities: [0.01, 0.99] }),
          }
        : { status: 200, body: f.completion((JSON.parse(wire) as { model: string }).model) },
    );
    const runtime = f.runtime({
      resolveHost: async (hostname) => {
        if (hostname === 'jev-a.example.com' && !changed) {
          changed = true;
          await store.put(actor, {
            ...base,
            endpointUrl: 'https://jev-b.example.com/v1/decisions',
            token: 'synthetic-jev-token-b',
          });
        }
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: (options, receive) => {
        if (options.path === '/v1/decisions') jevContacts++;
        return transport(options, receive);
      },
    });
    const result = await f.invoke(runtime, 'router/jev');
    assert.equal(result.status, 200);
    assert.equal(changed, true);
    assert.equal(jevContacts, 0);
    assert.equal((result.body as { selectedModel: string }).selectedModel, 'a');
  } finally {
    await f.close();
  }
});

test('PostgreSQL self-service grants isolate runtime reads/liability appends from configuration writes and rollback', {
  skip: !process.env.IAMROUTER_MIGRATION_TEST_SOCKET,
}, async () => {
  const f = await fixture();
  const suffix = randomUUID().replaceAll('-', '');
  const runtimeRole = `ssrt_${suffix}`;
  const managementRole = `ssmg_${suffix}`;
  const readerRole = `ssrd_${suffix}`;
  try {
    await f.db.exec(
      `CREATE ROLE ${runtimeRole} NOLOGIN; CREATE ROLE ${managementRole} NOLOGIN; CREATE ROLE ${readerRole} NOLOGIN`,
    );
    const schema = (await f.db.query('SELECT current_schema() AS name')).rows[0] as {
      name: string;
    };
    await f.db.exec(
      `GRANT USAGE ON SCHEMA ${schema.name} TO ${runtimeRole},${managementRole},${readerRole}`,
    );
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const sql = await readFile(
      new URL('../contracts/sql/self-service-model-grants.sql', import.meta.url),
      'utf8',
    );
    await f.db.exec(
      sql
        .replaceAll('iamrouter_self_service_runtime', runtimeRole)
        .replaceAll('iamrouter_self_service_management', managementRole)
        .replaceAll('iamrouter_self_service_reader', readerRole),
    );
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'metadata',
      providerKind: 'cerebras',
      label: 'Metadata',
      origin: 'https://api.cerebras.ai',
      enabled: true,
      credential: 'synthetic-private-key',
    });
    await f.connection.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${managementRole}`);
      const service = createSelfServiceModels({
        connection: { transaction: (callback) => callback(tx), query: tx.query },
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
      });
      await service.audit(actor, 'registered-models-list', 'allowed');
      await service.recordClassifications(
        'metadata',
        [
          {
            id: 'vendor/custom-declared',
            modality: 'chat',
            inputModalities: ['text'],
            outputModalities: ['text'],
            supportedEndpoints: ['/v1/chat/completions'],
            classificationSource: 'provider',
          },
        ],
        tx,
      );
    });
    for (const role of [runtimeRole, readerRole]) {
      await f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${role}`);
        const account = await f.service.account('metadata', tx);
        assert.equal(account?.id, 'metadata');
        assert.ok(!JSON.stringify(account).includes('synthetic-private-key'));
        const rows = await tx.query(
          "SELECT primary_modality FROM self_service_model_metadata WHERE account_id='metadata'",
          [],
        );
        assert.equal((rows.rows[0] as { primary_modality: string })?.primary_modality, 'chat');
      });
      await assert.rejects(
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          await tx.exec('DELETE FROM self_service_model_metadata');
        }),
        /unavailable|permission denied/iu,
      );
    }
    await assert.rejects(
      f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${readerRole}`);
        await tx.query('SELECT envelope FROM provider_credential_envelopes', []);
      }),
      /unavailable|permission denied/iu,
    );
    await f.connection.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${runtimeRole}`);
      assert.equal(
        (await tx.query('SELECT model_id FROM self_service_registered_models', [])).rows.length,
        0,
      );
      await tx.query(
        "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms) VALUES('attempt','request','person','model','provider',1,1000)",
        [],
      );
    });
    await assert.rejects(
      f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${runtimeRole}`);
        await tx.exec('DELETE FROM self_service_attempt_liabilities');
      }),
      /unavailable|permission denied/iu,
    );
    await assert.rejects(
      f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${runtimeRole}`);
        await tx.exec('UPDATE self_service_router_configuration SET generation=1');
      }),
      /unavailable|permission denied/iu,
    );
    await assert.rejects(
      f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${managementRole}`);
        await tx.exec('UPDATE self_service_router_configuration SET generation=1');
        throw new Error('rollback');
      }),
      /rollback/u,
    );
    assert.equal((await f.service.listRouters()).generation, 0);
  } finally {
    await f.db.exec(
      `DROP OWNED BY ${runtimeRole},${managementRole},${readerRole}; DROP ROLE ${runtimeRole}; DROP ROLE ${managementRole}; DROP ROLE ${readerRole}`,
    );
    await f.close();
  }
});

test('the management API reports the model limit and named refusals, and denies removal without Write', async () => {
  const f = await executionFixture();
  try {
    const session = await managementFixture(f);
    const write = async (body: unknown) => {
      const response = await session.post('/management/v1/registered-models/write', body);
      return [response.status, ((await response.json()) as { reason?: string }).reason];
    };
    const listed = async () =>
      (await (await session.get('/management/v1/registered-models')).json()) as {
        limit: number;
        data: { id: string }[];
      };
    const before = await listed();
    assert.equal(before.limit, 8192);
    // The fixture ranks its models in a router.
    assert.deepEqual(await write({ action: 'remove', ids: ['a'] }), [409, 'model_in_router']);
    assert.deepEqual(await write({ action: 'delete', id: 'a' }), [409, 'model_in_router']);
    const extra = Array.from({ length: 8192 - before.data.length }, (_, n) => `extra-${n}`);
    await f.db.query(
      `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
       SELECT n,account_id,definition||jsonb_build_object('id',n),updated_at_ms
       FROM self_service_registered_models, unnest($1::text[]) n WHERE model_id='a'`,
      [extra],
    );
    const model = { id: 'over', accountId: 'synthetic', upstreamModelId: 'claude/over' };
    assert.deepEqual(
      await write({ action: 'activate', allowUnclassified: true, models: [model] }),
      [409, 'model_limit_reached'],
    );
    assert.deepEqual(await write({ action: 'remove', ids: ['extra-0'] }), [200, undefined]);
    assert.deepEqual(
      await write({ action: 'activate', allowUnclassified: true, models: [model] }),
      [200, undefined],
    );

    await f.db.query("UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id='admin'", [
      JSON.stringify([
        { effect: 'Allow', actions: ['routing:ReadConfiguration'], resources: ['*'] },
      ]),
    ]);
    assert.equal((await write({ action: 'remove', ids: ['extra-1'] }))[0], 403);
    assert.ok((await listed()).data.some((entry) => entry.id === 'extra-1'));
  } finally {
    await f.close();
  }
});

for (const { count, width, routerCount } of [
  { count: 2000, width: 36, routerCount: 1 },
  { count: 5000, width: 36, routerCount: 1 },
  { count: 5000, width: 256, routerCount: 1 },
  { count: 33, width: 256, routerCount: 1 },
  { count: 1024, width: 256, routerCount: 1 },
  { count: 1024, width: 36, routerCount: 4 },
])
  test(`authenticated router API saves, reads and edits ${routerCount} routers of ${count} candidates at width ${width}`, async () => {
    const f = await executionFixture();
    let close = async () => {};
    try {
      const initial = await f.service.listRouters();
      await f.service.saveRouters(actor, { expectedGeneration: initial.generation, routers: [] });
      await f.service.writeModel(actor, { action: 'remove', ids: ['a', 'b'] });
      const session = await managementFixture(f, { socket: true });
      close = session.close;
      const ids = Array.from({ length: count }, (_, i) => `api-capacity-${i}`.padEnd(width, 'x'));
      for (let start = 0; start < count; start += 256) {
        const result = await session.post('/management/v1/registered-models/write', {
          action: 'activate',
          allowUnclassified: true,
          models: ids.slice(start, start + 256).map((id) => ({
            id,
            accountId: 'synthetic',
            upstreamModelId: `claude/${id.slice(0, 249)}`,
          })),
        });
        assert.equal(result.status, 200, await result.text());
      }
      const before = await session.get('/management/v1/router-models');
      const { generation } = (await before.json()) as { generation: number };
      const saved = await session.post('/management/v1/router-models/save', {
        expectedGeneration: generation,
        routers: Array.from({ length: routerCount }, (_, index) => ({
          id: `router/api-capacity-${index}`,
          strategy: 'priority',
          candidates: ids.map((modelId) => ({ modelId })),
          maxAttempts: 2,
        })),
      });
      assert.equal(saved.status, 200, await saved.text());
      const read = await session.get('/management/v1/router-models');
      const body = (await read.json()) as {
        generation: number;
        routers: {
          id: string;
          strategy: string;
          displayName?: string;
          candidates: { modelId: string; priority: number; weight: number }[];
          maxAttempts: number;
        }[];
      };
      assert.deepEqual(
        body.routers[0]?.candidates.map((c) => c.modelId),
        ids,
      );
      assert.equal(body.routers[0]?.maxAttempts, 2);
      assert.equal(body.routers.length, routerCount);
      const edited = body.routers.map((router) => ({
        ...router,
        displayName: 'Edited',
        candidates: router.candidates.map((entry, priority) => ({ ...entry, priority })),
      }));
      const again = await session.post('/management/v1/router-models/save', {
        expectedGeneration: body.generation,
        routers: edited,
      });
      assert.equal(again.status, 200, await again.text());
      const confirmed = (await (
        await session.get('/management/v1/router-models')
      ).json()) as typeof body;
      assert.equal(confirmed.routers[0]?.displayName, 'Edited');
      assert.deepEqual(
        confirmed.routers.map((router) => router.candidates.map((c) => c.modelId)),
        Array.from({ length: routerCount }, () => ids),
      );
      if (width === 36 && count === 1024) {
        const compact = {
          expectedGeneration: confirmed.generation,
          routers: Array.from({ length: 80 }, (_, i) => ({
            id: `router/compact-${i}`,
            strategy: 'priority',
            candidates: ids.map((modelId) => ({ modelId })),
          })),
        };
        assert.ok(Buffer.byteLength(JSON.stringify(compact)) < 4194304);
        const refused = await session.post('/management/v1/router-models/save', compact);
        assert.equal(refused.status, 400);
        assert.equal(
          ((await refused.json()) as { reason: string }).reason,
          'router_payload_too_large',
        );
        const unchanged = (await (
          await session.get('/management/v1/router-models')
        ).json()) as typeof body;
        assert.equal(unchanged.generation, confirmed.generation);
      }
    } finally {
      await close();
      await f.close();
    }
  });

test('modality guards refuse positively identified non-chat models, allow pre-existing and operator-confirmed unknown models, support mixed-router rename/copy/move, and preserve 9bb292d9 JSONB rollback safety', async () => {
  const f = await executionFixture();
  try {
    let upstreamContacts = 0;
    const runtime = f.runtime({
      httpsRequest: syntheticHttps((wire) => {
        if (!wire) {
          return {
            status: 200,
            body: JSON.stringify({
              data: [
                { id: 'gpt-4o-mini' },
                { id: 'dall-e-3', architecture: { output_modalities: ['image'] } },
                { id: 'sora-2', architecture: { output_modalities: ['video'] } },
                {
                  id: 'whisper-1',
                  architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
                },
                {
                  id: 'text-embedding-3-small',
                  architecture: { output_modalities: ['embeddings'] },
                },
                { id: 'cohere/rerank-v3.5', architecture: { output_modalities: ['rerank'] } },
                {
                  id: 'omni-moderation-latest',
                  architecture: { output_modalities: ['moderation'] },
                },
                { id: 'opaque-unclassified-v1' },
                {
                  id: 'vendor/custom-declared-chat',
                  architecture: {
                    input_modalities: ['text', 'image'],
                    output_modalities: ['text'],
                  },
                },
                {
                  id: 'google/gemini-2.5-flash-image',
                  architecture: {
                    input_modalities: ['text', 'image'],
                    output_modalities: ['image', 'text'],
                  },
                },
              ],
            }),
          };
        }
        upstreamContacts++;
        const model = (JSON.parse(wire) as { model: string }).model;
        return { status: 200, body: f.completion(model) };
      }),
    });
    const session = await managementFixture(f, { runtime });

    // 1. Discovery classifies all modalities and synchronizeModels saves ONLY chat models (never unknown or non-chat).
    const discovered = await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
      refresh: true,
    });
    assert.equal(discovered.status, 200);
    const catalog = (await discovered.json()) as {
      data: { id: string; chat?: false; modality: string; classificationSource: string }[];
    };
    const byId = new Map(catalog.data.map((row) => [row.id, row]));
    assert.deepEqual([...byId.keys()].sort(), ['gpt-4o-mini', 'vendor/custom-declared-chat']);
    assert.equal(byId.get('gpt-4o-mini')?.modality, 'chat');
    assert.equal(byId.get('gpt-4o-mini')?.chat, undefined);
    assert.equal(byId.get('vendor/custom-declared-chat')?.modality, 'chat');
    assert.equal(byId.get('vendor/custom-declared-chat')?.classificationSource, 'provider');
    for (const excluded of [
      'dall-e-3',
      'sora-2',
      'whisper-1',
      'text-embedding-3-small',
      'cohere/rerank-v3.5',
      'omni-moderation-latest',
      'opaque-unclassified-v1',
      'google/gemini-2.5-flash-image',
    ])
      assert.equal(byId.has(excluded), false, excluded);

    // Only the 2 fixture models + 2 discovered chat models are saved (opaque-unclassified-v1 is NOT auto-synced).
    const savedAfterDiscover = await f.service.listModels();
    assert.deepEqual(savedAfterDiscover.map((m) => m.upstreamModelId).sort(), [
      'claude/a',
      'claude/b',
      'gpt-4o-mini',
      'vendor/custom-declared-chat',
    ]);
    const declaredRow = savedAfterDiscover.find(
      (m) => m.upstreamModelId === 'vendor/custom-declared-chat',
    );
    assert.ok(declaredRow);
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'set-enabled',
          id: declaredRow.id,
          enabled: true,
        })
      ).status,
      200,
    );

    // 2. Activating or creating positively identified non-chat models ALWAYS fails with 400 (even with allowUnclassified: true).
    for (const upstreamModelId of [
      'dall-e-3',
      'sora-2',
      'whisper-1',
      'text-embedding-3-small',
      'google/gemini-2.5-flash-image',
    ]) {
      const created = await session.post('/management/v1/registered-models/write', {
        action: 'create',
        allowUnclassified: true,
        model: { id: `blocked/${upstreamModelId}`, accountId: 'synthetic', upstreamModelId },
      });
      assert.equal(created.status, 400, upstreamModelId);
      assert.equal(
        ((await created.json()) as { reason: string }).reason,
        'model_modality_unsupported',
      );
      const activated = await session.post('/management/v1/registered-models/write', {
        action: 'activate',
        allowUnclassified: true,
        models: [{ id: `blocked/${upstreamModelId}`, accountId: 'synthetic', upstreamModelId }],
      });
      assert.equal(activated.status, 400, upstreamModelId);
      assert.equal(
        ((await activated.json()) as { reason: string }).reason,
        'model_modality_unsupported',
      );
    }

    // 2b. Unknown models are refused even with legacy allowUnclassified confirmation.
    for (const allowUnclassified of [false, true]) {
      const refusedUnknown = await session.post('/management/v1/registered-models/write', {
        action: 'activate',
        allowUnclassified,
        models: [
          {
            id: 'manual/unclassified',
            accountId: 'synthetic',
            upstreamModelId: 'my-finetune:latest',
          },
        ],
      });
      assert.equal(refusedUnknown.status, 400);
      assert.equal(
        ((await refusedUnknown.json()) as { reason: string }).reason,
        'model_modality_unsupported',
      );
    }

    // 3. Simulate pre-existing legacy saved non-chat + unknown models & a pre-existing mixed router directly in DB.
    for (const [id, upstreamModelId] of [
      ['legacy-img', 'dall-e-3'],
      ['legacy-vid', 'sora-2'],
      ['legacy-unk', 'support-assistant-v3'],
    ] as const) {
      await f.db.query(
        'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
        [
          id,
          'synthetic',
          JSON.stringify({
            id,
            accountId: 'synthetic',
            upstreamModelId,
            basePath: '/v1',
            enabled: true,
            capabilities: ['text'],
            maxInputTokens: 32768,
            maxOutputTokens: 4096,
            liabilityCeilingUsd: '1',
            timeoutMs: 30000,
          }),
          1000,
        ],
      );
    }
    await f.db.query(
      'UPDATE self_service_router_configuration SET generation=generation+1,routers=$1::jsonb WHERE singleton=true',
      [
        JSON.stringify([
          {
            id: 'router/legacy-mixed',
            enabled: true,
            strategy: 'priority',
            candidates: [
              { modelId: 'legacy-img', priority: 0, weight: 1 },
              { modelId: 'a', priority: 1, weight: 1 },
            ],
            maxAttempts: 4,
            totalTimeoutMs: 60000,
            sharePrompt: false,
          },
          {
            id: 'router/legacy-only-nonchat',
            enabled: true,
            strategy: 'priority',
            candidates: [{ modelId: 'legacy-img', priority: 0, weight: 1 }],
            maxAttempts: 4,
            totalTimeoutMs: 60000,
            sharePrompt: false,
          },
        ]),
      ],
    );

    // 4. Paged registered models are strict-chat scoped; unsupported modality filters reject.
    for (const modality of ['image', 'unknown', 'invalid']) {
      assert.equal(
        (await session.get(`/management/v1/registered-models?pageSize=100&modality=${modality}`))
          .status,
        400,
        modality,
      );
    }
    const chatPage = await session.get(
      '/management/v1/registered-models?pageSize=100&modality=chat',
    );
    assert.equal(chatPage.status, 200);
    const chatIds = ((await chatPage.json()) as { data: { id: string }[] }).data.map((r) => r.id);
    assert.ok(chatIds.includes('a'));
    assert.ok(chatIds.includes('b'));
    for (const hidden of ['legacy-img', 'legacy-vid', 'legacy-unk'])
      assert.ok(!chatIds.includes(hidden), hidden);
    const pageOne = await session.get('/management/v1/registered-models?pageSize=1&modality=chat');
    assert.equal(pageOne.status, 200);
    assert.equal(((await pageOne.json()) as { data: unknown[] }).data.length, 1);

    // 5. Runtime: mixed router skips legacy-img and calls a; pre-existing enabled legacy-unk STILL returns 200;
    //    direct legacy-img & all-nonchat router return 400 model_modality_unsupported with ZERO upstream contacts.
    upstreamContacts = 0;
    const mixedResult = await f.invoke(runtime, 'router/legacy-mixed');
    assert.equal(mixedResult.status, 200, JSON.stringify(mixedResult.body));
    assert.equal((mixedResult.body as { selectedModel: string }).selectedModel, 'a');
    assert.equal(upstreamContacts, 1);

    upstreamContacts = 0;
    for (const blockedTarget of ['legacy-img', 'legacy-unk', 'router/legacy-only-nonchat']) {
      const res = await f.invoke(runtime, blockedTarget);
      assert.equal(res.status, 400, blockedTarget);
      assert.equal(
        (res.body as { error?: { code?: string } }).error?.code,
        'model_modality_unsupported',
        blockedTarget,
      );
    }
    assert.equal(upstreamContacts, 0);

    // IAM denial still takes precedence over modality refusal (403 forbidden, never leaks modality).
    const deniedPrincipal = {
      ...f.principal,
      statements: [{ effect: 'Deny' as const, actions: ['*'], resources: ['*'] }],
    };
    const deniedRes = await runtime.playground(
      deniedPrincipal,
      { model: 'legacy-img', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      randomUUID(),
    );
    assert.equal(deniedRes.status, 403);
    assert.equal(upstreamContacts, 0);

    // 6. Public /api/v1/models?output_modalities=text & /api/v1/models/count include chat + enabled unknown models and exclude non-chat!
    const gateway = createPostgresOwnedChatHandler({
      connection: f.connection,
      now: () => 1000,
      newRequestId: () => randomUUID(),
      bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
      resolveSecret: async () => undefined,
      loadRuntimeApproval: async () => undefined,
      readHealth: () => {
        throw new Error('Legacy health must not be read');
      },
      resolveEvidence: async () => undefined,
      selfServiceRuntime: runtime,
    });
    const issued = await createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => 1000,
    }).issue({
      principalId: f.principal.id,
      actorId: f.principal.id,
      requestId: 'issue',
      expiresAt: 100000,
    });
    const textModels = await gateway(
      new Request('https://gateway.example.com/api/v1/models?output_modalities=text', {
        headers: { authorization: `Bearer ${issued.token}` },
      }),
    );
    assert.equal(textModels.status, 200);
    const textIds = ((await textModels.json()) as { data: { id: string }[] }).data.map((m) => m.id);
    assert.ok(textIds.includes('a'));
    assert.ok(textIds.includes(declaredRow.id));
    assert.ok(textIds.includes('router/legacy-mixed'));
    assert.ok(!textIds.includes('legacy-unk'));
    assert.ok(!textIds.includes('manual/unclassified'));
    assert.ok(!textIds.includes('legacy-img'));
    assert.ok(!textIds.includes('legacy-vid'));
    assert.ok(!textIds.includes('router/legacy-only-nonchat'));
    const countRes = await gateway(
      new Request('https://gateway.example.com/api/v1/models/count', {
        headers: { authorization: `Bearer ${issued.token}` },
      }),
    );
    assert.equal(countRes.status, 200);
    assert.equal(
      ((await countRes.json()) as { data: { count: number } }).data.count,
      textIds.length,
    );

    // 7. saveRouters validates additions and purpose changes per router; same-purpose legacy
    //    mismatches remain saveable/removable while copying them to a new router is rejected.
    const currentRouters = await f.service.listRouters();
    const addNewNonChat = await session.post('/management/v1/router-models/save', {
      expectedGeneration: currentRouters.generation,
      routers: [
        ...currentRouters.routers,
        {
          id: 'router/new-bad',
          strategy: 'priority',
          candidates: [{ modelId: 'legacy-vid', priority: 0, weight: 1 }],
        },
      ],
    });
    assert.equal(addNewNonChat.status, 400);
    assert.equal(
      ((await addNewNonChat.json()) as { reason: string }).reason,
      'model_modality_unsupported',
    );
    const copied = await session.post('/management/v1/router-models/save', {
      expectedGeneration: currentRouters.generation,
      routers: [
        {
          id: 'router/legacy-mixed-renamed',
          strategy: 'priority',
          candidates: [
            { modelId: 'legacy-img', priority: 0, weight: 1 },
            { modelId: 'a', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    assert.equal(copied.status, 400);
    const preserved = await session.post('/management/v1/router-models/save', {
      expectedGeneration: currentRouters.generation,
      routers: [
        {
          id: 'router/legacy-mixed',
          strategy: 'priority',
          candidates: [
            { modelId: 'legacy-img', priority: 0, weight: 1 },
            { modelId: 'a', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    assert.equal(preserved.status, 200, await preserved.text());
    const afterPreserved = await f.service.listRouters();
    const cleaned = await session.post('/management/v1/router-models/save', {
      expectedGeneration: afterPreserved.generation,
      routers: [
        {
          id: 'router/legacy-mixed',
          strategy: 'priority',
          candidates: [{ modelId: 'a', priority: 0, weight: 1 }],
        },
      ],
    });
    assert.equal(cleaned.status, 200, await cleaned.text());

    // 8. Disabling and removing pre-existing saved non-chat models succeeds; re-enabling non-chat fails with 400;
    //    disabling and re-enabling an unknown model with allowUnclassified: true succeeds.
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'set-enabled',
          id: 'legacy-img',
          enabled: false,
        })
      ).status,
      200,
    );
    const reenable = await session.post('/management/v1/registered-models/write', {
      action: 'set-enabled',
      id: 'legacy-img',
      enabled: true,
      allowUnclassified: true,
    });
    assert.equal(reenable.status, 400);
    assert.equal(
      ((await reenable.json()) as { reason: string }).reason,
      'model_modality_unsupported',
    );
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'set-enabled',
          id: 'legacy-unk',
          enabled: false,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'set-enabled',
          id: 'legacy-unk',
          enabled: true,
          allowUnclassified: true,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'remove',
          ids: ['legacy-img', 'legacy-vid', 'legacy-unk'],
        })
      ).status,
      200,
    );

    // 9. Zero-migration rollback invariant: stored JSONB rows contain ZERO extra classification keys.
    const storedDefs = await f.db.query('SELECT definition FROM self_service_registered_models');
    for (const row of storedDefs.rows as { definition: Record<string, unknown> }[]) {
      for (const forbidden of [
        'modality',
        'subModality',
        'inputModalities',
        'outputModalities',
        'supportedEndpoints',
        'classificationSource',
      ]) {
        assert.equal(Object.hasOwn(row.definition, forbidden), false, forbidden);
      }
    }
  } finally {
    await f.close();
  }
});

test('P1-1: separate console and public gateway instances share durable modality metadata via optional SQL table and fall back cleanly when absent', async () => {
  // Part A: With optional self-service-model-metadata.sql installed
  const f = await executionFixture();
  try {
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    let upstreamCalls = 0;
    const httpsRequest = syntheticHttps((wire) => {
      if (!wire) {
        return {
          status: 200,
          body: JSON.stringify({
            data: [
              {
                id: 'vendor/custom-declared',
                architecture: { input_modalities: ['text'], output_modalities: ['text'] },
              },
              {
                id: 'vendor/qwen-painter',
                architecture: { input_modalities: ['text'], output_modalities: ['image'] },
              },
            ],
          }),
        };
      }
      upstreamCalls++;
      const model = (JSON.parse(wire) as { model: string }).model;
      return { status: 200, body: f.completion(model) };
    });

    // Console instance discovers and writes shared metadata
    const consoleModels = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    const consoleRuntime = createSelfServiceRuntime({
      connection: f.connection,
      models: consoleModels,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsRequest,
    });
    const session = await managementFixture(f, {
      models: consoleModels,
      runtime: consoleRuntime,
    });
    assert.equal(
      (
        await session.post('/management/v1/provider-accounts/discover-models', {
          accountId: 'synthetic',
          refresh: true,
        })
      ).status,
      200,
    );
    // Activate declared chat model on console
    const declaredId = 'model/synthetic/vendor/custom-declared';
    assert.equal(
      (
        await session.post('/management/v1/registered-models/write', {
          action: 'set-enabled',
          id: declaredId,
          enabled: true,
        })
      ).status,
      200,
    );
    // Simulate pre-existing saved chat-like-ID model that provider declared output: ["image"]
    await f.db.query(
      'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
      [
        'legacy-painter',
        'synthetic',
        JSON.stringify({
          id: 'legacy-painter',
          accountId: 'synthetic',
          upstreamModelId: 'vendor/qwen-painter',
          basePath: '/v1',
          enabled: true,
          capabilities: ['text'],
          maxInputTokens: 32768,
          maxOutputTokens: 4096,
          liabilityCeilingUsd: '1',
          timeoutMs: 30000,
        }),
        1000,
      ],
    );

    // Brand-new public gateway instance with EMPTY in-memory cache sharing the same DB
    const publicModels = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    const publicRuntime = createSelfServiceRuntime({
      connection: f.connection,
      models: publicModels,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsRequest,
    });
    const gateway = createPostgresOwnedChatHandler({
      connection: f.connection,
      now: () => 1000,
      newRequestId: () => randomUUID(),
      bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
      resolveSecret: async () => undefined,
      loadRuntimeApproval: async () => undefined,
      readHealth: () => {
        throw new Error('Legacy health must not be read');
      },
      resolveEvidence: async () => undefined,
      selfServiceRuntime: publicRuntime,
    });
    const issued = await createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => 1000,
    }).issue({
      principalId: f.principal.id,
      actorId: f.principal.id,
      requestId: 'issue-p1',
      expiresAt: 100000,
    });

    // (a) Opaque-ID model declared output: ["text"] returns 200 on public /v1/chat/completions and appears in /v1/models
    const chatRes = await gateway(
      new Request('https://gateway.example.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: declaredId,
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      }),
    );
    assert.equal(chatRes.status, 200, await chatRes.clone().text());
    assert.equal(upstreamCalls, 1);

    const listed = await gateway(
      new Request('https://gateway.example.com/v1/models', {
        headers: { authorization: `Bearer ${issued.token}` },
      }),
    );
    assert.equal(listed.status, 200);
    const listedIds = ((await listed.json()) as { data: { id: string }[] }).data.map((m) => m.id);
    assert.ok(listedIds.includes(declaredId));
    assert.ok(!listedIds.includes('legacy-painter'));

    // (b) Chat-like ID declared output: ["image"] returns 400 with ZERO upstream calls on public /v1/chat/completions
    upstreamCalls = 0;
    const painterRes = await gateway(
      new Request('https://gateway.example.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'legacy-painter',
          messages: [{ role: 'user', content: 'Paint' }],
        }),
      }),
    );
    assert.equal(painterRes.status, 400);
    assert.equal(
      ((await painterRes.json()) as { error?: { code?: string } }).error?.code,
      'model_modality_unsupported',
    );
    assert.equal(upstreamCalls, 0);

    // Console restart (third fresh instance) preserves provider-declared classifications
    const restartedModels = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    const projected = await restartedModels.listProjectedModels();
    assert.equal(projected.find((m) => m.id === declaredId)?.classificationSource, 'provider');
    assert.equal(projected.find((m) => m.id === declaredId)?.modality, 'chat');
    assert.equal(
      projected.find((m) => m.id === declaredId)?.execution.routingEligibility,
      'eligible',
    );
    assert.equal(
      projected.find((m) => m.id === declaredId)?.execution.liveEndpoint,
      '/v1/chat/completions',
    );
    assert.equal(projected.find((m) => m.id === 'legacy-painter')?.modality, 'image');
    assert.equal(projected.find((m) => m.id === 'legacy-painter')?.enabled, true);
    assert.deepEqual(projected.find((m) => m.id === 'legacy-painter')?.execution, {
      liveEndpoint: null,
      canActivate: false,
      requiresConfirmation: false,
      routingEligibility: 'unsupported_modality',
    });
    assert.equal(
      projected.find((m) => m.id === 'legacy-painter')?.classificationSource,
      'provider',
    );
  } finally {
    await f.close();
  }

  // Part B: Graceful fallback when optional self_service_model_metadata table does NOT exist
  const fNoTable = await executionFixture();
  try {
    const runtime = fNoTable.runtime({
      httpsRequest: syntheticHttps((wire) =>
        !wire
          ? { status: 200, body: JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }) }
          : {
              status: 200,
              body: fNoTable.completion((JSON.parse(wire) as { model: string }).model),
            },
      ),
    });
    const session = await managementFixture(fNoTable, { runtime });
    assert.equal(
      (
        await session.post('/management/v1/provider-accounts/discover-models', {
          accountId: 'synthetic',
          refresh: true,
        })
      ).status,
      200,
    );
    assert.equal((await session.get('/management/v1/registered-models?pageSize=100')).status, 200);
    assert.equal((await fNoTable.invoke(runtime, 'a')).status, 200);
  } finally {
    await fNoTable.close();
  }
});

test('P2-2: discovery and registered-models drop provider credentials and hostile control-character modality labels under 1 MiB page cap', async () => {
  const f = await executionFixture();
  try {
    const hexSecret = 'deadbeef0123456789abcdef0123456789abcdef';
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'hostile',
      providerKind: 'cerebras',
      label: 'Hostile',
      origin: 'https://api.cerebras.ai',
      enabled: true,
      credential: hexSecret,
    });
    const hostileLabels = Array.from({ length: 16 }, (_, i) =>
      `label-${i}-\u0000\u0001\u0007\u001b`.padEnd(64, 'x'),
    );
    const runtime = f.runtime({
      httpsRequest: syntheticHttps(() => ({
        status: 200,
        body: JSON.stringify({
          data: [
            {
              id: 'gpt-4o-secret-probe',
              architecture: {
                input_modalities: ['text', hexSecret],
                output_modalities: ['text', hexSecret],
              },
              modalities: { input: ['text', hexSecret], output: ['text'] },
            },
            ...Array.from({ length: 120 }, (_, i) => ({
              id: `gpt-4o-hostile-${i}`,
              architecture: {
                input_modalities: ['text', ...hostileLabels],
                output_modalities: ['text', ...hostileLabels],
              },
            })),
          ],
        }),
      })),
    });
    const session = await managementFixture(f, { runtime, socket: true });
    try {
      const discovered = await session.post('/management/v1/provider-accounts/discover-models', {
        accountId: 'hostile',
        refresh: true,
      });
      assert.equal(discovered.status, 200);
      const discoveryText = await discovered.text();
      assert.ok(!discoveryText.includes(hexSecret), 'discovery must never echo credential');

      const page = await session.get('/management/v1/registered-models?pageSize=100');
      assert.equal(page.status, 200);
      const pageText = await page.text();
      assert.ok(!pageText.includes(hexSecret), 'registered-models must never echo credential');
      assert.ok(
        Buffer.byteLength(pageText) < 1024 * 1024,
        `expected < 1 MiB page, got ${Buffer.byteLength(pageText)} bytes`,
      );
    } finally {
      await session.close();
    }
  } finally {
    await f.close();
  }
});

test('Blockers 1-3: deduplicated missing-table notice, heuristic non-chat upgrade safety, and strict allowUnclassified matrix with audit', async () => {
  const f = await executionFixture();
  try {
    const logs: { event: string; status: string; reason: string }[] = [];
    const modelsWithLog = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      log: (entry) => logs.push(entry),
    });
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: modelsWithLog,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsRequest: syntheticHttps((wire) => {
        if (!wire) {
          return {
            status: 200,
            body: JSON.stringify({
              data: [
                { id: 'gpt-4o-mini' },
                { id: 'llava-next-video-7b' },
                { id: 'acme-image-assistant' },
                { id: 'music-tutor-chat' },
                { id: 'speech-coach-llm' },
                { id: 'lmms-lab/LLaVA-Video-7B-Qwen2' },
                { id: 'step-audio-2-mini' },
                { id: 'stepfun-ai/Step-Audio-R1' },
                { id: 'nvidia/audio-flamingo-3' },
                { id: 'vendor/provider-image', architecture: { output_modalities: ['image'] } },
                { id: 'mistral-disabled', capabilities: { completion_chat: false } },
              ],
            }),
          };
        }
        const model = (JSON.parse(wire) as { model: string }).model;
        return { status: 200, body: f.completion(model) };
      }),
    });
    const session = await managementFixture(f, { models: modelsWithLog, runtime });

    // Blocker 1: missing table emits ONE deduplicated warning log and reports sharedMetadata: 'missing'
    const firstList = (await (
      await session.get('/management/v1/registered-models?pageSize=100')
    ).json()) as { sharedMetadata: string };
    assert.equal(firstList.sharedMetadata, 'missing');
    await session.get('/management/v1/registered-models?pageSize=100');
    await session.post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
      refresh: true,
    });
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0], {
      event: 'self_service_model_metadata_unavailable',
      status: 'missing',
      reason: 'table_missing',
    });

    // Installing optional table flips sharedMetadata to 'available'
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const afterInstall = (await (
      await session.get('/management/v1/registered-models?pageSize=100')
    ).json()) as { sharedMetadata: string };
    assert.equal(afterInstall.sharedMetadata, 'available');

    // Blocker 2: heuristic non-chat models are NOT auto-synced by synchronizeModels
    const heuristicIds = [
      'llava-next-video-7b',
      'acme-image-assistant',
      'music-tutor-chat',
      'speech-coach-llm',
      'lmms-lab/LLaVA-Video-7B-Qwen2',
      'step-audio-2-mini',
      'stepfun-ai/Step-Audio-R1',
      'nvidia/audio-flamingo-3',
    ];
    const savedAfterSync = new Set(
      (await modelsWithLog.listModels()).map((m) => m.upstreamModelId),
    );
    assert.ok(savedAfterSync.has('gpt-4o-mini'));
    for (const id of heuristicIds) assert.equal(savedAfterSync.has(id), false, id);

    // Pre-existing heuristic non-chat rows without chatOptIn are removable legacy mismatches,
    // skipped at runtime instead of being called as chat.
    for (const [idx, upstreamModelId] of heuristicIds.entries()) {
      const modelId = `heur-${idx}`;
      await f.db.query(
        'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
        [
          modelId,
          'synthetic',
          JSON.stringify({
            id: modelId,
            accountId: 'synthetic',
            upstreamModelId,
            basePath: '/v1',
            enabled: true,
            capabilities: ['text'],
            maxInputTokens: 32768,
            maxOutputTokens: 4096,
            liabilityCeilingUsd: '1',
            timeoutMs: 30000,
          }),
          1000,
        ],
      );
      const res = await f.invoke(runtime, modelId);
      assert.equal(res.status, 400, `${upstreamModelId}: ${JSON.stringify(res.body)}`);
      assert.equal(
        (res.body as { error?: { code?: string } }).error?.code,
        'model_modality_unsupported',
      );
    }
    const curRouters = await modelsWithLog.listRouters();
    const newHeuristicRouter = await session.post('/management/v1/router-models/save', {
      expectedGeneration: curRouters.generation,
      routers: [
        ...curRouters.routers,
        {
          id: 'router/heuristic-ok',
          strategy: 'priority',
          candidates: [{ modelId: 'heur-0', priority: 0, weight: 1 }],
        },
      ],
    });
    assert.equal(newHeuristicRouter.status, 400);
    assert.equal(
      ((await newHeuristicRouter.json()) as { reason: string }).reason,
      'model_modality_unsupported',
    );

    // Provider-declared non-chat is unconditionally refused for EVERY allowUnclassified value
    for (const declaredId of ['vendor/provider-image', 'mistral-disabled']) {
      for (const flag of [undefined, false, true, 'true', 1, null]) {
        const res = await session.post('/management/v1/registered-models/write', {
          action: 'create',
          ...(flag === undefined ? {} : { allowUnclassified: flag }),
          model: {
            id: `refused-${declaredId}`,
            accountId: 'synthetic',
            upstreamModelId: declaredId,
          },
        });
        assert.equal(res.status, 400, `${declaredId} flag=${String(flag)}`);
      }
    }

    // Blocker 3: strict allowUnclassified === true matrix on unknown AND heuristic-only non-chat
    for (const [prefix, upstreamModelId] of [
      ['unk', 'custom-private-v1'],
      ['hnc', 'acme-image-assistant'],
    ] as const) {
      // absent, false, "true", 1, null MUST all return 400 on create, activate, and mixed batch
      for (const badFlag of [undefined, false, 'true', 1, null]) {
        const flagObj = badFlag === undefined ? {} : { allowUnclassified: badFlag };
        assert.equal(
          (
            await session.post('/management/v1/registered-models/write', {
              action: 'create',
              ...flagObj,
              model: { id: `${prefix}-c`, accountId: 'synthetic', upstreamModelId },
            })
          ).status,
          400,
          `${prefix} create flag=${String(badFlag)}`,
        );
        assert.equal(
          (
            await session.post('/management/v1/registered-models/write', {
              action: 'activate',
              ...flagObj,
              models: [
                {
                  id: `${prefix}-chat-mix`,
                  accountId: 'synthetic',
                  upstreamModelId: 'gpt-4o-mini',
                },
                { id: `${prefix}-a`, accountId: 'synthetic', upstreamModelId },
              ],
            })
          ).status,
          400,
          `${prefix} mixed activate flag=${String(badFlag)}`,
        );
      }
      // Explicit allowUnclassified: true is also refused for non-chat and unknown models.
      const deniedCreate = await session.post('/management/v1/registered-models/write', {
        action: 'create',
        allowUnclassified: true,
        model: { id: `${prefix}-ok`, accountId: 'synthetic', upstreamModelId, enabled: true },
      });
      assert.equal(deniedCreate.status, 400, `${prefix} create true`);
      const legacyId = `${prefix}-legacy`;
      await f.db.query(
        'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
        [
          legacyId,
          'synthetic',
          JSON.stringify({
            id: legacyId,
            accountId: 'synthetic',
            upstreamModelId,
            basePath: '/v1',
            enabled: true,
            capabilities: ['text'],
            maxInputTokens: 32768,
            maxOutputTokens: 4096,
            liabilityCeilingUsd: '1',
            timeoutMs: 30000,
          }),
          1000,
        ],
      );
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'update',
            model: {
              id: legacyId,
              accountId: 'synthetic',
              upstreamModelId,
              enabled: true,
              maxOutputTokens: 2048,
            },
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'set-enabled',
            id: legacyId,
            enabled: false,
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'set-enabled',
            id: legacyId,
            enabled: true,
            allowUnclassified: true,
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await session.post('/management/v1/registered-models/write', {
            action: 'remove',
            ids: [legacyId],
          })
        ).status,
        200,
      );
    }

    const auditOps = (
      await f.db.query(
        "SELECT operation FROM self_service_management_audit WHERE resource_id IN ('unk-legacy','hnc-legacy') ORDER BY event_id",
      )
    ).rows.map((r) => (r as { operation: string }).operation);
    assert.ok(auditOps.includes('model:set-enabled'));
    assert.ok(auditOps.every((operation) => !operation.includes('unclassified')));
  } finally {
    await f.close();
  }
});

test('P3 hardening: missing-column table, partial grants/RLS, concurrent reverse-order upserts, stale observed_at_ms, and account-delete cleanup', async () => {
  // 1. Missing column in optional table degrades cleanly (no 503 on discovery, registered-models, or chat)
  const fCol = await executionFixture();
  try {
    await fCol.db.exec(
      `CREATE TABLE self_service_model_metadata (
        account_id text NOT NULL,
        upstream_model_id text NOT NULL,
        primary_modality text NOT NULL,
        PRIMARY KEY (account_id, upstream_model_id)
      )`,
    );
    const logs: { event: string; status: string; reason: string }[] = [];
    const models = createSelfServiceModels({
      connection: fCol.connection,
      wrappingKeyFile: fCol.keyFile,
      now: () => 1000,
      log: (entry) => logs.push(entry),
    });
    const runtime = createSelfServiceRuntime({
      connection: fCol.connection,
      models,
      wrappingKeyFile: fCol.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsRequest: syntheticHttps((wire) =>
        !wire
          ? { status: 200, body: JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }) }
          : {
              status: 200,
              body: fCol.completion((JSON.parse(wire) as { model: string }).model),
            },
      ),
    });
    const session = await managementFixture(fCol, { models, runtime });
    assert.equal(
      (
        await session.post('/management/v1/provider-accounts/discover-models', {
          accountId: 'synthetic',
          refresh: true,
        })
      ).status,
      200,
    );
    const listed = await session.get('/management/v1/registered-models?pageSize=100');
    assert.equal(listed.status, 200);
    assert.equal(
      ((await listed.json()) as { sharedMetadata: string }).sharedMetadata,
      'unavailable',
    );
    assert.equal((await fCol.invoke(runtime, 'a')).status, 200);
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.reason, 'schema_mismatch');
  } finally {
    await fCol.close();
  }

  // 2. Concurrent reverse-order upserts, stale observed_at_ms guard, and account-delete cleanup
  const f = await executionFixture();
  try {
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    let clock = 2000;
    const svc = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => clock,
    });
    const forward = Array.from({ length: 200 }, (_, i) => ({
      id: `gpt-4o-m-${String(i).padStart(4, '0')}`,
      modality: 'chat' as const,
      inputModalities: ['text'] as const,
      outputModalities: ['text'] as const,
      supportedEndpoints: ['/v1/chat/completions'] as const,
      classificationSource: 'provider' as const,
    }));
    const reverse = [...forward].reverse();
    await Promise.all([
      svc.recordClassifications('synthetic', forward),
      svc.recordClassifications('synthetic', reverse),
    ]);

    // Older observed_at_ms must NOT overwrite newer classification
    clock = 1500;
    await svc.recordClassifications('synthetic', [
      {
        id: 'gpt-4o-m-0000',
        chat: false,
        modality: 'image',
        outputModalities: ['image'],
        supportedEndpoints: [],
        classificationSource: 'provider',
      },
    ]);
    const row = (
      await f.db.query(
        "SELECT primary_modality, observed_at_ms FROM self_service_model_metadata WHERE account_id='synthetic' AND upstream_model_id='gpt-4o-m-0000'",
      )
    ).rows[0] as { primary_modality: string; observed_at_ms: string | number };
    assert.equal(row.primary_modality, 'chat');
    assert.equal(Number(row.observed_at_ms), 2000);

    // Account delete clears stale metadata rows for that account
    await f.accounts.write(actor, { action: 'delete', accountId: 'synthetic' });
    const remaining = await f.db.query(
      "SELECT count(*)::int AS c FROM self_service_model_metadata WHERE account_id='synthetic'",
    );
    assert.equal((remaining.rows[0] as { c: number }).c, 0);

    // 3. Real PostgreSQL role test: partial grant (INSERT without UPDATE) and RLS without policy degrade without 503
    if (process.env.IAMROUTER_MIGRATION_TEST_SOCKET) {
      const partialRole = `meta_partial_${randomUUID().replaceAll('-', '')}`;
      const rlsRole = `meta_rls_${randomUUID().replaceAll('-', '')}`;
      const schema = (await f.db.query('SELECT current_schema() AS name')).rows[0] as {
        name: string;
      };
      await f.db.exec(
        `CREATE ROLE ${partialRole} NOLOGIN; CREATE ROLE ${rlsRole} NOLOGIN;
         GRANT USAGE ON SCHEMA ${schema.name} TO ${partialRole}, ${rlsRole};
         GRANT SELECT, INSERT ON self_service_model_metadata TO ${partialRole};
         GRANT SELECT, INSERT, UPDATE ON self_service_model_metadata TO ${rlsRole};
         ALTER TABLE self_service_model_metadata ENABLE ROW LEVEL SECURITY;`,
      );
      try {
        for (const role of [partialRole, rlsRole]) {
          await f.connection.transaction(async (tx) => {
            await tx.exec(`SET LOCAL ROLE ${role}`);
            const scoped = createSelfServiceModels({
              connection: { transaction: (cb) => cb(tx), query: tx.query },
              wrappingKeyFile: f.keyFile,
              now: () => 3000,
            });
            // Must degrade cleanly inside transaction (no throw / no aborted tx!)
            await scoped.recordClassifications(
              'acct',
              [
                {
                  id: 'gpt-4o-test',
                  modality: 'chat',
                  inputModalities: ['text'],
                  outputModalities: ['text'],
                  supportedEndpoints: ['/v1/chat/completions'],
                  classificationSource: 'provider',
                },
              ],
              tx,
              true,
            );
            await scoped.loadClassifications(
              [{ accountId: 'acct', upstreamModelId: 'gpt-4o-test' }],
              tx,
              true,
            );
            // Verify transaction is still healthy (not aborted 25P02)
            assert.equal((await tx.query('SELECT 1 AS ok', [])).rows.length, 1);
          });
        }
      } finally {
        await f.db.exec(
          `ALTER TABLE self_service_model_metadata DISABLE ROW LEVEL SECURITY;
           DROP OWNED BY ${partialRole}, ${rlsRole};
           DROP ROLE ${partialRole}; DROP ROLE ${rlsRole};`,
        );
      }
    }
  } finally {
    await f.close();
  }
});

test('self-service model update enforces atomic expectedRevision CAS under restricted PostgreSQL roles', async () => {
  const f = await fixture();
  const roles = process.env.IAMROUTER_MIGRATION_TEST_SOCKET ? await splitRoleFixture(f) : undefined;
  const writer = roles?.writer ?? f.connection;
  const reader = roles?.reader ?? f.connection;
  const managementModels = createSelfServiceModels({
    connection: writer,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  const readModels = createSelfServiceModels({
    connection: reader,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  const providerAccounts = createPostgresBuiltinProviderAccountsPort({
    connection: writer,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  try {
    await providerAccounts.write(actor, {
      action: 'create',
      accountId: 'cas-account',
      providerKind: 'cerebras',
      label: 'CAS Account',
      origin: 'https://api.cerebras.ai',
      enabled: true,
      credential: 'synthetic-cas-secret-token',
    });
    const created = (await managementModels.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'cas-model',
        accountId: 'cas-account',
        upstreamModelId: 'gpt-4o-mini',
        enabled: true,
        maxOutputTokens: 4096,
      },
    })) as { id: string; revision?: string };
    assert.equal(created.id, 'cas-model');
    assert.match(created.revision ?? '', /^[0-9a-f]{64}$/u);

    const projected = await readModels.listProjectedModels();
    const first = projected.find((m) => m.id === 'cas-model') as
      | ((typeof projected)[number] & { revision?: string })
      | undefined;
    assert.ok(first);
    assert.equal(first.revision, created.revision);
    const paged = await readModels.listModelPage(new URLSearchParams('pageSize=10'));
    const pagedFirst = paged.data.find((m) => m.id === 'cas-model') as
      | ((typeof paged.data)[number] & { revision?: string })
      | undefined;
    assert.equal(pagedFirst?.revision, first.revision);

    // Stored JSONB definition must remain free of response-only revision fields.
    const storedRow = (
      await f.db.query(
        "SELECT definition FROM self_service_registered_models WHERE model_id='cas-model'",
      )
    ).rows[0] as { definition: Record<string, unknown> };
    assert.equal(Object.hasOwn(storedRow.definition, 'revision'), false);

    // 1. Concurrent disable under the same millisecond clock must reject stale update without overwriting enabled=false.
    await managementModels.writeModel(actor, {
      action: 'set-enabled',
      id: 'cas-model',
      enabled: false,
    });
    await assert.rejects(
      managementModels.writeModel(actor, {
        action: 'update',
        expectedRevision: first.revision,
        model: {
          id: 'cas-model',
          accountId: 'cas-account',
          upstreamModelId: 'gpt-4o-mini',
          displayName: 'Stale Overwrite',
          enabled: true,
          maxOutputTokens: 2048,
        },
      }),
      (err: unknown) => {
        assert.ok(err instanceof SelfServiceError);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'model_revision_conflict');
        const current = (err as SelfServiceError & { current?: Record<string, unknown> }).current;
        assert.ok(current);
        assert.equal(current.id, 'cas-model');
        assert.equal(current.enabled, false);
        assert.equal(current.displayName, undefined);
        assert.match(String(current.revision ?? ''), /^[0-9a-f]{64}$/u);
        assert.notEqual(current.revision, first.revision);
        assert.doesNotMatch(JSON.stringify(current), /synthetic-cas-secret-token/u);
        return true;
      },
    );
    const afterStale = (await readModels.listProjectedModels()).find(
      (m) => m.id === 'cas-model',
    ) as (typeof projected)[number] & { revision?: string };
    assert.equal(afterStale.enabled, false);
    assert.equal(afterStale.displayName, undefined);
    assert.equal(afterStale.maxOutputTokens, 4096);

    // 2. Same-millisecond ABA (false -> true -> false) must still advance revision and reject stale update.
    const revDisabled = afterStale.revision;
    await managementModels.writeModel(actor, {
      action: 'activate',
      models: [{ id: 'cas-model', accountId: 'cas-account', upstreamModelId: 'gpt-4o-mini' }],
    });
    await managementModels.writeModel(actor, { action: 'deactivate', ids: ['cas-model'] });
    let revAfterAba = '';
    await assert.rejects(
      managementModels.writeModel(actor, {
        action: 'update',
        expectedRevision: revDisabled,
        model: {
          id: 'cas-model',
          accountId: 'cas-account',
          upstreamModelId: 'gpt-4o-mini',
          displayName: 'Stale After ABA',
          enabled: false,
        },
      }),
      (err: unknown) => {
        assert.ok(err instanceof SelfServiceError);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'model_revision_conflict');
        const current = (err as SelfServiceError & { current?: Record<string, unknown> }).current;
        revAfterAba = String(current?.revision ?? '');
        assert.notEqual(revAfterAba, revDisabled);
        return true;
      },
    );

    // 3. Matching expectedRevision succeeds and advances revision.
    const updated = (await managementModels.writeModel(actor, {
      action: 'update',
      expectedRevision: revAfterAba,
      model: {
        id: 'cas-model',
        accountId: 'cas-account',
        upstreamModelId: 'gpt-4o-mini',
        displayName: 'Resolved Name',
        enabled: false,
        maxOutputTokens: 2048,
      },
    })) as { id: string; revision?: string };
    assert.equal(updated.id, 'cas-model');
    assert.match(updated.revision ?? '', /^[0-9a-f]{64}$/u);
    assert.notEqual(updated.revision, revAfterAba);

    // 4. Simultaneous updates with the same expectedRevision allow exactly one winner.
    const race = await Promise.allSettled([
      managementModels.writeModel(actor, {
        action: 'update',
        expectedRevision: updated.revision,
        model: {
          id: 'cas-model',
          accountId: 'cas-account',
          upstreamModelId: 'gpt-4o-mini',
          displayName: 'Winner A',
          enabled: false,
          maxOutputTokens: 1024,
        },
      }),
      managementModels.writeModel(actor, {
        action: 'update',
        expectedRevision: updated.revision,
        model: {
          id: 'cas-model',
          accountId: 'cas-account',
          upstreamModelId: 'gpt-4o-mini',
          displayName: 'Winner B',
          enabled: true,
          maxOutputTokens: 3072,
        },
      }),
    ]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
    const rejected = race.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(rejected.reason instanceof SelfServiceError);
    assert.equal(rejected.reason.status, 409);
    assert.equal(rejected.reason.code, 'model_revision_conflict');

    // 5. HTTP management boundary: auth, CSRF, IAM (admin, read-only, explicit read-denied writer), 409 structured payload, 400 malformed revision, 404 delete, and durable audit.
    const adminId = 'user:cas-admin';
    const viewerId = 'user:cas-viewer';
    const writeOnlyId = 'user:cas-writeonly';
    await f.db.query(
      "INSERT INTO iam_principals(principal_id,kind,active) VALUES($1,'human',true),($2,'human',true),($3,'human',true)",
      [adminId, viewerId, writeOnlyId],
    );
    await f.db.query(
      "INSERT INTO iam_policies(policy_id,version,statements) VALUES('cas-admin','v1',$1::jsonb),('cas-viewer','v1',$2::jsonb),('cas-writeonly','v1',$3::jsonb)",
      [
        JSON.stringify([{ effect: 'Allow', actions: ['*'], resources: ['*'] }]),
        JSON.stringify([
          { effect: 'Allow', actions: ['routing:ReadConfiguration'], resources: ['*'] },
        ]),
        JSON.stringify([
          { effect: 'Allow', actions: ['routing:WriteConfiguration'], resources: ['*'] },
          { effect: 'Deny', actions: ['routing:ReadConfiguration'], resources: ['*'] },
        ]),
      ],
    );
    await f.db.query(
      "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES($1,'cas-admin'),($2,'cas-viewer'),($3,'cas-writeonly')",
      [adminId, viewerId, writeOnlyId],
    );
    await f.db.query(
      "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('cas-admin',$1,$2,'r1',true),('cas-viewer',$3,$4,'r1',true),('cas-writeonly',$5,$6,'r1',true)",
      [
        adminId,
        await hashManagementPassword('StrongPass!2026#CasAdmin'),
        viewerId,
        await hashManagementPassword('StrongPass!2026#CasViewer'),
        writeOnlyId,
        await hashManagementPassword('StrongPass!2026#CasWriteOnly'),
      ],
    );
    const runtime = createSelfServiceRuntime({
      connection: writer,
      models: managementModels,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    const origin = 'https://management.example.com';
    const handler = createBuiltinManagementHandler({
      client: reader,
      connection: reader,
      origin,
      now: () => 1000,
      providerAccounts,
      selfService: { models: managementModels, runtime },
    });
    const baseHeaders = {
      host: 'management.example.com',
      origin,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    };
    const signIn = async (account: string, password: string) => {
      const boot = await handler(
        new Request(`${origin}/management/auth/bootstrap`, { headers: baseHeaders }),
      );
      const { csrf } = (await boot.json()) as { csrf: string };
      const login = await handler(
        new Request(`${origin}/management/auth/login`, {
          method: 'POST',
          headers: {
            ...baseHeaders,
            cookie: boot.headers.getSetCookie()[0]?.split(';')[0] ?? '',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ account, password, csrf }),
        }),
      );
      assert.equal(login.status, 200);
      const session = (await login.json()) as { csrf: string };
      return {
        ...baseHeaders,
        cookie: login.headers.getSetCookie()[0]?.split(';')[0] ?? '',
        'x-csrf-token': session.csrf,
        'content-type': 'application/json',
      };
    };
    const adminHeaders = await signIn('cas-admin', 'StrongPass!2026#CasAdmin');
    const viewerHeaders = await signIn('cas-viewer', 'StrongPass!2026#CasViewer');
    const writeOnlyHeaders = await signIn('cas-writeonly', 'StrongPass!2026#CasWriteOnly');

    const listRes = await handler(
      new Request(`${origin}/management/v1/registered-models`, { headers: adminHeaders }),
    );
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      data: Array<{ id: string; enabled: boolean; revision: string; displayName?: string }>;
    };
    const beforeHttp = listBody.data.find((m) => m.id === 'cas-model');
    assert.ok(beforeHttp);
    assert.match(beforeHttp.revision, /^[0-9a-f]{64}$/u);

    // Concurrent enablement flip before HTTP update.
    await managementModels.writeModel(actor, {
      action: 'set-enabled',
      id: 'cas-model',
      enabled: !beforeHttp.enabled,
    });
    const conflictRes = await handler(
      new Request(`${origin}/management/v1/registered-models/write`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          action: 'update',
          expectedRevision: beforeHttp.revision,
          model: {
            id: 'cas-model',
            accountId: 'cas-account',
            upstreamModelId: 'gpt-4o-mini',
            displayName: 'HTTP Stale Name',
            enabled: beforeHttp.enabled,
          },
        }),
      }),
    );
    assert.equal(conflictRes.status, 409);
    const conflictBody = (await conflictRes.json()) as {
      error: string;
      reason: string;
      current: { id: string; enabled: boolean; revision: string; displayName?: string };
    };
    assert.equal(conflictBody.error, 'conflict');
    assert.equal(conflictBody.reason, 'model_revision_conflict');
    assert.equal(conflictBody.current.id, 'cas-model');
    assert.equal(conflictBody.current.enabled, !beforeHttp.enabled);
    assert.notEqual(conflictBody.current.revision, beforeHttp.revision);
    assert.doesNotMatch(JSON.stringify(conflictBody), /synthetic-cas-secret-token/u);

    const conflictAudit = await f.db.query(
      "SELECT outcome FROM self_service_management_audit WHERE operation='registered-models-write' AND outcome='conflict'",
    );
    assert.ok(conflictAudit.rows.length >= 1);

    // Write-only principal with explicit routing:ReadConfiguration Deny gets minimal audited 409 without current model leakage.
    const auditCountBeforeWriteOnly = Number(
      (
        (
          await f.db.query(
            "SELECT count(*)::int AS c FROM self_service_management_audit WHERE operation='registered-models-write' AND outcome='conflict'",
          )
        ).rows[0] as { c: number }
      ).c,
    );
    const writeOnlyConflictRes = await handler(
      new Request(`${origin}/management/v1/registered-models/write`, {
        method: 'POST',
        headers: writeOnlyHeaders,
        body: JSON.stringify({
          action: 'update',
          expectedRevision: beforeHttp.revision,
          model: {
            id: 'cas-model',
            accountId: 'cas-account',
            upstreamModelId: 'gpt-4o-mini',
            displayName: 'WriteOnly Stale',
            enabled: beforeHttp.enabled,
          },
        }),
      }),
    );
    assert.equal(writeOnlyConflictRes.status, 409);
    const writeOnlyConflictBody = (await writeOnlyConflictRes.json()) as Record<string, unknown>;
    assert.deepEqual(writeOnlyConflictBody, {
      error: 'conflict',
      reason: 'model_revision_conflict',
    });
    assert.equal(Object.hasOwn(writeOnlyConflictBody, 'current'), false);
    const auditCountAfterWriteOnly = Number(
      (
        (
          await f.db.query(
            "SELECT count(*)::int AS c FROM self_service_management_audit WHERE operation='registered-models-write' AND outcome='conflict'",
          )
        ).rows[0] as { c: number }
      ).c,
    );
    assert.equal(auditCountAfterWriteOnly, auditCountBeforeWriteOnly + 1);

    // Malformed expectedRevision fails closed with 400.
    const malformedRes = await handler(
      new Request(`${origin}/management/v1/registered-models/write`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          action: 'update',
          expectedRevision: 'not-a-valid-hex-digest',
          model: {
            id: 'cas-model',
            accountId: 'cas-account',
            upstreamModelId: 'gpt-4o-mini',
            enabled: conflictBody.current.enabled,
          },
        }),
      }),
    );
    assert.equal(malformedRes.status, 400);

    // Read-only principal is denied 403 before CAS.
    const deniedRes = await handler(
      new Request(`${origin}/management/v1/registered-models/write`, {
        method: 'POST',
        headers: viewerHeaders,
        body: JSON.stringify({
          action: 'update',
          expectedRevision: conflictBody.current.revision,
          model: {
            id: 'cas-model',
            accountId: 'cas-account',
            upstreamModelId: 'gpt-4o-mini',
            enabled: conflictBody.current.enabled,
          },
        }),
      }),
    );
    assert.equal(deniedRes.status, 403);

    // Update with current authoritative revision succeeds over HTTP.
    const okRes = await handler(
      new Request(`${origin}/management/v1/registered-models/write`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          action: 'update',
          expectedRevision: conflictBody.current.revision,
          model: {
            id: 'cas-model',
            accountId: 'cas-account',
            upstreamModelId: 'gpt-4o-mini',
            displayName: 'HTTP Resolved',
            enabled: conflictBody.current.enabled,
          },
        }),
      }),
    );
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as { id: string; revision: string };
    assert.equal(okBody.id, 'cas-model');
    assert.match(okBody.revision, /^[0-9a-f]{64}$/u);
    assert.notEqual(okBody.revision, conflictBody.current.revision);

    // Concurrent delete followed by update returns 404 and does not recreate the row.
    await managementModels.writeModel(actor, { action: 'delete', id: 'cas-model' });
    const missingRes = await handler(
      new Request(`${origin}/management/v1/registered-models/write`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          action: 'update',
          expectedRevision: okBody.revision,
          model: {
            id: 'cas-model',
            accountId: 'cas-account',
            upstreamModelId: 'gpt-4o-mini',
            displayName: 'Ghost',
            enabled: true,
          },
        }),
      }),
    );
    assert.equal(missingRes.status, 404);
    assert.equal(
      (await readModels.listModels()).some((m) => m.id === 'cas-model'),
      false,
    );

    // 6. Delete/bulk-remove + recreate under the same ID at fixed clock must never reuse an earlier incarnation's revision.
    const originalDef = {
      id: 'recreate-model',
      accountId: 'cas-account',
      upstreamModelId: 'gpt-4o-mini',
      enabled: true,
      maxOutputTokens: 4096,
    };
    const inc1 = (await managementModels.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: originalDef,
    })) as { id: string; revision: string };
    await managementModels.writeModel(actor, {
      action: 'set-enabled',
      id: 'recreate-model',
      enabled: false,
    });
    await managementModels.writeModel(actor, { action: 'delete', id: 'recreate-model' });
    const inc2 = (await managementModels.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: originalDef,
    })) as { id: string; revision: string };
    assert.notEqual(inc2.revision, inc1.revision);
    await assert.rejects(
      managementModels.writeModel(actor, {
        action: 'update',
        expectedRevision: inc1.revision,
        model: { ...originalDef, displayName: 'Pre-Delete Overwrite' },
      }),
      (err: unknown) => {
        assert.ok(err instanceof SelfServiceError);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'model_revision_conflict');
        assert.equal(err.current?.revision, inc2.revision);
        assert.equal(err.current?.displayName, undefined);
        return true;
      },
    );
    assert.equal(
      (await readModels.listModels()).find((m) => m.id === 'recreate-model')?.displayName,
      undefined,
    );

    // Bulk remove followed by bulk activate recreation at fixed clock must also produce a distinct revision.
    await managementModels.writeModel(actor, { action: 'remove', ids: ['recreate-model'] });
    await managementModels.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [originalDef],
    });
    const inc3 = (await readModels.listProjectedModels()).find((m) => m.id === 'recreate-model');
    assert.ok(inc3?.revision);
    assert.notEqual(inc3.revision, inc1.revision);
    assert.notEqual(inc3.revision, inc2.revision);
    await assert.rejects(
      managementModels.writeModel(actor, {
        action: 'update',
        expectedRevision: inc2.revision,
        model: { ...originalDef, displayName: 'Pre-Remove Overwrite' },
      }),
      (err: unknown) => {
        assert.ok(err instanceof SelfServiceError);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'model_revision_conflict');
        assert.equal(err.current?.revision, inc3.revision);
        return true;
      },
    );

    // Delete followed by synchronizeModels discovery recreation at fixed clock must also advance revision.
    await providerAccounts.write(actor, {
      action: 'create',
      accountId: 'cas-openai',
      providerKind: 'openai',
      label: 'CAS OpenAI',
      origin: 'https://api.openai.com',
      enabled: true,
      credential: 'synthetic-cas-openai-secret',
    });
    const syncId = 'model/cas-openai/gpt-4o-mini';
    const sync1 = (await managementModels.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: syncId,
        accountId: 'cas-openai',
        upstreamModelId: 'gpt-4o-mini',
        enabled: false,
      },
    })) as { id: string; revision: string };
    await managementModels.writeModel(actor, { action: 'delete', id: syncId });
    const synced = await managementModels.synchronizeModels(actor, 'cas-openai', [
      {
        id: 'gpt-4o-mini',
        modality: 'chat',
        supportedEndpoints: ['/v1/chat/completions'],
        classificationSource: 'provider',
      },
    ]);
    assert.equal(synced.added, 1);
    const sync2 = (await readModels.listProjectedModels()).find((m) => m.id === syncId);
    assert.ok(sync2?.revision);
    assert.notEqual(sync2.revision, sync1.revision);
    await assert.rejects(
      managementModels.writeModel(actor, {
        action: 'update',
        expectedRevision: sync1.revision,
        model: {
          id: syncId,
          accountId: 'cas-openai',
          upstreamModelId: 'gpt-4o-mini',
          displayName: 'Pre-Sync Overwrite',
          enabled: false,
        },
      }),
      (err: unknown) => {
        assert.ok(err instanceof SelfServiceError);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'model_revision_conflict');
        assert.equal(err.current?.revision, sync2.revision);
        return true;
      },
    );
  } finally {
    await roles?.close();
    await f.close();
  }
});

test('closed, custom and unverified B-only historical accounts stay readable but never execute or rank', async () => {
  const f = await baseSelfServiceFixture();
  try {
    const closedKinds = [
      ['custom', 'https://legacy.example.com'],
      ['puter', 'https://api.puter.com'],
      ['codex', 'https://chatgpt.com'],
      ['siliconflow', 'https://api.siliconflow.com'],
      ['opencode', 'https://opencode.ai'],
      ['openrouter', 'https://openrouter.ai'],
      ['kilo', 'https://api.kilo.ai'],
      ['aihorde', 'https://aihorde.net'],
    ] as const;
    const principal = await f.principal('user:closed-history', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    for (const [kind] of closedKinds) {
      await f.addAccount({
        accountId: `closed-${kind}`,
        providerKind: 'cerebras',
        origin: 'https://api.cerebras.ai',
        credential: 'synthetic-closed-secret',
      });
      await f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: {
          id: `model-${kind}`,
          accountId: `closed-${kind}`,
          upstreamModelId: `claude/upstream-${kind}`,
        },
      });
    }
    const legacyRouter = await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/legacy',
          strategy: 'priority',
          candidates: closedKinds.map(([kind], priority) => ({
            modelId: `model-${kind}`,
            priority,
          })),
        },
      ],
    });
    for (const [kind, origin] of closedKinds) {
      await f.connection.query(
        `UPDATE management_provider_accounts
         SET provider_kind=$1, origin=$2
         WHERE account_id=$3`,
        [kind, origin, `closed-${kind}`],
      );
    }
    let dns = 0;
    let contacts = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => {
        dns++;
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: syntheticHttps(() => {
        contacts++;
        return { status: 200, body: '{"data":[]}' };
      }),
    });
    const models = await f.service.listModels();
    assert.equal(models.length, closedKinds.length);
    assert.ok(models.every((model) => model.enabled));
    assert.deepEqual((await f.service.registry()).mappings, []);
    assert.deepEqual(await runtime.listPublishedModels(principal), []);
    assert.equal((await f.service.listRouters()).routers.length, 1);
    assert.deepEqual(
      (await f.service.listRouters()).routers[0]?.candidates.length,
      closedKinds.length,
    );
    for (const [kind] of closedKinds) {
      const accountId = `closed-${kind}`;
      const modelId = `model-${kind}`;
      await assert.rejects(
        f.service.requireAccount(accountId),
        (error: unknown) =>
          error instanceof Error && 'code' in error && error.code === 'account_provider_retired',
      );
      assert.equal(
        (await f.service.listAccountEligibility()).find((a) => a.accountId === accountId)?.reason,
        'account_provider_retired',
      );
      await assert.rejects(runtime.discover(accountId));
      await assert.rejects(
        f.service.synchronizeModels(actor, accountId, [{ id: 'unverified-new' }]),
      );
      await assert.rejects(
        f.service.writeModel(actor, {
          action: 'create',
          allowUnclassified: true,
          model: { id: `new-${kind}`, accountId, upstreamModelId: 'claude/new-model' },
        }),
      );
      await assert.rejects(
        f.service.writeModel(actor, {
          action: 'activate',
          allowUnclassified: true,
          models: [{ id: modelId, accountId, upstreamModelId: `claude/upstream-${kind}` }],
        }),
      );
      const existing = await f.service.readRegisteredModel(modelId);
      assert.ok(existing);
      await assert.rejects(
        f.service.writeModel(actor, {
          action: 'update',
          model: { ...existing.model, upstreamModelId: 'claude/rebound' },
        }),
      );
      await assert.rejects(
        f.service.setModelChatOptIn(actor, {
          id: modelId,
          expectedRevision: existing.revision,
          enabled: true,
        }),
      );
      await assert.rejects(
        f.service.saveRouters(actor, {
          expectedGeneration: legacyRouter.generation,
          routers: [
            ...(await f.service.listRouters()).routers,
            {
              id: `router/new-${kind}`,
              strategy: 'priority',
              candidates: [{ modelId }],
            },
          ],
        }),
      );
      const direct = await runtime.playground(
        principal,
        { model: modelId, messages: [{ role: 'user', content: 'hello' }] },
        new AbortController().signal,
        `closed-${kind}`,
      );
      assert.notEqual(direct.status, 200);
      await f.service.writeModel(actor, { action: 'set-enabled', id: modelId, enabled: false });
      await assert.rejects(
        f.service.writeModel(actor, { action: 'set-enabled', id: modelId, enabled: true }),
      );
    }
    assert.equal(dns, 0);
    assert.equal(contacts, 0);
    assert.deepEqual(
      (await f.connection.query('SELECT * FROM self_service_attempt_liabilities', [])).rows,
      [],
    );
  } finally {
    await f.close();
  }
});

test('an OpenAI-compatible active account with a non-canonical stored origin is unavailable for discovery, writes and runtime', async () => {
  const f = await baseSelfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'tampered',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      credential: 'synthetic-key',
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { id: 'tampered-model', accountId: 'tampered', upstreamModelId: 'gpt-4o-mini' },
    });
    await f.connection.query(
      "UPDATE management_provider_accounts SET origin='https://evil.example.com' WHERE account_id='tampered'",
      [],
    );
    await assert.rejects(
      f.service.requireAccount('tampered'),
      (error: unknown) =>
        error instanceof Error && 'code' in error && error.code === 'account_origin_unsupported',
    );
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: { id: 'other', accountId: 'tampered', upstreamModelId: 'gpt-4o' },
      }),
      (error: unknown) =>
        error instanceof Error && 'code' in error && error.code === 'account_origin_unsupported',
    );
    let contacts = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticHttps(() => {
        contacts++;
        return { status: 200, body: '{"data":[]}' };
      }),
    });
    await assert.rejects(runtime.discover('tampered'));
    assert.equal(contacts, 0);
    const principal = await f.principal('user:origin', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    assert.deepEqual(await runtime.listPublishedModels(principal), []);
    assert.equal(await f.service.account('tampered'), undefined);
  } finally {
    await f.close();
  }
});

test('deleted account bindings cannot be reused or republished until explicit unrank and remove cleanup', async () => {
  const f = await baseSelfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'reused-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      credential: 'synthetic-reused-secret',
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'legacy-alias',
        accountId: 'reused-account',
        upstreamModelId: 'claude/legacy-upstream',
        enabled: true,
      },
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/legacy',
          strategy: 'priority',
          candidates: [{ modelId: 'legacy-alias' }],
        },
      ],
    });
    const principal = await f.principal('user:reuse-review', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    let contacts = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticHttps(() => {
        contacts++;
        return { status: 200, body: '{}' };
      }),
    });
    assert.equal(
      (await f.accounts.write(actor, { action: 'delete', accountId: 'reused-account' })).status,
      'ok',
    );
    // (a) The deleted account keeps its surviving registered model, but publishes nothing.
    assert.deepEqual(
      (await f.service.listModels()).map((model) => model.id),
      ['legacy-alias'],
    );
    assert.equal(await f.service.account('reused-account'), undefined);
    assert.deepEqual(await runtime.listPublishedModels(principal), []);
    const beforeRouters = await f.service.listRouters();
    // (b) New ranking that references the missing account is rejected.
    await assert.rejects(
      f.service.saveRouters(actor, {
        expectedGeneration: beforeRouters.generation,
        routers: [
          ...beforeRouters.routers,
          {
            id: 'router/new-orphan',
            strategy: 'priority',
            candidates: [{ modelId: 'legacy-alias' }],
          },
        ],
      }),
      (error: unknown) => error instanceof SelfServiceError && error.status === 400,
    );
    assert.deepEqual(await f.service.listRouters(), beforeRouters);
    // (c) Reusing the deleted ID with canonical OpenAI credentials is rejected while bindings survive.
    const recreated = await f.accounts.write(actor, {
      action: 'create',
      accountId: 'reused-account',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      label: 'Replacement OpenAI',
      enabled: true,
      credential: 'synthetic-replacement-secret',
    });
    assert.equal(recreated.status, 'conflict');
    assert.equal(
      (await f.accounts.list(actor)).some((account) => account.accountId === 'reused-account'),
      false,
    );
    // (d) Historical alias and existing/newly ranked routers are not republished onto a replacement.
    assert.deepEqual(await runtime.listPublishedModels(principal), []);
    const direct = await runtime.playground(
      principal,
      { model: 'legacy-alias', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'deleted-direct-alias',
    );
    assert.notEqual(direct.status, 200);
    const routed = await runtime.playground(
      principal,
      { model: 'router/legacy', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'deleted-legacy-router',
    );
    assert.notEqual(routed.status, 200);
    assert.equal(contacts, 0);
    // (e) Explicit unrank and remove cleanup succeeds and releases the ID for reuse.
    const cleaned = await f.service.saveRouters(actor, {
      expectedGeneration: beforeRouters.generation,
      routers: [],
    });
    assert.equal(cleaned.routers.length, 0);
    await f.service.writeModel(actor, { action: 'remove', ids: ['legacy-alias'] });
    assert.deepEqual(await f.service.listModels(), []);
    const reused = await f.accounts.write(actor, {
      action: 'create',
      accountId: 'reused-account',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      label: 'Replacement OpenAI',
      enabled: true,
      credential: 'synthetic-replacement-secret',
    });
    assert.equal(reused.status, 'ok');
    assert.deepEqual(await runtime.listPublishedModels(principal), []);
  } finally {
    await f.close();
  }
});

test('account reuse checks JSON model bindings when relational and JSON account ids diverge', async () => {
  const f = await baseSelfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'holder-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      credential: 'synthetic-holder-secret',
    });
    await f.addAccount({
      accountId: 'target-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      credential: 'synthetic-target-secret',
    });
    await f.connection.query(
      'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,1000)',
      [
        'mismatched-alias',
        'holder-account',
        JSON.stringify({
          id: 'mismatched-alias',
          accountId: 'target-account',
          upstreamModelId: 'claude/mismatched-upstream',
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
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/mismatched',
          strategy: 'priority',
          candidates: [{ modelId: 'mismatched-alias' }],
        },
      ],
    });
    await f.connection.query(
      "UPDATE management_provider_accounts SET provider_kind='custom',origin='https://legacy.example.com' WHERE account_id='target-account'",
      [],
    );
    assert.equal(
      (await f.accounts.write(actor, { action: 'delete', accountId: 'target-account' })).status,
      'ok',
    );
    let contacts = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticHttps(() => {
        contacts++;
        return { status: 200, body: '{}' };
      }),
    });
    const principal = await f.principal('user:mismatched-reuse', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    const recreated = await f.accounts.write(actor, {
      action: 'create',
      accountId: 'target-account',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      label: 'Replacement OpenAI',
      enabled: true,
      credential: 'synthetic-replacement-secret',
    });
    assert.equal(recreated.status, 'conflict');
    assert.equal(
      (await f.accounts.list(actor)).some((account) => account.accountId === 'target-account'),
      false,
    );
    assert.equal(
      (
        await f.connection.query(
          "SELECT 1 FROM provider_credential_envelopes WHERE credential_ref='provider-account:target-account'",
          [],
        )
      ).rows.length,
      0,
    );
    assert.deepEqual(await runtime.listPublishedModels(principal), []);
    const direct = await runtime.playground(
      principal,
      { model: 'mismatched-alias', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'mismatched-direct',
    );
    assert.notEqual(direct.status, 200);
    const routed = await runtime.playground(
      principal,
      { model: 'router/mismatched', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'mismatched-router',
    );
    assert.notEqual(routed.status, 200);
    assert.equal(contacts, 0);
  } finally {
    await f.close();
  }
});

test('classification cache is scoped to the current account provider and invalidated on replacement', async () => {
  const f = await executionFixture();
  try {
    await f.db.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'nvidia-swap',
      providerKind: 'nvidia',
      origin: 'https://integrate.api.nvidia.com',
      label: 'NVIDIA swap',
      enabled: true,
      credential: 'synthetic-nvidia-swap-key',
    });
    const upstreamModelId = 'poolside/laguna-xs-2.1';
    const catalog = parseModelCatalog('openai', { data: [{ id: upstreamModelId }] });
    assert.ok(catalog);
    await f.service.recordClassifications('nvidia-swap', catalog.models);
    const metadataRows = async () =>
      (
        await f.connection.query(
          "SELECT primary_modality, classification_source FROM self_service_model_metadata WHERE account_id='nvidia-swap'",
          [],
        )
      ).rows as { primary_modality: string; classification_source: string }[];
    assert.deepEqual(await metadataRows(), [
      { primary_modality: 'chat', classification_source: 'provider' },
    ]);
    assert.equal(f.service.classifyModel('nvidia-swap', upstreamModelId).modality, 'chat');
    assert.equal(
      (await f.accounts.write(actor, { action: 'delete', accountId: 'nvidia-swap' })).status,
      'ok',
    );
    assert.deepEqual(await metadataRows(), []);
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'nvidia-swap',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      label: 'Replacement Cerebras',
      enabled: true,
      credential: 'synthetic-cerebras-swap-key',
    });
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        model: {
          id: 'laguna-after-swap',
          accountId: 'nvidia-swap',
          upstreamModelId,
          enabled: true,
        },
      }),
      (error: unknown) =>
        error instanceof SelfServiceError && error.code === 'model_modality_unsupported',
    );
    assert.equal(f.service.classifyModel('nvidia-swap', upstreamModelId).modality, 'unknown');
    await f.connection.query(
      'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
      [
        'legacy-laguna',
        'nvidia-swap',
        JSON.stringify({
          id: 'legacy-laguna',
          accountId: 'nvidia-swap',
          upstreamModelId,
          basePath: '/v1',
          enabled: true,
          capabilities: ['text'],
          maxInputTokens: 32768,
          maxOutputTokens: 4096,
          liabilityCeilingUsd: '1',
          timeoutMs: 30000,
        }),
        1000,
      ],
    );
    const projected = (await f.service.listProjectedModels()).find(
      (model) => model.id === 'legacy-laguna',
    );
    assert.equal(projected?.modality, 'unknown');
    assert.equal(projected?.execution.routingEligibility, 'unsupported_modality');
    assert.ok(
      !(await f.service.registry()).mappings.some((entry) => entry.alias === 'legacy-laguna'),
    );
    const runtime = f.runtime();
    const published = await runtime.listPublishedModels(f.principal);
    assert.ok(!published.some((entry) => entry.alias === 'legacy-laguna'));
  } finally {
    await f.close();
  }
});

const originalExclusions = [
  {
    id: 'poolside/laguna-xs-2.1',
    architecture: { output_modalities: ['text'] },
    capabilities: { chat: false },
  },
  {
    id: 'thinkingmachines/inkling-2-mini',
    architecture: { output_modalities: ['file'] },
  },
  {
    id: 'thinkingmachines/inkling-2-small',
    architecture: { output_modalities: ['text'] },
    capabilities: { image_generation: true },
  },
  {
    id: 'nvidia/cosmos-reason2-8b',
    architecture: { output_modalities: ['text'] },
    supported_endpoint_types: ['/v1/embeddings'],
  },
] as const;

const conflictingDeclarations = [
  { id: 'poolside/laguna-xs-2.1', capabilities: { chat: false, text_generation: true } },
  {
    id: 'thinkingmachines/inkling-2-mini',
    output_modalities: ['text'],
    endpoints: ['/openai/v1/embeddings'],
  },
  { id: 'thinkingmachines/inkling-2-small', output_modalities: ['text'], type: 'rerank' },
  { id: 'nvidia/cosmos-reason2-8b', output_modalities: ['text', 'mesh'] },
] as const;
for (const entry of conflictingDeclarations) {
  test(`contradictory NVIDIA parser excludes ${entry.id}`, () => {
    const parsed = parseModelCatalog('openai', { data: [entry] });
    assert.equal(parsed?.models[0]?.chat, false);
  });
}
const nonChatTasks = [
  { id: 'poolside/laguna-xs-2.1', type: 'completion' },
  { id: 'thinkingmachines/inkling-2-mini', task: 'text-completion' },
  { id: 'thinkingmachines/inkling-2-small', pipeline_tag: 'token-classification' },
  { id: 'nvidia/cosmos-reason2-8b', type: 'ner' },
] as const;

for (const [scenario, contradictoryEntries] of [
  ['original', originalExclusions],
  ['bare task', nonChatTasks],
  ['text-output task', nonChatTasks.map((entry) => ({ ...entry, output_modalities: ['text'] }))],
  ['conflicting', conflictingDeclarations],
] as const) {
  test(`NVIDIA ${scenario} exclusions survive parsing, discovery, writes and reload while clean IDs stay chat`, async () => {
    const f = await executionFixture();
    try {
      await f.db.exec(
        await readFile(
          new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
          'utf8',
        ),
      );
      for (const accountId of ['nvidia-bad', 'nvidia-good']) {
        await f.accounts.write(actor, {
          action: 'create',
          accountId,
          providerKind: 'nvidia',
          origin: 'https://integrate.api.nvidia.com',
          label: accountId,
          enabled: true,
          credential: `synthetic-${accountId}-key`,
        });
      }
      const parsed = parseModelCatalog('openai', { data: contradictoryEntries });
      assert.ok(parsed);
      assert.equal(parsed.models.length, 4);
      assert.ok(!JSON.stringify(parsed).includes('mesh'));
      for (const entry of parsed.models) {
        assert.equal(entry.chat, false, entry.id);
        assert.notEqual(entry.modality, 'chat', entry.id);
        assert.equal(entry.classificationSource, 'provider', entry.id);
      }
      const runtime = f.runtime({
        httpsRequest: syntheticHttps((body) =>
          body
            ? {
                status: 200,
                body: f.completion((JSON.parse(body) as { model: string }).model),
              }
            : {
                status: 200,
                body: JSON.stringify({
                  data: contradictoryEntries.map((entry) => structuredClone(entry)),
                }),
              },
        ),
      });
      runtime.admitDiscovery('user:admin');
      const discovered = await runtime.discover('nvidia-bad', { refresh: true });
      assert.deepEqual(discovered.data, []);
      const metadataRows = async (accountId: string) =>
        (
          await f.connection.query(
            'SELECT upstream_model_id, primary_modality, classification_source FROM self_service_model_metadata WHERE account_id=$1 ORDER BY upstream_model_id',
            [accountId],
          )
        ).rows as {
          upstream_model_id: string;
          primary_modality: string;
          classification_source: string;
        }[];
      const stored = await metadataRows('nvidia-bad');
      assert.equal(stored.length, 4);
      assert.ok(stored.every((row) => row.primary_modality !== 'chat'));
      assert.ok(stored.every((row) => row.classification_source === 'provider'));
      for (const [index, entry] of contradictoryEntries.entries()) {
        await assert.rejects(
          f.service.writeModel(actor, {
            action: 'create',
            model: {
              id: `bad-${index}`,
              accountId: 'nvidia-bad',
              upstreamModelId: entry.id,
              enabled: true,
            },
          }),
          (error: unknown) =>
            error instanceof SelfServiceError && error.code === 'model_modality_unsupported',
          entry.id,
        );
        await f.connection.query(
          'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
          [
            `legacy-bad-${index}`,
            'nvidia-bad',
            JSON.stringify({
              id: `legacy-bad-${index}`,
              accountId: 'nvidia-bad',
              upstreamModelId: entry.id,
              basePath: '/v1',
              enabled: true,
              capabilities: ['text'],
              maxInputTokens: 32768,
              maxOutputTokens: 4096,
              liabilityCeilingUsd: '1',
              timeoutMs: 30000,
            }),
            1000,
          ],
        );
      }
      const reloaded = createSelfServiceModels({
        connection: f.connection,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
      });
      const projected = new Map(
        (await reloaded.listProjectedModels()).map((entry) => [entry.id, entry]),
      );
      for (const [index, entry] of contradictoryEntries.entries()) {
        const row = projected.get(`legacy-bad-${index}`);
        assert.notEqual(row?.modality, 'chat', entry.id);
        assert.equal(row?.execution.routingEligibility, 'unsupported_modality', entry.id);
      }
      assert.ok(
        !(await reloaded.registry()).mappings.some((entry) =>
          entry.alias.startsWith('legacy-bad-'),
        ),
      );

      const cleanIds = [
        'poolside/laguna-xs-2.1',
        'thinkingmachines/inkling-2-mini',
        'thinkingmachines/inkling-2-small',
        'nvidia/cosmos-reason2-8b',
      ] as const;
      const goodRuntime = f.runtime({
        httpsRequest: syntheticHttps((body) =>
          body
            ? {
                status: 200,
                body: f.completion((JSON.parse(body) as { model: string }).model),
              }
            : {
                status: 200,
                body: JSON.stringify({
                  data: cleanIds.map((id) => ({ id })),
                }),
              },
        ),
      });
      goodRuntime.admitDiscovery('user:admin');
      const goodDiscovered = await goodRuntime.discover('nvidia-good', { refresh: true });
      assert.deepEqual(goodDiscovered.data.map((entry) => entry.id).sort(), [...cleanIds].sort());
      assert.ok(
        goodDiscovered.data.every((entry) => 'modality' in entry && entry.modality === 'chat'),
      );
      for (const [index, id] of cleanIds.entries()) {
        await reloaded.writeModel(actor, {
          action: 'create',
          model: {
            id: `good-${index}`,
            accountId: 'nvidia-good',
            upstreamModelId: id,
            enabled: true,
          },
        });
      }
      const goodReader = createSelfServiceModels({
        connection: f.connection,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
      });
      const goodProjected = new Map(
        (await goodReader.listProjectedModels()).map((entry) => [entry.id, entry]),
      );
      const mappings = (await goodReader.registry()).mappings;
      for (const [index, id] of cleanIds.entries()) {
        const row = goodProjected.get(`good-${index}`);
        assert.ok(mappings.some((entry) => entry.alias === row?.id));
        assert.equal(row?.modality, 'chat', id);
        assert.equal(row?.execution.routingEligibility, 'eligible', id);
      }
    } finally {
      await f.close();
    }
  });
}

for (const shared of [false, true]) {
  test(`cooldown clear retains NVIDIA denial ${shared ? 'with' : 'without'} shared metadata`, async () => {
    const f = await executionFixture();
    try {
      if (shared)
        await f.db.exec(
          await readFile(
            new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
            'utf8',
          ),
        );
      const accountId = 'nvidia-denied';
      await f.accounts.write(actor, {
        action: 'create',
        accountId,
        providerKind: 'nvidia',
        origin: 'https://integrate.api.nvidia.com',
        label: accountId,
        enabled: true,
        credential: 'synthetic-denied-key',
      });
      const upstreamModelId = 'poolside/laguna-xs-2.1';
      const catalog = parseModelCatalog('openai', {
        data: [{ id: upstreamModelId, capabilities: { chat: false } }],
      });
      assert.ok(catalog);
      await f.service.recordClassifications(accountId, catalog.models);
      const expectDenied = async () => {
        await assert.rejects(
          f.service.writeModel(actor, {
            action: 'create',
            model: { id: 'denied', accountId, upstreamModelId, enabled: true },
          }),
          (error: unknown) =>
            error instanceof SelfServiceError && error.code === 'model_modality_unsupported',
        );
        assert.equal(f.service.classifyModel(accountId, upstreamModelId).modality, 'unknown');
        assert.ok(!(await f.service.registry()).mappings.some((entry) => entry.alias === 'denied'));
      };
      await expectDenied();
      assert.equal(
        (
          await f.accounts.write(actor, {
            action: 'set-cooldown',
            accountId,
            cooldownUntilMs: null,
          })
        ).status,
        'ok',
      );
      await expectDenied();
    } finally {
      await f.close();
    }
  });
}

test('saved inventory counts hidden models across cursors and search', async () => {
  const f = await executionFixture();
  try {
    await f.db.exec(
      `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
       SELECT n,account_id,definition || jsonb_build_object(
         'id',n,'upstreamModelId',CASE WHEN n='item-8190' THEN 'dall-e-3' ELSE 'gpt-4o' END
       ),updated_at_ms
       FROM self_service_registered_models,
         (SELECT 'item-'||lpad(i::text,4,'0') AS n FROM generate_series(1,8190) i) items
       WHERE model_id='a'`,
    );
    const page = (query: string) => f.service.listModelPage(new URLSearchParams(query));
    const first = await page('pageSize=100');
    assert.equal(first.next, 'item-0098');
    const second = await page(`after=${first.next}`);
    const last = await page('after=item-8098');
    const search = await page('search=item-010');
    assert.deepEqual(
      [first, second, last, search].map((p) => p.data.length),
      [100, 100, 91, 10],
    );
    assert.deepEqual(
      [first, second, last, search].map((p) => p.inventoryCount),
      [8192, 8192, 8192, 8192],
    );
  } finally {
    await f.close();
  }
});
