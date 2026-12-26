import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { createPostgresBuiltinProviderAccountsPort } from '../src/gateway/postgres-builtin-provider-accounts.ts';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import { createPostgresConnection } from '../src/storage/postgres-connection.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

const native = Boolean(
  process.env.IAMROUTER_MIGRATION_TEST_SOCKET || process.env.IAMROUTER_TEST_DATABASE_URL,
);
function nativeConfig() {
  return process.env.IAMROUTER_TEST_DATABASE_URL
    ? { connectionString: process.env.IAMROUTER_TEST_DATABASE_URL }
    : {
        host: process.env.IAMROUTER_MIGRATION_TEST_SOCKET,
        port: 55438,
        database: 'postgres',
        user: process.env.USER,
      };
}
async function metadataFixture() {
  if (!process.env.IAMROUTER_TEST_DATABASE_URL) return selfServiceFixture();
  const admin = createPostgresConnection(nativeConfig());
  const schema = `metadata_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`, []);
  const db = createPostgresConnection({ ...nativeConfig(), options: `-c search_path=${schema}` });
  return selfServiceFixture({
    query: (sql) => db.query(sql, []),
    exec: (sql) => db.query(sql, []),
    transaction: db.transaction,
    async close() {
      await db.close();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`, []);
      await admin.close();
    },
  });
}

test('optional metadata query failure never aborts normal model and router writes', async () => {
  const f = await metadataFixture();
  try {
    await f.addAccount({ accountId: 'optional' });
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    // An allowed schema and SELECT permission can still fail at query execution.
    await f.connection.query(
      'ALTER TABLE self_service_model_metadata RENAME TO metadata_backing',
      [],
    );
    await f.connection.query(
      `CREATE VIEW self_service_model_metadata AS
      SELECT account_id, upstream_model_id, primary_modality, sub_modality,
        input_modalities, output_modalities, supported_endpoints, classification_source,
        observed_at_ms FROM metadata_backing WHERE 1 / (observed_at_ms - observed_at_ms) > 0`,
      [],
    );
    await f.connection.query(
      `INSERT INTO metadata_backing VALUES
      ('optional','gpt-4o-mini','chat',NULL,NULL,NULL,'[]','provider',1000)`,
      [],
    );
    const cold = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    assert.equal(
      await cold.sharedMetadataStatus(),
      'unavailable',
      'a fresh indicator must execute a read, not trust the probe',
    );
    const logs: unknown[] = [];
    const service = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      log: (entry) => logs.push(entry),
    });
    const model = {
      id: 'optional-model',
      accountId: 'optional',
      upstreamModelId: 'gpt-4o-mini',
      enabled: true,
    };
    await service.writeModel(actor, { action: 'create', model });
    await service.writeModel(actor, { action: 'set-enabled', id: model.id, enabled: false });
    await service.writeModel(actor, { action: 'activate', models: [model] });
    await service.writeModel(actor, {
      action: 'update',
      model: { ...model, displayName: 'Updated' },
    });
    await service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/optional',
          displayName: 'Optional',
          strategy: 'priority',
          candidates: [{ modelId: model.id, priority: 0 }],
        },
      ],
    });
    assert.equal((await service.listModels())[0]?.enabled, true);
    assert.equal(await service.sharedMetadataStatus(), 'unavailable');
    assert.ok(logs.length <= 2, JSON.stringify(logs));
  } finally {
    await f.close();
  }
});

test('wrong account/model column types are degraded and normal revocation/settings saves remain usable', async () => {
  for (const column of ['account_id', 'upstream_model_id']) {
    const f = await metadataFixture();
    try {
      const service = createSelfServiceModels({
        connection: f.connection,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        log: () => {
          throw new Error('monitor unavailable');
        },
      });
      await f.addAccount({ accountId: 'wrong-type' });
      await f.exec(
        await readFile(
          new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
          'utf8',
        ),
      );
      await f.connection.query(
        `ALTER TABLE self_service_model_metadata DROP CONSTRAINT self_service_model_metadata_${column}_check`,
        [],
      );
      await f.connection.query(
        `ALTER TABLE self_service_model_metadata ALTER COLUMN ${column} TYPE ${column === 'account_id' ? 'integer USING 1' : 'uuid USING NULL::uuid'}`,
        [],
      );
      const model = {
        id: 'wrong-type',
        accountId: 'wrong-type',
        upstreamModelId: 'gpt-4o-mini',
        enabled: true,
      };
      await service.writeModel(actor, { action: 'create', model });
      await service.writeModel(actor, { action: 'set-enabled', id: model.id, enabled: false });
      await service.writeModel(actor, {
        action: 'update',
        model: { ...model, displayName: 'Changed' },
      });
      await service.saveRouters(actor, {
        expectedGeneration: 0,
        routers: [
          { id: 'router/wrong-type', strategy: 'priority', candidates: [{ modelId: model.id }] },
        ],
      });
      assert.equal(await service.sharedMetadataStatus(), 'unavailable');
      assert.equal(
        (await f.accounts.write(actor, { action: 'delete', accountId: 'wrong-type' })).status,
        'ok',
      );
    } finally {
      await f.close();
    }
  }
});

test('native metadata lock and statement timeouts are bounded, recoverable and restore authoritative settings', {
  skip: !native,
}, async () => {
  const f = await metadataFixture();
  let pool: pg.Pool | undefined;
  try {
    await f.addAccount({ accountId: 'timeouts' });
    await f.addAccount({ accountId: 'cleanup-timeouts' });
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const schema = (
      (await f.connection.query('SELECT current_schema() AS name', [])).rows[0] as { name: string }
    ).name;
    pool = new pg.Pool({
      ...nativeConfig(),
      options: `-c search_path=${schema}`,
    });
    const blocker = await pool.connect();
    let clock = 1000;
    const logs: unknown[] = [];
    const service = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => clock,
      log: (entry) => logs.push(entry),
    });
    const model = {
      id: 'timeouts',
      accountId: 'timeouts',
      upstreamModelId: 'gpt-4o-mini',
      enabled: true,
    };
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK self_service_model_metadata IN ACCESS EXCLUSIVE MODE');
      const started = performance.now();
      await service.writeModel(actor, { action: 'create', model });
      for (let n = 0; n < 20; n++) await service.listProjectedModels();
      assert.ok(
        performance.now() - started < 2500,
        'metadata retries must not multiply lock waits',
      );
      assert.equal(await service.sharedMetadataStatus(), 'unavailable');
      assert.equal(logs.length, 1);
      assert.equal(
        (await f.accounts.write(actor, { action: 'delete', accountId: 'cleanup-timeouts' })).status,
        'ok',
      );
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    clock += 1001;
    await service.listProjectedModels();
    assert.equal(await service.sharedMetadataStatus(), 'available');
    // Force a real statement timeout after the probe, rather than a schema/privilege early return.
    await f.connection.query(
      'ALTER TABLE self_service_model_metadata RENAME TO metadata_backing',
      [],
    );
    await f.connection.query(
      `INSERT INTO metadata_backing VALUES ('timeouts','gpt-4o-mini','chat',NULL,NULL,NULL,'[]','provider',1000)`,
      [],
    );
    await f.connection.query(
      `CREATE VIEW self_service_model_metadata AS SELECT * FROM metadata_backing WHERE pg_sleep(1) IS NULL`,
      [],
    );
    await service.writeModel(actor, { action: 'set-enabled', id: model.id, enabled: false });
    assert.equal(await service.sharedMetadataStatus(), 'unavailable');
    assert.equal(logs.length, 2, 'only a recovered read starts a new failure episode');
    await f.connection.transaction(async (tx) => {
      await tx.query("SET LOCAL statement_timeout = '700ms'", []);
      await tx.query("SET LOCAL lock_timeout = '600ms'", []);
      clock += 1001;
      await service.loadClassifications([model], tx, true);
      const settings = (
        await tx.query(
          "SELECT current_setting('statement_timeout') AS s, current_setting('lock_timeout') AS l",
          [],
        )
      ).rows[0];
      assert.deepEqual(settings, { s: '700ms', l: '600ms' });
      await tx.query('SELECT 1', []);
    });
  } finally {
    await pool?.end();
    await f.close();
  }
});

test('partial metadata DELETE without SELECT cannot retain an account or credential', {
  skip: !native,
}, async () => {
  const f = await metadataFixture();
  const role = `metadata_${randomUUID().replaceAll('-', '')}`;
  let restricted: ReturnType<typeof createPostgresConnection> | undefined;
  try {
    await f.addAccount({ accountId: 'cleanup' });
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const schema = (
      (await f.connection.query('SELECT current_schema() AS name', [])).rows[0] as { name: string }
    ).name;
    await f.connection.query(
      `CREATE ROLE ${role}; GRANT USAGE ON SCHEMA ${schema} TO ${role}; GRANT ALL ON ALL TABLES IN SCHEMA ${schema} TO ${role}; GRANT ALL ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}; REVOKE SELECT ON self_service_model_metadata FROM ${role}`,
      [],
    );
    restricted = createPostgresConnection({
      ...nativeConfig(),
      options: `-c search_path=${schema} -c role=${role}`,
    });
    const logs: unknown[] = [];
    const service = createSelfServiceModels({
      connection: restricted,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      log: (entry) => logs.push(entry),
    });
    const entry = {
      id: 'gpt-4o-mini',
      modality: 'chat' as const,
      classificationSource: 'provider' as const,
    };
    const pair = { accountId: 'cleanup', upstreamModelId: entry.id };
    for (let n = 0; n < 10; n++) {
      await service.recordClassifications('cleanup', [entry]);
      await service.loadClassifications([pair]);
    }
    assert.equal(logs.length, 2, 'missing SELECT cannot alternate read/write log health');
    await f.connection.query(
      `GRANT SELECT ON self_service_model_metadata TO ${role}; REVOKE UPDATE ON self_service_model_metadata FROM ${role}`,
      [],
    );
    for (let n = 0; n < 10; n++) {
      await service.recordClassifications('cleanup', [entry]);
      await service.loadClassifications([pair]);
    }
    assert.equal(await service.sharedMetadataStatus(), 'unavailable');
    assert.equal(logs.length, 2, 'successful reads cannot repeatedly reset the failed write log');
    await f.connection.query(`GRANT UPDATE ON self_service_model_metadata TO ${role}`, []);
    await service.recordClassifications('cleanup', [entry]);
    assert.equal(await service.sharedMetadataStatus(), 'available');
    await f.connection.query(`REVOKE SELECT ON self_service_model_metadata FROM ${role}`, []);
    const accounts = createPostgresBuiltinProviderAccountsPort({
      connection: restricted,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    assert.equal(
      (await accounts.write(actor, { action: 'delete', accountId: 'cleanup' })).status,
      'ok',
    );
    assert.equal(
      (await f.connection.query('SELECT * FROM management_provider_accounts', [])).rows.length,
      0,
    );
    assert.equal(
      (await f.connection.query('SELECT * FROM provider_credential_envelopes', [])).rows.length,
      0,
    );
  } finally {
    await restricted?.close();
    await f.connection.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`, []);
    await f.close();
  }
});

