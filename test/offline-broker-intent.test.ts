import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  captureOfflineRequest,
  createOfflineBroker,
  createSyntheticDestination,
} from '../src/broker/offline-operation.ts';
import { digest } from '../src/gateway/owned-runtime-approval.ts';
import type { MigrationConnection } from '../src/storage/postgres-migrations.ts';

const route = {
  id: 'synthetic-route',
  version: 'v1',
  model: 'synthetic-model',
  transportProvider: 'synthetic-transport',
  inferenceProvider: 'synthetic-provider',
  region: 'synthetic-region',
  account: 'synthetic-account',
};
const request = {
  version: 1,
  operation: 'synthetic-text',
  routeId: route.id,
  text: 'synthetic prompt',
  maxOutputTokens: 4,
};
function policy() {
  return {
    enabled: true,
    epoch: 'e1',
    route,
    validUntil: 200,
    subject: 'synthetic-operator',
    principals: [
      { id: 'synthetic-vm', cohort: 'synthetic-allocation', active: true },
      { id: 'synthetic-stolen', cohort: 'synthetic-allocation', active: true },
    ],
    revokedIdentities: [],
    revokedIntents: [],
    statements: [{ effect: 'Allow', actions: ['broker:Execute'], resources: ['*'] }],
    bounds: {
      maxInputBytes: 1024,
      maxTextBytes: 256,
      maxOutputTokens: 8,
      maxIntentSeconds: 30,
      maxConcurrent: 2,
      maxPrincipalRequests: 3,
      maxCohortRequests: 3,
      maxGlobalRequests: 4,
      maxPrincipalTokens: 1000,
      maxCohortTokens: 1000,
      maxGlobalTokens: 2000,
      maxPrincipalBytes: 3000,
      maxCohortBytes: 3000,
      maxGlobalBytes: 4000,
      liabilityUnits: 2,
      maxPrincipalLiability: 6,
      maxCohortLiability: 6,
      maxGlobalLiability: 8,
    },
  };
}
async function fixture(directory?: string) {
  const db = new PGlite(directory);
  if (!directory)
    await db.exec(
      await readFile(new URL('../contracts/sql/offline-broker.sql', import.meta.url), 'utf8'),
    );
  const identity = await generateKeyPair('EdDSA');
  const intent = await generateKeyPair('EdDSA');
  let now = 100;
  const destination = createSyntheticDestination();
  const connection: MigrationConnection = {
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
  const options = {
    connection,
    identityKeys: { keys: [{ ...(await exportJWK(identity.publicKey)), kid: 'identity' }] },
    intentKeys: { keys: [{ ...(await exportJWK(intent.publicKey)), kid: 'intent' }] },
    now: () => now,
    destination,
  };
  const broker = createOfflineBroker(options);
  async function tokens(
    nonce = 'synthetic-nonce',
    principal = 'synthetic-vm',
    changes = {},
    body: unknown = request,
    approvedPolicy: unknown = policy(),
  ) {
    const captured = captureOfflineRequest(body);
    const identityToken = await new SignJWT({ epoch: 'e1' })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'identity', typ: 'offline-identity+jwt' })
      .setIssuer('urn:synthetic:identity')
      .setAudience('urn:synthetic:broker')
      .setSubject(principal)
      .setJti(`identity-${principal}`)
      .setIssuedAt(90)
      .setExpirationTime(130)
      .sign(identity.privateKey);
    const intentToken = await new SignJWT({
      principal,
      epoch: 'e1',
      routeDigest: digest(route),
      requestDigest: captured.digest,
      policyDigest: digest(approvedPolicy),
      iss: 'urn:synthetic:intent',
      aud: 'urn:synthetic:broker',
      sub: 'synthetic-operator',
      jti: nonce,
      iat: 95,
      exp: 120,
      ...changes,
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'intent', typ: 'offline-intent+jwt' })
      .sign(intent.privateKey);
    return { identityToken, intentToken, wire: captured.wire };
  }
  const setPolicy = async (value: unknown = policy()) => {
    await db.query('UPDATE offline_broker_state SET policy = $1', [JSON.stringify(value)]);
  };
  return {
    db,
    broker,
    tokens,
    setPolicy,
    destination,
    options,
    setNow: (value: number) => {
      now = value;
    },
  };
}

