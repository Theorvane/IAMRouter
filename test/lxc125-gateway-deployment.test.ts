import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, request as nodeRequest } from 'node:http';
import test from 'node:test';
import {
  createDatabaseOwnedGatewayPorts,
  injectDatabaseOwnedManagementCatalog,
  parseLxc125Listener,
  runLxc125GatewayService,
  startLxc125GatewayDeployment,
} from '../src/gateway/lxc125-gateway-deployment.ts';
import { createPostgresBuiltinJevConfigStore } from '../src/gateway/postgres-builtin-jev-config.ts';
import { startPostgresDatabaseOwnedRoutingGateway } from '../src/gateway/postgres-gateway-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { createDurableReservations } from '../src/usage/durable-reservations.ts';
import { lxc125Fixture } from './helpers/lxc125-fixture.ts';

test('LXC 125 listener requires an explicit distinct IPv4 loopback port', () => {
  const listener = { host: '127.0.0.1', port: 18081, freeLlmApiPort: 8000, managementPort: 8080 };
  assert.deepEqual(parseLxc125Listener(listener), listener);
  for (const value of [
    { ...listener, host: '0.0.0.0' },
    { ...listener, host: 'localhost' },
    { ...listener, port: 8000 },
    { ...listener, port: 8080 },
    { ...listener, port: 0 },
    { ...listener, managementPort: 8000 },
    { ...listener, extra: true },
  ])
    assert.throws(() => parseLxc125Listener(value), /LXC 125 gateway unavailable/);
});

