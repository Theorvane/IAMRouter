import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { runGatewayService } from '../src/gateway/gateway-service.ts';
import {
  createPostgresLiveGatewayBindings,
  parseLiveGatewayDatabaseConfig,
} from '../src/gateway/live-gateway-database-bindings.ts';
import { ownedHealthDestination } from '../src/gateway/owned-runtime-approval.ts';
import { createPostgresBuiltinJevConfigStore } from '../src/gateway/postgres-builtin-jev-config.ts';
import { startPostgresDatabaseOwnedRoutingGateway } from '../src/gateway/postgres-gateway-runtime.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createHealthCollector } from '../src/routing/automatic-health.ts';
import { createEncryptedProviderStore } from '../src/storage/encrypted-provider-storage.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';

const context = { actorId: 'operator', requestId: 'configure', policyVersions: [] };
const key = '31'.repeat(32);
async function fixture() {
  const db = new PGlite();
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-live-bindings-'));
  const wrappingKeyFile = join(dir, 'keys.json');
  await writeFile(
    wrappingKeyFile,
    JSON.stringify({ version: 1, activeKeyId: 'wk1', keys: { wk1: key } }),
    { mode: 0o600 },
  );
  for (const file of ['encrypted-provider-storage', 'management-jev-config'])
    await db.exec(await readFile(new URL(`../contracts/sql/${file}.sql`, import.meta.url), 'utf8'));
  let closes = 0;
  const connection: PostgresConnection = {
    query: (sql, params) => db.query(sql, [...params]),
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params = []) => tx.query(sql, [...params]),
        }),
      ),
    close: async () => {
      closes++;
    },
  };
  const encrypted = createEncryptedProviderStore(connection, async () => Buffer.from(key, 'hex'));
  await encrypted.put('binding:live-v1', 'wk1', '42'.repeat(32));
  await encrypted.put('provider:openai', 'wk1', 'synthetic-provider-secret');
  const config = {
    wrappingKeyFile,
    bindingKey: { id: 'live-v1', credentialRef: 'binding:live-v1' },
    providerCredentialRefs: ['provider:openai'],
  };
  const sources = {
    connection,
    now: () => 1000,
    loadRuntimeApproval: async () => {
      throw new Error('No approval');
    },
    readHealth: async () => {
      throw new Error('No health');
    },
  };
  const store = createPostgresBuiltinJevConfigStore({
    connection,
    wrappingKeyFile,
    now: () => 1000,
  });
  const save = (
    endpointUrl = 'https://jev.synthetic.test/v1/decisions',
    token = 'synthetic-jev-token',
  ) =>
    store.put(context, {
      enabled: true,
      endpointUrl,
      token,
      model: 'synthetic-model',
      timeoutMs: 1500,
      defaultSharePrompt: false,
    });
  return {
    db,
    connection,
    config,
    sources,
    encrypted,
    store,
    save,
    closes: () => closes,
    close: async () => {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('encrypted bindings expose only approved provider references and no DB writes', async () => {
  const f = await fixture();
  try {
    const before = await f.db.query(
      'SELECT * FROM provider_credential_envelopes ORDER BY credential_ref',
    );
    const bindings = await createPostgresLiveGatewayBindings({ ...f.sources, config: f.config });
    assert.equal(bindings.bindingKey.id, 'live-v1');
    assert.deepEqual(bindings.bindingKey.key, Buffer.from('42'.repeat(32), 'hex'));
    assert.equal(await bindings.resolveSecret('provider:openai'), 'synthetic-provider-secret');
    assert.equal(await bindings.resolveSecret('binding:live-v1'), undefined);
    assert.equal(await bindings.resolveSecret('provider:unapproved'), undefined);
    assert.equal(await bindings.loadJevChoice(new AbortController().signal), undefined);
    assert.deepEqual(
      await f.db.query('SELECT * FROM provider_credential_envelopes ORDER BY credential_ref'),
      before,
    );
    await assert.rejects(
      bindings.runtimeModelCatalog.listPublishedModels(),
      /Owned runtime unavailable/,
    );
  } finally {
    await f.close();
  }
});

test('routing quality enforcement config field is optional boolean and passes through to the self-service runtime', async () => {
  const f = await fixture();
  try {
    const parsed = parseLiveGatewayDatabaseConfig({
      ...f.config,
      selfServiceModels: true,
      routingQualityEnforcementEnabled: true,
    });
    assert.equal(parsed.routingQualityEnforcementEnabled, true);
    assert.equal(
      parseLiveGatewayDatabaseConfig({ ...f.config, selfServiceModels: true })
        .routingQualityEnforcementEnabled,
      undefined,
    );
    assert.equal(
      parseLiveGatewayDatabaseConfig({
        ...f.config,
        selfServiceModels: true,
        routingQualityEnforcementEnabled: false,
      }).routingQualityEnforcementEnabled,
      false,
    );
    for (const invalid of ['true', 1, null]) {
      assert.throws(
        () =>
          parseLiveGatewayDatabaseConfig({
            ...f.config,
            selfServiceModels: true,
            routingQualityEnforcementEnabled: invalid,
          }),
        /Live gateway bindings unavailable/,
      );
    }
    const enabledBindings = await createPostgresLiveGatewayBindings({
      ...f.sources,
      config: {
        ...f.config,
        selfServiceModels: true,
        routingQualityEnforcementEnabled: true,
      },
    });
    assert.ok(enabledBindings.selfServiceRuntime);
    enabledBindings.bindingKey.key.fill(0);
    const disabledBindings = await createPostgresLiveGatewayBindings({
      ...f.sources,
      config: { ...f.config, selfServiceModels: true },
    });
    assert.ok(disabledBindings.selfServiceRuntime);
    disabledBindings.bindingKey.key.fill(0);
  } finally {
    await f.close();
  }
});

test('empty provider allowlist starts with encrypted binding custody and still requires Jev metadata', async () => {
  const f = await fixture();
  try {
    const config = { ...f.config, providerCredentialRefs: [] };
    const before = await f.db.query('SELECT * FROM management_jev_config');
    const bindings = await createPostgresLiveGatewayBindings({ ...f.sources, config });
    try {
      assert.equal(await bindings.resolveSecret('provider:openai'), undefined);
      assert.equal(await bindings.resolveSecret('binding:live-v1'), undefined);
      assert.equal(await bindings.loadJevChoice(new AbortController().signal), undefined);
      assert.deepEqual(await f.db.query('SELECT * FROM management_jev_config'), before);
    } finally {
      bindings.bindingKey.key.fill(0);
    }
    await f.db.exec(
      "DELETE FROM provider_credential_envelopes WHERE credential_ref='binding:live-v1'",
    );
    await assert.rejects(
      createPostgresLiveGatewayBindings({ ...f.sources, config }),
      /Live gateway bindings unavailable/,
    );
    await f.encrypted.put('binding:live-v1', 'wk1', '42'.repeat(32));
    await f.db.exec('DROP TABLE management_jev_config');
    await assert.rejects(
      createPostgresLiveGatewayBindings({ ...f.sources, config }),
      /Live gateway bindings unavailable/,
    );
  } finally {
    await f.close();
  }
});

test('binding config, missing key, corrupt ciphertext and disabled accounts fail closed', async () => {
  const f = await fixture();
  try {
    for (const config of [
      { ...f.config, bindingKey: { id: 'bad id', credentialRef: 'binding:live-v1' } },
      { ...f.config, bindingKey: { id: 'live-v1', credentialRef: 'missing' } },
      { ...f.config, providerCredentialRefs: ['binding:live-v1'] },
      { ...f.config, providerCredentialRefs: [''] },
      { ...f.config, wrappingKeyFile: 'relative.json' },
    ])
      await assert.rejects(
        createPostgresLiveGatewayBindings({ ...f.sources, config }),
        /Live gateway bindings unavailable/,
      );
    await f.encrypted.put('binding:live-v1', 'wk1', 'invalid');
    await assert.rejects(
      createPostgresLiveGatewayBindings({ ...f.sources, config: f.config }),
      /Live gateway bindings unavailable/,
    );
    await f.encrypted.put('binding:live-v1', 'wk1', '00'.repeat(32));
    await assert.rejects(
      createPostgresLiveGatewayBindings({ ...f.sources, config: f.config }),
      /Live gateway bindings unavailable/,
    );
    await f.encrypted.put('binding:live-v1', 'wk1', '42'.repeat(32));
    const bindings = await createPostgresLiveGatewayBindings({ ...f.sources, config: f.config });
    await f.db.exec(
      'CREATE TABLE management_provider_accounts (credential_ref text PRIMARY KEY, enabled boolean)',
    );
    await f.db.query('INSERT INTO management_provider_accounts VALUES ($1,false)', [
      'provider:openai',
    ]);
    assert.equal(await bindings.resolveSecret('provider:openai'), undefined);
    await f.db.exec(
      "UPDATE provider_credential_envelopes SET envelope = '{}'::jsonb WHERE credential_ref = 'binding:live-v1'",
    );
    await assert.rejects(
      createPostgresLiveGatewayBindings({ ...f.sources, config: f.config }),
      /Live gateway bindings unavailable/,
    );
  } finally {
    await f.close();
  }
});

test('latest DB Jev settings and token rotation invalidate old clients without env fallback', async () => {
  const f = await fixture();
  try {
    await f.save();
    const bindings = await createPostgresLiveGatewayBindings({ ...f.sources, config: f.config });
    const signal = new AbortController().signal;
    const first = await bindings.loadJevChoice(signal);
    assert.equal(first?.origin, 'https://jev.synthetic.test');
    assert.equal(await first?.resolveToken?.(), 'synthetic-jev-token');
    await f.save('https://next.synthetic.test/v1/decisions', 'rotated-token');
    assert.equal(await first?.resolveToken?.(), undefined);
    const next = await bindings.loadJevChoice(signal);
    assert.equal(next?.origin, 'https://next.synthetic.test');
    assert.equal(await next?.resolveToken?.(), 'rotated-token');
    await f.store.put(context, {
      enabled: false,
      endpointUrl: 'https://next.synthetic.test/v1/decisions',
      model: null,
      timeoutMs: 1500,
      defaultSharePrompt: false,
    });
    assert.equal(await next?.resolveToken?.(), undefined);
    assert.equal(await bindings.loadJevChoice(signal), undefined);
    const aborted = AbortSignal.abort();
    await assert.rejects(bindings.loadJevChoice(aborted), /Live gateway bindings unavailable/);
    await f.db.exec('DROP TABLE management_jev_config');
    await assert.rejects(bindings.loadJevChoice(signal), /Live gateway bindings unavailable/);
  } finally {
    await f.close();
  }
});

test('Jev token fencing works with SELECT-only credential/configuration privileges', async () => {
  const f = await fixture();
  try {
    await f.save();
    await f.db.exec(`CREATE ROLE live_jev_reader;
      GRANT SELECT ON management_jev_config, provider_credential_envelopes TO live_jev_reader;`);
    const connection: PostgresConnection = {
      ...f.connection,
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          await tx.exec('SET LOCAL ROLE live_jev_reader');
          return callback(tx);
        }),
    };
    const bindings = await createPostgresLiveGatewayBindings({
      ...f.sources,
      connection,
      config: f.config,
    });
    const choice = await bindings.loadJevChoice(new AbortController().signal);
    assert.equal(await choice?.resolveToken?.(), 'synthetic-jev-token');
  } finally {
    await f.close();
  }
});

