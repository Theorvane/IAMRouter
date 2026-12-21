import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  createPostgresLiveHealth,
  createPostgresRuntimeApprovalLoader,
  createPostgresSettlementResolver,
} from '../src/gateway/live-gateway-authorities.ts';
import { ownedHealthDestination } from '../src/gateway/owned-runtime-approval.ts';
import { createPostgresOwnedModelCatalog } from '../src/gateway/postgres-owned-model-catalog.ts';
import { createPostgresIdentitySnapshotStore } from '../src/identity/postgres-snapshots.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import {
  createDurableReservations,
  type ReservationInput,
} from '../src/usage/durable-reservations.ts';
import { buildUsageRecord } from '../src/usage/record-usage.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';

const policy = {
  version: 'health-v1',
  mode: 'status' as const,
  windowMs: 1000,
  freshnessMs: 100,
  minimumSamples: 1,
  maxSamples: 10,
  maxFailurePermille: 0,
  pollIntervalMs: 10,
  timeoutMs: 1000,
  backoffBaseMs: 10,
  backoffMaxMs: 100,
};
const provider = {
  id: 'direct',
  kind: 'openai',
  origin: 'https://api.openai.com',
  credentialRef: 'secret:direct',
};
const candidate = {
  id: 'original-slot',
  transportProviderId: 'direct',
  providerId: 'direct',
  upstreamModelId: 'gpt-fixture',
  providerSlug: null,
  priority: 0,
};
const destination = ownedHealthDestination('source', candidate, provider.origin);
const configuration = {
  schemaVersion: 1,
  providers: [provider],
  routes: [
    {
      id: 'named',
      alias: 'named',
      sourceAlias: 'source',
      strategy: 'administrator-priority',
      candidates: [{ ...candidate, id: 'named-slot' }],
    },
  ],
};
const approval = {
  schemaVersion: 1,
  version: 'runtime-v1',
  approvedAt: 900,
  validUntil: 2000,
  registry: {
    version: 'registry-v1',
    providers: [provider],
    mappings: [
      {
        alias: 'source',
        transportProviderId: 'direct',
        providerId: 'direct',
        upstreamModelId: 'gpt-fixture',
        providerSlug: null,
        verified: true,
      },
    ],
  },
  healthPolicy: policy,
  limitPolicyVersion: 'limit-v1',
  executionLeaseMs: 100,
  providerTimeoutMs: 50,
  entries: [
    {
      candidateId: candidate.id,
      alias: 'source',
      transportProviderId: 'direct',
      providerId: 'direct',
      upstreamModelId: 'gpt-fixture',
      providerSlug: null,
      origin: provider.origin,
      registryVersion: 'registry-v1',
      capability: 'nonstream-text-v1',
      maxInputBytes: 4096,
      maxMessages: 8,
      defaultOutputTokens: 16,
      maxOutputTokens: 32,
      liability: '2',
      currency: 'USD',
      attestationId: 'bound',
      validUntil: 2000,
    },
  ],
};
const allow = [{ effect: 'Allow' as const, actions: ['llm:*'], resources: ['*'] }];

