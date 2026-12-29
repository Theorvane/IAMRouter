import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import {
  accountFreePlanEligibility,
  effectiveFreePlan,
  FreePlanStoreError,
  freePlanEligibility,
  modelFreePlanEligibility,
  persistModelPrices,
  readFreePlan,
  saveFreePlanGlobal,
  saveFreePlanOverride,
} from '../src/gateway/free-plan-store.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { parseDiscoveryJson } from '../src/providers/discovery-policy.ts';
import {
  classifyModelPriceClass,
  parseModelCatalog,
} from '../src/providers/model-catalog-response.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;

async function provisionFreePlan(f: Fixture) {
  await f.exec(
    await readFile(new URL('../contracts/sql/self-service-free-plan.sql', import.meta.url), 'utf8'),
  );
}

async function managementSession(f: Fixture) {
  await f.connection.query(
    "INSERT INTO iam_principals(principal_id,kind,active) VALUES('user:admin','human',true)",
    [],
  );
  await f.connection.query(
    "INSERT INTO iam_policies(policy_id,version,statements) VALUES('admin','v1',$1::jsonb)",
    [JSON.stringify([{ effect: 'Allow', actions: ['*'], resources: ['*'] }])],
  );
  await f.connection.query(
    "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES('user:admin','admin')",
    [],
  );
  await f.connection.query(
    "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('admin','user:admin',$1,'r1',true)",
    [await hashManagementPassword('StrongPass!2026#Review')],
  );
  const origin = 'https://management.example.com';
  const runtime = createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
  });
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
  const bootstrap = await handler(new Request(`${origin}/management/auth/bootstrap`, { headers }));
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
    get: (path: string) => handler(new Request(`${origin}${path}`, { headers: authenticated })),
    post: (path: string, body: unknown) =>
      handler(
        new Request(`${origin}${path}`, {
          method: 'POST',
          headers: authenticated,
          body: JSON.stringify(body),
        }),
      ),
  };
}

test('legacy unprovisioned database reads unprovisioned state and rejects saves cleanly', async () => {
  const f = await selfServiceFixture();
  try {
    assert.deepEqual(await readFreePlan(f.connection), {
      status: 'unprovisioned',
      revision: 0,
      defaultOn: false,
      overrides: [],
    });
    const routerState = await f.service.listRouters();
    assert.deepEqual(routerState.freePlan, {
      status: 'unprovisioned',
      revision: 0,
      defaultOn: false,
      overrides: [],
    });
    await assert.rejects(
      saveFreePlanGlobal(f.connection, { expectedRevision: 0, defaultOn: true, now: 1000 }),
      (error) =>
        error instanceof FreePlanStoreError &&
        error.code === 'unprovisioned' &&
        error.status === 503,
    );
    await assert.rejects(
      f.service.saveRouters(actor, { action: 'free-plan', expectedRevision: 0, defaultOn: true }),
      (error) => (error as { status?: number }).status === 503,
    );
    assert.deepEqual((await f.service.listRouters()).routers, routerState.routers);
  } finally {
    await f.close();
  }
});

