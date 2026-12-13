import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { executeProtectedImportOperator } from '../src/configuration/protected-import-operator.ts';
import { CONFIGURATION_015, RESERVATIONS_015 } from '../src/storage/owned-storage-schema.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationConnection,
  type MigrationTransaction,
} from '../src/storage/postgres-migrations.ts';
import { syntheticHandoff } from './fixtures/protected-handoff.ts';
import {
  type MigrationTestDatabase,
  openMigrationTestDatabase,
} from './helpers/migration-test-database.ts';

const unavailable = { status: 503, outcome: 'unavailable' };
const script = fileURLToPath(new URL('../scripts/protected-import.ts', import.meta.url));
const nodeArgs = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', script];
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const runSync = (args: readonly string[], input: string | Buffer, timeout = 10000) =>
  spawnSync(process.execPath, [...nodeArgs, ...args], { input, encoding: 'utf8', timeout });
const sha256 = (sql: string) => createHash('sha256').update(sql).digest('hex');

async function waitFor(path: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await exists(path))) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for synthetic marker');
    await delay(20);
  }
}

/** Synthetic adapter with empty ports; markers prove setup, parsing, clearing and cleanup. */
function markerAdapter(
  dir: string,
  options: { readonly closeDelayMs?: number; readonly wrapStdin?: 'buffer' | 'uint8array' } = {},
) {
  return `import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const dir = ${JSON.stringify(dir)};
const options = ${JSON.stringify(options)};
const marker = (name) => writeFileSync(dir + '/' + name, name);
const seen = [];
export async function openOperator() {
  marker('opened');
  const parse = JSON.parse;
  JSON.parse = (...args) => {
    marker('parsed');
    const value = parse(...args);
    // Only a digest of the successfully parsed text is recorded, never the private request.
    writeFileSync(dir + '/parsed-digest', createHash('sha256').update(args[0]).digest('hex'));
    return value;
  };
  if (options.wrapStdin) {
    const original = process.stdin[Symbol.asyncIterator].bind(process.stdin);
    process.stdin[Symbol.asyncIterator] = async function* () {
      for await (const chunk of original()) {
        const value = options.wrapStdin === 'uint8array' ? new Uint8Array(chunk) : chunk;
        seen.push(value);
        marker('received');
        yield value;
      }
    };
  }
  return { ports: {}, close: async () => {
    marker('closing');
    if (seen.length) marker(seen.every((chunk) => chunk.every((byte) => byte === 0)) ? 'zeroed' : 'retained');
    await new Promise((resolve) => setTimeout(resolve, options.closeDelayMs ?? 0));
    marker('closed');
  } };
}`;
}

const markers = [
  'opened',
  'parsed',
  'parsed-digest',
  'received',
  'closing',
  'zeroed',
  'retained',
  'closed',
];
async function resetMarkers(dir: string) {
  for (const name of markers) await rm(join(dir, name), { force: true });
}

function assertUnavailable(result: { status: number | null; stdout: string; stderr: string }) {
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), unavailable);
  assert.equal(result.stdout.includes('synthetic-private'), false);
}