test('failed refresh stays degraded across successful reads and recovers after a successful write', async () => {
  const f = await metadataFixture();
  try {
    await f.addAccount({ accountId: 'refresh' });
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.exec(`CREATE FUNCTION reject_metadata() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic-secret-do-not-log'; END $$;
      CREATE TRIGGER reject_metadata BEFORE INSERT ON self_service_model_metadata FOR EACH ROW EXECUTE FUNCTION reject_metadata()`);
    let clock = 1000;
    const logs: unknown[] = [];
    const service = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => clock,
      log: (entry) => logs.push(entry),
    });
    const entry = {
      id: 'gpt-4o-mini',
      modality: 'image' as const,
      classificationSource: 'provider' as const,
    };
    await service.recordClassifications('refresh', [entry]);
    const model = { id: 'refresh', accountId: 'refresh', upstreamModelId: entry.id, enabled: true };
    await assert.rejects(service.writeModel(actor, { action: 'create', model }), {
      code: 'model_modality_unsupported',
    });
    for (let n = 0; n < 20; n++) {
      await service.loadClassifications([model]);
      await service.recordClassifications('refresh', [entry]);
      assert.equal(await service.sharedMetadataStatus(), 'unavailable');
    }
    assert.deepEqual(logs, [
      {
        event: 'self_service_model_metadata_unavailable',
        status: 'unavailable',
        reason: 'write_failed',
      },
    ]);
    await f.connection.query('DROP TRIGGER reject_metadata ON self_service_model_metadata', []);
    clock += 1001;
    await service.recordClassifications('refresh', [{ ...entry, modality: 'chat' }]);
    assert.equal(await service.sharedMetadataStatus(), 'available');
    await service.writeModel(actor, { action: 'create', model });
    const restarted = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => clock,
    });
    assert.equal((await restarted.listProjectedModels())[0]?.modality, 'chat');
  } finally {
    await f.close();
  }
});