test('restricted complete setup serves authenticated sourceAlias text, stream and tools; rollback preserves FreeLLMAPI and accounting', async () => {
  const f = await lxc125Fixture();
  // Simulate an existing UI-saved credential, never an environment token source.
  await createPostgresBuiltinJevConfigStore({
    connection: f.admin,
    wrappingKeyFile: f.config.databaseBindings.wrappingKeyFile,
    now: f.now,
  }).put(
    { actorId: 'fixture-owner', requestId: 'ui-save', policyVersions: [] },
    {
      enabled: false,
      endpointUrl: 'https://jev.synthetic.test/v1/decisions',
      token: 'synthetic-ui-saved-jev-token',
      model: 'fixture-jev',
      timeoutMs: 1500,
      defaultSharePrompt: false,
    },
  );
  const free = createServer((_req, res) => res.end('FreeLLMAPI unchanged'));
  await new Promise<void>((resolve) =>
    free.listen(f.config.listener.freeLlmApiPort, '127.0.0.1', resolve),
  );
  let request = 0;
  const ports = f.factory();
  let catalogSnapshots = 0;
  const snapshot = ports.runtimeModelCatalog.snapshot;
  ports.runtimeModelCatalog.snapshot = async (principal) => {
    catalogSnapshots++;
    return snapshot(principal);
  };
  const management = injectDatabaseOwnedManagementCatalog(
    { origin: 'https://llm.sanhouse.kr' },
    ports,
  );
  assert.equal(management.runtimeModelCatalog, ports.runtimeModelCatalog);
  await assert.rejects(management.runtimeModelCatalog.listPublishedModels(), /unavailable/);
  const runtime = await startPostgresDatabaseOwnedRoutingGateway({
    ...ports,
    ...f.config.listener,
    now: f.now,
    newRequestId: () => `request-${++request}`,
  }).catch(async (error) => {
    await new Promise<void>((resolve) => free.close(() => resolve()));
    await f.close();
    throw error;
  });
  const base = `http://127.0.0.1:${runtime.address.port}`;
  const headers = { authorization: `Bearer ${f.issued.token}`, 'content-type': 'application/json' };
  const call = (extra: object = {}, authorized = true) =>
    fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: authorized ? headers : { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'named',
        messages: [{ role: 'user', content: 'fixture input' }],
        ...extra,
      }),
    });
  try {
    const role = await f.restricted.query('SELECT current_user AS role, session_user AS login', []);
    assert.equal((role.rows[0] as { role: string }).role, 'iamrouter_lxc125_inference');
    if (process.env.IAMROUTER_LXC125_TEST_SOCKET)
      assert.equal((role.rows[0] as { login: string }).login, 'iamrouter_lxc125_login');
    for (const sql of [
      "UPDATE live_gateway_runtime_approvals SET decision='approved'",
      'SELECT * FROM iam_role_sessions',
      'CREATE TEMP TABLE forbidden_temp(id integer)',
      'DELETE FROM usage_records',
      'DELETE FROM routing_reservations',
      'DELETE FROM live_gateway_settlement_resolutions',
    ])
      await assert.rejects(f.restricted.query(sql, []));
    assert.equal((await call({}, false)).status, 401);
    assert.equal(f.calls(), 0);
    const first = await call();
    assert.equal(first.status, 200, await first.clone().text());
    assert.match(await first.text(), /fixture answer/);
    assert.ok(catalogSnapshots > 0, 'inference must use the exact shared catalog snapshot port');
    const models = await management.runtimeModelCatalog.listPublishedModels({
      id: 'person',
      active: true,
      statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    });
    assert.ok(models.some((m) => m.alias === 'named'));
    await f.setCapability('text-stream-v1');
    const stream = await call({ stream: true, stream_options: { include_usage: true } });
    assert.equal(stream.status, 200);
    const text = await stream.text();
    assert.match(text, /fixture answer/);
    assert.match(text, /\[DONE\]/);
    await f.setCapability('nonstream-function-v1');
    const tools = await call({
      tools: [
        {
          type: 'function',
          function: { name: 'lookup', parameters: { type: 'object', properties: {} } },
        },
      ],
      tool_choice: 'auto',
    });
    assert.equal(tools.status, 200, await tools.clone().text());
    assert.match(await tools.text(), /call_fixture/);
    assert.equal(f.calls(), 3);
    const before = await f.db.query(
      'SELECT attempt_id,record FROM usage_records ORDER BY attempt_id',
    );
    assert.equal(before.rows.length, 3);
    await f.db.exec(`INSERT INTO live_gateway_settlement_evidence
      SELECT 'fixture-proof',jsonb_build_object(
        'evidenceId','fixture-proof','receiptId','fixture-receipt','authority','billing:approved',
        'source','provider-billed','final',true,'decision','approved','observedAt',1000,'validUntil',100000,
        'attemptId',a.attempt_id,'principalId',r.binding->>'principalId','requestId',r.binding->>'requestId',
        'requestBinding',r.binding->>'requestBinding','modelAlias',r.binding->>'modelAlias',
        'routeVersion',r.binding->>'routeVersion','candidateId',a.candidate_id,
        'providerId','openai','transportProviderId','openai','upstreamModelId','gpt-fixture',
        'amount','0.50','currency','USD')
      FROM routing_reservations r JOIN routing_reservation_attempts a USING(request_id)
      WHERE a.attempt_id IS NOT NULL ORDER BY a.attempt_id LIMIT 1`);
    const proof = await ports.resolveEvidence('fixture-proof');
    assert.ok(proof);
    assert.equal(proof.amount, '0.50');
    const firstAttempt = (
      await f.db.query(
        'SELECT request_id,attempt_id FROM routing_reservation_attempts WHERE attempt_id IS NOT NULL ORDER BY attempt_id LIMIT 1',
      )
    ).rows[0];
    assert.ok(firstAttempt && typeof firstAttempt.request_id === 'string');
    await createDurableReservations({
      connection: f.restricted,
      now: f.now,
      resolveEvidence: ports.resolveEvidence,
    }).reconcile('person', firstAttempt.request_id, proof.attemptId, 'fixture-proof');
    assert.deepEqual(await ports.resolveEvidence('fixture-proof'), proof);
    assert.equal(
      (await f.db.query('SELECT * FROM live_gateway_settlement_resolutions')).rows.length,
      1,
    );
    assert.deepEqual(
      (
        await f.db.query(
          "SELECT kind,reference,outcome FROM live_gateway_authority_audit WHERE kind='settlement' ORDER BY event_id",
        )
      ).rows,
      Array.from({ length: 3 }, () => ({
        kind: 'settlement',
        reference: 'fixture-proof',
        outcome: 'allowed',
      })),
    );
    await f.db.exec(
      `UPDATE live_gateway_settlement_evidence SET evidence=jsonb_set(evidence,'{amount}','"0.75"')`,
    );
    await assert.rejects(ports.resolveEvidence('fixture-proof'));
    assert.deepEqual(
      (
        await f.db.query(
          "SELECT outcome FROM live_gateway_authority_audit WHERE kind='settlement' ORDER BY event_id",
        )
      ).rows.map((row) => row.outcome),
      ['allowed', 'allowed', 'allowed', 'denied'],
    );
    const pins = await f.db.query('SELECT * FROM live_gateway_settlement_resolutions');
    const authorityAudit = await f.db.query(
      'SELECT * FROM live_gateway_authority_audit ORDER BY event_id',
    );
    const gatewayAudit = await f.db.query('SELECT * FROM gateway_audit_events ORDER BY event_id');
    const reservations = await f.db.query('SELECT * FROM routing_reservations ORDER BY request_id');
    const liabilities = await f.db.query(
      'SELECT * FROM routing_reservation_attempts ORDER BY request_id',
    );
    const envelopes = await f.db.query(
      'SELECT * FROM provider_credential_envelopes ORDER BY credential_ref',
    );
    const jev = await f.db.query('SELECT * FROM management_jev_config');
    assert.equal(jev.rows.length, 1);
    await runtime.close();
    await runtime.close();
    assert.equal(f.closes(), 1);
    assert.deepEqual(
      await f.db.query('SELECT attempt_id,record FROM usage_records ORDER BY attempt_id'),
      before,
    );
    assert.deepEqual(
      await f.db.query('SELECT * FROM routing_reservations ORDER BY request_id'),
      reservations,
    );
    assert.deepEqual(
      await f.db.query('SELECT * FROM routing_reservation_attempts ORDER BY request_id'),
      liabilities,
    );
    assert.deepEqual(
      await f.db.query('SELECT * FROM provider_credential_envelopes ORDER BY credential_ref'),
      envelopes,
    );
    assert.deepEqual(await f.db.query('SELECT * FROM management_jev_config'), jev);
    assert.deepEqual(await f.db.query('SELECT * FROM live_gateway_settlement_resolutions'), pins);
    assert.deepEqual(
      await f.db.query('SELECT * FROM live_gateway_authority_audit ORDER BY event_id'),
      authorityAudit,
    );
    assert.deepEqual(
      await f.db.query('SELECT * FROM gateway_audit_events ORDER BY event_id'),
      gatewayAudit,
    );
    assert.equal(
      await (await fetch(`http://127.0.0.1:${f.config.listener.freeLlmApiPort}/v1/models`)).text(),
      'FreeLLMAPI unchanged',
    );
    await assert.rejects(
      management.runtimeModelCatalog.listPublishedModels({
        id: 'person',
        active: true,
        statements: [],
      }),
    );
    await assert.rejects(ports.openConnection());
  } finally {
    await runtime.close();
    await new Promise<void>((resolve) => free.close(() => resolve()));
    await f.close();
  }
});

