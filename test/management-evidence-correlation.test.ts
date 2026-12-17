import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { createPostgresConnection } from '../src/storage/postgres-connection.ts';

interface Sql {
  exec(sql: string): Promise<unknown>;
  query(sql: string, params: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}
const correlation = Object.freeze({
  kind: 'synthetic-envelope-sha256-v1' as const,
  envelopeSha256: 'a'.repeat(64),
  bindingSha256: 'b'.repeat(64),
  signerSha256: 'c'.repeat(64),
});

/** Same public store contract on embedded PostgreSQL and an opt-in disposable native database. */
async function contract(client: Sql) {
  for (const name of ['004_iam_snapshots.sql', '018_builtin_management.sql'])
    await client.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  const store = createBuiltinManagementStore(client);
  const versions = [{ id: 'synthetic-policy', version: 'synthetic-v1' }];
  await store.audit('session', 'allowed', 'synthetic-human', 'old-row', versions);
  await assert.rejects(
    store.audit('session', 'allowed', 'synthetic-human', 'missing-schema', versions, correlation),
  );
  assert.equal(
    (await client.query('SELECT event_id FROM management_auth_audit', [])).rows.length,
    1,
  );
  await client.query(
    await readFile(
      new URL('../migrations/019_management_evidence_correlation.sql', import.meta.url),
      'utf8',
    ),
    [],
  );
  await store.audit('session', 'allowed', 'synthetic-human', 'correlated', versions, correlation);
  await store.audit('session', 'denied', 'synthetic-human', 'legacy-new', versions);
  assert.deepEqual(
    (
      await client.query(
        'SELECT request_id,policy_versions,evidence_correlation FROM management_auth_audit ORDER BY event_id',
        [],
      )
    ).rows,
    [
      { request_id: 'old-row', policy_versions: versions, evidence_correlation: null },
      { request_id: 'correlated', policy_versions: versions, evidence_correlation: correlation },
      { request_id: 'legacy-new', policy_versions: versions, evidence_correlation: null },
    ],
  );
  for (const invalid of [
    {},
    { ...correlation, payload: 'synthetic-prohibited' },
    { ...correlation, envelopeSha256: null },
    { ...correlation, kind: null },
    { ...correlation, signerSha256: 'caller-hash' },
  ]) {
    await assert.rejects(
      client.query(
        "INSERT INTO management_auth_audit(request_id,operation,outcome,evidence_correlation) VALUES ('invalid','session','allowed',$1::jsonb)",
        [JSON.stringify(invalid)],
      ),
    );
  }
  await client.query('SET synchronous_commit=off', []);
  await assert.rejects(
    store.audit('session', 'allowed', 'synthetic-human', 'failed-write', versions, correlation),
  );
  await client.query('SET synchronous_commit=on', []);
  assert.equal(
    (await client.query('SELECT event_id FROM management_auth_audit', [])).rows.length,
    3,
  );
}

test('correlation migration preserves legacy rows and atomic fail-closed audit', async () => {
  const db = new PGlite();
  try {
    await contract({
      exec: (sql) => db.exec(sql),
      query: (sql, params) => db.query(sql, [...params]),
    });
  } finally {
    await db.close();
  }
});

const connectionString =
  process.env.IAMROUTER_TEST_DATABASE_URL ?? process.env.OPENGRANTER_TEST_DATABASE_URL;
test('disposable PostgreSQL correlation rollout and atomic audit contract', {
  skip: !connectionString,
}, async () => {
  const schema = `og_correlation_${randomUUID().replaceAll('-', '')}`;
  const admin = createPostgresConnection({ connectionString });
  const client = createPostgresConnection({
    connectionString,
    options: `-c search_path=${schema}`,
  });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`, []);
    await contract({ ...client, exec: (sql) => client.transaction((tx) => tx.exec(sql)) });
  } finally {
    await client.close();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, []);
    await admin.close();
  }
});
