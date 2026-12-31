import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

async function migrated(run: (db: PGlite) => Promise<void>) {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(
      {
        transaction: (callback) =>
          db.transaction((tx) =>
            callback({
              exec: (sql) => tx.exec(sql),
              query: (sql, params) => tx.query(sql, [...params]),
            }),
          ),
      },
      await loadPostgresMigrationSources(),
      () => 100,
    );
    await run(db);
  } finally {
    await db.close();
  }
}
test('migrated SSO binding storage starts empty and keeps exact issuer/subject identities', async () => {
  await migrated(async (db) => {
    const empty = await db.query(
      'SELECT issuer, subject, principal_id FROM iam_sso_identity_bindings',
    );
    assert.deepEqual(empty.rows, []);
    await db.exec(
      "INSERT INTO iam_principals VALUES ('human-one','human',true),('human-two','human',true)",
    );
    for (const [issuer, subject, principal] of [
      ['https://sso.example', 'Alpha', 'human-one'],
      ['https://sso.example', 'alpha', 'human-two'],
      ['https://other.example', 'Alpha', 'human-two'],
      ['https://sso.example/', 'Alpha', 'human-two'],
      ['https://sso.example', ' 유저😀 ', 'human-one'],
    ])
      await db.query('INSERT INTO iam_sso_identity_bindings VALUES ($1,$2,$3)', [
        issuer,
        subject,
        principal,
      ]);
    const rows = await db.query(
      'SELECT principal_id FROM iam_sso_identity_bindings WHERE issuer=$1 AND subject=$2',
      ['https://sso.example', 'Alpha'],
    );
    assert.deepEqual(rows.rows, [{ principal_id: 'human-one' }]);
    const humans = await db.query('SELECT count(*)::int AS count FROM iam_principals');
    assert.deepEqual(humans.rows, [{ count: 2 }]);
    const bindings = await db.query('SELECT count(*)::int AS count FROM iam_sso_identity_bindings');
    assert.deepEqual(bindings.rows, [{ count: 5 }]);
    const collation = await db.query(
      "SELECT attname,collname FROM pg_attribute JOIN pg_collation ON attcollation=pg_collation.oid WHERE attrelid='iam_sso_identity_bindings'::regclass AND attname IN ('issuer','subject') ORDER BY attname",
    );
    assert.deepEqual(collation.rows, [
      { attname: 'issuer', collname: 'C' },
      { attname: 'subject', collname: 'C' },
    ]);
  });
});
test('SSO binding keys enforce uniqueness/FK/restricted deletion and bounded nonempty strings', async () => {
  await migrated(async (db) => {
    await db.exec("INSERT INTO iam_principals VALUES ('human','human',true)");
    await db.query('INSERT INTO iam_sso_identity_bindings VALUES ($1,$2,$3)', [
      'issuer',
      'subject',
      'human',
    ]);
    for (const [issuer, subject, principal, code] of [
      ['issuer', 'subject', 'human', '23505'],
      ['missing', 'subject', 'missing', '23503'],
      ['', 'subject', 'human', '23514'],
      ['issuer', '', 'human', '23514'],
      ['x'.repeat(2049), 'subject', 'human', '23514'],
      ['issuer', 'x'.repeat(257), 'human', '23514'],
    ])
      await assert.rejects(
        db.query('INSERT INTO iam_sso_identity_bindings VALUES ($1,$2,$3)', [
          issuer,
          subject,
          principal,
        ]),
        (error) => {
          assert.ok(error instanceof Error && 'code' in error);
          assert.equal(error.code, code);
          return true;
        },
      );
    await assert.rejects(
      db.query('DELETE FROM iam_principals WHERE principal_id=$1', ['human']),
      (error) => {
        assert.ok(error instanceof Error && 'code' in error);
        assert.equal(error.code, '23503');
        return true;
      },
    );
    const left = await db.query('SELECT principal_id FROM iam_sso_identity_bindings');
    assert.deepEqual(left.rows, [{ principal_id: 'human' }]);
  });
});
test('trusted migration bundle includes the new SSO binding migration without editing historical sources', async () => {
  const sources = await loadPostgresMigrationSources();
  assert.equal(sources.length, 23);
  assert.equal(sources.at(-1)?.version, '023');
  assert.match(
    sources.find((source) => source.version === '011')?.sql ?? '',
    /CREATE TABLE iam_sso_identity_bindings/u,
  );
  assert.match(
    sources.find((source) => source.version === '012')?.sql ?? '',
    /CREATE TABLE sso_catalog_audit_events/u,
  );
  assert.match(
    sources.find((source) => source.version === '013')?.sql ?? '',
    /CREATE TABLE sso_usage_audit_events/u,
  );
  assert.match(
    sources.find((source) => source.version === '014')?.sql ?? '',
    /CREATE TABLE sso_audit_history_access_events/u,
  );
  assert.match(
    sources.find((source) => source.version === '016')?.sql ?? '',
    /CREATE TABLE reservation_principals/u,
  );
  assert.match(
    sources.find((source) => source.version === '017')?.sql ?? '',
    /CREATE TABLE protected_import_namespaces/u,
  );
  assert.match(
    sources.find((source) => source.version === '018')?.sql ?? '',
    /CREATE TABLE management_credentials/u,
  );
  assert.match(
    sources.find((source) => source.version === '019')?.sql ?? '',
    /ADD COLUMN evidence_correlation/u,
  );
  assert.match(
    sources.find((source) => source.version === '020')?.sql ?? '',
    /CREATE TABLE IF NOT EXISTS iam_groups/u,
  );
  assert.match(
    sources.find((source) => source.version === '021')?.sql ?? '',
    /CREATE TABLE self_service_registered_models/u,
  );
  assert.match(
    sources.find((source) => source.version === '022')?.sql ?? '',
    /CREATE TABLE self_service_jev_prices/u,
  );
  assert.match(
    sources.find((source) => source.version === '023')?.sql ?? '',
    /ADD COLUMN never_expires boolean NOT NULL DEFAULT false/u,
  );
});
