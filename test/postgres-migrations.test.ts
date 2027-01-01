import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationTransaction,
} from '../src/storage/postgres-migrations.ts';

const names = [
  '001_usage_records.sql',
  '002_proxy_credentials.sql',
  '003_gateway_audit.sql',
  '004_iam_snapshots.sql',
  '005_model_catalog.sql',
  '006_optional_managed_jev.sql',
  '007_direct_provider_registrations.sql',
  '008_token_management_decisions.sql',
  '009_openrouter_provider_mappings.sql',
  '010_model_discovery_metadata.sql',
  '011_sso_identity_bindings.sql',
  '012_sso_catalog_audit.sql',
  '013_sso_usage_audit.sql',
  '014_sso_audit_history_access.sql',
  '015_owned_configuration.sql',
  '016_owned_storage_bridge.sql',
];
const migrations = await Promise.all(
  names.map(async (name) => ({
    version: name.slice(0, 3),
    sql: await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'),
  })),
);
const [firstMigration, secondMigration, thirdMigration] = migrations;
assert.ok(firstMigration && secondMigration && thirdMigration);

test('owned configuration migration retains populated legacy routes, policies, discovery and historical checksums', async () => {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(connection(db), migrations.slice(0, 14), () => 1000);
    await db.exec(`INSERT INTO iam_principals VALUES ('legacy-human','human',true);
      INSERT INTO iam_policies VALUES ('legacy-policy','v1','[]');
      INSERT INTO catalog_models(alias,created_at_seconds,enabled,active_route_id,openrouter_metadata) VALUES ('legacy-model',0,false,NULL,'{"name":"Legacy publication"}');
      INSERT INTO catalog_routes VALUES ('legacy-route','legacy-model','managed','v1',NULL,NULL,NULL,NULL,'[{"id":"one","kind":"managed","providerId":"openai","upstreamModelId":"fixture"}]');
      UPDATE catalog_models SET enabled=true,active_route_id='legacy-route';`);
    const snapshot = async () =>
      Promise.all(
        [
          'schema_migrations',
          'iam_principals',
          'iam_policies',
          'catalog_models',
          'catalog_routes',
        ].map(async (table) => (await db.query(`SELECT * FROM ${table}`)).rows),
      );
    const before = await snapshot();
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 2000), [
      '015',
      '016',
    ]);
    const after = await snapshot();
    assert.deepEqual(after[0]?.slice(0, 14), before[0]);
    assert.deepEqual(after.slice(1), before.slice(1));
    assert.deepEqual(
      (await db.query('SELECT revision_id,generation FROM owned_configuration_publication')).rows,
      [{ revision_id: null, generation: 0 }],
    );
    assert.deepEqual((await db.query('SELECT * FROM owned_configuration_revisions')).rows, []);
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 3000), []);
  } finally {
    await db.close();
  }
});

function connection(db: PGlite) {
  return {
    transaction: <T>(
      callback: (tx: {
        exec: (sql: string) => Promise<unknown>;
        query: (sql: string, params: readonly unknown[]) => Promise<{ rows: readonly unknown[] }>;
      }) => Promise<T>,
    ) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
}

test('full migration manifest applies additive 022 evidence tables and 023 lifetimes after 021 and remains idempotent', async () => {
  const db = new PGlite();
  try {
    const sources = await loadPostgresMigrationSources();
    const applied = await applyPostgresMigrations(connection(db), sources, () => 1000);
    assert.equal(applied.at(-1), '023');
    for (const table of [
      'self_service_jev_prices',
      'self_service_jev_benchmarks',
      'self_service_jev_quota',
    ])
      assert.equal(
        (
          await db.query<{ present: boolean }>(
            `SELECT to_regclass('${table}') IS NOT NULL AS present`,
          )
        ).rows[0]?.present,
        true,
      );
    assert.deepEqual(await applyPostgresMigrations(connection(db), sources, () => 2000), []);
  } finally {
    await db.close();
  }
});

test('apply all migration files once and retain matching checksums', async () => {
  const db = new PGlite();
  try {
    const first = await applyPostgresMigrations(connection(db), migrations, () => 1_000);
    assert.deepEqual(first, [
      '001',
      '002',
      '003',
      '004',
      '005',
      '006',
      '007',
      '008',
      '009',
      '010',
      '011',
      '012',
      '013',
      '014',
      '015',
      '016',
    ]);
    const second = await applyPostgresMigrations(connection(db), migrations, () => 2_000);
    assert.deepEqual(second, []);
    const result = await db.query<{ version: string; checksum: string; applied_at_ms: string }>(
      'SELECT version, checksum, applied_at_ms::text AS applied_at_ms FROM schema_migrations ORDER BY version',
    );
    assert.deepEqual(
      result.rows.map((row) => row.version),
      [
        '001',
        '002',
        '003',
        '004',
        '005',
        '006',
        '007',
        '008',
        '009',
        '010',
        '011',
        '012',
        '013',
        '014',
        '015',
        '016',
      ],
    );
    assert.equal(
      result.rows.every((row) => /^[a-f0-9]{64}$/u.test(row.checksum)),
      true,
    );
    assert.equal(
      result.rows.every((row) => row.applied_at_ms === '1000'),
      true,
    );
  } finally {
    await db.close();
  }
});

test('SSO migration upgrades populated historical storage without backfill or checksum changes', async () => {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(connection(db), migrations.slice(0, 10), () => 1_000);
    await db.exec("INSERT INTO iam_principals VALUES ('existing-human', 'human', true)");
    const before = await db.query(
      'SELECT version, checksum, applied_at_ms FROM schema_migrations ORDER BY version',
    );
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 2_000), [
      '011',
      '012',
      '013',
      '014',
      '015',
      '016',
    ]);
    const history = await db.query(
      'SELECT version, checksum, applied_at_ms FROM schema_migrations ORDER BY version',
    );
    assert.deepEqual(history.rows.slice(0, 10), before.rows);
    assert.deepEqual((await db.query('SELECT * FROM iam_sso_identity_bindings')).rows, []);
    assert.deepEqual((await db.query('SELECT * FROM iam_principals')).rows, [
      { principal_id: 'existing-human', kind: 'human', active: true },
    ]);
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 3_000), []);
  } finally {
    await db.close();
  }
});

