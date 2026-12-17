import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createPostgresConnection } from '../src/storage/postgres-connection.ts';
import {
  createDurableReservations,
  type ReservationInput,
} from '../src/usage/durable-reservations.ts';
import {
  parseReservationPolicyConfiguration,
  ReservationPolicyConfigurationUnavailable,
} from '../src/usage/reservation-policy-configuration.ts';

const socket =
  process.env.IAMROUTER_RESERVATION_TEST_SOCKET ?? process.env.OPENGRANTER_RESERVATION_TEST_SOCKET;
const databaseUrl =
  process.env.IAMROUTER_TEST_DATABASE_URL ?? process.env.OPENGRANTER_TEST_DATABASE_URL;
test('validated explicit policies retain durable denial, expiry and unknown exposure on PostgreSQL', {
  skip: !socket && !databaseUrl,
}, async () => {
  if (socket) assert.ok(socket.startsWith('/tmp/'));
  else {
    assert.ok(databaseUrl);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(databaseUrl).hostname));
  }
  const schema = `policy_config_${randomUUID().replaceAll('-', '')}`;
  const options = socket
    ? { host: socket, port: 55438, database: 'postgres', user: process.env.USER }
    : { connectionString: databaseUrl };
  const admin = createPostgresConnection(options);
  await admin.query(`CREATE SCHEMA ${schema}`, []);
  const connection = createPostgresConnection({ ...options, options: `-c search_path=${schema}` });
  let now = 100;
  try {
    for (const name of [
      '001_usage_records.sql',
      '003_gateway_audit.sql',
      '015_durable_reservations.sql',
    ])
      await connection.query(
        await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'),
        [],
      );
    const context = {
      principalId: '人 α/one ',
      version: 'limits/v1',
      currency: 'USD',
      windowMs: 1000,
      now,
    };
    const policy = {
      principalId: context.principalId,
      version: context.version,
      currency: context.currency,
      windowMs: context.windowMs,
      requestLimit: 2,
      budget: '0.0100',
      validUntil: 2000,
      blocked: false,
    };
    // Fixture-only provisioning: the production parser has no SQL or write port.
    const provision = async (value: unknown, principalId: string) => {
      const parsed = parseReservationPolicyConfiguration(value, { ...context, principalId, now });
      await connection.query(
        `INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          parsed.principalId,
          parsed.version,
          parsed.currency,
          parsed.windowMs,
          parsed.requestLimit,
          parsed.budget,
          parsed.validUntil,
          parsed.blocked,
        ],
      );
    };
    await assert.rejects(
      provision({ ...policy, currency: 'EUR' }, policy.principalId),
      ReservationPolicyConfigurationUnavailable,
    );
    assert.deepEqual(
      (await connection.query('SELECT * FROM reservation_principals', [])).rows.length,
      0,
    );
    await provision(policy, policy.principalId);
    await provision({ ...policy, principalId: 'blocked', blocked: true }, 'blocked');
    const service = createDurableReservations({
      connection,
      now: () => now,
      resolveEvidence: async () => undefined,
    });
    const input = (requestId: string): ReservationInput => ({
      requestId,
      principalId: policy.principalId,
      credentialId: 'fixture-token',
      policyVersions: [{ id: 'fixture-policy', version: 'v1' }],
      principalActive: true,
      statements: [
        { effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['model:fixture-chat'] },
        { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:fixture-direct'] },
      ],
      modelAlias: 'fixture-chat',
      routeVersion: 'fixture-route',
      requestBinding: 'fixture-binding',
      expectedPolicyVersion: policy.version,
      expiresAt: now + 300,
      candidates: [
        {
          id: 'fixture',
          providerId: 'fixture-direct',
          transportProviderId: 'fixture-direct',
          upstreamModelId: 'fixture-model',
          liability: '0.0060',
          currency: 'USD',
          attestationId: 'fixture-ceiling',
          validUntil: 2000,
        },
      ],
    });
    assert.equal(
      (await service.reserve({ ...input('blocked-request'), principalId: 'blocked' })).status,
      'denied',
    );
    assert.equal(
      (await service.reserve({ ...input('wrong-version'), expectedPolicyVersion: 'limits/v2' }))
        .status,
      'denied',
    );
    const admitted = await service.reserve(input('first'));
    assert.equal(admitted.status, 'admitted');
    assert.ok(admitted.status === 'admitted');
    const attempt = await service.start(admitted.handle, 'fixture');
    assert.equal((await service.reserve(input('over-budget'))).status, 'denied');
    now = 1100;
    assert.deepEqual(await service.recover(policy.principalId), [attempt]);
    await assert.rejects(service.start(admitted.handle, 'fixture'));
    assert.equal((await service.reserve(input('new-window'))).status, 'denied');
    await assert.rejects(
      service.reconcile(policy.principalId, 'first', attempt, 'missing-evidence'),
    );
    const held = await connection.query(
      'SELECT liability::text, debit FROM routing_reservation_attempts WHERE attempt_id=$1',
      [attempt],
    );
    assert.deepEqual(held.rows, [{ liability: '0.0060', debit: null }]);
    now = 2000;
    assert.throws(
      () => parseReservationPolicyConfiguration(policy, { ...context, now }),
      ReservationPolicyConfigurationUnavailable,
    );
    assert.equal((await service.reserve(input('expired-policy'))).status, 'denied');
    assert.deepEqual(await service.recover(policy.principalId), [attempt]);
    assert.deepEqual(
      (
        await connection.query(
          'SELECT debit FROM routing_reservation_attempts WHERE attempt_id=$1',
          [attempt],
        )
      ).rows,
      [{ debit: null }],
    );
  } finally {
    await connection.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`, []);
    await admin.close();
  }
});