test('provisioned free-plan state supports global toggles, overrides, CAS conflict and atomic audit', async () => {
  const f = await selfServiceFixture();
  try {
    await provisionFreePlan(f);
    await f.addAccount({ accountId: 'acct-free' });
    assert.deepEqual(await readFreePlan(f.connection), {
      status: 'ready',
      revision: 0,
      defaultOn: false,
      overrides: [],
    });

    assert.deepEqual(
      await f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 0,
        defaultOn: true,
      }),
      { freePlan: { status: 'ready', revision: 1, defaultOn: true, overrides: [] } },
    );
    assert.deepEqual(
      await f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 1,
        defaultOn: false,
      }),
      { freePlan: { status: 'ready', revision: 2, defaultOn: false, overrides: [] } },
    );
    assert.deepEqual(
      await f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 2,
        accountId: 'acct-free',
        enabled: true,
      }),
      {
        freePlan: {
          status: 'ready',
          revision: 3,
          defaultOn: false,
          overrides: [{ accountId: 'acct-free', enabled: true }],
        },
      },
    );
    assert.equal(effectiveFreePlan(false, true), true);
    assert.deepEqual(
      await f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 3,
        accountId: 'acct-free',
        enabled: false,
      }),
      {
        freePlan: {
          status: 'ready',
          revision: 4,
          defaultOn: false,
          overrides: [{ accountId: 'acct-free', enabled: false }],
        },
      },
    );
    assert.equal(effectiveFreePlan(true, false), false);
    assert.deepEqual(
      await f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 4,
        accountId: 'acct-free',
        enabled: null,
      }),
      { freePlan: { status: 'ready', revision: 5, defaultOn: false, overrides: [] } },
    );
    await assert.rejects(
      f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 1,
        defaultOn: true,
      }),
      (error) => (error as { status?: number }).status === 409,
    );
    assert.equal((await readFreePlan(f.connection)).revision, 5);

    const audits = await f.connection.query(
      `SELECT operation, resource_id, outcome FROM self_service_management_audit
       WHERE operation LIKE 'free-plan:%' ORDER BY event_id`,
      [],
    );
    assert.deepEqual(audits.rows, [
      { operation: 'free-plan:global', resource_id: null, outcome: 'allowed' },
      { operation: 'free-plan:global', resource_id: null, outcome: 'allowed' },
      { operation: 'free-plan:override', resource_id: 'acct-free', outcome: 'allowed' },
      { operation: 'free-plan:override', resource_id: 'acct-free', outcome: 'allowed' },
      { operation: 'free-plan:override', resource_id: 'acct-free', outcome: 'allowed' },
    ]);

    await f.exec(
      "ALTER TABLE self_service_management_audit ADD CONSTRAINT block_free_plan CHECK (operation NOT LIKE 'free-plan:%') NOT VALID",
    );
    await assert.rejects(
      f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 5,
        defaultOn: true,
      }),
    );
    assert.equal((await readFreePlan(f.connection)).revision, 5);
    await f.exec('ALTER TABLE self_service_management_audit DROP CONSTRAINT block_free_plan');
  } finally {
    await f.close();
  }
});

test('free-plan save action is strict XOR and rejects mixed, extra or invalid fields', async () => {
  const f = await selfServiceFixture();
  try {
    await provisionFreePlan(f);
    await f.addAccount({ accountId: 'acct-free' });
    for (const invalid of [
      {
        action: 'free-plan',
        expectedRevision: 0,
        defaultOn: true,
        accountId: 'acct-free',
        enabled: true,
      },
      { action: 'free-plan', expectedRevision: 0, defaultOn: true, routers: [] },
      { action: 'free-plan', expectedRevision: 0, accountId: 'acct-free' },
      { action: 'free-plan', expectedRevision: 0, accountId: 'acct-free', enabled: 'yes' },
      { action: 'free-plan', expectedRevision: 0, defaultOn: true, extra: 1 },
      { action: 'free-plan', expectedRevision: -1, defaultOn: true },
      { action: 'free-plan', expectedRevision: 1.5, defaultOn: true },
      { action: 'free-plan', expectedRevision: '0', defaultOn: true },
      { action: 'free-plan', expectedRevision: 0, defaultOn: 'true' },
      { action: 'free-plan', expectedRevision: 0, defaultOn: true, enabled: true },
      { action: 'free-plan', expectedRevision: 0 },
    ]) {
      await assert.rejects(
        f.service.saveRouters(actor, invalid),
        (error) => (error as { status?: number }).status === 400,
      );
    }
    assert.equal((await readFreePlan(f.connection)).revision, 0);
    await assert.rejects(
      f.service.saveRouters(actor, {
        action: 'free-plan',
        expectedRevision: 0,
        accountId: 'missing-account',
        enabled: true,
      }),
      (error) => (error as { status?: number }).status === 404,
    );
    assert.equal((await readFreePlan(f.connection)).revision, 0);
  } finally {
    await f.close();
  }
});