test('changed or missing historical sources stop before later migrations', async () => {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(connection(db), migrations.slice(0, 2), () => 1_000);
    await assert.rejects(
      applyPostgresMigrations(
        connection(db),
        [
          firstMigration,
          { ...secondMigration, sql: `${secondMigration.sql}\n-- edited` },
          thirdMigration,
        ],
        () => 2_000,
      ),
      { name: 'MigrationHistoryMismatch', message: 'Migration history mismatch' },
    );
    await assert.rejects(
      applyPostgresMigrations(connection(db), migrations.slice(0, 1), () => 2_000),
      { name: 'MigrationHistoryMismatch', message: 'Migration history mismatch' },
    );
    const rows = await db.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    assert.deepEqual(
      rows.rows.map((row) => row.version),
      ['001', '002'],
    );
  } finally {
    await db.close();
  }
});

test('duplicate, skipped, and out-of-order versions reject before SQL', async () => {
  const calls: string[] = [];
  const connectionPort = {
    transaction: async <T>(_callback: (tx: MigrationTransaction) => Promise<T>): Promise<T> => {
      calls.push('transaction');
      throw new Error('unexpected call');
    },
  };
  for (const sources of [
    [firstMigration, firstMigration],
    [secondMigration],
    [secondMigration, firstMigration],
  ]) {
    await assert.rejects(
      applyPostgresMigrations(connectionPort, sources, () => 1_000),
      { name: 'InvalidMigrationSet', message: 'Invalid migration set' },
    );
  }
  assert.deepEqual(calls, []);
});

test('failing migration rolls back schema and history together', async () => {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(connection(db), migrations.slice(0, 1), () => 1_000);
    const broken = {
      version: '002',
      sql: 'CREATE TABLE transient_migration (id int); SELECT 1 / 0;',
    };
    await assert.rejects(
      applyPostgresMigrations(connection(db), [firstMigration, broken], () => 2_000),
      { name: 'MigrationUnavailable', message: 'Migration store unavailable' },
    );
    const history = await db.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    assert.deepEqual(
      history.rows.map((row) => row.version),
      ['001'],
    );
    const table = await db.query<{ name: string | null }>(
      "SELECT to_regclass('transient_migration')::text AS name",
    );
    assert.equal(table.rows[0]?.name, null);
  } finally {
    await db.close();
  }
});

test('database failure is safe and does not expose driver detail', async () => {
  const failing = {
    transaction: async <T>(_callback: (tx: MigrationTransaction) => Promise<T>): Promise<T> => {
      throw new Error('private SQL detail');
    },
  };
  await assert.rejects(
    applyPostgresMigrations(failing, migrations, () => 1_000),
    { name: 'MigrationUnavailable', message: 'Migration store unavailable' },
  );
});

test('catalog audit migration preserves populated version-011 history and human records', async () => {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(connection(db), migrations.slice(0, 11), () => 1000);
    await db.exec("INSERT INTO iam_principals VALUES ('existing-human', 'human', true)");
    const before = await db.query('SELECT * FROM schema_migrations ORDER BY version');
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 2000), [
      '012',
      '013',
      '014',
      '015',
      '016',
    ]);
    const after = await db.query('SELECT * FROM schema_migrations ORDER BY version');
    assert.deepEqual(after.rows.slice(0, 11), before.rows);
    assert.deepEqual((await db.query('SELECT * FROM sso_catalog_audit_events')).rows, []);
    assert.deepEqual((await db.query('SELECT * FROM iam_principals')).rows, [
      { principal_id: 'existing-human', kind: 'human', active: true },
    ]);
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 3000), []);
  } finally {
    await db.close();
  }
});

test('usage audit migration preserves populated version-012 history and catalog audits', async () => {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(connection(db), migrations.slice(0, 12), () => 1000);
    await db.exec(
      "INSERT INTO sso_catalog_audit_events (occurred_at_ms,request_id,operation,outcome,model_count) VALUES (1,'prior','list','unauthenticated',0)",
    );
    const before = await db.query('SELECT * FROM schema_migrations ORDER BY version');
    const audits = await db.query('SELECT * FROM sso_catalog_audit_events');
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 2000), [
      '013',
      '014',
      '015',
      '016',
    ]);
    assert.deepEqual(
      (await db.query('SELECT * FROM schema_migrations ORDER BY version')).rows.slice(0, 12),
      before.rows,
    );
    assert.deepEqual((await db.query('SELECT * FROM sso_catalog_audit_events')).rows, audits.rows);
    assert.deepEqual((await db.query('SELECT * FROM sso_usage_audit_events')).rows, []);
    assert.deepEqual(await applyPostgresMigrations(connection(db), migrations, () => 3000), []);
  } finally {
    await db.close();
  }
});