test('offline broker requires independent exact one-use intent; stolen exact intent spends only once', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.broker.execute(await f.tokens())).status, 503);
    await f.setPolicy();
    const input = await f.tokens();
    assert.deepEqual(await f.broker.execute(input), { status: 200, outcome: 'synthetic-complete' });
    assert.equal((await f.broker.execute(input)).status, 403);
    assert.equal(f.destination.contacts(), 1);
    const rows = await f.db.query<{ action: string }>(
      'SELECT * FROM offline_broker_audit ORDER BY sequence',
    );
    assert.deepEqual(
      rows.rows.map((row) => row.action),
      ['admitted', 'contact-intent', 'completed', 'denied'],
    );
    assert.equal((rows.rows[0] as unknown as { principal: string }).principal, 'synthetic-vm');
    assert.equal((rows.rows[0] as unknown as { route_version: string }).route_version, 'v1');
    assert.doesNotMatch(
      JSON.stringify(rows.rows),
      /synthetic prompt|dummy-provider-key|requestDigest|routeDigest/,
    );
  } finally {
    await f.db.close();
  }
});

test('concurrent replicas consume nonce once and share cohort bounds across stolen identities', async () => {
  const f = await fixture();
  try {
    await f.setPolicy();
    const second = createOfflineBroker(f.options);
    const input = await f.tokens();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, n) => (n % 2 ? second : f.broker).execute(input)),
    );
    assert.equal(results.filter((result) => result.status === 200).length, 1);
    for (const n of [2, 3])
      assert.equal(
        (await second.execute(await f.tokens(`synthetic-${n}`, 'synthetic-stolen'))).status,
        200,
      );
    assert.equal(
      (await second.execute(await f.tokens('synthetic-4', 'synthetic-stolen'))).status,
      403,
    );
    assert.equal(f.destination.contacts(), 3);
  } finally {
    await f.db.close();
  }
});

test('missing, forged, substituted, ambiguous, expired and denied requests make zero contact', async () => {
  const f = await fixture();
  try {
    await f.setPolicy();
    const original = await f.tokens();
    const cases = [
      { ...original, intentToken: '' },
      { ...original, identityToken: '' },
      { ...original, intentToken: original.identityToken },
      { ...original, intentToken: `${original.intentToken.slice(0, -10)}forged` },
      { ...original, wire: captureOfflineRequest({ ...request, text: 'substituted' }).wire },
      { ...original, wire: Buffer.from('{"version":1,"version":1}') },
      { ...original, wire: Buffer.from([0xff]) },
      ...(await Promise.all(
        [
          { principal: 'synthetic-stolen' },
          { epoch: 'e2' },
          { routeDigest: digest({ ...route, region: 'elsewhere' }) },
          { requestDigest: 'bad' },
          { sub: 'wrong' },
          { iss: 'wrong' },
          { aud: 'wrong' },
          {
            policyDigest: digest({
              ...policy(),
              bounds: { ...policy().bounds, liabilityUnits: 1 },
            }),
          },
          { iat: 101 },
          { exp: 100 },
          { iat: 80, exp: 150 },
        ].map((claims, n) => f.tokens(`mismatch-${n}`, 'synthetic-vm', claims)),
      )),
    ];
    for (const input of cases) assert.equal((await f.broker.execute(input)).status, 403);
    f.setNow(120);
    assert.equal((await f.broker.execute(original)).status, 403);
    f.setNow(100);
    const denied = policy();
    denied.statements.push({ effect: 'Deny', actions: ['broker:Execute'], resources: ['*'] });
    await f.setPolicy(denied);
    assert.equal((await f.broker.execute(original)).status, 403);
    await f.setPolicy({ ...policy(), revokedIdentities: ['identity-synthetic-vm'] });
    assert.equal((await f.broker.execute(original)).status, 403);
    await f.setPolicy({ ...policy(), revokedIntents: ['synthetic-nonce'] });
    assert.equal((await f.broker.execute(original)).status, 403);
    await f.setPolicy({ ...policy(), bounds: {} });
    assert.equal((await f.broker.execute(original)).status, 503);
    assert.equal(f.destination.contacts(), 0);
  } finally {
    await f.db.close();
  }
});

test('admission audit failure rolls back nonce and capacity; uncertainty and terminal failure never replay', async () => {
  const f = await fixture();
  try {
    await f.setPolicy();
    await f.db.exec(
      "ALTER TABLE offline_broker_audit ADD CONSTRAINT reject_admission CHECK(action <> 'admitted')",
    );
    const input = await f.tokens();
    assert.equal((await f.broker.execute(input)).status, 503);
    assert.equal(f.destination.contacts(), 0);
    assert.equal((await f.db.query('SELECT * FROM offline_broker_nonces')).rows.length, 0);
    await f.db.exec('ALTER TABLE offline_broker_audit DROP CONSTRAINT reject_admission');
    const uncertain = createSyntheticDestination('uncertain');
    const broker = createOfflineBroker({ ...f.options, destination: uncertain });
    assert.equal((await broker.execute(input)).status, 503);
    assert.equal((await broker.execute(input)).status, 403);
    assert.equal(uncertain.contacts(), 1);
    await f.db.exec(
      "ALTER TABLE offline_broker_audit ADD CONSTRAINT reject_completion CHECK(action <> 'completed')",
    );
    const next = await f.tokens('synthetic-next');
    assert.equal((await f.broker.execute(next)).status, 503);
    assert.equal((await f.broker.execute(next)).status, 403);
    assert.equal(f.destination.contacts(), 1);
    const nonces = await f.db.query<{ state: string }>('SELECT state FROM offline_broker_nonces');
    assert.deepEqual(
      nonces.rows.map((row) => row.state),
      ['started', 'started'],
    );
  } finally {
    await f.db.close();
  }
});

