import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createPostgresConnection,
  type PostgresConnection,
} from '../../src/storage/postgres-connection.ts';
import type { MigrationConnection } from '../../src/storage/postgres-migrations.ts';

export interface MigrationTestDatabase extends MigrationConnection {
  readonly exec: (sql: string) => Promise<unknown>;
  readonly query: (sql: string) => Promise<{ readonly rows: readonly unknown[] }>;
  readonly close: () => Promise<void>;
}

const schemas = new Set<string>();
const paths = new Map<string, string>();
let admin: PostgresConnection | undefined;
after(async () => {
  if (!admin) return;
  try {
    for (const schema of schemas) await admin.query(`DROP SCHEMA ${schema} CASCADE`, []);
  } finally {
    await admin.close();
  }
});

/** Explicit opt-in installed fixture; never targets or resets an existing schema. */
export async function openMigrationTestDatabase(
  directory?: string,
): Promise<MigrationTestDatabase> {
  const socket =
    process.env.IAMROUTER_MIGRATION_TEST_SOCKET ?? process.env.OPENGRANTER_MIGRATION_TEST_SOCKET;
  if (!socket) {
    const db = new PGlite(directory);
    return {
      exec: (sql) => db.exec(sql),
      query: (sql) => db.query(sql),
      close: () => db.close(),
      transaction: (callback) =>
        db.transaction((tx) =>
          callback({
            exec: (sql) => tx.exec(sql),
            query: (sql, params) => tx.query(sql, [...params]),
          }),
        ),
    };
  }
  assert.ok(socket.startsWith('/tmp/'), 'installed test requires an explicit local fixture socket');
  const config = { host: socket, port: 55438, database: 'postgres', user: process.env.USER };
  admin ??= createPostgresConnection(config);
  let schema = directory && paths.get(directory);
  if (!schema) {
    schema = `bridge_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE SCHEMA ${schema}`, []);
    schemas.add(schema);
    if (directory) paths.set(directory, schema);
  }
  const db = createPostgresConnection({ ...config, options: `-c search_path=${schema}` });
  return {
    exec: (sql) => db.query(sql, []),
    query: (sql) => db.query(sql, []),
    transaction: db.transaction,
    close: db.close,
  };
}
