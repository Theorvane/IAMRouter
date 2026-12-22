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
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createPostgresBuiltinJevConfigStore } from '../src/gateway/postgres-builtin-jev-config.ts';
import { createPostgresBuiltinProviderAccountsPort } from '../src/gateway/postgres-builtin-provider-accounts.ts';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import type { HttpsRequestPort } from '../src/providers/public-endpoint-network.ts';
import { serializeJevDecisionWireBody } from '../src/routing/sanhouse-choice.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import type { MigrationConnection } from '../src/storage/postgres-migrations.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';

const actor = { actorId: 'user:admin', requestId: 'setup', policyVersions: [] };
function syntheticHttps(
  reply: (body: string, path: string) => { status: number; body: string; hang?: boolean },
): HttpsRequestPort {
  return (options, receive) => {
    const req = new EventEmitter() as ClientRequest;
    req.destroy = () => req;
    req.end = ((chunk: Uint8Array) => {
      const result = reply(Buffer.from(chunk).toString('utf8'), String(options.path));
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
    providerKind: 'custom',
    origin: 'https://provider.example.com',
    label: 'Synthetic',
    enabled: true,
    credential: 'synthetic-provider-secret',
  });
  for (const id of ['a', 'b'])
    await f.service.writeModel(actor, {
      action: 'create',
      model: { id, accountId: 'synthetic', upstreamModelId: id, enabled: true, timeoutMs: 500 },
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
async function fixture() {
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
  await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), () => 1000);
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

test('registered models become a live registry; router Save is atomic and revocation removes execution choices', async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.service.listModels(), []);
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'synthetic',
      providerKind: 'custom',
      label: 'Synthetic',
      origin: 'https://provider.example.com',
      enabled: true,
      credential: 'synthetic-provider-secret',
    });
    for (const id of ['model-a', 'model-b']) {
      await f.service.writeModel(actor, {
        action: 'create',
        model: { id, accountId: 'synthetic', upstreamModelId: `upstream-${id}`, enabled: true },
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
          data: [{ id: 'upstream-a', api_key: 'must-not-return' }, { id: 'upstream-b' }],
        }),
      );
      return;
    }
    if (failA && payload?.model === 'upstream-a') {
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
    assert.equal(options.servername, 'provider.example.com');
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
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      httpsRequest,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    });
    const origin = 'https://management.example.com';
    const handler = createBuiltinManagementHandler({
      client: f.connection,
      connection: f.connection,
      origin,
      now: () => 1000,
      providerAccounts: f.accounts,
      selfService: { models: f.service, runtime },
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
          providerKind: 'custom',
          label: 'Synthetic',
          origin: 'https://provider.example.com',
          enabled: true,
          credential: 'synthetic-provider-secret',
        })
      ).status,
      201,
    );
    for (const id of ['a', 'b']) {
      const registered = await post('/management/v1/registered-models/write', {
        action: 'create',
        model: {
          id: `model-${id}`,
          accountId: 'synthetic',
          upstreamModelId: `upstream-${id}`,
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
    const managementModels = await handler(
      new Request(`${origin}/management/v1/models`, { headers: authHeaders }),
    );
    assert.equal(managementModels.status, 200);
    assert.equal(((await managementModels.json()) as { data: unknown[] }).data.length, 2);
    const discovered = await post('/management/v1/provider-accounts/discover-models', {
      accountId: 'synthetic',
    });
    assert.equal(discovered.status, 200);
    assert.deepEqual(((await discovered.json()) as { data: unknown[] }).data, [
      { id: 'upstream-a' },
      { id: 'upstream-b' },
    ]);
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
      connection: f.connection,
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
      selfServiceRuntime: runtime,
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
      assert.match(await answer.text(), /Answer from upstream-a/u);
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
          trace: { attempts: { status: string }[]; jev?: { outcome: string } };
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
      ['oversize', { status: 200, body: 'x'.repeat(1048577) }],
      [
        'credential',
        { status: 200, body: JSON.stringify({ data: [{ id: 'synthetic-provider-secret' }] }) },
      ],
      ['malformed', { status: 200, body: '{}' }],
      ['timeout', { status: 200, body: '', hang: true }],
    ] as const) {
      await t.test(name, async () => {
        const runtime = f.runtime({ httpsRequest: syntheticHttps(() => response) });
        await assert.rejects(runtime.discover('synthetic', '/v1', AbortSignal.timeout(20)));
      });
    }
    await assert.rejects(f.runtime().discover('synthetic', '/../private'));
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
        upstreamModelId: 'a',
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
  try {
    await f.db.exec(`CREATE ROLE ${runtimeRole} NOLOGIN; CREATE ROLE ${managementRole} NOLOGIN`);
    const schema = (await f.db.query('SELECT current_schema() AS name')).rows[0] as {
      name: string;
    };
    await f.db.exec(`GRANT USAGE ON SCHEMA ${schema.name} TO ${runtimeRole},${managementRole}`);
    const sql = await readFile(
      new URL('../contracts/sql/self-service-model-grants.sql', import.meta.url),
      'utf8',
    );
    await f.db.exec(
      sql
        .replaceAll('iamrouter_self_service_runtime', runtimeRole)
        .replaceAll('iamrouter_self_service_management', managementRole),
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
      `DROP OWNED BY ${runtimeRole},${managementRole}; DROP ROLE ${runtimeRole}; DROP ROLE ${managementRole}`,
    );
    await f.close();
  }
});
