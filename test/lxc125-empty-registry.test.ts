import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { request as nodeRequest } from 'node:http';
import test from 'node:test';
import {
  createDatabaseOwnedGatewayPorts,
  injectDatabaseOwnedManagementCatalog,
  runLxc125GatewayService,
  startLxc125GatewayDeployment,
} from '../src/gateway/lxc125-gateway-deployment.ts';
import { startPostgresDatabaseOwnedRoutingGateway } from '../src/gateway/postgres-gateway-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { lxc125Fixture } from './helpers/lxc125-fixture.ts';

type Fixture = Awaited<ReturnType<typeof lxc125Fixture>>;
const emptyLists = (f: Fixture) => ({
  destinations: [],
  databaseBindings: { ...f.config.databaseBindings, providerCredentialRefs: [] },
});
const registryTables = [
  'catalog_models',
  'catalog_routes',
  'direct_provider_registrations',
  'openrouter_provider_mappings',
  'owned_configuration_revisions',
  'protected_import_rows',
  'reservation_principals',
] as const;

async function emptyRegistry(f: Fixture) {
  await f.db.exec(`UPDATE owned_configuration_publication SET revision_id=NULL,generation=0;
    DELETE FROM owned_configuration_revisions;
    DELETE FROM reservation_principals;
    DELETE FROM live_gateway_runtime_approvals;
    DELETE FROM live_gateway_health_status;
    DELETE FROM provider_credential_envelopes WHERE credential_ref='provider:openai'`);
  for (const table of registryTables)
    assert.equal((await f.db.query(`SELECT * FROM ${table}`)).rows.length, 0, table);
}

function managementRequest(
  base: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
) {
  return new Promise<Response>((resolve, reject) => {
    const req = nodeRequest(
      `${base}${path}`,
      { method: body === undefined ? 'GET' : 'POST', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
            else if (value !== undefined) responseHeaders.set(key, value);
          }
          resolve(
            new Response(Buffer.concat(chunks).toString('utf8'), {
              status: res.statusCode ?? 503,
              headers: responseHeaders,
            }),
          );
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

test('explicit empty registry starts combined deny-only service with shared empty management and inference catalog', async () => {
  const f = await lxc125Fixture();
  let runtime: Awaited<ReturnType<typeof startLxc125GatewayDeployment>> | undefined;
  try {
    await emptyRegistry(f);
    const password = 'synthetic empty registry password';
    await createBuiltinManagementStore(f.admin).enroll(
      'fixture.user',
      'person',
      await hashManagementPassword(password),
      'setup',
    );
    const gateway = f.factory(emptyLists(f));
    const management = { origin: 'https://llm.sanhouse.kr', openConnection: () => f.admin };
    assert.equal(
      injectDatabaseOwnedManagementCatalog(management, gateway).runtimeModelCatalog,
      gateway.runtimeModelCatalog,
    );
    let snapshots = 0;
    const snapshot = gateway.runtimeModelCatalog.snapshot;
    gateway.runtimeModelCatalog.snapshot = async (principal) => {
      snapshots++;
      const current = await snapshot(principal);
      assert.equal(current, undefined);
      return current;
    };
    let catalogLists = 0;
    const list = gateway.runtimeModelCatalog.listPublishedModels;
    gateway.runtimeModelCatalog.listPublishedModels = async (principal) => {
      catalogLists++;
      return list(principal);
    };
    let requestId = 0;
    runtime = await startLxc125GatewayDeployment({
      gateway,
      management,
      ...f.config.listener,
      now: f.now,
      newRequestId: () => `empty-${++requestId}`,
    });
    const inference = `http://127.0.0.1:${f.config.listener.port}`;
    const authorization = `Bearer ${f.issued.token}`;
    for (const path of ['/v1/models', '/api/v1/models']) {
      const models = await fetch(`${inference}${path}`, { headers: { authorization } });
      assert.equal(models.status, 200, await models.clone().text());
      assert.deepEqual(((await models.json()) as { data: unknown }).data, []);
    }
    for (const path of ['/v1/chat/completions', '/api/v1/chat/completions']) {
      for (const stream of [false, true]) {
        const denied = await fetch(`${inference}${path}`, {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: 'named',
            messages: [{ role: 'user', content: 'synthetic' }],
            stream,
          }),
        });
        assert.ok(denied.status >= 400, await denied.text());
      }
    }
    assert.equal((await fetch(`${inference}/v1/models`)).status, 401);
    const base = `http://127.0.0.1:${f.config.listener.managementPort}`;
    const headers = {
      host: 'llm.sanhouse.kr',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    };
    const page = await managementRequest(base, '/management', {
      host: headers.host,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      accept: 'text/html',
    });
    assert.equal(page.status, 200, await page.clone().text());
    assert.match(await page.text(), /<html/);
    const bootstrap = await managementRequest(base, '/management/auth/bootstrap', headers);
    assert.equal(bootstrap.status, 200);
    const control = (await bootstrap.json()) as { csrf: string };
    const login = await managementRequest(
      base,
      '/management/auth/login',
      {
        ...headers,
        origin: 'https://llm.sanhouse.kr',
        'content-type': 'application/json',
        cookie: bootstrap.headers.get('set-cookie')?.split(';')[0] ?? '',
      },
      JSON.stringify({ account: 'fixture.user', password, csrf: control.csrf }),
    );
    assert.equal(login.status, 200, await login.clone().text());
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(snapshots > 0, 'inference uses the shared empty snapshot');
    const beforeLists = catalogLists;
    const models = await managementRequest(base, '/management/v1/models', { ...headers, cookie });
    assert.equal(models.status, 200, await models.clone().text());
    assert.deepEqual(await models.json(), { object: 'list', data: [] });
    assert.ok(catalogLists > beforeLists, 'management uses the shared inference catalog');
    assert.notEqual((await managementRequest(base, '/management/v1/models', headers)).status, 200);
    assert.notEqual(
      (
        await managementRequest(base, '/management/v1/models', {
          ...headers,
          cookie,
          'sec-fetch-site': 'cross-site',
        })
      ).status,
      200,
    );
    assert.equal(f.calls(), 0);
    for (const table of [
      ...registryTables,
      'live_gateway_runtime_approvals',
      'live_gateway_health_status',
      'live_gateway_settlement_evidence',
      'usage_records',
      'routing_reservations',
      'management_jev_config',
    ])
      assert.equal((await f.db.query(`SELECT * FROM ${table}`)).rows.length, 0, table);
    await runtime.close();
    await runtime.close();
    assert.equal(f.closes(), 1);
    await assert.rejects(
      gateway.runtimeModelCatalog.listPublishedModels({
        id: 'person',
        active: true,
        statements: [],
      }),
    );
  } finally {
    await runtime?.close();
    await f.close();
  }
});

test('combined executable accepts explicit empty configuration and shuts down the real listeners', async () => {
  const f = await lxc125Fixture();
  try {
    await emptyRegistry(f);
    const signals = new EventEmitter();
    const reports: string[] = [];
    const exits: number[] = [];
    await runLxc125GatewayService({
      env: {
        IAMROUTER_ROUTING_MODE: 'owned-database',
        IAMROUTER_BOOTSTRAP_MODULE: '/trusted/bootstrap.ts',
        IAMROUTER_HOST: '127.0.0.1',
        IAMROUTER_PORT: String(f.config.listener.port),
      },
      signals,
      report: (message) => {
        reports.push(message);
        if (message === 'Gateway listening') signals.emit('SIGTERM');
      },
      exit: (code) => {
        exits.push(code);
      },
      loadModule: async () => ({
        createLxc125DeploymentPorts: () => ({
          gateway: f.factory(emptyLists(f)),
          management: { origin: 'https://llm.sanhouse.kr', openConnection: () => f.admin },
        }),
      }),
    });
    assert.deepEqual(reports, ['Gateway listening']);
    assert.deepEqual(exits, [0]);
    assert.equal(f.closes(), 1);
    assert.equal(f.calls(), 0);
    await assert.rejects(fetch(`http://127.0.0.1:${f.config.listener.port}/v1/models`));
  } finally {
    await f.close();
  }
});

test('either empty scope list denies an otherwise approved published route without provider dispatch', async (t) => {
  for (const missing of ['destinations', 'providerCredentialRefs'])
    await t.test(missing, async () => {
      const f = await lxc125Fixture();
      let runtime: Awaited<ReturnType<typeof startPostgresDatabaseOwnedRoutingGateway>> | undefined;
      try {
        const gateway = f.factory(
          missing === 'destinations'
            ? { destinations: [] }
            : {
                databaseBindings: { ...f.config.databaseBindings, providerCredentialRefs: [] },
              },
        );
        runtime = await startPostgresDatabaseOwnedRoutingGateway({
          ...gateway,
          ...f.config.listener,
          now: f.now,
          newRequestId: () => 'mismatch',
        });
        const response = await fetch(
          `http://127.0.0.1:${runtime.address.port}/v1/chat/completions`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${f.issued.token}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              model: 'named',
              messages: [{ role: 'user', content: 'synthetic' }],
            }),
          },
        );
        assert.ok(response.status >= 400, await response.text());
        assert.equal(f.calls(), 0);
        assert.equal((await f.db.query('SELECT * FROM usage_records')).rows.length, 0);
      } finally {
        await runtime?.close();
        await f.close();
      }
    });
});