test('durable nonce and retained liability survive broker and database restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'offline-broker-'));
  const first = await fixture();
  try {
    await first.db.close();
    const db = new PGlite(directory);
    await db.exec(
      await readFile(new URL('../contracts/sql/offline-broker.sql', import.meta.url), 'utf8'),
    );
    await db.close();
    const f = await fixture(directory);
    await f.setPolicy();
    const input = await f.tokens();
    assert.equal((await f.broker.execute(input)).status, 200);
    await f.db.close();
    const restarted = new PGlite(directory);
    const connection: MigrationConnection = {
      transaction: (callback) =>
        restarted.transaction((tx) =>
          callback({
            exec: (sql) => tx.exec(sql),
            query: (sql, params) => tx.query(sql, [...params]),
          }),
        ),
    };
    const broker = createOfflineBroker({ ...f.options, connection });
    assert.equal((await broker.execute(input)).status, 403);
    assert.equal(f.destination.contacts(), 1);
    assert.equal(
      (
        await restarted.query<{ liability: number }>(
          'SELECT liability FROM offline_broker_counters WHERE scope = $1',
          ['global'],
        )
      ).rows[0]?.liability,
      2,
    );
    await restarted.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('every mandatory cap fails closed at its boundary without resetting prior counters', async () => {
  const f = await fixture();
  try {
    for (const field of [
      'maxInputBytes',
      'maxTextBytes',
      'maxOutputTokens',
      'maxPrincipalTokens',
      'maxCohortTokens',
      'maxGlobalTokens',
      'maxPrincipalBytes',
      'maxCohortBytes',
      'maxGlobalBytes',
      'maxPrincipalLiability',
      'maxCohortLiability',
      'maxGlobalLiability',
    ] as const) {
      const p = policy();
      p.bounds[field] = 1;
      await f.setPolicy(p);
      assert.equal(
        (await f.broker.execute(await f.tokens(`bound-${field}`, 'synthetic-vm', {}, request, p)))
          .status,
        403,
        field,
      );
    }
    for (const field of Object.keys(policy().bounds)) {
      const p = policy();
      const broken: Record<string, unknown> = { ...p.bounds };
      delete broken[field];
      await f.setPolicy({ ...p, bounds: broken });
      assert.equal((await f.broker.execute(await f.tokens(`missing-${field}`))).status, 503, field);
    }
    await f.setPolicy();
    assert.equal(f.destination.contacts(), 0);
    assert.equal((await f.db.query('SELECT * FROM offline_broker_nonces')).rows.length, 0);
    const exact = { ...request, text: 'x'.repeat(256), maxOutputTokens: 8 };
    assert.equal(
      (await f.broker.execute(await f.tokens('exact', 'synthetic-vm', {}, exact))).status,
      200,
    );
    assert.equal(
      (
        await f.broker.execute(
          await f.tokens('too-large', 'synthetic-vm', {}, { ...exact, text: `${exact.text}x` }),
        )
      ).status,
      403,
    );
  } finally {
    await f.db.close();
  }
});

test('shared concurrent capacity and retained unknown liability stop fresh valid nonces', async () => {
  const f = await fixture();
  try {
    await f.setPolicy();
    const destination = createSyntheticDestination('uncertain');
    const broker = createOfflineBroker({ ...f.options, destination });
    const results = await Promise.all(
      Array.from({ length: 8 }, async (_, n) =>
        broker.execute(
          await f.tokens(`parallel-${n}`, n % 2 ? 'synthetic-stolen' : 'synthetic-vm'),
        ),
      ),
    );
    assert.equal(results.filter((result) => result.status === 503).length, 2);
    assert.equal(results.filter((result) => result.status === 403).length, 6);
    assert.equal(destination.contacts(), 2);
    assert.deepEqual(
      (
        await f.db.query<{ active: number; liability: number }>(
          "SELECT active,liability FROM offline_broker_counters WHERE scope='global'",
        )
      ).rows,
      [{ active: 2, liability: 4 }],
    );
  } finally {
    await f.db.close();
  }
});

test('revocation and expiry are rechecked between durable admission, contact and success', async () => {
  for (const stage of [1, 2]) {
    const f = await fixture();
    try {
      await f.setPolicy();
      let commits = 0;
      const connection: MigrationConnection = {
        transaction: async (callback) => {
          const result = await f.options.connection.transaction(callback);
          commits++;
          if (commits === stage)
            await f.setPolicy({ ...policy(), revokedIntents: ['synthetic-nonce'] });
          return result;
        },
      };
      const broker = createOfflineBroker({ ...f.options, connection });
      assert.equal((await broker.execute(await f.tokens())).status, 403);
      assert.equal(f.destination.contacts(), stage === 1 ? 0 : 1);
      assert.equal((await broker.execute(await f.tokens())).status, 403);
    } finally {
      await f.db.close();
    }
  }
  const f = await fixture();
  try {
    await f.setPolicy();
    let commits = 0;
    const connection: MigrationConnection = {
      transaction: async (callback) => {
        const result = await f.options.connection.transaction(callback);
        if (++commits === 2) f.setNow(120);
        return result;
      },
    };
    assert.equal(
      (await createOfflineBroker({ ...f.options, connection }).execute(await f.tokens())).status,
      403,
    );
    assert.equal(f.destination.contacts(), 0);
  } finally {
    await f.db.close();
  }
});

test('lost commit acknowledgment, missing ledger and denial audit failure never permit contact or replay', async () => {
  const f = await fixture();
  try {
    await f.setPolicy();
    let commits = 0;
    const connection: MigrationConnection = {
      transaction: async (callback) => {
        const result = await f.options.connection.transaction(callback);
        if (++commits === 2) throw new Error('synthetic lost commit acknowledgment');
        return result;
      },
    };
    const input = await f.tokens();
    assert.equal(
      (await createOfflineBroker({ ...f.options, connection }).execute(input)).status,
      503,
    );
    assert.equal((await f.broker.execute(input)).status, 403);
    assert.equal(f.destination.contacts(), 0);
    await f.db.exec(
      "ALTER TABLE offline_broker_audit ADD CONSTRAINT reject_denial CHECK(action <> 'denied') NOT VALID",
    );
    assert.equal((await f.broker.execute(input)).status, 503);
    await f.db.exec('DROP TABLE offline_broker_counters');
    assert.equal((await f.broker.execute(await f.tokens('new'))).status, 503);
    assert.equal(f.destination.contacts(), 0);
  } finally {
    await f.db.close();
  }
});

test('invalid key composition, arbitrary destinations, richer fields and noncanonical input deny', async () => {
  const f = await fixture();
  try {
    await f.setPolicy();
    const input = await f.tokens();
    assert.equal(
      (
        await createOfflineBroker({ ...f.options, intentKeys: f.options.identityKeys }).execute(
          input,
        )
      ).status,
      503,
    );
    assert.equal(
      (await createOfflineBroker({ ...f.options, intentKeys: { keys: [] } }).execute(input)).status,
      503,
    );
    assert.equal(
      (
        await createOfflineBroker({ ...f.options, destination: { contacts: () => 0 } }).execute(
          input,
        )
      ).status,
      503,
    );
    for (const extra of [
      { stream: true },
      { tools: [] },
      { url: 'https://example.invalid' },
      { headers: {} },
      { model: 'other' },
      { maxOutputTokens: 0 },
      { text: '\uD800' },
    ]) {
      assert.throws(() => captureOfflineRequest({ ...request, ...extra }));
      assert.equal(
        (
          await f.broker.execute({
            ...input,
            wire: Buffer.from(JSON.stringify({ ...request, ...extra })),
          })
        ).status,
        403,
      );
    }
    assert.equal(
      (await f.broker.execute({ ...input, wire: Buffer.concat([Buffer.from(' '), input.wire]) }))
        .status,
      403,
    );
    assert.equal(f.destination.contacts(), 0);
  } finally {
    await f.db.close();
  }
});

test('malformed admission audit acknowledgment rolls back reservation and denies contact', async () => {
  const f = await fixture();
  try {
    await f.setPolicy();
    const connection: MigrationConnection = {
      transaction: (callback) =>
        f.options.connection.transaction((tx) =>
          callback({
            exec: tx.exec,
            query: async (sql, params) => {
              const result = await tx.query(sql, params);
              return sql.startsWith('INSERT INTO offline_broker_audit') ? { rows: [{}] } : result;
            },
          }),
        ),
    };
    const broker = createOfflineBroker({ ...f.options, connection });
    assert.equal((await broker.execute(await f.tokens())).status, 503);
    assert.equal(f.destination.contacts(), 0);
    assert.equal((await f.db.query('SELECT * FROM offline_broker_nonces')).rows.length, 0);
  } finally {
    await f.db.close();
  }
});
