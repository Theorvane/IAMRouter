import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { parseProviderAccountWriteAction } from '../src/gateway/builtin-management-provider-accounts.ts';
import { createChatHandler } from '../src/gateway/chat-handler.ts';
import { createPostgresBuiltinProviderAccountsPort } from '../src/gateway/postgres-builtin-provider-accounts.ts';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import type { MigrationConnection } from '../src/storage/postgres-migrations.ts';
import { privateManagementSocket } from './helpers/private-management-socket.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

const origin = 'https://settings.synthetic.test';
const password = 'synthetic retired settings password';
async function fixture(kind: 'kind' | 'origin', entry: 'writer' | 'http') {
  const f = await selfServiceFixture();
  await f.addAccount({ accountId: 'retired' });
  await f.addAccount({ accountId: 'healthy' });
  for (const accountId of ['retired', 'healthy'])
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { id: accountId, accountId, upstreamModelId: 'chat', enabled: true },
    });
  await f.service.saveRouters(actor, {
    expectedGeneration: 0,
    routers: [
      {
        id: 'router/saved',
        strategy: 'priority',
        candidates: [
          { modelId: 'retired', priority: 0, weight: 2 },
          { modelId: 'healthy', priority: 1, weight: 1 },
        ],
      },
    ],
  });
  await f.connection.query(
    "UPDATE management_provider_accounts SET provider_kind=$1,origin='https://openrouter.ai' WHERE account_id='retired'",
    [kind === 'kind' ? 'openrouter' : 'custom'],
  );
  await f.connection.query(
    "UPDATE self_service_registered_models SET definition=jsonb_set(definition,'{providerSlug}','\"legacy\"') WHERE model_id='retired'",
    [],
  );
  const principal = await f.principal('user:review', [
    { effect: 'Allow', actions: ['*'], resources: ['*'] },
  ]);
  let failAudit = false;
  const writeConnection: MigrationConnection & Pick<typeof f.connection, 'query'> = {
    ...f.connection,
    transaction: (callback) =>
      f.connection.transaction((tx) =>
        callback({
          ...tx,
          query: (sql, params) => {
            if (
              failAudit &&
              /INSERT INTO (?:management_provider_account_audit|self_service_management_audit)/u.test(
                sql,
              )
            )
              throw new Error('SYNTHETIC REQUIRED AUDIT FAILURE');
            return tx.query(sql, params);
          },
        }),
      ),
  };
  const service = createSelfServiceModels({
    connection: writeConnection,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  const accounts = createPostgresBuiltinProviderAccountsPort({
    connection: writeConnection,
    wrappingKeyFile: '/nonexistent/synthetic-retired-settings-custody',
    now: () => 1000,
  });
  let dns = 0,
    connect = 0;
  const runtime = createSelfServiceRuntime({
    connection: f.connection,
    models: service,
    wrappingKeyFile: '/nonexistent/synthetic-retired-settings-custody',
    now: () => 1000,
    resolveHost: async () => {
      dns++;
      assert.fail('retired DNS');
    },
    httpsRequest: () => {
      connect++;
      assert.fail('retired connection');
    },
  });
  const handler = createBuiltinManagementHandler({
    client: f.connection,
    connection: f.connection,
    origin,
    now: () => 200000,
    monotonic: () => 200000,
    providerAccounts: accounts,
    selfService: { models: service, runtime },
  });
  const socket = await privateManagementSocket(origin, handler);
  await createBuiltinManagementStore(f.connection).enroll(
    'owner.review',
    'user:review',
    await hashManagementPassword(password),
    'setup',
  );
  async function request(path: string, body?: unknown, session?: { cookie: string; csrf: string }) {
    return socket.send(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          host: new URL(origin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json', origin }),
          ...(session ? { cookie: session.cookie, 'x-csrf-token': session.csrf } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  }
  const boot = await request('/management/auth/bootstrap');
  const control = {
    cookie: boot.headers.get('set-cookie')?.split(';')[0] ?? '',
    csrf: ((await boot.json()) as { csrf: string }).csrf,
  };
  const login = await request(
    '/management/auth/login',
    { account: 'owner.review', password, csrf: control.csrf },
    control,
  );
  assert.equal(login.status, 200);
  const session = {
    cookie: login.headers.get('set-cookie')?.split(';')[0] ?? '',
    csrf: ((await login.json()) as { csrf: string }).csrf,
  };
  const accountWrite = async (body: unknown) => {
    if (entry === 'http') {
      const r = await request('/management/v1/provider-accounts/write', body, session);
      return r.status;
    }
    const mutation = parseProviderAccountWriteAction(body);
    if (!mutation) return 400;
    const r = await accounts.write(actor, mutation);
    return r.status === 'ok' ? (mutation.action === 'create' ? 201 : 200) : 400;
  };
  const modelWrite = async (body: unknown) => {
    if (entry === 'http') {
      const r = await request('/management/v1/registered-models/write', body, session);
      return r.status;
    }
    try {
      await service.writeModel(actor, body);
      return 200;
    } catch (error) {
      return (error as { status?: number }).status ?? 503;
    }
  };
  const raw = async (table: string) =>
    (await f.connection.query(`SELECT * FROM ${table}`, [])).rows;
  return {
    ...f,
    accounts,
    service,
    failAudit: (value: boolean) => {
      failAudit = value;
    },
    principal,
    runtime,
    request,
    session,
    accountWrite,
    modelWrite,
    raw,
    counts: () => ({ dns, connect }),
    close: async () => {
      await socket.close();
      await f.close();
    },
  };
}

for (const kind of ['kind', 'origin'] as const)
  for (const entry of ['writer', 'http'] as const) {
    test(`${kind}/${entry}: historical account and model metadata edits preserve inert state`, async () => {
      const f = await fixture(kind, entry);
      try {
        const envelopes = await f.raw('provider_credential_envelopes'),
          routers = await f.service.listRouters();
        for (const extra of [
          {},
          { origin: 'https://openrouter.ai' },
          { quotaUnit: 'RPD', quotaLimit: 77, quotaResetPolicy: 'midnight_utc' },
        ]) {
          assert.equal(
            await f.accountWrite({
              action: 'update',
              accountId: 'retired',
              label: 'Renamed saved account',
              enabled: true,
              ...extra,
            }),
            200,
          );
          const row = (await f.accounts.list(actor)).find((r) => r.accountId === 'retired');
          assert.equal(row?.enabled, true);
          assert.equal(row?.origin, 'https://openrouter.ai');
          assert.equal(row?.label, 'Renamed saved account');
        }
        assert.equal(
          await f.accountWrite({ action: 'set-enabled', accountId: 'retired', enabled: true }),
          200,
        );
        const before = (await f.service.listModels()).find((m) => m.id === 'retired');
        assert.ok(before);
        assert.equal(
          await f.modelWrite({ action: 'set-enabled', id: 'retired', enabled: true }),
          200,
        );
        assert.equal(
          await f.modelWrite({
            action: 'update',
            model: { ...before, basePath: undefined, timeoutMs: 8000 },
          }),
          200,
        );
        assert.equal(
          await f.modelWrite({ action: 'update', model: { ...before, timeoutMs: 9000 } }),
          200,
        );
        assert.deepEqual(
          (await f.service.listModels()).find((m) => m.id === 'retired'),
          { ...before, timeoutMs: 9000 },
        );
        assert.deepEqual(await f.raw('provider_credential_envelopes'), envelopes);
        assert.deepEqual(await f.service.listRouters(), routers);
        assert.equal(await f.service.account('retired'), undefined);
        const api = createChatHandler({
          newRequestId: () => 'settings-test',
          authenticate: async () => f.principal,
          resolveRoute: f.runtime.resolveRoute,
          listPublishedModels: f.runtime.listPublishedModels,
          checkLimit: async () => assert.fail('retired quota'),
          resolveSecret: async () => assert.fail('retired secret'),
          writeAudit: async () => {},
          writeUsage: async () => assert.fail('retired usage'),
          invokeDirect: async () => assert.fail('retired dispatch'),
          invokeOwned: f.runtime.invokeOwned,
        });
        for (const base of ['/v1', '/api/v1']) {
          const r = await api(
            new Request(`https://gateway.synthetic.test${base}/chat/completions`, {
              method: 'POST',
              headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
              body: JSON.stringify({
                model: 'retired',
                messages: [{ role: 'user', content: 'synthetic' }],
              }),
            }),
          );
          assert.equal(r.status, 403);
        }
        assert.deepEqual(f.counts(), { dns: 0, connect: 0 });
        assert.deepEqual(await f.raw('self_service_attempt_liabilities'), []);
        const unauthenticated = await f.request('/management/v1/registered-models/write', {
          action: 'update',
          model: { ...before, timeoutMs: 10000 },
        });
        assert.equal(unauthenticated.status, 401);
        const denied = await f.request(
          '/management/v1/registered-models/write',
          { action: 'update', model: { ...before, timeoutMs: 10000 } },
          { ...f.session, csrf: 'invalid' },
        );
        assert.equal(denied.status, 403);
        await f.connection.query(
          'UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id=$2',
          [
            JSON.stringify([
              { effect: 'Allow', actions: ['*'], resources: ['*'] },
              { effect: 'Deny', actions: ['routing:WriteConfiguration'], resources: ['*'] },
            ]),
            'user:review',
          ],
        );
        const policyDenied = await f.request(
          '/management/v1/registered-models/write',
          { action: 'update', model: { ...before, timeoutMs: 10000 } },
          f.session,
        );
        assert.equal(policyDenied.status, 403);
        assert.equal(
          (await f.service.listModels()).find((m) => m.id === 'retired')?.timeoutMs,
          9000,
        );
      } finally {
        await f.close();
      }
    });
    test(`${kind}/${entry}: activation rotation registration and rebinding remain denied before custody`, async () => {
      const f = await fixture(kind, entry);
      try {
        const envelopes = await f.raw('provider_credential_envelopes'),
          routers = await f.service.listRouters();
        for (const body of [
          { action: 'rotate-credential', accountId: 'retired', credential: 'synthetic-new-key' },
          {
            action: 'update',
            accountId: 'retired',
            label: 'rebound',
            enabled: true,
            origin: 'https://other.synthetic.test',
          },
          {
            action: 'create',
            accountId: 'new-retired',
            providerKind: kind === 'kind' ? 'openrouter' : 'custom',
            origin: 'https://openrouter.ai',
            label: 'new',
            enabled: true,
            credential: 'synthetic-new-key',
          },
        ])
          assert.equal(await f.accountWrite(body), 400);
        await f.connection.query(
          "UPDATE management_provider_accounts SET enabled=false WHERE account_id='retired'",
          [],
        );
        for (const body of [
          { action: 'set-enabled', accountId: 'retired', enabled: true },
          { action: 'update', accountId: 'retired', label: 'activation', enabled: true },
        ])
          assert.equal(await f.accountWrite(body), 400);
        assert.equal(
          await f.accountWrite({
            action: 'update',
            accountId: 'retired',
            label: 'Disabled saved account',
            enabled: false,
          }),
          200,
        );
        assert.equal(
          await f.accountWrite({
            action: 'update',
            accountId: 'healthy',
            label: 'Unsafe destination',
            enabled: true,
            origin: 'https://openrouter.ai',
          }),
          400,
        );
        const healthy = (await f.service.listModels()).find((m) => m.id === 'healthy');
        assert.ok(healthy);
        assert.equal(
          await f.modelWrite({ action: 'update', model: { ...healthy, accountId: 'retired' } }),
          400,
        );
        const old = (await f.service.listModels()).find((m) => m.id === 'retired');
        assert.ok(old);
        for (const patch of [
          { accountId: 'healthy' },
          { upstreamModelId: 'other' },
          { basePath: '/other' },
          { providerSlug: 'other' },
          { capabilities: ['text', 'tools'] },
        ])
          assert.equal(await f.modelWrite({ action: 'update', model: { ...old, ...patch } }), 400);
        assert.equal(
          await f.modelWrite({ action: 'create', model: { ...old, id: 'new-retired' } }),
          400,
        );
        await f.connection.query(
          "UPDATE self_service_registered_models SET definition=jsonb_set(definition,'{enabled}','false') WHERE model_id='retired'",
          [],
        );
        const disabled = (await f.service.listModels()).find((m) => m.id === 'retired');
        assert.ok(disabled);
        assert.equal(
          await f.modelWrite({ action: 'update', model: { ...disabled, timeoutMs: 9000 } }),
          200,
        );
        for (const body of [
          { action: 'set-enabled', id: 'retired', enabled: true },
          { action: 'update', model: { ...disabled, enabled: true } },
          { action: 'activate', models: [disabled] },
        ])
          assert.equal(await f.modelWrite(body), 400);
        assert.deepEqual(await f.raw('provider_credential_envelopes'), envelopes);
        assert.deepEqual(await f.service.listRouters(), routers);
        assert.deepEqual(f.counts(), { dns: 0, connect: 0 });
      } finally {
        await f.close();
      }
    });
  }

for (const kind of ['kind', 'origin'] as const)
  for (const entry of ['writer', 'http'] as const)
    test(`${kind}/${entry}: required audit failure rolls back non-activating settings`, async () => {
      const f = await fixture(kind, entry);
      try {
        const accounts = await f.raw('management_provider_accounts');
        const models = await f.service.listModels();
        const envelopes = await f.raw('provider_credential_envelopes');
        const model = models.find((row) => row.id === 'retired');
        assert.ok(model);
        f.failAudit(true);
        const rename = {
          action: 'update',
          accountId: 'retired',
          label: 'Must roll back',
          enabled: true,
        };
        if (entry === 'writer') await assert.rejects(f.accountWrite(rename));
        else assert.equal(await f.accountWrite(rename), 503);
        assert.equal(
          await f.modelWrite({ action: 'update', model: { ...model, timeoutMs: 9000 } }),
          503,
        );
        f.failAudit(false);
        assert.deepEqual(await f.raw('management_provider_accounts'), accounts);
        assert.deepEqual(await f.service.listModels(), models);
        assert.deepEqual(await f.raw('provider_credential_envelopes'), envelopes);
        assert.deepEqual(f.counts(), { dns: 0, connect: 0 });
      } finally {
        await f.close();
      }
    });