test('restricted role cannot write authority sources, credentials, Jev or erase durable history', async () => {
  const f = await lxc125Fixture();
  try {
    for (const sql of [
      "UPDATE live_gateway_runtime_approvals SET decision='approved'",
      "UPDATE live_gateway_health_status SET state='operational'",
      "INSERT INTO live_gateway_settlement_evidence VALUES ('forged','{}')",
      "UPDATE provider_credential_envelopes SET envelope='{}'",
      'DELETE FROM management_jev_config',
      'DELETE FROM usage_records',
      'DELETE FROM routing_reservations',
      'DELETE FROM routing_reservation_attempts',
      'DELETE FROM live_gateway_settlement_resolutions',
      'DELETE FROM live_gateway_authority_audit',
      'DELETE FROM gateway_audit_events',
      'CREATE TABLE public.forbidden(id integer)',
    ])
      await assert.rejects(f.restricted.query(sql, []), /permission denied/);
    for (const table of [
      'provider_credential_envelopes',
      'management_provider_accounts',
      'management_jev_config',
    ])
      await f.restricted.query(`SELECT * FROM ${table}`, []);
  } finally {
    await f.close();
  }
});

test('trusted factory rejects an overprivileged effective inference role before starting a listener', async () => {
  const f = await lxc125Fixture();
  try {
    await f.db.exec('GRANT UPDATE ON live_gateway_runtime_approvals TO iamrouter_lxc125_inference');
    const ports = f.factory();
    await assert.rejects(ports.openConnection(), /LXC 125 gateway unavailable/);
    assert.equal(f.closes(), 1);
    assert.equal(f.calls(), 0);
  } finally {
    await f.close();
  }
});

