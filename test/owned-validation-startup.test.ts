import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrationBundleDigest } from '../src/gateway/offline-private-launch.ts';
import {
  prepareValidatedOwnedGatewayConnection,
  startValidatedPostgresOwnedRoutingGateway,
} from '../src/gateway/postgres-gateway-runtime.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

const unavailable = { message: 'Gateway startup unavailable' };
const target = { systemIdentifier: '123456', databaseOid: 42 };
const handler = {
  host: '127.0.0.1',
  port: 0,
  now: () => 1000,
  newRequestId: () => 'validation-test',
  loadRuntimeApproval: async () => undefined,
  readHealth: () => {
    throw new Error('unavailable');
  },
  bindingKey: { id: 'test', key: Buffer.alloc(32, 42) },
  resolveSecret: async () => undefined,
  resolveEvidence: async () => undefined,
};

async function fixture() {
  const db = new PGlite();
  const sources = await loadPostgresMigrationSources();
  await applyPostgresMigrations(
    {
      transaction: (callback) =>
        db.transaction((tx) =>
          callback({
            exec: (sql) => tx.exec(sql),
            query: (sql, params) => tx.query(sql, [...params]),
          }),
        ),
    },
    sources,
    () => 1000,
  );
  let opens = 0;
  let closes = 0;
  let actualTarget: readonly unknown[] = [
    { system: target.systemIdentifier, oid: target.databaseOid },
  ];
  const statements: string[] = [];
  const connection: PostgresConnection = {
    query: (sql, params) => db.query(sql, [...params]),
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: async (sql) => {
            statements.push(sql);
            assert.ok(
              sql === 'SET TRANSACTION READ ONLY' || /^SELECT FROM [a-z_]+ LIMIT 0$/u.test(sql),
              'runtime must execute no DDL',
            );
            return tx.exec(sql);
          },
          query: async (sql, params) => {
            statements.push(sql);
            if (sql.includes('pg_control_system()')) return { rows: actualTarget };
            return tx.query(sql, [...params]);
          },
        }),
      ),
    close: async () => {
      closes++;
      await db.close();
    },
  };
  return {
    db,
    statements,
    counts: () => ({ opens, closes }),
    setTarget: (rows: readonly unknown[]) => {
      actualTarget = rows;
    },
    options: {
      expectedBundleDigest: migrationBundleDigest(sources),
      target,
      openConnection: async () => {
        opens++;
        return connection;
      },
    },
  };
}

