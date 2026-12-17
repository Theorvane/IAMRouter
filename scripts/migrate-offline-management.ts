import pg from 'pg';
import { readEnvAlias } from '../src/gateway/env-alias.ts';
import { migrationBundleDigest } from '../src/gateway/offline-private-launch.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

try {
  const sources = await loadPostgresMigrationSources();
  if (migrationBundleDigest(sources) !== readEnvAlias(process.env, 'OFFLINE_BUNDLE_SHA256'))
    throw new Error();
  const client = new pg.Client({
    connectionTimeoutMillis: 1500,
    query_timeout: 5000,
    statement_timeout: 5000,
  });
  try {
    await client.connect();
    const role = readEnvAlias(process.env, 'MIGRATION_ROLE');
    if (!role || !/^[a-z][a-z0-9_]{0,48}$/u.test(role)) throw new Error();
    await client.query(`SET ROLE ${role}`);
    await applyPostgresMigrations(
      {
        transaction: async (callback) => {
          await client.query('BEGIN');
          try {
            const result = await callback({
              exec: (sql) => client.query(sql),
              query: (sql, params) => client.query(sql, [...params]),
            });
            await client.query('COMMIT');
            return result;
          } catch {
            await client.query('ROLLBACK');
            throw new Error();
          }
        },
      },
      sources,
      Date.now,
    );
  } finally {
    await client.end();
  }
} catch {
  process.stderr.write('Offline migration unavailable\n');
  process.exitCode = 1;
}