test('restricted role validator permits exactly quota insert and five update columns only when self-service is enabled', async () => {
  {
    const f = await lxc125Fixture();
    try {
      await f.db.exec('GRANT INSERT ON self_service_jev_quota TO iamrouter_lxc125_inference');
      await assert.rejects(f.factory().openConnection(), /LXC 125 gateway unavailable/);
    } finally {
      await f.close();
    }
  }
  {
    const f = await lxc125Fixture();
    try {
      await f.db.exec(
        'GRANT UPDATE (remaining, limit_units, reset_at_ms, observed_at_ms, expires_at_ms) ON self_service_jev_quota TO iamrouter_lxc125_inference',
      );
      await assert.rejects(f.factory().openConnection(), /LXC 125 gateway unavailable/);
    } finally {
      await f.close();
    }
  }
  {
    const f = await lxc125Fixture();
    try {
      await f.db.exec(
        `GRANT INSERT ON self_service_jev_quota TO iamrouter_lxc125_inference;
         GRANT UPDATE (remaining, limit_units, reset_at_ms, observed_at_ms, expires_at_ms)
           ON self_service_jev_quota TO iamrouter_lxc125_inference;`,
      );
      const ports = f.factory({
        databaseBindings: { ...f.config.databaseBindings, selfServiceModels: true },
      });
      const connection = await ports.openConnection();
      await connection.close();
      assert.equal(f.closes(), 1);
    } finally {
      await f.close();
    }
  }
  for (const grant of [
    'GRANT UPDATE (scope) ON self_service_jev_quota TO iamrouter_lxc125_inference',
    'GRANT UPDATE ON self_service_jev_quota TO iamrouter_lxc125_inference',
    'GRANT DELETE ON self_service_jev_quota TO iamrouter_lxc125_inference',
    'GRANT INSERT ON self_service_jev_prices TO iamrouter_lxc125_inference',
    'GRANT UPDATE (input_rate) ON self_service_jev_prices TO iamrouter_lxc125_inference',
  ]) {
    const f = await lxc125Fixture();
    try {
      await f.db.exec(
        `GRANT INSERT ON self_service_jev_quota TO iamrouter_lxc125_inference;
         GRANT UPDATE (remaining, limit_units, reset_at_ms, observed_at_ms, expires_at_ms)
           ON self_service_jev_quota TO iamrouter_lxc125_inference;
         ${grant};`,
      );
      const ports = f.factory({
        databaseBindings: { ...f.config.databaseBindings, selfServiceModels: true },
      });
      await assert.rejects(ports.openConnection(), /LXC 125 gateway unavailable/, grant);
    } finally {
      await f.close();
    }
  }
});

test('factory rejects a search path that differs from the schema whose privileges it validates', async () => {
  const f = await lxc125Fixture();
  let close: (() => Promise<void>) | undefined;
  try {
    const wrongPath = {
      ...f.restricted,
      query: (sql: string, params: readonly unknown[]) =>
        f.restricted.transaction(async (tx) => {
          await tx.exec('SET LOCAL search_path=pg_catalog,public');
          return tx.query(sql, params);
        }),
    };
    const ports = createDatabaseOwnedGatewayPorts({
      config: f.config,
      openConnection: () => wrongPath,
      now: f.now,
    });
    await assert.rejects(async () => {
      const connection = await ports.openConnection();
      close = connection.close;
    }, /LXC 125 gateway unavailable/);
    assert.equal(f.closes(), 1);
  } finally {
    await close?.();
    await f.close();
  }
});