test('database-owned startup binds before listening and closes on binding failure', async () => {
  const f = await fixture();
  try {
    const ports = {
      ...f.sources,
      databaseBindings: f.config,
      openConnection: () => f.connection,
      host: '127.0.0.1',
      port: 0,
      newRequestId: () => 'synthetic-request',
      resolveEvidence: async () => undefined,
    };
    let invalidOpens = 0;
    await assert.rejects(
      startPostgresDatabaseOwnedRoutingGateway({
        ...ports,
        databaseBindings: { ...f.config, providerCredentialRefs: [''] },
        openConnection: () => {
          invalidOpens++;
          return f.connection;
        },
      }),
      /Gateway startup unavailable/,
    );
    assert.equal(invalidOpens, 0);
    const runtime = await startPostgresDatabaseOwnedRoutingGateway(ports);
    try {
      const response = await fetch(`http://127.0.0.1:${runtime.address.port}/v1/models`);
      assert.equal(response.status, 401);
    } finally {
      await runtime.close();
    }
    assert.equal(f.closes(), 1);
    await f.db.exec(
      "DELETE FROM provider_credential_envelopes WHERE credential_ref = 'binding:live-v1'",
    );
    await assert.rejects(
      startPostgresDatabaseOwnedRoutingGateway(ports),
      /Gateway startup unavailable/,
    );
    assert.equal(f.closes(), 2);
  } finally {
    await f.close();
  }
});

