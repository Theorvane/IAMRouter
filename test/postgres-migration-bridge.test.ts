import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationConnection,
  type MigrationSource,
} from '../src/storage/postgres-migrations.ts';
import {
  type MigrationTestDatabase,
  openMigrationTestDatabase,
} from './helpers/migration-test-database.ts';

const originalConfiguration = await readFile(
  new URL('./fixtures/migration-history/015_owned_configuration.sql', import.meta.url),
  'utf8',
);
const originalReservations = await readFile(
  new URL('./fixtures/migration-history/015_durable_reservations.sql', import.meta.url),
  'utf8',
);
const checksum = (sql: string) => createHash('sha256').update(sql).digest('hex');
const connection = (db: MigrationTestDatabase): MigrationConnection => db;
const history = (db: MigrationTestDatabase) =>
  db.query('SELECT * FROM schema_migrations ORDER BY version');
const baseTables = ['iam_principals', 'usage_records', 'gateway_audit_events'];
const configurationTables = [
  'owned_configuration_revisions',
  'owned_configuration_publication',
  'owned_configuration_audit',
];
const reservationTables = [
  'reservation_principals',
  'routing_reservations',
  'routing_reservation_attempts',
];

async function seedBase(db: MigrationTestDatabase) {
  await db.exec(`
    INSERT INTO iam_principals VALUES ('retained-human', 'human', true);
    INSERT INTO usage_records(attempt_id,request_id,principal_id,occurred_at_ms,record)
      VALUES ('retained/managed/1','retained','retained-human',10,'{"attemptId":"retained/managed/1"}');
    INSERT INTO gateway_audit_events(occurred_at_ms,kind,request_id,details)
      VALUES (10,'retained','retained','{}');
  `);
}

async function seedConfiguration(db: MigrationTestDatabase) {
  await db.exec(`
    INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
      VALUES (1,'{"retained":true}','registry-v1',10,'retained-human','[]');
    UPDATE owned_configuration_publication SET revision_id=1,generation=9;
    INSERT INTO owned_configuration_audit(occurred_at_ms,request_id,operation,outcome,principal_id,policy_versions)
      VALUES (10,'retained','publish','allowed','retained-human','[]');
  `);
}

async function seedReservations(db: MigrationTestDatabase) {
  await db.exec(`
    INSERT INTO reservation_principals VALUES ('retained-human','policy-v1','USD',1000,10,100,999999,false);
    INSERT INTO routing_reservations VALUES ('retained','retained-human',0,'USD',1000,100,'opaque-fence','{}','policy-v1','{}');
    INSERT INTO routing_reservation_attempts(request_id,candidate_id,liability,attempt_id,started_at_ms)
      VALUES ('retained','candidate-a',7.25,'retained/managed/1',10);
  `);
}

async function snapshot(db: MigrationTestDatabase, tables: readonly string[]) {
  const rows: Record<string, readonly unknown[]> = {};
  for (const table of tables) rows[table] = (await db.query(`SELECT * FROM ${table}`)).rows;
  return rows;
}

test('published015 fixture bytes remain immutable', () => {
  assert.equal(
    checksum(originalConfiguration),
    '0fc59dcc29ef42edfdb8965931c881084f32e4ac26a703d8545015d84c1eabed',
  );
  assert.equal(
    checksum(originalReservations),
    '7426bc4403dde6b164e0adde7611ac1982b05aac509e07d2c431e9d59670531c',
  );
});

const reopenMode = process.env.IAMROUTER_MIGRATION_TEST_SOCKET
  ? 'installed PostgreSQL connection reopen'
  : 'embedded disk reopen';