test('validated owned startup uses one restricted connection and single-use handoff', async () => {
  const f = await fixture();
  const prepared = await prepareValidatedOwnedGatewayConnection(f.options);
  const runtime = await startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared });
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.address.port}/v1/models`);
    assert.equal(response.status, 401);
    await response.arrayBuffer();
    await assert.rejects(
      startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared }),
      unavailable,
    );
    assert.deepEqual(f.counts(), { opens: 1, closes: 0 });
  } finally {
    const closing = runtime.close();
    assert.equal(runtime.close(), closing);
    await closing;
  }
  assert.deepEqual(f.counts(), { opens: 1, closes: 1 });
});

for (const failure of ['missing', 'checksum', 'extra', 'target', 'absent-target'] as const) {
  test(`validation denies ${failure} and closes without runtime DDL`, async () => {
    const f = await fixture();
    if (failure === 'missing')
      await f.db.exec("DELETE FROM schema_migrations WHERE version = '020'");
    if (failure === 'checksum')
      await f.db.exec(
        "UPDATE schema_migrations SET checksum = repeat('a', 64) WHERE version = '020'",
      );
    if (failure === 'extra')
      await f.db.exec("INSERT INTO schema_migrations VALUES ('999', repeat('a', 64), 1000)");
    if (failure === 'target') f.setTarget([{ system: '999', oid: 42 }]);
    if (failure === 'absent-target') f.setTarget([]);
    await assert.rejects(prepareValidatedOwnedGatewayConnection(f.options), unavailable);
    assert.deepEqual(f.counts(), { opens: 1, closes: 1 });
  });
}

test('invalid pins deny before opening; abandoned and forged handoffs deny', async () => {
  const f = await fixture();
  await assert.rejects(
    prepareValidatedOwnedGatewayConnection({ ...f.options, expectedBundleDigest: 'a'.repeat(64) }),
    unavailable,
  );
  assert.deepEqual(f.counts(), { opens: 0, closes: 0 });
  const prepared = await prepareValidatedOwnedGatewayConnection(f.options);
  await prepared.close();
  await prepared.close();
  await assert.rejects(
    startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared }),
    unavailable,
  );
  await assert.rejects(
    startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared: { close: async () => {} } }),
    unavailable,
  );
  assert.equal(f.counts().closes, 1);
});

test('handler construction failure closes prevalidated connection', async () => {
  const f = await fixture();
  const prepared = await prepareValidatedOwnedGatewayConnection(f.options);
  await assert.rejects(
    startValidatedPostgresOwnedRoutingGateway({
      ...handler,
      prepared,
      bindingKey: { id: 'bad', key: Buffer.alloc(1) },
    }),
    unavailable,
  );
  assert.equal(f.counts().closes, 1);
});

test('changing prepared accessor cannot start two listeners on one owned connection', async () => {
  const f = await fixture();
  const prepared = await prepareValidatedOwnedGatewayConnection(f.options);
  let reads = 0;
  const runtime = await startValidatedPostgresOwnedRoutingGateway({
    ...handler,
    get prepared() {
      reads++;
      return reads === 1 ? prepared : { close: async () => {} };
    },
  });
  let duplicate: Awaited<ReturnType<typeof startValidatedPostgresOwnedRoutingGateway>> | undefined;
  try {
    await assert.rejects(async () => {
      duplicate = await startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared });
    }, unavailable);
    assert.equal(reads, 1);
    assert.deepEqual(f.counts(), { opens: 1, closes: 0 });
  } finally {
    await runtime.close();
    await duplicate?.close().catch(() => {});
  }
  assert.equal(f.counts().closes, 1);
});

test('throwing enumerable startup getter sanitizes failure and closes consumed connection once', async () => {
  const f = await fixture();
  const prepared = await prepareValidatedOwnedGatewayConnection(f.options);
  try {
    await assert.rejects(
      startValidatedPostgresOwnedRoutingGateway({
        ...handler,
        prepared,
        get now(): () => number {
          throw new Error('private getter detail');
        },
      }),
      (error: unknown) => {
        assert.equal((error as Error).message, unavailable.message);
        assert.equal((error as Error).cause, undefined);
        return true;
      },
    );
    await prepared.close();
    await assert.rejects(
      startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared }),
      unavailable,
    );
    assert.deepEqual(f.counts(), { opens: 1, closes: 1 });
  } finally {
    await prepared.close();
    await f.db.close().catch(() => {});
  }
});

test('invalid listener input closes consumed connection and cannot be retried', async () => {
  const f = await fixture();
  const prepared = await prepareValidatedOwnedGatewayConnection(f.options);
  await assert.rejects(
    startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared, port: -1 }),
    { name: 'InvalidGatewayRuntimeInput' },
  );
  await assert.rejects(
    startValidatedPostgresOwnedRoutingGateway({ ...handler, prepared }),
    unavailable,
  );
  assert.equal(f.counts().closes, 1);
});

test('target read and cleanup failure expose no infrastructure details', async () => {
  let closes = 0;
  const sources = await loadPostgresMigrationSources();
  await assert.rejects(
    prepareValidatedOwnedGatewayConnection({
      expectedBundleDigest: migrationBundleDigest(sources),
      target,
      openConnection: async () => ({
        query: async () => {
          throw new Error('private-query');
        },
        transaction: async () => {
          throw new Error('private-target');
        },
        close: async () => {
          closes++;
          throw new Error('private-cleanup');
        },
      }),
    }),
    (error: unknown) => {
      assert.equal((error as Error).message, unavailable.message);
      assert.equal((error as Error).cause, undefined);
      return true;
    },
  );
  assert.equal(closes, 1);
});