test('npm start explicitly selects database-owned composition and rejects bypass ports', async () => {
  const f = await fixture();
  try {
    for (const bypass of [false, true]) {
      const signals = new EventEmitter();
      const reports: string[] = [];
      const exits: number[] = [];
      let starts = 0;
      const expected = {
        openConnection: () => f.connection,
        loadRuntimeApproval: f.sources.loadRuntimeApproval,
        readHealth: f.sources.readHealth,
        resolveEvidence: async () => undefined,
        databaseBindings: f.config,
        ...(bypass ? { resolveSecret: async () => 'must-never-be-used' } : {}),
      };
      await runGatewayService({
        env: {
          IAMROUTER_ROUTING_MODE: 'owned-database',
          IAMROUTER_BOOTSTRAP_MODULE: '/synthetic/bootstrap.ts',
        },
        signals,
        report: (message) => {
          reports.push(message);
          if (message === 'Gateway listening') signals.emit('SIGTERM');
        },
        exit: (code) => {
          exits.push(code);
        },
        loadModule: async () => ({ createDatabaseOwnedGatewayPorts: () => expected }),
        startDatabaseOwned: async (ports) => {
          starts++;
          assert.deepEqual(ports.databaseBindings, f.config);
          assert.equal(ports.host, '127.0.0.1');
          return { close: async () => {} };
        },
      });
      assert.equal(starts, bypass ? 0 : 1);
      assert.deepEqual(exits, [bypass ? 1 : 0]);
      assert.deepEqual(reports, [bypass ? 'Gateway startup unavailable' : 'Gateway listening']);
    }
  } finally {
    await f.close();
  }
});