for (const lineage of ['fresh', '014', 'configuration015', 'reservations015'] as const) {
  test(`complete migration bundle preserves ${lineage} history/data across bridge and ${reopenMode}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'owned-migration-bridge-'));
    let db = await openMigrationTestDatabase(directory);
    try {
      const sources = (await loadPostgresMigrationSources()).filter(
        (source) => source.version <= '016',
      );
      const prior: MigrationSource[] = sources
        .slice(0, 14)
        .map(({ version, sql }) => ({ version, sql }));
      if (lineage === 'configuration015')
        prior.push({ version: '015', sql: originalConfiguration });
      if (lineage === 'reservations015') prior.push({ version: '015', sql: originalReservations });
      const retainedTables = [...baseTables];
      if (lineage !== 'fresh') {
        await applyPostgresMigrations(connection(db), prior, () => 100);
        await seedBase(db);
        if (lineage === 'configuration015') {
          await seedConfiguration(db);
          retainedTables.push(...configurationTables);
        }
        if (lineage === 'reservations015') {
          await seedReservations(db);
          retainedTables.push(...reservationTables);
        }
      }
      const beforeHistory = lineage === 'fresh' ? [] : (await history(db)).rows;
      const beforeData = lineage === 'fresh' ? {} : await snapshot(db, retainedTables);
      const applied = await applyPostgresMigrations(connection(db), sources, () => 200);
      assert.equal(applied.at(-1), '016');
      const afterHistory = (await history(db)).rows;
      assert.deepEqual(afterHistory.slice(0, beforeHistory.length), beforeHistory);
      assert.equal(afterHistory.length, 16);
      if (lineage !== 'fresh') assert.deepEqual(await snapshot(db, retainedTables), beforeData);
      for (const table of [...configurationTables, ...reservationTables])
        await db.query(`SELECT * FROM ${table}`);
      const afterData = await snapshot(db, [
        ...baseTables,
        ...configurationTables,
        ...reservationTables,
      ]);
      await db.close();
      db = await openMigrationTestDatabase(directory);
      assert.deepEqual(await applyPostgresMigrations(connection(db), sources, () => 300), []);
      assert.deepEqual((await history(db)).rows, afterHistory);
      assert.deepEqual(
        await snapshot(db, [...baseTables, ...configurationTables, ...reservationTables]),
        afterData,
      );
      await assert.rejects(
        applyPostgresMigrations(connection(db), sources.slice(0, 15), () => 400),
        { name: 'MigrationHistoryMismatch' },
      );
    } finally {
      await db.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

for (const [lineage, sql, missingTable] of [
  ['configuration015', originalConfiguration, 'owned_configuration_audit'],
  ['reservations015', originalReservations, 'routing_reservation_attempts'],
] as const) {
  test(`bridge denies a partially removed ${lineage} without changing history`, async () => {
    const db = await openMigrationTestDatabase();
    try {
      const sources = (await loadPostgresMigrationSources()).filter(
        (source) => source.version <= '016',
      );
      const prior = [...sources.slice(0, 14), { version: '015', sql }];
      await applyPostgresMigrations(connection(db), prior, () => 100);
      await db.exec(`DROP TABLE ${missingTable}`);
      const before = (await history(db)).rows;
      await assert.rejects(
        applyPostgresMigrations(connection(db), sources, () => 200),
        {
          name: 'MigrationUnavailable',
          message: 'Migration store unavailable',
        },
      );
      assert.deepEqual((await history(db)).rows, before);
    } finally {
      await db.close();
    }
  });
}

test('unrecognized015 bytes deny without changing data or accepting a fabricated checksum', async () => {
  const db = await openMigrationTestDatabase();
  try {
    const sources = (await loadPostgresMigrationSources()).filter(
      (source) => source.version <= '016',
    );
    const unknown = { version: '015', sql: `${originalReservations}\n-- unsupported history` };
    await applyPostgresMigrations(connection(db), [...sources.slice(0, 14), unknown], () => 100);
    await seedReservations(db);
    const beforeHistory = (await history(db)).rows;
    const beforeData = await snapshot(db, reservationTables);
    await assert.rejects(
      applyPostgresMigrations(connection(db), sources, () => 200),
      {
        name: 'MigrationHistoryMismatch',
      },
    );
    assert.deepEqual((await history(db)).rows, beforeHistory);
    assert.deepEqual(await snapshot(db, reservationTables), beforeData);
  } finally {
    await db.close();
  }
});

test('lost016 commit acknowledgment is resolved by history readback without repeating bridge SQL', async () => {
  const db = await openMigrationTestDatabase();
  try {
    const sources = (await loadPostgresMigrationSources()).filter(
      (source) => source.version <= '016',
    );
    await applyPostgresMigrations(connection(db), sources.slice(0, 14), () => 100);
    let lost = false;
    const underlying = connection(db);
    const ambiguous: MigrationConnection = {
      async transaction(callback) {
        let bridge = false;
        const result = await underlying.transaction((tx) =>
          callback({
            query: tx.query,
            exec: async (sql) => {
              bridge ||= sql === sources.at(-1)?.sql;
              return tx.exec(sql);
            },
          }),
        );
        if (bridge && !lost) {
          lost = true;
          throw new Error('private connection detail');
        }
        return result;
      },
    };
    await assert.rejects(
      applyPostgresMigrations(ambiguous, sources, () => 200),
      {
        name: 'MigrationUnavailable',
      },
    );
    const before = (await history(db)).rows;
    assert.equal(before.length, 16);
    assert.deepEqual(await applyPostgresMigrations(underlying, sources, () => 300), []);
    assert.deepEqual((await history(db)).rows, before);
  } finally {
    await db.close();
  }
});

test('bridge SQL failure rolls back the missing family and preserves the original015 history', async () => {
  const db = await openMigrationTestDatabase();
  try {
    const sources = (await loadPostgresMigrationSources()).filter(
      (source) => source.version <= '016',
    );
    await applyPostgresMigrations(
      db,
      [...sources.slice(0, 14), { version: '015', sql: originalReservations }],
      () => 100,
    );
    await seedReservations(db);
    const before = await history(db);
    const retained = await snapshot(db, reservationTables);
    const failing: MigrationConnection = {
      transaction: (callback) =>
        db.transaction((tx) =>
          callback({
            query: tx.query,
            exec: async (sql) => {
              const result = await tx.exec(sql);
              if (sql === sources.at(-1)?.sql) throw new Error('private bridge failure');
              return result;
            },
          }),
        ),
    };
    await assert.rejects(
      applyPostgresMigrations(failing, sources, () => 200),
      {
        name: 'MigrationUnavailable',
        message: 'Migration store unavailable',
      },
    );
    assert.deepEqual((await history(db)).rows, before.rows);
    assert.deepEqual(await snapshot(db, reservationTables), retained);
    assert.deepEqual(
      (await db.query("SELECT to_regclass('owned_configuration_revisions')::text AS name")).rows,
      [{ name: null }],
    );
  } finally {
    await db.close();
  }
});

test('a conflicting preexisting missing-family table denies the bridge without repairing or overwriting it', async () => {
  const db = await openMigrationTestDatabase();
  try {
    const sources = (await loadPostgresMigrationSources()).filter(
      (source) => source.version <= '016',
    );
    await applyPostgresMigrations(
      db,
      [...sources.slice(0, 14), { version: '015', sql: originalReservations }],
      () => 100,
    );
    await db.exec(
      "CREATE TABLE owned_configuration_publication(retained text); INSERT INTO owned_configuration_publication VALUES ('manual-state')",
    );
    const before = (await history(db)).rows;
    await assert.rejects(
      applyPostgresMigrations(db, sources, () => 200),
      { name: 'MigrationUnavailable' },
    );
    assert.deepEqual((await history(db)).rows, before);
    assert.deepEqual((await db.query('SELECT * FROM owned_configuration_publication')).rows, [
      { retained: 'manual-state' },
    ]);
  } finally {
    await db.close();
  }
});

for (const mutation of [
  'edited-canonical015',
  'edited-historical015',
  'edited-published016',
  'missing-historical015',
  'extra-sql',
] as const) {
  test(`complete trusted migration bundle rejects ${mutation}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'owned-migration-bundle-'));
    try {
      await cp(new URL('../migrations/', import.meta.url), directory, { recursive: true });
      if (mutation === 'edited-canonical015')
        await writeFile(
          join(directory, '015_owned_configuration.sql'),
          `${originalConfiguration}\n-- changed`,
        );
      if (mutation === 'edited-historical015')
        await writeFile(
          join(directory, '015_durable_reservations.sql'),
          `${originalReservations}\n-- changed`,
        );
      if (mutation === 'edited-published016') {
        const path = join(directory, '016_owned_storage_bridge.sql');
        await writeFile(path, `${await readFile(path, 'utf8')}\n-- edited published bridge`);
      }
      if (mutation === 'missing-historical015')
        await rm(join(directory, '015_durable_reservations.sql'));
      if (mutation === 'extra-sql') await writeFile(join(directory, '017_unknown.sql'), 'SELECT 1');
      await assert.rejects(loadPostgresMigrationSources(pathToFileURL(`${directory}/`)), {
        name: 'MigrationSourceUnavailable',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

const incompatibleSchemas = [
  [
    'configuration015',
    originalConfiguration,
    'missing configuration column',
    'ALTER TABLE owned_configuration_revisions DROP COLUMN configuration',
  ],
  [
    'reservations015',
    originalReservations,
    'missing liability column',
    'ALTER TABLE routing_reservation_attempts DROP COLUMN liability',
  ],
  [
    'configuration015',
    originalConfiguration,
    'wrong required type',
    'ALTER TABLE owned_configuration_revisions ALTER COLUMN registry_version TYPE varchar(128)',
  ],
  [
    'reservations015',
    originalReservations,
    'wrong required type',
    'ALTER TABLE routing_reservations ALTER COLUMN policy_version TYPE varchar(128)',
  ],
  [
    'configuration015',
    originalConfiguration,
    'weakened NULL requirement',
    'ALTER TABLE owned_configuration_revisions ALTER COLUMN registry_version DROP NOT NULL',
  ],
  [
    'reservations015',
    originalReservations,
    'weakened NULL requirement',
    'ALTER TABLE routing_reservations ALTER COLUMN policy_version DROP NOT NULL',
  ],
  [
    'configuration015',
    originalConfiguration,
    'missing primary key',
    'ALTER TABLE owned_configuration_audit DROP CONSTRAINT owned_configuration_audit_pkey',
  ],
  [
    'reservations015',
    originalReservations,
    'missing primary key',
    'ALTER TABLE routing_reservation_attempts DROP CONSTRAINT routing_reservation_attempts_pkey',
  ],
  [
    'configuration015',
    originalConfiguration,
    'missing foreign key',
    'ALTER TABLE owned_configuration_publication DROP CONSTRAINT owned_configuration_publication_revision_id_fkey',
  ],
  [
    'reservations015',
    originalReservations,
    'missing foreign key',
    'ALTER TABLE routing_reservations DROP CONSTRAINT routing_reservations_principal_id_fkey',
  ],
  [
    'configuration015',
    originalConfiguration,
    'missing required check',
    'ALTER TABLE owned_configuration_revisions DROP CONSTRAINT owned_configuration_revisions_schema_version_check',
  ],
  [
    'reservations015',
    originalReservations,
    'missing required check',
    'ALTER TABLE routing_reservation_attempts DROP CONSTRAINT routing_reservation_attempts_liability_check',
  ],
  [
    'configuration015',
    originalConfiguration,
    'missing generated identity',
    'ALTER TABLE owned_configuration_revisions ALTER COLUMN revision_id DROP IDENTITY',
  ],
  [
    'configuration015',
    originalConfiguration,
    'conflicting default',
    'ALTER TABLE owned_configuration_publication ALTER COLUMN singleton SET DEFAULT false',
  ],
  [
    'reservations015',
    originalReservations,
    'conflicting default',
    'ALTER TABLE reservation_principals ALTER COLUMN blocked SET DEFAULT true',
  ],
] as const;

for (const [lineage, sql, defect, mutation] of incompatibleSchemas) {
  test(`${lineage} ${defect} denies016 with history/data unchanged`, async () => {
    const db = await openMigrationTestDatabase();
    try {
      const sources = (await loadPostgresMigrationSources()).filter(
        (source) => source.version <= '016',
      );
      await applyPostgresMigrations(
        db,
        [...sources.slice(0, 14), { version: '015', sql }],
        () => 100,
      );
      await seedBase(db);
      await db.exec(mutation);
      const before = (await history(db)).rows;
      const tables = [
        ...baseTables,
        ...(lineage === 'configuration015' ? configurationTables : reservationTables),
      ];
      const data = await snapshot(db, tables);
      await assert.rejects(
        applyPostgresMigrations(db, sources, () => 200),
        { name: 'MigrationUnavailable' },
      );
      assert.deepEqual((await history(db)).rows, before);
      assert.deepEqual(await snapshot(db, tables), data);
      const absent =
        lineage === 'configuration015' ? 'reservation_principals' : 'owned_configuration_revisions';
      assert.deepEqual((await db.query(`SELECT to_regclass('${absent}')::text AS name`)).rows, [
        { name: null },
      ]);
    } finally {
      await db.close();
    }
  });
}

for (const [table, column] of [
  ['owned_configuration_revisions', 'configuration'],
  ['routing_reservation_attempts', 'liability'],
] as const) {
  test(`already016 reopen rejects missing ${table}.${column} without editing applied history`, async () => {
    const db = await openMigrationTestDatabase();
    try {
      const sources = (await loadPostgresMigrationSources()).filter(
        (source) => source.version <= '016',
      );
      await applyPostgresMigrations(db, sources, () => 100);
      await db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      const before = (await history(db)).rows;
      await assert.rejects(
        applyPostgresMigrations(db, sources, () => 200),
        { name: 'MigrationUnavailable' },
      );
      assert.deepEqual((await history(db)).rows, before);
    } finally {
      await db.close();
    }
  });
}

for (const [lineage, sql, equivalent] of [
  [
    'configuration015',
    originalConfiguration,
    `
    ALTER TABLE owned_configuration_revisions RENAME CONSTRAINT owned_configuration_revisions_pkey TO equivalent_primary;
    ALTER TABLE owned_configuration_revisions DROP CONSTRAINT owned_configuration_revisions_revision_id_check;
    ALTER TABLE owned_configuration_revisions ADD CONSTRAINT equivalent_bounds CHECK ('1'::bigint <= revision_id AND revision_id <= '9007199254740991'::bigint);
    ALTER TABLE owned_configuration_audit DROP CONSTRAINT owned_configuration_audit_operation_check;
    ALTER TABLE owned_configuration_audit ADD CONSTRAINT equivalent_operations CHECK (operation IN ('import','publish','read','create'));
  `,
  ],
  [
    'reservations015',
    originalReservations,
    `
    ALTER TABLE routing_reservation_attempts RENAME CONSTRAINT routing_reservation_attempts_pkey TO equivalent_primary;
    ALTER TABLE reservation_principals DROP CONSTRAINT reservation_principals_budget_check;
    ALTER TABLE reservation_principals ADD CONSTRAINT equivalent_budget CHECK (0.000::numeric <= budget);
    ALTER TABLE reservation_principals ALTER COLUMN blocked SET DEFAULT 'false'::boolean;
  `,
  ],
] as const) {
  test(`${lineage} equivalent catalog names/operators/casts/order remain compatible`, async () => {
    const db = await openMigrationTestDatabase();
    try {
      const sources = (await loadPostgresMigrationSources()).filter(
        (source) => source.version <= '016',
      );
      await applyPostgresMigrations(
        db,
        [...sources.slice(0, 14), { version: '015', sql }],
        () => 100,
      );
      await db.exec(equivalent);
      const before = (await history(db)).rows;
      assert.deepEqual(await applyPostgresMigrations(db, sources, () => 200), ['016']);
      assert.deepEqual((await history(db)).rows.slice(0, 15), before);
      assert.deepEqual(await applyPostgresMigrations(db, sources, () => 300), []);
    } finally {
      await db.close();
    }
  });
}

for (const [sql, table, column] of [
  [originalConfiguration, 'routing_reservation_attempts', 'liability'],
  [originalReservations, 'owned_configuration_revisions', 'configuration'],
] as const) {
  test(`post-DDL missing ${table}.${column} rolls back016 and its newly created family`, async () => {
    const db = await openMigrationTestDatabase();
    try {
      const sources = (await loadPostgresMigrationSources()).filter(
        (source) => source.version <= '016',
      );
      await applyPostgresMigrations(
        db,
        [...sources.slice(0, 14), { version: '015', sql }],
        () => 100,
      );
      const before = (await history(db)).rows;
      const retained = await snapshot(
        db,
        sql === originalConfiguration ? configurationTables : reservationTables,
      );
      const altered: MigrationConnection = {
        transaction: (callback) =>
          db.transaction((tx) =>
            callback({
              query: tx.query,
              exec: async (statement) => {
                const result = await tx.exec(statement);
                if (statement === sources.at(-1)?.sql)
                  await tx.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
                return result;
              },
            }),
          ),
      };
      await assert.rejects(
        applyPostgresMigrations(altered, sources, () => 200),
        { name: 'MigrationUnavailable' },
      );
      assert.deepEqual((await history(db)).rows, before);
      assert.deepEqual(
        await snapshot(db, sql === originalConfiguration ? configurationTables : reservationTables),
        retained,
      );
      assert.deepEqual((await db.query(`SELECT to_regclass('${table}')::text AS name`)).rows, [
        { name: null },
      ]);
    } finally {
      await db.close();
    }
  });
}

test('public runner rejects caller-added historical authority before touching storage', async () => {
  const sources = (await loadPostgresMigrationSources()).filter(
    (source) => source.version <= '016',
  );
  let touched = false;
  const noStorage: MigrationConnection = {
    transaction: async () => {
      touched = true;
      throw new Error('No database access expected');
    },
  };
  const changed = sources.map((source) =>
    source.version === '015' ? { ...source, historicalSql: 'SELECT 1' } : source,
  );
  await assert.rejects(
    applyPostgresMigrations(noStorage, changed, () => 100),
    { name: 'InvalidMigrationSet' },
  );
  assert.equal(touched, false);
});
