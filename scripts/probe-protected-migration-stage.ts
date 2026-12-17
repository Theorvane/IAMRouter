import { randomUUID } from 'node:crypto';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import type { ProtectedImportSchemaCheck } from '../src/storage/protected-import-schema.ts';

type Stage =
  | 'bootstrap'
  | 'target-rejected'
  | 'connection-acquisition'
  | 'resolution-unexpected'
  | 'base-001-016-apply'
  | '017-sql'
  | '017-schema-validation'
  | 'transaction-completion-unexpected'
  | 'completed';
type Rollback = 'not-started' | 'unverified';
type SchemaCheck = 'not-started' | ProtectedImportSchemaCheck | 'complete';
type Relations = 'not-observed' | 'unknown' | 'absent-observed' | 'present-observed';
type Finalization = 'not-started' | 'complete' | 'deferred-close-unconfirmed' | 'unexpected';

class ProbeRollback extends Error {}

function majorMinor(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[0-9]{6}$/u.test(value)) return undefined;
  const version = Number(value);
  const major = Math.floor(version / 10_000);
  const minor = version % 10_000;
  if (!Number.isSafeInteger(version) || major < 10 || major > 99 || minor > 9999) return undefined;
  return `${major}.${minor}`;
}

function disposableCiTarget(value: unknown): string | undefined {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.CI !== 'true' ||
    typeof value !== 'string'
  )
    return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'postgresql:' ||
      url.username !== 'postgres' ||
      url.password !== '' ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5432' ||
      url.pathname !== '/postgres' ||
      url.search !== '' ||
      url.hash !== ''
    )
      return undefined;
    return value;
  } catch {
    return undefined;
  }
}

async function dependencies() {
  try {
    const [connection, sources, migrations, schema] = await Promise.all([
      import('../src/storage/postgres-connection.ts'),
      import('../src/storage/postgres-migration-sources.ts'),
      import('../src/storage/postgres-migrations.ts'),
      import('../src/storage/protected-import-schema.ts'),
    ]);
    return {
      applyPostgresMigrations: migrations.applyPostgresMigrations,
      createPostgresConnection: connection.createPostgresConnection,
      loadPostgresMigrationSources: sources.loadPostgresMigrationSources,
      validateProtectedImportSchema: schema.validateProtectedImportSchema,
    };
  } catch {
    return undefined;
  }
}

async function protectedRelations(admin: PostgresConnection, schema: string): Promise<Relations> {
  try {
    const result = await admin.query(
      `SELECT count(*)::text AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname IN ('protected_import_namespaces','protected_import_snapshots','protected_import_rows','protected_import_audit')`,
      [schema],
    );
    const row = result.rows[0];
    if (
      result.rows.length === 1 &&
      typeof row === 'object' &&
      row !== null &&
      'count' in row &&
      row.count === '0'
    )
      return 'absent-observed';
    if (result.rows.length === 1 && typeof row === 'object' && row !== null && 'count' in row)
      return 'present-observed';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

function report(
  stage: Stage,
  check: SchemaCheck,
  rollback: Rollback,
  relations: Relations,
  finalization: Finalization,
  version: string,
): void {
  console.log(
    `migration-probe-outcome=stage-${stage}-check-${check}-rollback-${rollback}-relations-${relations}-finalization-${finalization}-postgres-${version}`,
  );
}

async function probe(): Promise<void> {
  let stage: Stage = 'bootstrap';
  let check: SchemaCheck = 'not-started';
  let rollback: Rollback = 'not-started';
  let relations: Relations = 'not-observed';
  let finalization: Finalization = 'not-started';
  let version = 'unavailable';
  let admin: PostgresConnection | undefined;
  let connection: PostgresConnection | undefined;
  let schema: string | undefined;
  const connectionString = disposableCiTarget(
    process.env.IAMROUTER_TEST_DATABASE_URL ?? process.env.OPENGRANTER_TEST_DATABASE_URL,
  );
  if (!connectionString) {
    stage = 'target-rejected';
    report(stage, check, rollback, relations, finalization, version);
    return;
  }
  const loaded = await dependencies();
  if (!loaded) {
    report(stage, check, rollback, relations, finalization, version);
    return;
  }
  schema = `protected_migration_probe_${randomUUID().replaceAll('-', '')}`;
  try {
    stage = 'connection-acquisition';
    admin = loaded.createPostgresConnection({
      connectionString,
      connectionTimeoutMillis: 3000,
      query_timeout: 3000,
      statement_timeout: 3000,
    });
    connection = loaded.createPostgresConnection({
      connectionString,
      options: `-c search_path=${schema}`,
      connectionTimeoutMillis: 3000,
      query_timeout: 3000,
      statement_timeout: 3000,
    });
    const result = await admin.query('SHOW server_version_num', []);
    const row = result.rows[0];
    if (
      result.rows.length !== 1 ||
      typeof row !== 'object' ||
      row === null ||
      !('server_version_num' in row)
    )
      throw new Error();
    const parsedVersion = majorMinor(row.server_version_num);
    if (!parsedVersion) throw new Error();
    version = parsedVersion;
    await admin.query(`CREATE SCHEMA ${schema}`, []);
    stage = 'resolution-unexpected';
    const sources = await loaded.loadPostgresMigrationSources();
    const inventory = sources.find((source) => source.version === '017');
    if (!inventory) return;
    stage = 'base-001-016-apply';
    await loaded.applyPostgresMigrations(
      connection,
      sources.filter((source) => source.version !== '017'),
      () => 1,
    );
    try {
      await connection.transaction(async (tx) => {
        stage = '017-sql';
        await tx.exec(inventory.sql);
        stage = '017-schema-validation';
        await loaded.validateProtectedImportSchema(tx, {
          onCheck: (current) => {
            check = current;
          },
        });
        check = 'complete';
        throw new ProbeRollback();
      });
      stage = 'transaction-completion-unexpected';
      rollback = 'unverified';
      relations = await protectedRelations(admin, schema);
    } catch (error) {
      rollback = 'unverified';
      relations = await protectedRelations(admin, schema);
      if (error instanceof ProbeRollback) {
        stage = 'completed';
        return;
      }
      throw error;
    }
  } catch {
  } finally {
    let migrationCloseConfirmed = !connection;
    if (connection) {
      try {
        await connection.close();
        migrationCloseConfirmed = true;
      } catch {
        finalization = 'deferred-close-unconfirmed';
      }
    }
    if (admin && schema && migrationCloseConfirmed) {
      try {
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, []);
        if ((await protectedRelations(admin, schema)) !== 'absent-observed')
          finalization = 'unexpected';
      } catch {
        finalization = 'unexpected';
      }
    }
    if (admin) {
      try {
        await admin.close();
      } catch {
        finalization = 'unexpected';
      }
    }
    if (finalization === 'not-started' && (connection || admin)) finalization = 'complete';
    report(stage, check, rollback, relations, finalization, version);
  }
}

await probe();