test('empty lists do not weaken validation of supplied entries or mandatory deployment fields', async () => {
  const f = await lxc125Fixture();
  try {
    const empty = emptyLists(f);
    for (const override of [
      { destinations: undefined },
      { destinations: [{}] },
      { destinations: [f.config.destinations[0], f.config.destinations[0]] },
      { databaseBindings: { ...empty.databaseBindings, providerCredentialRefs: undefined } },
      ...[
        [''],
        ['provider:openai', 'provider:openai'],
        ['binding:lxc125-v1'],
        ['jev-routing:default'],
      ].map((providerCredentialRefs) => ({
        databaseBindings: { ...empty.databaseBindings, providerCredentialRefs },
      })),
    ]) {
      let opens = 0;
      assert.throws(
        () =>
          createDatabaseOwnedGatewayPorts({
            config: { ...f.config, ...empty, ...override },
            openConnection: () => {
              opens++;
              return f.restricted;
            },
          }),
        /LXC 125 gateway unavailable/,
      );
      assert.equal(opens, 0);
    }
  } finally {
    await f.close();
  }
});

test('deny-only startup still rejects overprivileged inference and cannot read role sessions', async () => {
  const f = await lxc125Fixture();
  try {
    await emptyRegistry(f);
    await assert.rejects(
      f.restricted.query('SELECT * FROM iam_role_sessions', []),
      /permission denied/,
    );
    await f.db.exec(
      'GRANT UPDATE (budget) ON reservation_principals TO iamrouter_lxc125_inference',
    );
    await assert.rejects(f.factory(emptyLists(f)).openConnection(), /LXC 125 gateway unavailable/);
    assert.equal(f.closes(), 1);
    assert.equal(f.calls(), 0);
  } finally {
    await f.close();
  }
});