test('executable fails privately without explicit adapter and closes on invalid input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-cli-synthetic-'));
  try {
    const adapter = join(dir, 'adapter.mjs');
    await writeFile(adapter, markerAdapter(dir));
    const token = '{"accessToken":"synthetic-private-token"}';
    const invalidUtf8 = Buffer.concat([
      Buffer.from('{"requestId":"'),
      Buffer.from([0xff, 0xfe]),
      Buffer.from('","accessToken":"synthetic-private-token"}'),
    ]);
    for (const [args, input, expected] of [
      [[], token, { opened: false, parsed: false }],
      [[relative(process.cwd(), adapter)], token, { opened: false, parsed: false }],
      [[adapter, 'extra'], token, { opened: false, parsed: false }],
      [[adapter], token, { opened: true, parsed: true }],
      [[adapter], '{invalid synthetic-private-token', { opened: true, parsed: true }],
      [[adapter], 'x'.repeat(1048577), { opened: true, parsed: false }],
      [[adapter], invalidUtf8, { opened: true, parsed: false }],
    ] as const) {
      // A fresh marker per case proves each run independently reached close().
      await resetMarkers(dir);
      assertUnavailable(runSync(args, input));
      assert.equal(await exists(join(dir, 'opened')), expected.opened);
      assert.equal(await exists(join(dir, 'closed')), expected.opened);
      assert.equal(await exists(join(dir, 'parsed')), expected.parsed);
    }
    for (const source of [
      'export const other = 1;',
      `export async function openOperator() { throw new Error('synthetic-private-token'); }`,
      'export async function openOperator() { return { ports: {} }; }',
      `throw new Error('synthetic-private-token');`,
    ]) {
      await writeFile(adapter, source);
      assertUnavailable(runSync([adapter], '{}'));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('executable clears the original stdin byte chunks before cleanup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-cli-synthetic-'));
  try {
    const adapter = join(dir, 'adapter.mjs');
    const input = '{"accessToken":"synthetic-private-token"}';
    for (const wrapStdin of ['buffer', 'uint8array'] as const) {
      await writeFile(adapter, markerAdapter(dir, { wrapStdin }));
      await resetMarkers(dir);
      assertUnavailable(runSync([adapter], input));
      // The exact request bytes parse once: each received chunk is joined exactly once.
      assert.equal(
        await readFile(join(dir, 'parsed-digest'), 'utf8').catch(() => `missing (${wrapStdin})`),
        sha256(input),
      );
      assert.equal(await exists(join(dir, 'received')), true);
      assert.equal(await exists(join(dir, 'retained')), false);
      assert.equal(await exists(join(dir, 'zeroed')), true);
      assert.equal(await exists(join(dir, 'closed')), true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  test(`${signal} interrupts a blocked stdin read and a repeated signal cannot bypass cleanup`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'operator-cli-synthetic-'));
    const adapter = join(dir, 'adapter.mjs');
    await writeFile(adapter, markerAdapter(dir, { wrapStdin: 'buffer', closeDelayMs: 500 }));
    const child = spawn(process.execPath, [...nodeArgs, adapter], { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.on('close', (code, received) => resolve({ code, signal: received })),
    );
    try {
      await waitFor(join(dir, 'opened'), 10000);
      // Leave stdin open with a partial private request so the read stays blocked.
      child.stdin.write('{"accessToken":"synthetic-private-token"');
      await waitFor(join(dir, 'received'));
      const started = Date.now();
      child.kill(signal);
      await waitFor(join(dir, 'closing'));
      child.kill(signal);
      const result = await exited;
      assert.ok(Date.now() - started < 5000);
      assert.deepEqual(result, { code: 1, signal: null });
      assert.equal(stderr, '');
      assert.deepEqual(JSON.parse(stdout), unavailable);
      assert.equal(await exists(join(dir, 'zeroed')), true);
      assert.equal(await exists(join(dir, 'closed')), true);
      assert.equal(await exists(join(dir, 'parsed')), false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      await rm(dir, { recursive: true, force: true });
    }
  });
}

interface OperatorFixture {
  readonly db: MigrationTestDatabase;
  readonly dir: string;
  readonly configuration: {
    readonly manifestPath: string;
    readonly rowsPath: string;
    readonly valuesPath: string;
    readonly expectedManifestDigest: string;
    readonly expectedSnapshotId: string;
    readonly expectedGeneration: number;
  };
  readonly ports: {
    readonly connection: MigrationConnection;
    readonly namespace: string;
    readonly configuration: OperatorFixture['configuration'];
    readonly verifyAccessToken: (
      token: string,
    ) => Promise<{ issuer: string; subject: string } | undefined>;
    readonly verifyCredentialReference: (reference: string) => Promise<unknown>;
    readonly now: () => number;
  };
  readonly input: {
    readonly requestId: string;
    readonly accessToken: string;
    readonly operation: string;
    readonly confirmation: {
      readonly snapshotId: string;
      readonly generation: number;
      readonly manifestDigest: string;
    };
  };
}

/** New disposable synthetic schema with synthetic IAM and protected handoff fixtures only. */
async function operatorFixture(databaseDirectory?: string): Promise<OperatorFixture> {
  const db = await openMigrationTestDatabase(databaseDirectory);
  const dir = await mkdtemp(join(tmpdir(), 'operator-synthetic-'));
  await chmod(dir, 0o700);
  await applyPostgresMigrations(db, await loadPostgresMigrationSources(), () => 1);
  await db.exec(`INSERT INTO iam_principals VALUES ('synthetic-operator','human',true);
    INSERT INTO iam_sso_identity_bindings VALUES ('https://issuer.fixture.invalid','synthetic-subject','synthetic-operator');
    INSERT INTO iam_policies VALUES ('synthetic-policy','v1','[{"effect":"Allow","actions":["routing:WriteConfiguration","routing:ImportConfiguration"],"resources":["routing-configuration:organization"]}]');
    INSERT INTO iam_principal_policies VALUES ('synthetic-operator','synthetic-policy');`);
  const f = syntheticHandoff();
  const configuration = {
    manifestPath: join(dir, 'manifest'),
    rowsPath: join(dir, 'rows'),
    valuesPath: join(dir, 'values'),
    expectedManifestDigest: f.expectedManifestDigest,
    expectedSnapshotId: f.expectedSnapshotId,
    expectedGeneration: f.expectedGeneration,
  };
  for (const [path, bytes] of [
    [configuration.manifestPath, f.manifestBytes],
    [configuration.rowsPath, f.rowsBytes],
    [configuration.valuesPath, f.valuesBytes],
  ] as const)
    await writeFile(path, bytes, { mode: 0o600 });
  return {
    db,
    dir,
    configuration,
    ports: {
      connection: db,
      namespace: 'synthetic-operator',
      configuration,
      verifyAccessToken: async (token: string) =>
        token === 'synthetic-token'
          ? { issuer: 'https://issuer.fixture.invalid', subject: 'synthetic-subject' }
          : undefined,
      verifyCredentialReference: async (reference: string) => reference === 'secret:synthetic-1',
      now: () => 2,
    },
    input: {
      requestId: 'synthetic-request',
      accessToken: 'synthetic-token',
      operation: 'apply',
      confirmation: {
        snapshotId: f.expectedSnapshotId,
        generation: f.expectedGeneration,
        manifestDigest: f.expectedManifestDigest,
      },
    },
  };
}

async function currentSchema(db: MigrationTestDatabase): Promise<string> {
  const schema = (await db.query('SELECT current_schema() AS name')).rows[0];
  assert.ok(
    schema && typeof schema === 'object' && 'name' in schema && typeof schema.name === 'string',
  );
  return schema.name;
}

/** Synthetic database adapter for the packaged child process; never an existing database. */
function databaseAdapter(
  fixture: OperatorFixture,
  target: { readonly schema: string } | { readonly pgliteDirectory: string },
  closeThrows = false,
) {
  const portsSource = `{ connection, namespace: 'synthetic-operator', configuration: ${JSON.stringify(fixture.configuration)},
    verifyAccessToken: async token => token === 'synthetic-token' ? { issuer: 'https://issuer.fixture.invalid', subject: 'synthetic-subject' } : undefined,
    verifyCredentialReference: async reference => reference === 'secret:synthetic-1', now: () => 2 }`;
  const closeSource = `async () => { await release(); ${closeThrows ? "throw new Error('synthetic-private-token');" : ''} }`;
  if ('schema' in target) {
    const connectionModule = new URL('../src/storage/postgres-connection.ts', import.meta.url).href;
    return `import { createPostgresConnection } from ${JSON.stringify(connectionModule)};
export function openOperator() {
  const connection = createPostgresConnection(${JSON.stringify({ host: process.env.OPENGRANTER_MIGRATION_TEST_SOCKET, port: 55438, database: 'postgres', user: process.env.USER, options: `-c search_path=${target.schema}` })});
  const release = () => connection.close();
  return { ports: ${portsSource}, close: ${closeSource} };
}`;
  }
  return `import { PGlite } from ${JSON.stringify(import.meta.resolve('@electric-sql/pglite'))};
export async function openOperator() {
  const db = new PGlite(${JSON.stringify(target.pgliteDirectory)});
  const connection = { transaction: (callback) => db.transaction((tx) => callback({
    exec: (sql) => tx.exec(sql), query: (sql, params) => tx.query(sql, [...params]) })) };
  const release = () => db.close();
  return { ports: ${portsSource}, close: ${closeSource} };
}`;
}

function runOperatorChild(adapterPath: string, value: unknown) {
  const child = runSync([adapterPath], JSON.stringify(value), 60000);
  assert.equal(child.stderr, '');
  assert.equal(child.stdout.includes('synthetic-token'), false);
  const result = JSON.parse(child.stdout);
  assert.equal(child.status, result.status === 200 ? 0 : 1);
  return result;
}

test('offline operator preserves exact apply, replay, rollback, IAM and literal reference gates', async () => {
  const fixture = await operatorFixture();
  const { db, dir, input } = fixture;
  try {
    let credentialResult: unknown = true;
    let calls = 0;
    const ports = {
      ...fixture.ports,
      verifyCredentialReference: async () => {
        calls++;
        return credentialResult;
      },
    };
    const direct = (value: unknown = input) =>
      executeProtectedImportOperator(ports, value, new AbortController().signal);
    let run = direct;
    for (const override of [
      { verifyAccessToken: undefined },
      { verifyCredentialReference: undefined },
      {
        verifyAccessToken: async () => {
          throw new Error('synthetic-private-token');
        },
      },
      {
        verifyCredentialReference: async () => {
          throw new Error('synthetic-private-reference');
        },
      },
    ]) {
      assert.deepEqual(
        await executeProtectedImportOperator(
          { ...ports, ...override },
          input,
          new AbortController().signal,
        ),
        unavailable,
      );
    }
    assert.equal((await direct({ ...input, accessToken: 'rejected' })).outcome, 'denied');
    assert.equal(calls, 0);
    for (const value of [false, 'true', 1, {}]) {
      credentialResult = value;
      assert.equal((await run()).outcome, 'unavailable');
    }
    credentialResult = true;
    // Installed PostgreSQL additionally exercises the packaged child-process boundary
    // against this test's new disposable schema, never an existing account/database.
    if (process.env.OPENGRANTER_MIGRATION_TEST_SOCKET) {
      const adapterPath = join(dir, 'synthetic-adapter.mjs');
      await writeFile(adapterPath, databaseAdapter(fixture, { schema: await currentSchema(db) }), {
        mode: 0o600,
      });
      run = async (value: unknown = input) => runOperatorChild(adapterPath, value);
    }
    assert.equal((await run({ ...input, operation: 'dry-run' })).outcome, 'planned');
    assert.deepEqual((await db.query('SELECT * FROM protected_import_snapshots')).rows, []);
    assert.equal(
      (await run({ ...input, confirmation: { ...input.confirmation, generation: 2 } })).outcome,
      'conflict',
    );
    assert.equal((await run()).outcome, 'applied');
    assert.equal((await run()).outcome, 'existing');
    await db.exec(
      `UPDATE iam_policies SET version='v2',statements='[{"effect":"Allow","actions":["routing:WriteConfiguration"],"resources":["routing-configuration:organization"]}]'`,
    );
    assert.equal((await run({ ...input, operation: 'rollback' })).outcome, 'denied');
    await db.exec(
      `UPDATE iam_policies SET version='v3',statements='[{"effect":"Allow","actions":["routing:WriteConfiguration","routing:ImportConfiguration"],"resources":["routing-configuration:organization"]}]'`,
    );
    assert.equal((await run({ ...input, operation: 'rollback' })).outcome, 'rolled-back');
    assert.equal((await run({ ...input, operation: 'rollback' })).outcome, 'existing');
    assert.equal((await run()).outcome, 'conflict');
    assert.equal(
      JSON.stringify((await db.query('SELECT * FROM protected_import_audit')).rows).includes(
        'synthetic-token',
      ),
      false,
    );
    await db.exec("UPDATE schema_migrations SET checksum=repeat('0',64) WHERE version='001'");
    assert.equal((await run()).outcome, 'unavailable');
    assert.equal(
      (await executeProtectedImportOperator({}, input, new AbortController().signal)).outcome,
      'unavailable',
    );
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('operator requires exact 001..019 history and accepts only both trusted 015 checksums', async () => {
  const fixture = await operatorFixture();
  const { db, dir, ports } = fixture;
  try {
    const sources = await loadPostgresMigrationSources();
    assert.deepEqual(
      sources.map((source) => source.version),
      Array.from({ length: 19 }, (_, index) => String(index + 1).padStart(3, '0')),
    );
    const dryRun = async () =>
      (
        await executeProtectedImportOperator(
          ports,
          { ...fixture.input, operation: 'dry-run' },
          new AbortController().signal,
        )
      ).outcome;
    assert.equal(await dryRun(), 'planned');
    const latest = sources[18];
    assert.ok(latest);
    await db.exec("DELETE FROM schema_migrations WHERE version='019'");
    assert.equal(await dryRun(), 'unavailable');
    await db.exec(
      `INSERT INTO schema_migrations VALUES ('019','${sha256(latest.sql)}',1);
       INSERT INTO schema_migrations VALUES ('020','${'1'.repeat(64)}',1)`,
    );
    assert.equal(await dryRun(), 'unavailable');
    await db.exec("DELETE FROM schema_migrations WHERE version='020'");
    assert.equal(await dryRun(), 'planned');
    for (const [checksum, outcome] of [
      [RESERVATIONS_015, 'planned'],
      [CONFIGURATION_015, 'planned'],
      ['2'.repeat(64), 'unavailable'],
    ] as const) {
      await db.exec(`UPDATE schema_migrations SET checksum='${checksum}' WHERE version='015'`);
      assert.equal(await dryRun(), outcome);
    }
    await db.exec(
      `UPDATE schema_migrations SET checksum='${CONFIGURATION_015}' WHERE version='015'`,
    );
    // The application 017 reopen gate stays explicit within the complete bundle.
    await db.exec(`UPDATE schema_migrations SET checksum='${'3'.repeat(64)}' WHERE version='017'`);
    assert.equal(await dryRun(), 'unavailable');
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('operator preflight is read-only and history is re-verified inside the mutating transaction', async () => {
  const fixture = await operatorFixture();
  const { db, dir, input } = fixture;
  try {
    // A this-bound connection proves the validated port keeps the original object identity.
    class RecordingConnection implements MigrationConnection {
      readonly transactions: string[][] = [];
      readonly #db: MigrationConnection;
      constructor(target: MigrationConnection) {
        this.#db = target;
      }
      transaction<T>(callback: (tx: MigrationTransaction) => Promise<T>): Promise<T> {
        const log: string[] = [];
        this.transactions.push(log);
        return this.#db.transaction((tx) =>
          callback({
            exec: (sql) => {
              log.push(sql);
              return tx.exec(sql);
            },
            query: (sql, params) => {
              log.push(sql);
              return tx.query(sql, params);
            },
          }),
        );
      }
    }
    // History changed after the preflight committed must still fail closed before mutation.
    let transactions = 0;
    const tampering: MigrationConnection = {
      transaction: async (callback) => {
        const first = ++transactions === 1;
        const result = await db.transaction(callback);
        if (first) await db.exec("DELETE FROM schema_migrations WHERE version='018'");
        return result;
      },
    };
    assert.deepEqual(
      await executeProtectedImportOperator(
        { ...fixture.ports, connection: tampering },
        input,
        new AbortController().signal,
      ),
      unavailable,
    );
    assert.ok(transactions > 1);
    assert.deepEqual((await db.query('SELECT * FROM protected_import_snapshots')).rows, []);
    const latest = (await loadPostgresMigrationSources())[17];
    assert.ok(latest);
    await db.exec(`INSERT INTO schema_migrations VALUES ('018','${sha256(latest.sql)}',1)`);

    const recording = new RecordingConnection(db);
    assert.equal(
      (
        await executeProtectedImportOperator(
          { ...fixture.ports, connection: recording },
          input,
          new AbortController().signal,
        )
      ).outcome,
      'applied',
    );
    const [preflight] = recording.transactions;
    assert.ok(preflight);
    assert.equal(preflight[0], 'SET TRANSACTION READ ONLY');
    assert.match(preflight[1] ?? '', /FROM schema_migrations/u);
    assert.equal(
      preflight.some((sql) => /^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/iu.test(sql)),
      false,
    );
    const mutating = recording.transactions.find((log) =>
      log.some((sql) => sql.includes('INSERT INTO protected_import_snapshots')),
    );
    assert.ok(mutating);
    const history = mutating.findIndex((sql) => sql.includes('FROM schema_migrations'));
    assert.ok(history >= 0);
    assert.ok(
      history < mutating.findIndex((sql) => sql.includes('INSERT INTO protected_import_snapshots')),
    );
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('operator validates namespace and snapshots ports before any database access', async () => {
  const fixture = await operatorFixture();
  const { db, dir, input } = fixture;
  try {
    let transactions = 0;
    const counting: MigrationConnection = {
      transaction: (callback) => {
        transactions++;
        return db.transaction(callback);
      },
    };
    for (const namespace of ['Invalid Namespace', '-synthetic', '']) {
      assert.deepEqual(
        await executeProtectedImportOperator(
          { ...fixture.ports, connection: counting, namespace },
          input,
          new AbortController().signal,
        ),
        unavailable,
      );
    }
    assert.equal(transactions, 0);
    // Ports mutated after validation cannot replace the validated trusted inputs.
    const mutable: Record<string, unknown> = { ...fixture.ports, connection: counting };
    const pending = executeProtectedImportOperator(
      mutable,
      { ...input, operation: 'dry-run' },
      new AbortController().signal,
    );
    mutable.namespace = 'Invalid Namespace';
    mutable.verifyAccessToken = async () => undefined;
    mutable.connection = { transaction: () => Promise.reject(new Error('synthetic')) };
    assert.equal((await pending).outcome, 'planned');
    assert.ok(transactions > 0);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('executable reports unavailable when cleanup fails after a committed apply', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operator-db-synthetic-'));
  const databaseDirectory = join(root, 'database');
  const fixture = await operatorFixture(databaseDirectory);
  const { dir, input } = fixture;
  let open: MigrationTestDatabase | undefined = fixture.db;
  try {
    const target = process.env.OPENGRANTER_MIGRATION_TEST_SOCKET
      ? { schema: await currentSchema(fixture.db) }
      : { pgliteDirectory: databaseDirectory };
    await open.close();
    open = undefined;
    const adapterPath = join(dir, 'synthetic-adapter.mjs');
    await writeFile(adapterPath, databaseAdapter(fixture, target, true), { mode: 0o600 });
    assert.deepEqual(runOperatorChild(adapterPath, input), unavailable);
    open = await openMigrationTestDatabase(databaseDirectory);
    // Cleanup failure follows a committed operation: reconcile by exact replay.
    assert.deepEqual((await open.query('SELECT state FROM protected_import_snapshots')).rows, [
      { state: 'applied' },
    ]);
    await open.close();
    open = undefined;
    await writeFile(adapterPath, databaseAdapter(fixture, target), { mode: 0o600 });
    assert.equal(runOperatorChild(adapterPath, input).outcome, 'existing');
  } finally {
    await open?.close();
    await rm(dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
