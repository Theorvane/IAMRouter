import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

interface FixtureTransaction {
  readonly exec: (sql: string) => Promise<unknown>;
  readonly query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}
interface FixtureDatabase extends FixtureTransaction {
  readonly transaction: <T>(callback: (tx: FixtureTransaction) => Promise<T>) => Promise<T>;
  readonly close: () => Promise<void>;
  readonly enableNativeLogin: () => Promise<void>;
  readonly restrictedConnection: () =>
    | import('../../src/storage/postgres-connection.ts').PostgresConnection
    | undefined;
}

/** Explicit fresh local cluster only; native mode runs one complete fixture per cluster. */
export async function openLxc125TestDatabase(): Promise<FixtureDatabase> {
  const socket = process.env.IAMROUTER_LXC125_TEST_SOCKET;
  if (!socket) {
    const db = new PGlite();
    return {
      exec: (sql) => db.exec(sql),
      query: (sql, params) => db.query(sql, params),
      transaction: (callback) => db.transaction(callback),
      close: () => db.close(),
      enableNativeLogin: async () => {},
      restrictedConnection: () => undefined,
    };
  }
  if (
    !socket.startsWith('/tmp/iamrouter1202-native.') ||
    !/^\/tmp\/iamrouter1202-native\.[A-Za-z0-9]+$/u.test(socket)
  )
    throw new Error('Fresh isolated native fixture socket required');
  const { adaptPostgresPool } = await import('../../src/storage/postgres-connection.ts');
  const config = {
    host: socket,
    port: 55439,
    database: 'postgres',
    user: process.env.USER,
    max: 4,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
  };
  const pool = new pg.Pool(config);
  let restricted: ReturnType<typeof adaptPostgresPool> | undefined;
  return {
    exec: (sql) => pool.query(sql),
    query: async (sql, params) => ({ rows: (await pool.query(sql, params)).rows }),
    async transaction(callback) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback({
          exec: (sql) => client.query(sql),
          query: async (sql, params) => ({ rows: (await client.query(sql, params)).rows }),
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async enableNativeLogin() {
      await pool.query(`CREATE ROLE iamrouter_lxc125_login LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        GRANT iamrouter_lxc125_inference TO iamrouter_lxc125_login`);
      restricted = adaptPostgresPool(
        new pg.Pool({
          ...config,
          user: 'iamrouter_lxc125_login',
          options: '-c role=iamrouter_lxc125_inference -c search_path=public',
        }),
      );
    },
    restrictedConnection: () => restricted,
    async close() {
      await restricted?.close();
      await pool.end();
    },
  };
}