test('select-only database role reads state but rejects saves and price persistence', async () => {
  const f = await selfServiceFixture();
  const role = 'free_plan_select_only';
  try {
    await provisionFreePlan(f);
    await f.addAccount({ accountId: 'acct-free' });
    const schema = (await f.connection.query('SELECT current_schema() AS name', [])).rows[0] as {
      name: string;
    };
    await f.exec(
      `CREATE ROLE ${role} NOLOGIN;
       GRANT USAGE ON SCHEMA ${schema.name} TO ${role};
       GRANT SELECT ON self_service_free_plan, self_service_free_plan_override, self_service_model_price TO ${role};`,
    );
    await f.connection.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${role}`);
      const snapshot = await readFreePlan(tx);
      assert.equal(snapshot.status, 'select-only');
      assert.equal(snapshot.revision, 0);
      assert.equal(snapshot.defaultOn, false);
      await assert.rejects(
        saveFreePlanGlobal(tx, { expectedRevision: 0, defaultOn: true, now: 1000 }),
        (error) =>
          error instanceof FreePlanStoreError &&
          error.code === 'select-only' &&
          error.status === 503,
      );
      await assert.rejects(
        saveFreePlanOverride(tx, {
          expectedRevision: 0,
          accountId: 'acct-free',
          enabled: true,
          now: 1000,
        }),
        (error) => error instanceof FreePlanStoreError && error.code === 'select-only',
      );
      await assert.rejects(
        persistModelPrices(
          tx,
          'acct-free',
          [{ upstreamModelId: 'gpt-free', priceClass: 'free' }],
          1000,
        ),
        (error) => error instanceof FreePlanStoreError && error.code === 'select-only',
      );
      assert.deepEqual((await tx.query('SELECT 1 AS alive', [])).rows, [{ alive: 1 }]);
    });
    assert.equal((await readFreePlan(f.connection)).status, 'ready');
    assert.equal((await readFreePlan(f.connection)).revision, 0);
  } finally {
    await f.exec(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    await f.close();
  }
});

test('free-plan state read returns one consistent revision and override snapshot', async () => {
  const f = await selfServiceFixture();
  try {
    await provisionFreePlan(f);
    await f.addAccount({ accountId: 'acct-race' });
    let interleaved = false;
    const interleavingClient = {
      query: async (sql: string, params: readonly unknown[]) => {
        const result = await f.connection.query(sql, params);
        if (
          sql.includes(
            'SELECT default_on, revision::text AS revision FROM self_service_free_plan WHERE id=1',
          )
        ) {
          // Only the old two-statement read triggers this after capturing the singleton row.
          await f.service.saveRouters(actor, {
            action: 'free-plan',
            expectedRevision: 0,
            accountId: 'acct-race',
            enabled: true,
          });
          interleaved = true;
        }
        return result;
      },
    };
    const snapshot = await readFreePlan(interleavingClient);
    assert.deepEqual(snapshot, {
      status: 'ready',
      revision: 0,
      defaultOn: false,
      overrides: [],
    });
    assert.equal(interleaved, false);
    await f.service.saveRouters(actor, {
      action: 'free-plan',
      expectedRevision: 0,
      accountId: 'acct-race',
      enabled: true,
    });
    assert.deepEqual(await readFreePlan(f.connection), {
      status: 'ready',
      revision: 1,
      defaultOn: false,
      overrides: [{ accountId: 'acct-race', enabled: true }],
    });
  } finally {
    await f.close();
  }
});

test('missing required primary keys report unavailable and reject saves', async () => {
  for (const [table, constraint] of [
    ['self_service_free_plan', 'self_service_free_plan_pkey'],
    ['self_service_free_plan_override', 'self_service_free_plan_override_pkey'],
    ['self_service_model_price', 'self_service_model_price_pkey'],
  ] as const) {
    const f = await selfServiceFixture();
    try {
      await provisionFreePlan(f);
      await f.addAccount({ accountId: 'acct-pk' });
      await f.exec(`ALTER TABLE ${table} DROP CONSTRAINT ${constraint}`);
      assert.deepEqual(await readFreePlan(f.connection), {
        status: 'unavailable',
        revision: 0,
        defaultOn: false,
        overrides: [],
      });
      await assert.rejects(
        f.service.saveRouters(actor, {
          action: 'free-plan',
          expectedRevision: 0,
          defaultOn: true,
        }),
        (error) => (error as { status?: number }).status === 503,
      );
      assert.equal((await readFreePlan(f.connection)).status, 'unavailable');
    } finally {
      await f.close();
    }
  }
});

for (const [table, columns] of [
  ['self_service_free_plan', 'id'],
  ['self_service_free_plan_override', 'account_id'],
  ['self_service_model_price', 'account_id, upstream_model_id'],
] as const) {
  for (const key of ['PRIMARY KEY', 'UNIQUE']) {
    test(`deferrable ${key} on ${table} disables reads and saves`, async () => {
      const f = await selfServiceFixture();
      try {
        await provisionFreePlan(f);
        if (key === 'PRIMARY KEY') {
          await f.exec(`ALTER TABLE ${table} DROP CONSTRAINT ${table}_pkey`);
        }
        await f.exec(`ALTER TABLE ${table} ADD ${key} (${columns}) DEFERRABLE INITIALLY IMMEDIATE`);
        assert.equal((await readFreePlan(f.connection)).status, 'unavailable');
        await assert.rejects(
          f.service.saveRouters(actor, {
            action: 'free-plan',
            expectedRevision: 0,
            defaultOn: true,
          }),
          (error) => (error as { status?: number }).status === 503,
        );
      } finally {
        await f.close();
      }
    });
  }
}

test('configured but corrupt storage reports unavailable and rejects saves', async () => {
  const f = await selfServiceFixture();
  try {
    await provisionFreePlan(f);
    await f.exec('ALTER TABLE self_service_free_plan DROP COLUMN default_on');
    assert.deepEqual(await readFreePlan(f.connection), {
      status: 'unavailable',
      revision: 0,
      defaultOn: false,
      overrides: [],
    });
    await assert.rejects(
      saveFreePlanGlobal(f.connection, { expectedRevision: 0, defaultOn: true, now: 1000 }),
      (error) =>
        error instanceof FreePlanStoreError && error.code === 'unavailable' && error.status === 503,
    );
  } finally {
    await f.close();
  }
});

test('numeric overflow is paid for scalar and component prices in either duplicate order', () => {
  const free = '{"id":"m","price":0}';
  for (const amount of ['1e400', '-1e400']) {
    for (const paid of [
      `{"id":"m","price":${amount}}`,
      `{"id":"m","pricing":{"prompt":${amount},"completion":0}}`,
    ]) {
      for (const rows of [paid, `${free},${paid}`, `${paid},${free}`]) {
        const body = parseDiscoveryJson(`[${rows}]`);
        assert.deepEqual(
          parseModelCatalog('openai', body)?.models.map((m) => m.priceClass),
          ['paid'],
          rows,
        );
      }
    }
  }
});

test('only underflow on a price field changes a zero price to paid', () => {
  for (const key of ['price', 'pricing']) {
    const body = parseDiscoveryJson(`[
      {"id":"plain","${key}":0},
      {"id":"metadata","${key}":0,"score":1e-400},
      {"id":"tiny","${key}":1e-400,"score":0},
      {"id":"both","score":1e-400,"${key}":1e-400}
    ]`);
    assert.deepEqual(
      parseModelCatalog('openai', body)?.models.map((m) => m.priceClass),
      ['free', 'free', 'paid', 'paid'],
    );
  }
});

test('catalog price capture normalizes free paid unknown and paid wins duplicate conflicts', () => {
  const parsed = parseModelCatalog('openai', {
    data: [
      { id: 'm-free', pricing: { prompt: 0, completion: 0 } },
      { id: 'm-paid', pricing: { prompt: 1, completion: 2 } },
      { id: 'm-paid-component', pricing: { prompt: 0, completion: 0, request: 0.01 } },
      { id: 'm-paid-named-free', pricing: { prompt: 1, completion: 0 } },
      { id: 'm-missing' },
      { id: 'm-free-suffix' },
      { id: 'm-empty-pricing', pricing: {} },
      { id: 'm-dup-free-paid', pricing: { prompt: 0, completion: 0 } },
      { id: 'm-dup-free-paid', pricing: { prompt: 1, completion: 0 } },
      { id: 'm-dup-paid-free', pricing: { prompt: 1, completion: 0 } },
      { id: 'm-dup-paid-free', pricing: { prompt: 0, completion: 0 } },
      { id: 'm-dup-free-unknown', pricing: { prompt: 0, completion: 0 } },
      { id: 'm-dup-free-unknown' },
    ],
  });
  assert.ok(parsed);
  const byId = new Map(parsed.models.map((entry) => [entry.id, entry]));
  assert.equal(byId.get('m-free')?.priceClass, 'free');
  assert.equal(byId.get('m-paid')?.priceClass, 'paid');
  assert.equal(byId.get('m-paid-component')?.priceClass, 'paid');
  assert.equal(byId.get('m-paid-named-free')?.priceClass, 'paid');
  assert.equal(byId.get('m-missing')?.priceClass, 'unknown');
  assert.equal(byId.get('m-free-suffix')?.priceClass, 'unknown');
  assert.equal(byId.get('m-empty-pricing')?.priceClass, 'unknown');
  assert.equal(byId.get('m-dup-free-paid')?.priceClass, 'paid');
  assert.equal(byId.get('m-dup-paid-free')?.priceClass, 'paid');
  assert.equal(byId.get('m-dup-free-unknown')?.priceClass, 'unknown');
  assert.equal(classifyModelPriceClass({ id: 'gpt-free' }), 'unknown');
  assert.equal(classifyModelPriceClass({ id: 'anything', price: 'paid' }), 'paid');

  const underflow = parseDiscoveryJson(
    '{"data":[{"id":"underflow","pricing":{"prompt":1e-9999,"completion":0}}]}',
  );
  assert.equal(parseModelCatalog('openai', underflow)?.models[0]?.priceClass, 'paid');
  const duplicateUnderflow = parseDiscoveryJson(
    '{"data":[{"id":"dup","pricing":{"prompt":0,"completion":0}},{"id":"dup","pricing":{"prompt":1e-9999,"completion":0}}]}',
  );
  assert.equal(parseModelCatalog('openai', duplicateUnderflow)?.models[0]?.priceClass, 'paid');

  const edgeCases = parseModelCatalog(
    'openai',
    parseDiscoveryJson(
      '{"data":[' +
        '{"id":"scalar-tiny","price":1e-400},' +
        '{"id":"pricing-tiny","pricing":{"prompt":1e-400,"completion":0,"currency":"USD"}},' +
        '{"id":"pricing-input-output","pricing":{"input":0,"output":0}},' +
        '{"id":"pricing-tiny-string","pricing":{"prompt":"1e-500","completion":0}},' +
        '{"id":"dup-paid-free","pricing":{"prompt":1e-400,"completion":0}},' +
        '{"id":"dup-paid-free","pricing":{"prompt":0,"completion":0}},' +
        '{"id":"dup-free-paid","pricing":{"prompt":0,"completion":0}},' +
        '{"id":"dup-free-paid","pricing":{"prompt":1e-400,"completion":0}}' +
        ']}',
    ),
  );
  assert.ok(edgeCases);
  const edgeById = new Map(edgeCases.models.map((entry) => [entry.id, entry]));
  assert.equal(edgeById.get('scalar-tiny')?.priceClass, 'paid');
  assert.equal(edgeById.get('pricing-tiny')?.priceClass, 'paid');
  assert.equal(edgeById.get('pricing-input-output')?.priceClass, 'free');
  assert.equal(edgeById.get('pricing-tiny-string')?.priceClass, 'paid');
  assert.equal(edgeById.get('dup-paid-free')?.priceClass, 'paid');
  assert.equal(edgeById.get('dup-free-paid')?.priceClass, 'paid');
});

test('free-plan eligibility truth table is fail-closed for corrupt tiers and explicit paid models', () => {
  for (const tier of ['free', 'account'] as const) {
    assert.equal(accountFreePlanEligibility(tier), 'eligible');
    assert.equal(freePlanEligibility(tier, 'free'), 'eligible');
    assert.equal(freePlanEligibility(tier, 'unknown'), 'eligible');
    assert.equal(freePlanEligibility(tier, undefined), 'eligible');
    assert.equal(freePlanEligibility(tier, 'paid'), 'excluded');
    assert.equal(freePlanEligibility(tier, 'corrupt'), 'unavailable');
  }
  for (const tier of ['payg', 'capped']) {
    assert.equal(accountFreePlanEligibility(tier), 'excluded');
    assert.equal(freePlanEligibility(tier, 'free'), 'excluded');
    assert.equal(freePlanEligibility(tier, 'unknown'), 'excluded');
    assert.equal(freePlanEligibility(tier, 'paid'), 'excluded');
  }
  for (const tier of [undefined, null, '', 'FREE', 'corrupt', 123]) {
    assert.equal(accountFreePlanEligibility(tier), 'unavailable');
    assert.equal(freePlanEligibility(tier, 'free'), 'unavailable');
  }
  assert.equal(modelFreePlanEligibility(undefined), 'eligible');
  assert.equal(modelFreePlanEligibility('unknown'), 'eligible');
  assert.equal(modelFreePlanEligibility('free'), 'eligible');
  assert.equal(modelFreePlanEligibility('paid'), 'excluded');
  assert.equal(modelFreePlanEligibility(null), 'unavailable');
  assert.equal(modelFreePlanEligibility('corrupt'), 'unavailable');
  assert.equal(effectiveFreePlan(true, false), false);
  assert.equal(effectiveFreePlan(false, true), true);
  assert.equal(effectiveFreePlan(true, null), true);
  assert.equal(effectiveFreePlan(false, undefined), false);
});

test('observed price persistence resolves batch duplicate conflicts with paid winning', async () => {
  const f = await selfServiceFixture();
  try {
    await provisionFreePlan(f);
    await f.addAccount({ accountId: 'acct-price' });
    await f.connection.transaction(async (tx) => {
      await persistModelPrices(
        tx,
        'acct-price',
        [
          { upstreamModelId: 'm-free-paid', priceClass: 'free' },
          { upstreamModelId: 'm-free-paid', priceClass: 'paid' },
          { upstreamModelId: 'm-paid-free', priceClass: 'paid' },
          { upstreamModelId: 'm-paid-free', priceClass: 'free' },
          { upstreamModelId: 'm-free-unknown', priceClass: 'free' },
          { upstreamModelId: 'm-free-unknown', priceClass: 'unknown' },
          { upstreamModelId: 'm-unknown', priceClass: 'unknown' },
        ],
        2000,
      );
    });
    const rows = await f.connection.query(
      `SELECT upstream_model_id, price_class, observed_at_ms::text AS observed_at_ms
       FROM self_service_model_price WHERE account_id=$1 ORDER BY upstream_model_id`,
      ['acct-price'],
    );
    assert.deepEqual(rows.rows, [
      { upstream_model_id: 'm-free-paid', price_class: 'paid', observed_at_ms: '2000' },
      { upstream_model_id: 'm-free-unknown', price_class: 'unknown', observed_at_ms: '2000' },
      { upstream_model_id: 'm-paid-free', price_class: 'paid', observed_at_ms: '2000' },
      { upstream_model_id: 'm-unknown', price_class: 'unknown', observed_at_ms: '2000' },
    ]);
  } finally {
    await f.close();
  }
});

test('observed price persistence counts only written rows and retains paid protection', async () => {
  const f = await selfServiceFixture();
  try {
    await provisionFreePlan(f);
    await f.addAccount({ accountId: 'acct-count' });
    await f.connection.transaction(async (tx) => {
      assert.deepEqual(
        await persistModelPrices(
          tx,
          'acct-count',
          [{ upstreamModelId: 'm-sticky', priceClass: 'paid' }],
          1,
        ),
        { persisted: 1 },
      );
      assert.deepEqual(
        await persistModelPrices(
          tx,
          'acct-count',
          [{ upstreamModelId: 'm-sticky', priceClass: 'free' }],
          2,
        ),
        { persisted: 0 },
      );
      assert.deepEqual(
        await persistModelPrices(
          tx,
          'acct-count',
          [{ upstreamModelId: 'm-updatable', priceClass: 'free' }],
          3,
        ),
        { persisted: 1 },
      );
      assert.deepEqual(
        await persistModelPrices(
          tx,
          'acct-count',
          [{ upstreamModelId: 'm-updatable', priceClass: 'unknown' }],
          4,
        ),
        { persisted: 1 },
      );
    });
    const rows = await f.connection.query(
      `SELECT upstream_model_id, price_class, observed_at_ms::text AS observed_at_ms
       FROM self_service_model_price WHERE account_id=$1 ORDER BY upstream_model_id`,
      ['acct-count'],
    );
    assert.deepEqual(rows.rows, [
      { upstream_model_id: 'm-sticky', price_class: 'paid', observed_at_ms: '1' },
      { upstream_model_id: 'm-updatable', price_class: 'unknown', observed_at_ms: '4' },
    ]);
  } finally {
    await f.close();
  }
});

test('management router-models GET exposes freePlan and POST free-plan saves without rewriting routers', async () => {
  const f = await selfServiceFixture();
  try {
    await provisionFreePlan(f);
    await f.addAccount({ accountId: 'acct-free' });
    await f.service.writeModel(actor, {
      action: 'create',
      model: { id: 'legacy', accountId: 'acct-free', upstreamModelId: 'gpt-4o', enabled: true },
      allowUnclassified: true,
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/custom-1', strategy: 'priority', candidates: [{ modelId: 'legacy' }] },
      ],
    });
    const before = await f.service.listRouters();
    assert.equal(before.generation, 1);
    const session = await managementSession(f);
    const read = await session.get('/management/v1/router-models');
    assert.equal(read.status, 200, await read.clone().text());
    const listed = (await read.json()) as {
      generation: number;
      routers: unknown[];
      freePlan: unknown;
    };
    assert.equal(listed.generation, before.generation);
    assert.deepEqual(listed.routers, before.routers);
    assert.deepEqual(listed.freePlan, {
      status: 'ready',
      revision: 0,
      defaultOn: false,
      overrides: [],
    });

    const globalSave = await session.post('/management/v1/router-models/save', {
      action: 'free-plan',
      expectedRevision: 0,
      defaultOn: true,
    });
    assert.equal(globalSave.status, 200, await globalSave.clone().text());
    assert.deepEqual(await globalSave.json(), {
      freePlan: { status: 'ready', revision: 1, defaultOn: true, overrides: [] },
    });
    const overrideSave = await session.post('/management/v1/router-models/save', {
      action: 'free-plan',
      expectedRevision: 1,
      accountId: 'acct-free',
      enabled: true,
    });
    assert.equal(overrideSave.status, 200, await overrideSave.clone().text());
    assert.deepEqual(await overrideSave.json(), {
      freePlan: {
        status: 'ready',
        revision: 2,
        defaultOn: true,
        overrides: [{ accountId: 'acct-free', enabled: true }],
      },
    });
    const stale = await session.post('/management/v1/router-models/save', {
      action: 'free-plan',
      expectedRevision: 1,
      defaultOn: false,
    });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { error: string }).error, 'conflict');
    const invalid = await session.post('/management/v1/router-models/save', {
      action: 'free-plan',
      expectedRevision: 2,
      defaultOn: true,
      accountId: 'acct-free',
      enabled: false,
    });
    assert.equal(invalid.status, 400);

    const after = await f.service.listRouters();
    assert.equal(after.generation, before.generation);
    assert.deepEqual(after.routers, before.routers);
    assert.deepEqual(after.freePlan, {
      status: 'ready',
      revision: 2,
      defaultOn: true,
      overrides: [{ accountId: 'acct-free', enabled: true }],
    });
    const audits = await f.connection.query(
      `SELECT operation, resource_id, outcome FROM self_service_management_audit
       WHERE operation LIKE 'free-plan:%' ORDER BY event_id`,
      [],
    );
    assert.deepEqual(audits.rows, [
      { operation: 'free-plan:global', resource_id: null, outcome: 'allowed' },
      { operation: 'free-plan:override', resource_id: 'acct-free', outcome: 'allowed' },
    ]);
  } finally {
    await f.close();
  }
});