test('listener and migration pins fail before contact; startup failures close restricted connection', async () => {
  const f = await lxc125Fixture();
  try {
    const ports = f.factory();
    await assert.rejects(
      startPostgresDatabaseOwnedRoutingGateway({
        ...ports,
        host: '0.0.0.0',
        port: f.config.listener.port,
        now: f.now,
        newRequestId: () => 'invalid',
      }),
    );
    assert.equal(f.closes(), 0);
    await f.db.exec(
      "DELETE FROM provider_credential_envelopes WHERE credential_ref='binding:lxc125-v1'",
    );
    await assert.rejects(
      startPostgresDatabaseOwnedRoutingGateway({
        ...ports,
        ...f.config.listener,
        now: f.now,
        newRequestId: () => 'invalid',
      }),
    );
    assert.equal(f.closes(), 1);
    assert.equal(f.calls(), 0);
    const bad = f.factory({ installedMigrationDigest: '00'.repeat(32) });
    await assert.rejects(
      startPostgresDatabaseOwnedRoutingGateway({
        ...bad,
        ...f.config.listener,
        now: f.now,
        newRequestId: () => 'invalid',
      }),
    );
    assert.equal(f.closes(), 1);
  } finally {
    await f.close();
  }
});

test('live authority failures withhold sourceAlias invocation before upstream contact', async () => {
  const f = await lxc125Fixture();
  const ports = f.factory();
  let id = 0;
  const runtime = await startPostgresDatabaseOwnedRoutingGateway({
    ...ports,
    ...f.config.listener,
    now: f.now,
    newRequestId: () => `denial-${++id}`,
  });
  const call = () =>
    fetch(`http://127.0.0.1:${runtime.address.port}/api/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${f.issued.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'named', messages: [{ role: 'user', content: 'fixture' }] }),
    });
  try {
    await f.db.exec("UPDATE live_gateway_runtime_approvals SET decision='denied'");
    assert.notEqual((await call()).status, 200);
    await f.db.exec(
      "UPDATE live_gateway_runtime_approvals SET decision='approved'; UPDATE iam_policies SET version='v2'",
    );
    assert.notEqual((await call()).status, 200);
    await f.db.exec("UPDATE iam_policies SET version='v1'");
    await f.db.exec(
      `UPDATE iam_policies SET statements='[{"effect":"Allow","actions":["llm:*"],"resources":["*"]},{"effect":"Deny","actions":["llm:InvokeModel"],"resources":["model:source"]}]'`,
    );
    assert.notEqual((await call()).status, 200);
    await f.db.exec(
      `UPDATE iam_policies SET statements='[{"effect":"Allow","actions":["llm:*"],"resources":["*"]}]'`,
    );
    f.setNow(9000); // Original status timestamp is not refreshed by a successful DB read.
    assert.notEqual((await call()).status, 200);
    assert.equal(f.calls(), 0);
    await assert.rejects(ports.resolveEvidence('missing-proof'));
    f.setNow(1000);
    await f.db.exec(
      'REVOKE INSERT ON live_gateway_authority_audit FROM iamrouter_lxc125_inference',
    );
    assert.notEqual((await call()).status, 200);
    assert.equal(f.calls(), 0);
    assert.equal((await f.db.query('SELECT * FROM usage_records')).rows.length, 0);
    assert.equal(
      (await f.db.query('SELECT * FROM live_gateway_settlement_resolutions')).rows.length,
      0,
    );
  } finally {
    await runtime.close();
    await f.close();
  }
});

test('factory validates explicit deployment inputs before opening storage', async () => {
  let opened = 0;
  assert.throws(
    () =>
      createDatabaseOwnedGatewayPorts({
        config: {},
        openConnection: async () => {
          opened++;
          throw new Error('private');
        },
      }),
    /LXC 125 gateway unavailable/,
  );
  assert.equal(opened, 0);
  assert.throws(() => injectDatabaseOwnedManagementCatalog({}, {}), /LXC 125 gateway unavailable/);
});

test('combined service explicitly selects the trusted LXC factory and closes both lifetimes on signal', async () => {
  for (const mode of [undefined, 'legacy', 'owned-database']) {
    const f = await lxc125Fixture();
    const signals = new EventEmitter();
    const exits: number[] = [];
    let starts = 0;
    let closes = 0;
    try {
      await runLxc125GatewayService({
        env: {
          IAMROUTER_ROUTING_MODE: mode,
          IAMROUTER_BOOTSTRAP_MODULE: '/trusted/bootstrap.ts',
          IAMROUTER_HOST: '127.0.0.1',
          IAMROUTER_PORT: String(f.config.listener.port),
        },
        signals,
        report: (message) => {
          if (message === 'Gateway listening') signals.emit('SIGTERM');
        },
        exit: (code) => exits.push(code),
        loadModule: async () => ({
          createLxc125DeploymentPorts: () => ({
            gateway: f.factory(),
            management: { openConnection: () => f.admin, origin: 'https://llm.sanhouse.kr' },
          }),
        }),
        start: async (ports) => {
          starts++;
          assert.equal(ports.gateway.deploymentListener.port, f.config.listener.port);
          return {
            close: async () => {
              closes++;
            },
          };
        },
      });
      assert.equal(starts, mode === 'owned-database' ? 1 : 0);
      assert.equal(closes, starts);
      assert.deepEqual(exits, [starts ? 0 : 1]);
    } finally {
      await f.close();
    }
  }
});

test('combined management startup failure closes inference and its collector', async () => {
  const f = await lxc125Fixture();
  try {
    await assert.rejects(
      startLxc125GatewayDeployment({
        gateway: f.factory(),
        management: {
          origin: 'https://llm.sanhouse.kr',
          openConnection: async () => {
            throw new Error('private management failure');
          },
        },
        ...f.config.listener,
        now: f.now,
        newRequestId: () => 'startup',
      }),
      /LXC 125 gateway unavailable/,
    );
    assert.equal(f.closes(), 1);
    await assert.rejects(fetch(`http://127.0.0.1:${f.config.listener.port}/v1/models`));
  } finally {
    await f.close();
  }
});

