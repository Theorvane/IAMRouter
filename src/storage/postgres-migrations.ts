import { createHash } from 'node:crypto';
import {
  CONFIGURATION_015,
  OWNED_BRIDGE_016,
  RESERVATIONS_015,
  validateOwnedStorageSchema,
} from './owned-storage-schema.ts';
import { PROTECTED_IMPORT_017, validateProtectedImportSchema } from './protected-import-schema.ts';

export interface MigrationSource {
  readonly version: string;
  readonly sql: string;
  /** Exact trusted historical015 SQL, accepted only for already-applied history. */
  readonly historicalSql?: string;
}

export interface MigrationTransaction {
  /** Explicit optional work only; failed recovery still aborts the owning transaction. */
  readonly optional?: <T>(
    callback: (tx: MigrationTransaction) => Promise<T>,
  ) => Promise<T | undefined>;
  readonly exec: (sql: string) => Promise<unknown>;
  readonly query: (
    sql: string,
    params: readonly unknown[],
  ) => Promise<{ readonly rows: readonly unknown[] }>;
}

export interface MigrationConnection {
  readonly transaction: <T>(callback: (tx: MigrationTransaction) => Promise<T>) => Promise<T>;
}

export class InvalidMigrationSet extends Error {
  constructor() {
    super('Invalid migration set');
    this.name = 'InvalidMigrationSet';
  }
}

export class MigrationHistoryMismatch extends Error {
  constructor() {
    super('Migration history mismatch');
    this.name = 'MigrationHistoryMismatch';
  }
}

export class MigrationUnavailable extends Error {
  constructor() {
    super('Migration store unavailable');
    this.name = 'MigrationUnavailable';
  }
}