test('DB-owned native HTTP serves sourceAlias with IAM, TTL, encrypted upstream auth and durable reservations', async () => {
  const f = await fixture();
  let now = 1000;
  let requests = 0;
  let upstreamCalls = 0;
  const provider = {
    id: 'openai',
    kind: 'openai',
    origin: 'https://api.openai.com',
    credentialRef: 'provider:openai',
  };
  const candidate = {
    id: 'approved-source',
    transportProviderId: 'openai',
    providerId: 'openai',
    upstreamModelId: 'gpt-4o-mini',
    providerSlug: null,
    priority: 0,
  };
  const policy = {
    version: 'health-v1',
    mode: 'passive' as const,
    windowMs: 10000,
    freshnessMs: 8000,
    minimumSamples: 1,
    maxSamples: 10,
    maxFailurePermille: 0,
    pollIntervalMs: 1000,
    timeoutMs: 1000,
    backoffBaseMs: 1000,
    backoffMaxMs: 4000,
  };
  const destination = ownedHealthDestination('source', candidate, provider.origin);
  const health = createHealthCollector({ policy, destinations: [destination], now: () => now });
  health.ingest(destination.id, { id: 'initial', observedAt: now, outcome: 'success' });
  const approval = {
    schemaVersion: 1,
    version: 'runtime-v1',
    approvedAt: 900,
    validUntil: 100000,
    registry: {
      version: 'registry-v1',
      providers: [provider],
      mappings: [
        {
          alias: 'source',
          transportProviderId: 'openai',
          providerId: 'openai',
          upstreamModelId: candidate.upstreamModelId,
          providerSlug: null,
          verified: true,
        },
      ],
    },
    healthPolicy: policy,
    limitPolicyVersion: 'limit-v1',
    executionLeaseMs: 20000,
    providerTimeoutMs: 5000,
    entries: [
      {
        candidateId: candidate.id,
        alias: 'source',
        transportProviderId: 'openai',
        providerId: 'openai',
        upstreamModelId: candidate.upstreamModelId,
        providerSlug: null,
        origin: provider.origin,
        registryVersion: 'registry-v1',
        capability: 'nonstream-text-v1',
        maxInputBytes: 65536,
        maxMessages: 32,
        defaultOutputTokens: 128,
        maxOutputTokens: 1024,
        liability: '1.00',
        currency: 'USD',
        attestationId: 'synthetic-attestation',
        validUntil: 100000,
      },
    ],
  };
  const runtime = await startPostgresDatabaseOwnedRoutingGateway({
    openConnection: () => f.connection,
    now: () => now,
    host: '127.0.0.1',
    port: 0,
    newRequestId: () => `live-${++requests}`,
    databaseBindings: f.config,
    loadRuntimeApproval: async () => approval,
    readHealth: (target) => health.evidence(target.id),
    resolveEvidence: async () => undefined,
    fetcher: async (_url, init) => {
      upstreamCalls++;
      assert.equal(
        new Headers(init?.headers).get('authorization'),
        'Bearer synthetic-provider-secret',
      );
      return Response.json({
        id: 'synthetic-response',
        object: 'chat.completion',
        created: 1,
        model: candidate.upstreamModelId,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'synthetic-answer' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      });
    },
  });
  try {
    await f.db.exec(`INSERT INTO iam_principals VALUES ('person','service',true);
      INSERT INTO iam_policies VALUES ('invoke','v1','[{"effect":"Allow","actions":["llm:*"],"resources":["*"]}]');
      INSERT INTO iam_principal_policies VALUES ('person','invoke');
      INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false);`);
    await f.db.query(
      `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
      VALUES(1,$1::jsonb,'registry-v1',1000,'administrator','[]')`,
      [
        JSON.stringify({
          schemaVersion: 1,
          providers: [provider],
          routes: [
            {
              id: 'named',
              alias: 'named',
              sourceAlias: 'source',
              strategy: 'administrator-priority',
              candidates: [{ ...candidate, id: 'named-candidate' }],
            },
          ],
        }),
      ],
    );
    await f.db.exec(
      'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
    );
    const issued = await createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => now,
    }).issue({
      principalId: 'person',
      actorId: 'administrator',
      requestId: 'issue',
      expiresAt: 60000,
    });
    const url = `http://127.0.0.1:${runtime.address.port}`;
    const headers = { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' };
    const call = () =>
      fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: 'named',
          messages: [{ role: 'user', content: 'synthetic-input' }],
        }),
      });
    const models = await fetch(`${url}/v1/models`, { headers });
    assert.equal(models.status, 200);
    assert.equal((await models.text()).includes('named'), true);
    const response = await call();
    assert.equal(response.status, 200, await response.text());
    assert.equal(upstreamCalls, 1);
    const audit = await f.db.query<{ kind: string }>('SELECT kind FROM gateway_audit_events');
    assert.equal(
      audit.rows.some((row) => row.kind === 'reservation'),
      true,
    );
    await f.db.exec(
      `UPDATE iam_policies SET version='v2', statements='[{"effect":"Allow","actions":["llm:*"],"resources":["*"]},{"effect":"Deny","actions":["llm:InvokeModel"],"resources":["model:source"]}]'`,
    );
    assert.notEqual((await call()).status, 200);
    assert.equal(upstreamCalls, 1);
    await f.db.exec(
      `UPDATE iam_policies SET version='v3', statements='[{"effect":"Allow","actions":["llm:*"],"resources":["*"]}]'`,
    );
    now = 9000;
    assert.notEqual((await call()).status, 200);
    assert.equal(upstreamCalls, 1);
  } finally {
    health.close();
    await runtime.close();
    await f.close();
  }
});