async function fixture() {
  const db = await openMigrationTestDatabase();
  let time = 1000,
    fail = false,
    auditFail = false;
  let afterAudit = () => {};
  const connection = {
    transaction: <T>(
      callback: (
        tx: import('../src/storage/postgres-migrations.ts').MigrationTransaction,
      ) => Promise<T>,
    ) =>
      db.transaction((tx) =>
        callback({
          exec: tx.exec,
          query: async (sql, params) => {
            if (fail || (auditFail && sql.includes('INSERT INTO live_gateway_authority_audit')))
              throw new Error('PRIVATE failure');
            const result = await tx.query(sql, params);
            if (sql.includes('INSERT INTO live_gateway_authority_audit')) afterAudit();
            return result;
          },
        }),
      ),
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, params)),
  };
  await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), () => time);
  await db.exec(
    await readFile(
      new URL('../contracts/sql/live-gateway-authorities.sql', import.meta.url),
      'utf8',
    ),
  );
  await db.exec(
    "INSERT INTO iam_principals VALUES ('person','service',true); INSERT INTO iam_policies VALUES ('invoke','v1','[]'); INSERT INTO iam_principal_policies VALUES ('person','invoke'); INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false)",
  );
  await connection.query('UPDATE iam_policies SET statements=$1::jsonb', [JSON.stringify(allow)]);
  const identity = await createPostgresIdentitySnapshotStore(connection).loadSnapshot('person');
  await connection.query('INSERT INTO live_gateway_runtime_approvals VALUES ($1,$2,$3,$4)', [
    'person',
    'approved',
    JSON.stringify(identity),
    JSON.stringify(approval),
  ]);
  await connection.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions) VALUES (1,$1,'registry-v1',900,'person','[]')`,
    [JSON.stringify(configuration)],
  );
  await db.exec('UPDATE owned_configuration_publication SET revision_id=1,generation=1');
  const now = () => time;
  const loadRuntimeApproval = createPostgresRuntimeApprovalLoader({ connection, now, ttlMs: 500 });
  const health = createPostgresLiveHealth({ connection, now, policy, destinations: [destination] });
  const catalog = createPostgresOwnedModelCatalog({
    connection,
    now,
    loadRuntimeApproval,
    readHealth: health.readHealth,
  });
  const resolveEvidence = createPostgresSettlementResolver({
    connection,
    now,
    ttlMs: 500,
    authorities: ['billing'],
  });
  return {
    db,
    connection,
    now,
    health,
    catalog,
    loadRuntimeApproval,
    resolveEvidence,
    time(value: number) {
      time = value;
    },
    fail(value: boolean) {
      fail = value;
    },
    auditFail(value: boolean) {
      auditFail = value;
    },
    afterAudit(value: () => void) {
      afterAudit = value;
    },
    async status(observedAt = time, state = 'operational', target = destination) {
      await connection.query(
        'INSERT INTO live_gateway_health_status VALUES ($1,$2,$3,$4,$5) ON CONFLICT(destination_id) DO UPDATE SET destination=$2,policy_version=$3,observed_at_ms=$4,state=$5',
        [destination.id, JSON.stringify(target), policy.version, observedAt, state],
      );
    },
    async close() {
      health.close();
      await db.close();
    },
  };
}

test('approved snapshot and live health preserve exact sourceAlias and source candidate through catalog', async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.loadRuntimeApproval('person'), approval);
    await assert.rejects(f.loadRuntimeApproval('other'), /unavailable/);
    assert.deepEqual(
      await f.catalog.listPublishedModels({ id: 'person', active: true, statements: allow }),
      [],
    );
    await f.status();
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).healthy, true);
    const models = await f.catalog.listPublishedModels({
      id: 'person',
      active: true,
      statements: allow,
    });
    assert.equal(models[0]?.alias, 'named');
    assert.equal(models[0]?.routes[0]?.candidates?.[0]?.id, 'named-slot');
    for (const field of [
      'alias',
      'candidateId',
      'providerId',
      'transportProviderId',
      'upstreamModelId',
      'origin',
    ]) {
      const changed = structuredClone(approval);
      assert.ok(changed.entries[0]);
      Reflect.set(changed.entries[0], field, 'drift');
      await f.connection.query('UPDATE live_gateway_runtime_approvals SET approval=$1', [
        JSON.stringify(changed),
      ]);
      const outcome = await f.catalog
        .listPublishedModels({ id: 'person', active: true, statements: allow })
        .catch(() => []);
      assert.deepEqual(outcome, [], field);
    }
  } finally {
    await f.close();
  }
});

test('snapshot expiry, current IAM drift and Deny, administrative denial, outages and audit failure close authority', async () => {
  const f = await fixture();
  try {
    f.time(1400);
    await assert.rejects(f.loadRuntimeApproval('person'));
    f.time(2000);
    await assert.rejects(f.loadRuntimeApproval('person'));
    f.time(1000);
    await f.connection.query("UPDATE live_gateway_runtime_approvals SET decision='denied'", []);
    await assert.rejects(f.loadRuntimeApproval('person'));
    await f.connection.query("UPDATE live_gateway_runtime_approvals SET decision='approved'", []);
    const deny = [
      ...allow,
      { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:direct'] },
    ];
    await f.connection.query('UPDATE iam_policies SET statements=$1', [JSON.stringify(deny)]);
    await assert.rejects(f.loadRuntimeApproval('person'));
    const identity = await createPostgresIdentitySnapshotStore(f.connection).loadSnapshot('person');
    await f.connection.query('UPDATE live_gateway_runtime_approvals SET identity=$1', [
      JSON.stringify(identity),
    ]);
    await assert.rejects(f.loadRuntimeApproval('person'));
    await f.connection.query('UPDATE iam_policies SET statements=$1', [JSON.stringify(allow)]);
    const original = await createPostgresIdentitySnapshotStore(f.connection).loadSnapshot('person');
    await f.connection.query('UPDATE live_gateway_runtime_approvals SET identity=$1', [
      JSON.stringify(original),
    ]);
    f.auditFail(true);
    await assert.rejects(f.loadRuntimeApproval('person'), /unavailable/);
    f.auditFail(false);
    f.fail(true);
    await assert.rejects(f.loadRuntimeApproval('person'), /unavailable/);
  } finally {
    await f.close();
  }
});

test('authority expiry while mandatory audit awaits never releases a snapshot', async () => {
  const f = await fixture();
  try {
    f.afterAudit(() => f.time(2000));
    await assert.rejects(f.loadRuntimeApproval('person'), /unavailable/);
  } finally {
    await f.close();
  }
});

test('collector close cancels a pending source and ignores its late healthy result', async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const health = createPostgresLiveHealth({
    now: () => 1000,
    policy,
    destinations: [destination],
    connection: {
      transaction: async (callback) =>
        callback({
          exec: async () => {},
          query: async () => {
            started?.();
            await pending;
            return {
              rows: [
                {
                  destination,
                  policy_version: policy.version,
                  observed_at_ms: '1000',
                  state: 'operational',
                },
              ],
            };
          },
        }),
    },
  });
  const collection = health.collect();
  await ready;
  health.close();
  await collection;
  assert.equal(health.readHealth(destination).reason, 'closed');
  release?.();
  await pending;
  assert.equal(health.readHealth(destination).healthy, false);
});

test('health source retains timestamps, rejects stale, missing, future, drift and outage; lifecycle aborts and closes', async () => {
  const f = await fixture();
  try {
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).healthy, false);
    await f.status(1000);
    f.time(1010);
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).statusObservedAt, 1000);
    f.time(1100);
    assert.equal(f.health.readHealth(destination).healthy, false);
    await f.status(1200);
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).healthy, false);
    f.time(1110);
    await f.status(1110, 'operational', { ...destination, providerId: 'other' });
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).healthy, false);
    assert.throws(() => f.health.readHealth({ ...destination, upstreamModelId: 'other' }));
    f.time(1130);
    await f.status();
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).healthy, true);
    f.time(1140);
    f.fail(true);
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).healthy, false);
    f.fail(false);
    const controller = new AbortController();
    const running = f.health.run(controller.signal);
    controller.abort();
    await running;
    assert.equal(f.health.readHealth(destination).reason, 'closed');
    f.health.close();
    f.health.close();
    await f.health.collect();
    assert.equal(f.health.readHealth(destination).reason, 'closed');
  } finally {
    await f.close();
  }
});

test('independent settlement matches durable scope, rejects estimates/unresolved/drift/expiry/denial/audit failure and pins replay', async () => {
  const f = await fixture();
  try {
    const service = createDurableReservations({
      connection: f.connection,
      now: f.now,
      resolveEvidence: f.resolveEvidence,
    });
    const input: ReservationInput = {
      requestId: 'request',
      principalId: 'person',
      credentialId: 'token',
      policyVersions: [],
      principalActive: true,
      statements: allow,
      modelAlias: 'named',
      routeVersion: 'route-v1',
      requestBinding: 'binding',
      expiresAt: 1100,
      candidates: [
        {
          id: 'named-slot',
          providerId: 'direct',
          transportProviderId: 'direct',
          upstreamModelId: 'gpt-fixture',
          liability: '2',
          currency: 'USD',
          attestationId: 'bound',
          validUntil: 2000,
        },
      ],
    };
    const admitted = await service.reserve(input);
    assert.equal(admitted.status, 'admitted');
    if (admitted.status !== 'admitted') throw new Error('not admitted');
    const attemptId = await service.start(admitted.handle, 'named-slot');
    await service.handoff(
      'person',
      'request',
      buildUsageRecord({
        requestId: 'request',
        attemptId,
        principalId: 'person',
        credentialId: 'token',
        policyVersions: [],
        modelAlias: 'named',
        routeKind: 'managed',
        upstreamModelId: 'gpt-fixture',
        selectedCandidateId: 'named-slot',
        occurredAt: 1000,
        latencyMs: null,
        outcome: 'unknown',
        possiblyBilled: true,
        possibleDuplicate: false,
      }),
    );
    await service.complete(admitted.handle);
    const evidence = {
      evidenceId: 'evidence',
      receiptId: 'receipt',
      authority: 'billing',
      source: 'provider-billed',
      final: true,
      decision: 'approved',
      observedAt: 1000,
      validUntil: 1500,
      attemptId,
      principalId: 'person',
      requestId: 'request',
      requestBinding: 'binding',
      modelAlias: 'named',
      routeVersion: 'route-v1',
      candidateId: 'named-slot',
      providerId: 'direct',
      transportProviderId: 'direct',
      upstreamModelId: 'gpt-fixture',
      amount: '1.25',
      currency: 'USD',
    };
    const save = (value: unknown) =>
      f.connection.query(
        'INSERT INTO live_gateway_settlement_evidence VALUES ($1,$2) ON CONFLICT(evidence_id) DO UPDATE SET evidence=$2',
        ['evidence', JSON.stringify(value)],
      );
    await assert.rejects(service.reconcile('person', 'request', attemptId, 'evidence'));
    for (const [field, value] of [
      ['source', 'estimated'],
      ['final', false],
      ['decision', 'denied'],
      ['authority', 'other'],
      ['validUntil', 1000],
      ['observedAt', 1001],
      ['candidateId', 'other'],
      ['providerId', 'other'],
      ['transportProviderId', 'other'],
      ['upstreamModelId', 'other'],
      ['requestBinding', 'other'],
      ['routeVersion', 'other'],
      ['modelAlias', 'source'],
      ['currency', 'EUR'],
      ['attemptId', 'other'],
    ]) {
      await save({ ...evidence, [String(field)]: value });
      await assert.rejects(service.reconcile('person', 'request', attemptId, 'evidence'));
    }
    await save(evidence);
    f.auditFail(true);
    await assert.rejects(service.reconcile('person', 'request', attemptId, 'evidence'));
    assert.deepEqual(
      (await f.connection.query('SELECT * FROM live_gateway_settlement_resolutions', [])).rows,
      [],
    );
    f.auditFail(false);
    f.fail(true);
    await assert.rejects(f.resolveEvidence('evidence'));
    f.fail(false);
    await service.reconcile('person', 'request', attemptId, 'evidence');
    await service.reconcile('person', 'request', attemptId, 'evidence');
    const restarted = createPostgresSettlementResolver({
      connection: f.connection,
      now: f.now,
      ttlMs: 500,
      authorities: ['billing'],
    });
    assert.deepEqual(await restarted('evidence'), {
      attemptId,
      amount: '1.25',
      currency: 'USD',
      authority: 'billing',
    });
    await save({ ...evidence, amount: '0' });
    await assert.rejects(f.resolveEvidence('evidence'));
    await f.connection.query('INSERT INTO live_gateway_settlement_evidence VALUES ($1,$2)', [
      'replay',
      JSON.stringify({ ...evidence, evidenceId: 'replay' }),
    ]);
    await assert.rejects(f.resolveEvidence('replay'));
    const next = await service.reserve({ ...input, requestId: 'request2' });
    assert.equal(next.status, 'admitted');
    if (next.status !== 'admitted') throw new Error('not admitted');
    const attempt2 = await service.start(next.handle, 'named-slot');
    await f.connection.query('INSERT INTO live_gateway_settlement_evidence VALUES ($1,$2)', [
      'receipt-replay',
      JSON.stringify({
        ...evidence,
        evidenceId: 'receipt-replay',
        requestId: 'request2',
        attemptId: attempt2,
      }),
    ]);
    await assert.rejects(restarted('receipt-replay'));
    await service.complete(next.handle);
    const result = await f.connection.query(
      "SELECT debit::text FROM routing_reservation_attempts WHERE request_id='request'",
      [],
    );
    assert.equal((result.rows[0] as { debit: string }).debit, '1.25');
  } finally {
    await f.close();
  }
});