test('authoritative audit failure still rolls back model and provider-account changes', async () => {
  const f = await metadataFixture();
  try {
    await f.addAccount({ accountId: 'authoritative' });
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.exec(`CREATE FUNCTION reject_authoritative_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic-secret-do-not-log'; END $$;
      CREATE TRIGGER reject_model_audit BEFORE INSERT ON self_service_management_audit FOR EACH ROW EXECUTE FUNCTION reject_authoritative_audit();
      CREATE TRIGGER reject_account_audit BEFORE INSERT ON management_provider_account_audit FOR EACH ROW EXECUTE FUNCTION reject_authoritative_audit()`);
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        model: { id: 'authoritative', accountId: 'authoritative', upstreamModelId: 'gpt-4o-mini' },
      }),
      native
        ? (error: unknown) => !String(error).includes('synthetic-secret')
        : /synthetic-secret-do-not-log/,
    );
    assert.equal((await f.service.listModels()).length, 0);
    await assert.rejects(
      f.accounts.write(actor, { action: 'delete', accountId: 'authoritative' }),
      native
        ? (error: unknown) => !String(error).includes('synthetic-secret')
        : /synthetic-secret-do-not-log/,
    );
    assert.equal(
      (await f.connection.query('SELECT * FROM management_provider_accounts', [])).rows.length,
      1,
    );
    assert.equal(
      (await f.connection.query('SELECT * FROM provider_credential_envelopes', [])).rows.length,
      1,
    );
  } finally {
    await f.close();
  }
});