test('Jev token resolution never reads a tampered credential reference', async () => {
  const f = await fixture();
  try {
    await f.save();
    await f.db.query('UPDATE management_jev_config SET credential_ref = $1', ['binding:live-v1']);
    const connection: PostgresConnection = {
      ...f.connection,
      transaction: (callback) =>
        f.connection.transaction((tx) =>
          callback({
            ...tx,
            query: async (sql, params = []) => {
              assert.ok(
                !sql.includes('provider_credential_envelopes'),
                'must reject before envelope access',
              );
              return tx.query(sql, params);
            },
          }),
        ),
    };
    const store = createPostgresBuiltinJevConfigStore({
      connection,
      wrappingKeyFile: f.config.wrappingKeyFile,
      now: () => 1000,
    });
    assert.equal(await store.resolveToken(), undefined);
  } finally {
    await f.close();
  }
});

test('database-owned invalid Jev timeout rejects before opening PostgreSQL', async () => {
  let opens = 0;
  const exits: number[] = [];
  await runGatewayService({
    env: {
      IAMROUTER_ROUTING_MODE: 'owned-database',
      IAMROUTER_BOOTSTRAP_MODULE: '/synthetic/bootstrap.ts',
    },
    signals: new EventEmitter(),
    report: () => {},
    exit: (code) => {
      exits.push(code);
    },
    loadModule: async () => ({
      createDatabaseOwnedGatewayPorts: () => ({
        openConnection: () => {
          opens++;
          throw new Error('must not open');
        },
        loadRuntimeApproval: async () => undefined,
        readHealth: async () => undefined,
        resolveEvidence: async () => undefined,
        databaseBindings: {
          wrappingKeyFile: '/synthetic/keys.json',
          bindingKey: { id: 'live-v1', credentialRef: 'binding:live-v1' },
          providerCredentialRefs: ['provider:openai'],
        },
        jevTimeoutMs: 999999,
      }),
    }),
  });
  assert.equal(opens, 0);
  assert.deepEqual(exits, [1]);
});