const CREATE_HISTORY = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
  applied_at_ms bigint NOT NULL CHECK (applied_at_ms >= 0)
)`;

function preparedSources(sources: readonly MigrationSource[]) {
  if (sources.length === 0 || sources.length > 999) throw new InvalidMigrationSet();
  return sources.map((source, index) => {
    if (
      typeof source?.version !== 'string' ||
      !/^[0-9]{3}$/u.test(source.version) ||
      Number(source.version) !== index + 1 ||
      typeof source.sql !== 'string' ||
      source.sql.trim().length === 0 ||
      (source.historicalSql !== undefined &&
        (source.version !== '015' ||
          typeof source.historicalSql !== 'string' ||
          source.historicalSql.trim().length === 0))
    ) {
      throw new InvalidMigrationSet();
    }
    const checksum = createHash('sha256').update(source.sql, 'utf8').digest('hex');
    const historicalChecksum =
      source.historicalSql === undefined
        ? undefined
        : createHash('sha256').update(source.historicalSql, 'utf8').digest('hex');
    if (
      historicalChecksum !== undefined &&
      (checksum !== CONFIGURATION_015 || historicalChecksum !== RESERVATIONS_015)
    )
      throw new InvalidMigrationSet();
    return {
      version: source.version,
      sql: source.sql,
      checksum,
      historicalChecksum,
    };
  });
}

function historyRows(value: readonly unknown[]): { version: string; checksum: string }[] {
  return value.map((row) => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
      throw new MigrationHistoryMismatch();
    }
    const item = row as Record<string, unknown>;
    if (
      typeof item.version !== 'string' ||
      typeof item.checksum !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(item.checksum)
    ) {
      throw new MigrationHistoryMismatch();
    }
    return { version: item.version, checksum: item.checksum };
  });
}

function assertMatchingHistory(
  prepared: ReturnType<typeof preparedSources>,
  history: ReturnType<typeof historyRows>,
  complete = false,
): void {
  if (history.length > prepared.length || (complete && history.length !== prepared.length))
    throw new MigrationHistoryMismatch();
  for (const [index, applied] of history.entries()) {
    const source = prepared[index];
    if (
      source?.version !== applied.version ||
      (source.checksum !== applied.checksum && source.historicalChecksum !== applied.checksum)
    )
      throw new MigrationHistoryMismatch();
  }
}

/** Validate an already-migrated target without creating history or applying SQL. */
export async function validatePostgresMigrationHistory(
  connection: MigrationConnection,
  sources: readonly MigrationSource[],
): Promise<void> {
  const prepared = preparedSources(sources);
  try {
    await connection.transaction(async (tx) => {
      await tx.exec('SET TRANSACTION READ ONLY');
      assertMatchingHistory(
        prepared,
        historyRows(
          (await tx.query('SELECT version, checksum FROM schema_migrations ORDER BY version', []))
            .rows,
        ),
        true,
      );
      if (prepared[15]?.checksum === OWNED_BRIDGE_016) await validateOwnedStorageSchema(tx, 'both');
      if (prepared[16]?.checksum === PROTECTED_IMPORT_017) await validateProtectedImportSchema(tx);
    });
  } catch (error) {
    if (error instanceof MigrationHistoryMismatch) throw error;
    throw new MigrationUnavailable();
  }
}

/** Apply trusted SQL sources on a dedicated transaction-capable connection. */
export async function applyPostgresMigrations(
  connection: MigrationConnection,
  sources: readonly MigrationSource[],
  now: () => number,
): Promise<string[]> {
  const prepared = preparedSources(sources);
  const owned015 = [CONFIGURATION_015, RESERVATIONS_015].includes(prepared[14]?.checksum ?? '');
  const bridge = prepared[15]?.checksum === OWNED_BRIDGE_016;
  if ((owned015 && prepared[15] && !bridge) || (bridge && !owned015))
    throw new InvalidMigrationSet();
  const inventory = prepared[16]?.checksum === PROTECTED_IMPORT_017;
  if ((bridge && prepared[16] && !inventory) || (inventory && !bridge))
    throw new InvalidMigrationSet();
  let history: { version: string; checksum: string }[];
  try {
    history = await connection.transaction(async (tx) => {
      await tx.exec(CREATE_HISTORY);
      const result = await tx.query(
        'SELECT version, checksum FROM schema_migrations ORDER BY version',
        [],
      );
      return historyRows(result.rows);
    });
  } catch (error) {
    if (error instanceof MigrationHistoryMismatch) throw error;
    throw new MigrationUnavailable();
  }
  assertMatchingHistory(prepared, history);

  if (bridge && history.length >= 16) {
    try {
      await connection.transaction((tx) => validateOwnedStorageSchema(tx, 'both'));
    } catch {
      throw new MigrationUnavailable();
    }
  }
  if (inventory && history.length >= 17) {
    try {
      await connection.transaction(validateProtectedImportSchema);
    } catch {
      throw new MigrationUnavailable();
    }
  }
  const appliedVersions: string[] = [];
  for (const source of prepared.slice(history.length)) {
    let appliedAt: number;
    try {
      appliedAt = now();
    } catch {
      throw new MigrationUnavailable();
    }
    if (!Number.isSafeInteger(appliedAt) || appliedAt < 0) throw new MigrationUnavailable();
    try {
      await connection.transaction(async (tx) => {
        if (bridge && source.version === '016') {
          const current = historyRows(
            (
              await tx.query(
                'SELECT version, checksum FROM schema_migrations ORDER BY version FOR SHARE',
                [],
              )
            ).rows,
          );
          if (current.length !== 15 || current[14]?.version !== '015')
            throw new MigrationHistoryMismatch();
          const checksum = current[14]?.checksum;
          if (checksum !== CONFIGURATION_015 && checksum !== RESERVATIONS_015)
            throw new MigrationHistoryMismatch();
          await validateOwnedStorageSchema(
            tx,
            checksum === CONFIGURATION_015 ? 'configuration' : 'reservations',
          );
        }
        await tx.exec(source.sql);
        if (bridge && source.version === '016') await validateOwnedStorageSchema(tx, 'both');
        if (inventory && source.version === '017') await validateProtectedImportSchema(tx);
        const result = await tx.query(
          'INSERT INTO schema_migrations (version, checksum, applied_at_ms) VALUES ($1, $2, $3) RETURNING version',
          [source.version, source.checksum, appliedAt],
        );
        if (result.rows.length !== 1) throw new MigrationUnavailable();
      });
    } catch {
      throw new MigrationUnavailable();
    }
    appliedVersions.push(source.version);
  }
  return appliedVersions;
}