test('combined listener serves management models using the same approved catalog and session identity', async () => {
  const f = await lxc125Fixture();
  const password = 'isolated synthetic 1202 password';
  await createBuiltinManagementStore(f.admin).enroll(
    'fixture.user',
    'person',
    await hashManagementPassword(password),
    'setup',
  );
  const runtime = await startLxc125GatewayDeployment({
    gateway: f.factory(),
    management: { origin: 'https://llm.sanhouse.kr', openConnection: () => f.admin },
    ...f.config.listener,
    now: f.now,
    newRequestId: () => 'management',
  });
  const base = `http://127.0.0.1:${f.config.listener.managementPort}`;
  const request = (
    path: string,
    init: { method?: string; headers: Record<string, string>; body?: string },
  ) =>
    new Promise<Response>((resolve, reject) => {
      const req = nodeRequest(
        `${base}${path}`,
        { method: init.method ?? 'GET', headers: init.headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const headers = new Headers();
            for (const [key, value] of Object.entries(res.headers)) {
              if (Array.isArray(value)) for (const item of value) headers.append(key, item);
              else if (value !== undefined) headers.set(key, value);
            }
            resolve(
              new Response(Buffer.concat(chunks).toString('utf8'), {
                status: res.statusCode ?? 503,
                headers,
              }),
            );
          });
        },
      );
      req.on('error', reject);
      req.end(init.body);
    });
  const headers = {
    host: 'llm.sanhouse.kr',
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'same-origin',
    'sec-fetch-dest': 'empty',
    'x-iamrouter-management': '1',
    accept: 'application/json',
  };
  try {
    const bootstrap = await request('/management/auth/bootstrap', { headers });
    assert.equal(bootstrap.status, 200);
    const control = (await bootstrap.json()) as { csrf: string };
    const login = await request('/management/auth/login', {
      method: 'POST',
      headers: {
        ...headers,
        origin: 'https://llm.sanhouse.kr',
        'content-type': 'application/json',
        cookie: bootstrap.headers.get('set-cookie')?.split(';')[0] ?? '',
      },
      body: JSON.stringify({ account: 'fixture.user', password, csrf: control.csrf }),
    });
    assert.equal(login.status, 200, await login.clone().text());
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const models = await request('/management/v1/models', { headers: { ...headers, cookie } });
    assert.equal(models.status, 200, await models.clone().text());
    assert.match(await models.text(), /named/);
    await f.db.exec("UPDATE live_gateway_runtime_approvals SET decision='denied'");
    const denied = await request('/management/v1/models', { headers: { ...headers, cookie } });
    assert.notEqual(denied.status, 200);
    assert.equal(f.calls(), 0);
  } finally {
    await runtime.close();
    assert.equal(f.closes(), 1);
    await f.close();
  }
});