test('Jev wrapping buffers are erased after successful and failed reads and writes', async (t) => {
  const f = await fixture();
  const acquired: Buffer[] = [];
  const originalFrom = Buffer.from;
  try {
    t.mock.method(Buffer, 'from', (...args: unknown[]) => {
      const result = Reflect.apply(originalFrom, Buffer, args) as Buffer;
      if (args[0] === key && args[1] === 'hex') acquired.push(result);
      return result;
    });
    await f.save();
    assert.ok(acquired.length > 0);
    assert.ok(acquired.every((bytes) => bytes.every((byte) => byte === 0)));
    acquired.length = 0;
    assert.equal(await f.store.resolveToken(), 'synthetic-jev-token');
    assert.ok(acquired.length > 0);
    assert.ok(acquired.every((bytes) => bytes.every((byte) => byte === 0)));
    acquired.length = 0;
    await f.db.exec(
      "UPDATE provider_credential_envelopes SET envelope = jsonb_set(envelope, '{wrappedKey,tag}', to_jsonb(repeat('0', 32))) WHERE credential_ref = 'jev-routing:default'",
    );
    await assert.rejects(f.store.resolveToken(), /Provider credential unavailable/);
    assert.ok(acquired.length > 0);
    assert.ok(acquired.every((bytes) => bytes.every((byte) => byte === 0)));
    acquired.length = 0;
    await f.db.exec('DROP TABLE provider_credential_envelopes');
    await assert.rejects(f.save(), /Provider credential unavailable/);
    assert.ok(acquired.length > 0);
    assert.ok(acquired.every((bytes) => bytes.every((byte) => byte === 0)));
  } finally {
    t.mock.restoreAll();
    await f.close();
  }
});
