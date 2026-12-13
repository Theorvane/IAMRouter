import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { migrationBundleDigest } from '../src/gateway/offline-private-launch.ts';
import {
  prepareValidatedOwnedGatewayConnection,
  startValidatedPostgresOwnedRoutingGateway,
} from '../src/gateway/postgres-gateway-runtime.ts';
import { createPostgresConnection } from '../src/storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

const exec = promisify(execFile);
test('native synthetic restricted role validates and starts without migration privileges', {
  skip: process.env.OPENGRANTER_SYNTHETIC_NATIVE_OWNED !== '1',
  timeout: 60_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'og1153-'));
  const data = join(root, 'data');
  let started = false;
  let owner: ReturnType<typeof createPostgresConnection> | undefined;
  try {
    await exec('initdb', ['-D', data, '-A', 'trust', '-U', 'synthetic_owner'], { timeout: 15000 });
    await exec(
      'pg_ctl',
      ['-D', data, '-l', join(root, 'postgres.log'), '-o', `-k ${root} -h ''`, '-w', 'start'],
      { timeout: 15000 },
    );
    started = true;
    owner = createPostgresConnection({
      host: root,
      user: 'synthetic_owner',
      database: 'postgres',
      max: 1,
    });
    const sources = await loadPostgresMigrationSources();
    await applyPostgresMigrations(owner, sources, () => 1000);
    await owner.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC', []);
    await owner.query(
      'CREATE ROLE synthetic_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
      [],
    );
    for (const [table, column] of [
      ['owned_configuration_revisions', 'revision_id'],
      ['owned_configuration_publication', 'singleton'],
      ['owned_configuration_audit', 'event_id'],
      ['reservation_principals', 'blocked'],
      ['routing_reservations', 'window_start_ms'],
      ['routing_reservation_attempts', 'handed_off'],
      ['protected_import_namespaces', 'namespace'],
      ['protected_import_snapshots', 'import_id'],
      ['protected_import_rows', 'effective_enabled'],
      ['protected_import_audit', 'audit_id'],
      ['schema_migrations', 'version, checksum'],
    ])
      await owner.query(`GRANT SELECT (${column}) ON ${table} TO synthetic_runtime`, []);
    await owner.query('GRANT EXECUTE ON FUNCTION pg_control_system() TO synthetic_runtime', []);
    const identity = await owner.query(
      'SELECT system_identifier::text AS system, (SELECT oid::int FROM pg_database WHERE datname = current_database()) AS oid FROM pg_control_system()',
      [],
    );
    const row = identity.rows[0] as { system: string; oid: number };
    const client = new pg.Client({ host: root, user: 'synthetic_runtime', database: 'postgres' });
    await client.connect();
    try {
      for (const sql of [
        'CREATE TABLE forbidden (id int)',
        'DELETE FROM schema_migrations',
        "UPDATE schema_migrations SET checksum = repeat('a',64)",
      ])
        await assert.rejects(client.query(sql), { code: '42501' });
    } finally {
      await client.end();
    }
    let opens = 0;
    const prepare = () =>
      prepareValidatedOwnedGatewayConnection({
        expectedBundleDigest: migrationBundleDigest(sources),
        target: { systemIdentifier: row.system, databaseOid: row.oid },
        openConnection: async () => {
          opens++;
          return createPostgresConnection({
            host: root,
            user: 'synthetic_runtime',
            database: 'postgres',
            max: 1,
          });
        },
      });
    const prepared = await prepare();
    const runtime = await startValidatedPostgresOwnedRoutingGateway({
      prepared,
      host: '127.0.0.1',
      port: 0,
      now: () => 1000,
      newRequestId: () => 'synthetic',
      bindingKey: { id: 'synthetic', key: Buffer.alloc(32, 42) },
      loadRuntimeApproval: async () => undefined,
      readHealth: () => {
        throw new Error();
      },
      resolveSecret: async () => undefined,
      resolveEvidence: async () => undefined,
    });
    await runtime.close();
    assert.equal(opens, 1);
    await owner.query(
      'REVOKE SELECT (version, checksum) ON schema_migrations FROM synthetic_runtime',
      [],
    );
    await assert.rejects(prepare(), { message: 'Gateway startup unavailable' });
  } finally {
    await owner?.close();
    if (started)
      await exec('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], { timeout: 15000 });
    await rm(root, { recursive: true, force: true });
  }
});
