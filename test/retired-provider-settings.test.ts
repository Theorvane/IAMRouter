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
    test(`${kind}/${entry}: historical account rows stay readable, disableable and deletable while writes stay closed`, async () => {
      const f = await fixture(kind, entry);
      try {
        const envelopes = await f.raw('provider_credential_envelopes');
        const accountsBefore = await f.raw('management_provider_accounts');
        const modelsBefore = await f.service.listModels();
        const routersBefore = await f.service.listRouters();
        const listed = (await f.accounts.list(actor)).find((r) => r.accountId === 'retired');
        assert.equal(listed?.providerKind, kind === 'kind' ? 'openrouter' : 'custom');
        assert.equal(listed?.enabled, true);
        assert.equal(listed?.origin, 'https://openrouter.ai');

        for (const extra of [
          {},
          { origin: 'https://openrouter.ai' },
          { quotaUnit: 'RPD', quotaLimit: 77, quotaResetPolicy: 'midnight_utc' },
          { enabled: false },
        ]) {
          assert.equal(
            await f.accountWrite({
              action: 'update',
              accountId: 'retired',
              label: 'Renamed saved account',
              enabled: true,
              ...extra,
            }),
            400,
          );
        }
        for (const body of [
          { action: 'rotate-credential', accountId: 'retired', credential: 'synthetic-new-key' },
          { action: 'set-enabled', accountId: 'retired', enabled: true },
          {
            action: 'set-cooldown',
            accountId: 'retired',
            cooldownUntilMs: 90000,
          },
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
          assert.equal(await f.accountWrite(body), 400, JSON.stringify(body));

        assert.deepEqual(await f.raw('provider_credential_envelopes'), envelopes);
        assert.deepEqual(await f.service.listRouters(), routersBefore);

        const before = modelsBefore.find((m) => m.id === 'retired');
        assert.ok(before);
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
        assert.equal(
          await f.modelWrite({ action: 'set-enabled', id: 'retired', enabled: true }),
          200,
        );
        const healthy = modelsBefore.find((m) => m.id === 'healthy');
        assert.ok(healthy);
        assert.equal(
          await f.modelWrite({ action: 'update', model: { ...healthy, accountId: 'retired' } }),
          400,
        );
        for (const patch of [
          { accountId: 'healthy' },
          { upstreamModelId: 'other' },
          { basePath: '/other' },
          { capabilities: ['text', 'tools'] },
        ])
          assert.equal(
            await f.modelWrite({
              action: 'update',
              model: { ...before, timeoutMs: 9000, ...patch },
            }),
            400,
          );
        assert.equal(
          await f.modelWrite({ action: 'create', model: { ...before, id: 'new-retired' } }),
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
          assert.equal(await f.modelWrite(body), 400, JSON.stringify(body));

        // Historical runtime and discovery stay closed before any secret, DNS or network work.
        assert.equal(await f.service.account('retired'), undefined);
        await assert.rejects(f.service.requireAccount('retired'));
        await assert.rejects(f.service.synchronizeModels(actor, 'retired', [{ id: 'chat-new' }]));
        await assert.rejects(f.runtime.discover('retired'));
        const api = createChatHandler({
          newRequestId: () => 'settings-test',
          authenticate: async () => f.principal,
          resolveRoute: f.runtime.resolveRoute,
          listPublishedModels: f.runtime.listPublishedModels,
          checkLimit: async () => assert.fail('closed quota'),
          resolveSecret: async () => assert.fail('closed secret'),
          writeAudit: async () => {},
          writeUsage: async () => assert.fail('closed usage'),
          invokeDirect: async () => assert.fail('closed dispatch'),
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

        // Historical account disable and delete are the only account writes allowed.
        assert.equal(
          await f.accountWrite({
            action: 'set-enabled',
            accountId: 'retired',
            enabled: false,
          }),
          200,
        );
        assert.equal(
          await f.accountWrite({
            action: 'set-enabled',
            accountId: 'retired',
            enabled: true,
          }),
          400,
        );
        assert.equal(await f.accountWrite({ action: 'delete', accountId: 'retired' }), 200);
        assert.equal(
          (await f.accounts.list(actor)).some((r) => r.accountId === 'retired'),
          false,
        );
        assert.equal(
          (await f.raw('provider_credential_envelopes')).some(
            (row) =>
              (row as { credential_ref?: unknown }).credential_ref === 'provider-account:retired',
          ),
          false,
        );
        const accountsAfter = await f.raw('management_provider_accounts');
        assert.equal(
          accountsAfter.filter((row) => (row as { account_id?: unknown }).account_id === 'retired')
            .length,
          0,
        );
        assert.equal(
          accountsBefore.filter((row) => (row as { account_id?: unknown }).account_id === 'retired')
            .length,
          1,
        );
      } finally {
        await f.close();
      }
    });

    test(`${kind}/${entry}: required audit failure rolls back closed-account disable and delete`, async () => {
      const f = await fixture(kind, entry);
      try {
        const accounts = await f.raw('management_provider_accounts');
        const envelopes = await f.raw('provider_credential_envelopes');
        f.failAudit(true);
        const disable = {
          action: 'set-enabled',
          accountId: 'retired',
          enabled: false,
        };
        if (entry === 'writer') await assert.rejects(f.accountWrite(disable));
        else assert.equal(await f.accountWrite(disable), 503);
        const remove = { action: 'delete', accountId: 'retired' };
        if (entry === 'writer') await assert.rejects(f.accountWrite(remove));
        else assert.equal(await f.accountWrite(remove), 503);
        f.failAudit(false);
        assert.deepEqual(await f.raw('management_provider_accounts'), accounts);
        assert.deepEqual(await f.raw('provider_credential_envelopes'), envelopes);
        assert.deepEqual(f.counts(), { dns: 0, connect: 0 });
      } finally {
        await f.close();
      }
    });
  }

test('historical closed-account model write keeps auth/csrf and IAM boundaries', async () => {
  const f = await fixture('kind', 'http');
  try {
    const model = (await f.service.listModels()).find((row) => row.id === 'retired');
    assert.ok(model);
    const unauthenticated = await f.request('/management/v1/registered-models/write', {
      action: 'update',
      model: { ...model, timeoutMs: 10000 },
    });
    assert.equal(unauthenticated.status, 401);
    const denied = await f.request(
      '/management/v1/registered-models/write',
      { action: 'update', model: { ...model, timeoutMs: 10000 } },
      { ...f.session, csrf: 'invalid' },
    );
    assert.equal(denied.status, 403);
    await f.connection.query('UPDATE iam_policies SET statements=$1::jsonb WHERE policy_id=$2', [
      JSON.stringify([
        { effect: 'Allow', actions: ['*'], resources: ['*'] },
        { effect: 'Deny', actions: ['routing:WriteConfiguration'], resources: ['*'] },
      ]),
      'user:review',
    ]);
    const policyDenied = await f.request(
      '/management/v1/registered-models/write',
      { action: 'update', model: { ...model, timeoutMs: 10000 } },
      f.session,
    );
    assert.equal(policyDenied.status, 403);
    assert.equal((await f.service.listModels()).find((m) => m.id === 'retired')?.timeoutMs, 30000);
  } finally {
    await f.close();
  }
});

test('PostgreSQL provider-account create rejects a noncanonical catalog origin before custody', async () => {
  const f = await selfServiceFixture();
  try {
    const beforeAccounts = await f.connection.query(
      'SELECT * FROM management_provider_accounts ORDER BY account_id',
      [],
    );
    const beforeEnvelopes = await f.connection.query(
      'SELECT * FROM provider_credential_envelopes ORDER BY credential_ref',
      [],
    );
    const accounts = createPostgresBuiltinProviderAccountsPort({
      connection: f.connection,
      wrappingKeyFile: '/nonexistent/synthetic-invalid-origin-custody',
      now: () => 1000,
    });
    const result = await accounts.write(actor, {
      action: 'create',
      accountId: 'bad-canonical',
      providerKind: 'openai',
      label: 'Bad Canonical Origin',
      origin: 'https://example.test',
      enabled: true,
      credential: 'synthetic-invalid-origin-secret',
    });
    assert.equal(result.status, 'invalid');
    assert.deepEqual(
      (
        await f.connection.query(
          'SELECT * FROM management_provider_accounts ORDER BY account_id',
          [],
        )
      ).rows,
      beforeAccounts.rows,
    );
    assert.deepEqual(
      (
        await f.connection.query(
          'SELECT * FROM provider_credential_envelopes ORDER BY credential_ref',
          [],
        )
      ).rows,
      beforeEnvelopes.rows,
    );
    const audit = await f.connection.query(
      "SELECT operation, account_id, outcome FROM management_provider_account_audit WHERE account_id='bad-canonical' ORDER BY event_id DESC LIMIT 1",
      [],
    );
    assert.deepEqual(audit.rows, [
      { operation: 'create', account_id: 'bad-canonical', outcome: 'invalid' },
    ]);
  } finally {
    await f.close();
  }
});
