import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import {
  launchOfflinePrivateManagement,
  migrationBundleDigest,
  runPinnedOfflineImage,
} from '../src/gateway/offline-private-launch.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationConnection,
  type MigrationTransaction,
} from '../src/storage/postgres-migrations.ts';

const sources = await loadPostgresMigrationSources();
const image = `sha256:${'a'.repeat(64)}`;
const digest = migrationBundleDigest(sources);

test('actual preflight permits column-only lock grants and denies each missing grant', async () => {
  const db = new PGlite();
  const owner: MigrationConnection = {
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
  const columns = [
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
  ] as const;
  let starts = 0;
  const launch = () =>
    launchOfflinePrivateManagement({
      expectedBundleDigest: digest,
      loadSources: async () => sources,
      openConnection: async () => ({
        transaction: <T>(callback: (tx: MigrationTransaction) => Promise<T>) =>
          db.transaction(async (tx) => {
            await tx.exec('SET LOCAL ROLE offline_column_reader');
            return callback({
              exec: (sql) => tx.exec(sql),
              query: (sql, params) => tx.query(sql, [...params]),
            });
          }),
        close: async () => {},
      }),
      start: async () => {
        starts++;
      },
    });
  try {
    await applyPostgresMigrations(owner, sources, () => 1);
    await db.exec(
      'CREATE ROLE offline_column_reader NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
    );
    await assert.rejects(launch, /Offline launch unavailable/);
    assert.equal(starts, 0);
    for (const [table, column] of columns)
      await db.exec(`GRANT SELECT (${column}) ON ${table} TO offline_column_reader`);
    await launch();
    assert.equal(starts, 1);
    for (const [table, column] of columns) {
      await db.exec(`REVOKE SELECT (${column}) ON ${table} FROM offline_column_reader`);
      await assert.rejects(launch, /Offline launch unavailable/);
      assert.equal(starts, 1);
      await db.exec(`GRANT SELECT (${column}) ON ${table} TO offline_column_reader`);
    }
    await launch();
    assert.equal(starts, 2);
  } finally {
    await db.close();
  }
});

test('018 launcher is denied on 019 history; 019-capable rollback retains history and audit', async () => {
  const db = new PGlite();
  const connection: MigrationConnection = {
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
  try {
    await applyPostgresMigrations(connection, sources, () => 1);
    const store = createBuiltinManagementStore({
      query: (sql, params) => db.query(sql, [...params]),
    });
    const correlation = {
      kind: 'synthetic-envelope-sha256-v1' as const,
      envelopeSha256: 'a'.repeat(64),
      bindingSha256: 'b'.repeat(64),
      signerSha256: 'c'.repeat(64),
    };
    await store.audit(
      'session',
      'allowed',
      'synthetic-human',
      'correlated-before-rollback',
      [],
      correlation,
    );
    const auditBefore = (await db.query('SELECT * FROM management_auth_audit ORDER BY event_id'))
      .rows;
    const before = await db.query('SELECT * FROM schema_migrations ORDER BY version');
    let launches = 0;
    const options = {
      expectedBundleDigest: digest,
      loadSources: async () => sources,
      openConnection: async () => ({ ...connection, close: async () => {} }),
      start: async (validated: MigrationConnection) => {
        assert.equal(validated, opened);
        launches++;
        // Trusted rollback composition deliberately omits correlation, never on failure.
        await store.audit('session', 'allowed', 'synthetic-human', 'disabled-correlation', []);
      },
    };
    const opened = { ...connection, close: async () => {} };
    options.openConnection = async () => opened;
    const old = sources.slice(0, 18);
    await assert.rejects(
      launchOfflinePrivateManagement({
        ...options,
        expectedBundleDigest: migrationBundleDigest(old),
        loadSources: async () => old,
      }),
      /Offline launch unavailable/,
    );
    assert.equal(launches, 0);
    await launchOfflinePrivateManagement(options);
    assert.equal(launches, 1);
    assert.deepEqual(await db.query('SELECT * FROM schema_migrations ORDER BY version'), before);
    const after = (
      await db.query<{ evidence_correlation: unknown }>(
        'SELECT * FROM management_auth_audit ORDER BY event_id',
      )
    ).rows;
    assert.deepEqual(after.slice(0, 1), auditBefore);
    assert.equal(after[1]?.evidence_correlation, null);
  } finally {
    await db.close();
  }
});

test('missing, mismatched and failed preflight evidence never starts', async () => {
  const minimal = [{ version: '001', sql: 'SELECT 1' }];
  for (const failure of ['bundle', 'load', 'open', 'history', 'checksum', 'query', 'transaction']) {
    let launches = 0;
    await assert.rejects(
      launchOfflinePrivateManagement({
        expectedBundleDigest:
          failure === 'bundle' ? '0'.repeat(64) : migrationBundleDigest(minimal),
        loadSources: async () => {
          if (failure === 'load') throw new Error('private');
          return minimal;
        },
        openConnection: async () => {
          if (failure === 'open') throw new Error('private');
          return {
            transaction: async (callback) => {
              if (failure === 'transaction') throw new Error('private');
              return callback({
                exec: async () => {},
                query: async () => {
                  if (failure === 'query') throw new Error('private');
                  return {
                    rows:
                      failure === 'history'
                        ? []
                        : [
                            {
                              version: '001',
                              checksum:
                                failure === 'checksum'
                                  ? '0'.repeat(64)
                                  : createHash('sha256').update('SELECT 1').digest('hex'),
                            },
                          ],
                  };
                },
              });
            },
            close: async () => {},
          };
        },
        start: async () => {
          launches++;
        },
      }),
      { message: 'Offline launch unavailable' },
    );
    assert.equal(launches, 0);
  }
});

test('host verifies immutable identity and launches only that image with fixed entrypoint', async () => {
  const calls: string[][] = [];
  await runPinnedOfflineImage(
    { imageId: image, bundleDigest: digest, network: 'synthetic', envFile: '/synthetic.env' },
    async (args) => {
      calls.push([...args]);
      return { code: 0, stdout: calls.length === 1 ? `${image}\n` : '' };
    },
  );
  assert.deepEqual(calls[0], ['image', 'inspect', '--format', '{{.Id}}', image]);
  assert.ok(calls[1]?.includes('--pull=never'));
  assert.ok(calls[1]?.includes('--read-only'));
  assert.deepEqual(calls[1]?.slice(-3), [
    image,
    '--experimental-strip-types',
    'scripts/start-offline-private-management.ts',
  ]);
  for (const result of [
    { code: 1, stdout: image },
    { code: 0, stdout: '' },
    { code: 0, stdout: `sha256:${'b'.repeat(64)}` },
  ]) {
    let count = 0;
    await assert.rejects(
      runPinnedOfflineImage(
        { imageId: image, bundleDigest: digest, network: 'synthetic', envFile: '/synthetic.env' },
        async () => {
          count++;
          return result;
        },
      ),
      /Offline launch unavailable/,
    );
    assert.equal(count, 1);
  }
  for (const imageId of ['', 'runtime:latest', `sha256:${'A'.repeat(64)}`]) {
    await assert.rejects(
      runPinnedOfflineImage(
        { imageId, bundleDigest: digest, network: 'synthetic', envFile: '/synthetic.env' },
        async () => {
          assert.fail('Invalid immutable evidence must not invoke Docker');
        },
      ),
      { message: 'Offline launch unavailable' },
    );
  }
  let callsBeforeFailure = 0;
  await assert.rejects(
    runPinnedOfflineImage(
      { imageId: image, bundleDigest: digest, network: 'synthetic', envFile: '/synthetic.env' },
      async () => {
        callsBeforeFailure++;
        return { code: callsBeforeFailure === 1 ? 0 : 1, stdout: image };
      },
    ),
    { message: 'Offline launch unavailable' },
  );
  assert.equal(callsBeforeFailure, 2);
  await assert.rejects(
    runPinnedOfflineImage(
      { imageId: image, bundleDigest: digest, network: 'synthetic', envFile: '/synthetic.env' },
      async () => {
        throw new Error('private process details');
      },
    ),
    { message: 'Offline launch unavailable' },
  );
});

test('actual in-image entrypoint hands the preflight connection to the raw launcher', {
  timeout: 30_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-offline-launch-'));
  const bootstrap = join(directory, 'bootstrap.mjs');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const sourceUrl = new URL('../src/storage/postgres-migration-sources.ts', import.meta.url).href;
  const migrationUrl = new URL('../src/storage/postgres-migrations.ts', import.meta.url).href;
  await writeFile(
    bootstrap,
    `
    import { PGlite } from ${JSON.stringify(import.meta.resolve('@electric-sql/pglite'))};
    import { loadPostgresMigrationSources } from ${JSON.stringify(sourceUrl)};
    import { applyPostgresMigrations } from ${JSON.stringify(migrationUrl)};
    export async function createBuiltinManagementPorts() {
      const db = new PGlite();
      const connection = {
        query: (sql, params) => db.query(sql, [...params]),
        transaction: (fn) => db.transaction(tx => fn({exec: sql => tx.exec(sql), query: (sql, params) => tx.query(sql, [...params])})),
        close: () => db.close(),
      };
      await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), () => 1);
      let opens = 0;
      return {origin: 'https://127.0.0.1:${port}', openConnection() {
        if (++opens !== 1) throw new Error('Preflight target was reopened');
        return connection;
      }};
    }
  `,
  );
  const child = spawn(
    process.execPath,
    [
      '--experimental-strip-types',
      fileURLToPath(new URL('../scripts/start-offline-private-management.ts', import.meta.url)),
    ],
    {
      env: {
        ...process.env,
        OPENGRANTER_MANAGEMENT_AUTH_MODE: 'builtin',
        OPENGRANTER_MANAGEMENT_BOOTSTRAP_MODULE: bootstrap,
        OPENGRANTER_OFFLINE_BUNDLE_SHA256: digest,
        OPENGRANTER_MANAGEMENT_HOST: '127.0.0.1',
        OPENGRANTER_MANAGEMENT_PORT: String(port),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  let stderr = '';
  const closed = once(child, 'close');
  try {
    await new Promise<void>((resolve, reject) => {
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
        if (stderr.includes('Gateway listening')) resolve();
      });
      child.on('error', reject);
      child.on('close', () => reject(new Error(stderr)));
    });
    child.kill('SIGTERM');
    assert.equal((await closed)[0], 0);
  } finally {
    child.kill('SIGKILL');
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
});
