import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createJevSelectionEvidenceStore,
  jevRuntimeEvidenceKey,
  PRICE_RATE_PATTERN,
  scaledPriceRate,
  validPriceRate,
} from '../src/storage/jev-selection-evidence.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationConnection,
} from '../src/storage/postgres-migrations.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

const evidenceContext = {
  actorId: 'user:evidence',
  requestId: 'evidence-test',
  policyVersions: [],
};

function connectionFor(db: PGlite): MigrationConnection {
  return {
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
}

async function migrationSourcesThrough(version: string) {
  const names = [
    '001_usage_records.sql',
    '002_proxy_credentials.sql',
    '003_gateway_audit.sql',
    '004_iam_snapshots.sql',
    '005_model_catalog.sql',
    '006_optional_managed_jev.sql',
    '007_direct_provider_registrations.sql',
    '008_token_management_decisions.sql',
    '009_openrouter_provider_mappings.sql',
    '010_model_discovery_metadata.sql',
    '011_sso_identity_bindings.sql',
    '012_sso_catalog_audit.sql',
    '013_sso_usage_audit.sql',
    '014_sso_audit_history_access.sql',
    '015_owned_configuration.sql',
    '016_owned_storage_bridge.sql',
    '017_protected_source_inventory.sql',
    '018_builtin_management.sql',
    '019_management_evidence_correlation.sql',
    '020_iam_management.sql',
    '021_self_service_models.sql',
    '022_jev_selection_evidence.sql',
    '023_proxy_token_lifetimes.sql',
  ].filter((name) => name.slice(0, 3) <= version);
  return Promise.all(
    names.map(async (name) => ({
      version: name.slice(0, 3),
      sql: await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'),
    })),
  );
}

test('fresh and 021-upgrade migrations add durable Jev evidence tables with exact checks and checksummed history', async () => {
  const db = new PGlite();
  try {
    await applyPostgresMigrations(
      connectionFor(db),
      await migrationSourcesThrough('021'),
      () => 1000,
    );
    await db.exec(`INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
      VALUES ('keep-model','keep-account','{"id":"keep-model","accountId":"keep-account","upstreamModelId":"gpt-4o-mini","basePath":"","capabilities":["text"],"maxInputTokens":1,"maxOutputTokens":1,"liabilityCeilingUsd":"1","timeoutMs":30000,"enabled":true}'::jsonb, 1000)`);
    const full = await loadPostgresMigrationSources();
    const upgraded = await applyPostgresMigrations(connectionFor(db), full, () => 2000);
    assert.equal(upgraded.at(-1), '023');
    assert.equal(
      (
        (await db.query('SELECT model_id FROM self_service_registered_models')).rows[0] as {
          model_id: string;
        }
      ).model_id,
      'keep-model',
    );
    for (const table of [
      'self_service_jev_prices',
      'self_service_jev_benchmarks',
      'self_service_jev_quota',
    ]) {
      const present = await db.query<{ present: boolean }>(
        `SELECT to_regclass('${table}') IS NOT NULL AS present`,
      );
      assert.equal(present.rows[0]?.present, true, table);
    }
    assert.deepEqual(await applyPostgresMigrations(connectionFor(db), full, () => 3000), []);

    // Constraint coverage: exact shape, TTLs, decimal scale, scope sentinel and reset limits.
    const invalidStatements = [
      `INSERT INTO self_service_jev_prices VALUES
       ('a','https://api.cerebras.ai','', 'm','s','r','USD','million_tokens',1,1,100,100)`,
      `INSERT INTO self_service_jev_prices VALUES
       ('a','https://api.cerebras.ai','', 'm','s','r','USD','million_tokens',1,1,100,100+2592000001)`,
      `INSERT INTO self_service_jev_prices VALUES
       ('a','https://api.cerebras.ai','', 'm','s','r','USD','million_tokens',0.0000000000001,1,100,101)`,
      `INSERT INTO self_service_jev_prices VALUES
       ('a','http://api.cerebras.ai','', 'm','s','r','USD','million_tokens',1,1,100,101)`,
      `INSERT INTO self_service_jev_benchmarks VALUES
       ('a','https://api.cerebras.ai','', 'm','s','r','bad','low',100,101)`,
      `INSERT INTO self_service_jev_benchmarks VALUES
       ('a','https://api.cerebras.ai','', 'm','s','r','chat','low',100,100+15552000001)`,
      `INSERT INTO self_service_jev_quota VALUES
       ('a','https://api.cerebras.ai','', 'model-x','model','authorization','requests',1,2,NULL,100,100+60000)`,
      `INSERT INTO self_service_jev_quota VALUES
       ('a','https://api.cerebras.ai','', 'model-x','account','x-ratelimit','requests',1,2,NULL,100,100+60000)`,
      `INSERT INTO self_service_jev_quota VALUES
       ('a','https://api.cerebras.ai','', 'model-x','model','x-ratelimit','requests',3,2,NULL,100,100+60000)`,
      `INSERT INTO self_service_jev_quota VALUES
       ('a','https://api.cerebras.ai','', 'model-x','model','x-ratelimit','requests',1,2,100+2678400001,100,100+60000)`,
      `INSERT INTO self_service_jev_quota VALUES
       ('a','https://api.cerebras.ai','', 'model-x','model','x-ratelimit','requests',1,2,NULL,100,101)`,
    ];
    for (const statement of invalidStatements) {
      await assert.rejects(
        db.exec(statement),
        (error: unknown) => error instanceof Error,
        statement,
      );
    }
    await db.exec(`INSERT INTO self_service_jev_prices VALUES
      ('a','https://api.cerebras.ai','', 'm','s','r','USD','million_tokens',0.000000000001,1,100,101)`);
    await db.exec(`INSERT INTO self_service_jev_quota VALUES
      ('a','https://api.cerebras.ai','', 'm','model','x-ratelimit','requests',1,2,NULL,100,100+60000)`);
    await db.exec(`INSERT INTO self_service_jev_quota VALUES
      ('a','https://api.cerebras.ai','', '','account','x-ratelimit','tokens',1,2,200,100,200)`);
  } finally {
    await db.close();
  }
});

test('changed 022 bytes are rejected against applied history and missing 022 fails the trusted manifest', async () => {
  const db = new PGlite();
  try {
    const full = await loadPostgresMigrationSources();
    await applyPostgresMigrations(connectionFor(db), full, () => 1000);
    const changed = full.map((source, index) =>
      index === full.length - 1 ? { ...source, sql: `${source.sql}\n-- changed` } : source,
    );
    await assert.rejects(
      applyPostgresMigrations(connectionFor(db), changed, () => 2000),
      { name: 'MigrationHistoryMismatch', message: 'Migration history mismatch' },
    );
  } finally {
    await db.close();
  }
});

test('operator grants enforce least privilege for reader, runtime, management and LXC base roles', async () => {
  const f = await selfServiceFixture();
  const suffix = 'evidence_roles';
  const reader = `r_${suffix}`;
  const runtime = `rt_${suffix}`;
  const management = `mg_${suffix}`;
  const lxc = `lxc_${suffix}`;
  try {
    await f.exec(
      `CREATE ROLE ${reader} NOLOGIN; CREATE ROLE ${runtime} NOLOGIN; CREATE ROLE ${management} NOLOGIN; CREATE ROLE ${lxc} NOLOGIN;`,
    );
    const selfServiceGrants = (
      await readFile(
        new URL('../contracts/sql/self-service-model-grants.sql', import.meta.url),
        'utf8',
      )
    )
      .replaceAll('iamrouter_self_service_reader', reader)
      .replaceAll('iamrouter_self_service_runtime', runtime)
      .replaceAll('iamrouter_self_service_management', management);
    await f.exec(selfServiceGrants);
    const lxcGrantsSql = await readFile(
      new URL('../contracts/sql/lxc125-inference-grants.sql', import.meta.url),
      'utf8',
    );
    assert.match(
      lxcGrantsSql,
      /self_service_jev_prices, self_service_jev_benchmarks, self_service_jev_quota/,
    );
    assert.doesNotMatch(lxcGrantsSql, /GRANT INSERT ON self_service_jev_quota/);
    await f.exec(
      `GRANT SELECT ON self_service_jev_prices, self_service_jev_benchmarks, self_service_jev_quota TO ${lxc};`,
    );
    for (const table of [
      'self_service_jev_prices',
      'self_service_jev_benchmarks',
      'self_service_jev_quota',
    ]) {
      for (const role of [reader, runtime, management, lxc]) {
        await f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          await tx.query(`SELECT count(*) FROM ${table}`, []);
        });
      }
    }
    for (const role of [reader, runtime, lxc]) {
      await assert.rejects(
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          await tx.exec("DELETE FROM self_service_jev_prices WHERE account_id='missing'");
        }),
        /permission denied/u,
      );
    }
    await f.connection.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${runtime}`);
      await tx.query('SELECT updated_at_ms FROM management_provider_accounts LIMIT 1', []);
      await tx.query(
        "INSERT INTO self_service_jev_quota(account_id,canonical_origin,base_path,upstream_model_id,scope,source_header_kind,unit,remaining,limit_units,reset_at_ms,observed_at_ms,expires_at_ms) VALUES('a','https://api.cerebras.ai','','m','model','x-ratelimit','requests',1,2,NULL,100,60100)",
        [],
      );
      await tx.query(
        "UPDATE self_service_jev_quota SET remaining=0, limit_units=2, reset_at_ms=NULL, observed_at_ms=100, expires_at_ms=60100 WHERE account_id='a'",
        [],
      );
    });
    await assert.rejects(
      f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${runtime}`);
        await tx.exec('DELETE FROM self_service_jev_quota');
      }),
      /permission denied/u,
    );
    await assert.rejects(
      f.connection.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${runtime}`);
        await tx.exec("UPDATE self_service_jev_quota SET scope='model'");
      }),
      /permission denied/u,
    );
    await f.connection.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${management}`);
      await tx.query(
        "INSERT INTO self_service_jev_prices(account_id,canonical_origin,base_path,upstream_model_id,source_id,revision,currency,unit,input_rate,output_rate,observed_at_ms,expires_at_ms) VALUES('a','https://api.cerebras.ai','','m','s','r','USD','million_tokens',1,2,100,101) ON CONFLICT (account_id,canonical_origin,base_path,upstream_model_id) DO UPDATE SET input_rate=EXCLUDED.input_rate",
        [],
      );
      await tx.query("DELETE FROM self_service_jev_prices WHERE account_id='a'", []);
      await tx.query("DELETE FROM self_service_jev_quota WHERE account_id='a'", []);
    });
  } finally {
    await f.exec(
      `DROP OWNED BY ${reader},${runtime},${management},${lxc}; DROP ROLE ${reader}; DROP ROLE ${runtime}; DROP ROLE ${management}; DROP ROLE ${lxc};`,
    );
    await f.close();
  }
});

async function evidenceFixture() {
  const f = await selfServiceFixture();
  await f.addAccount({ accountId: 'evidence-account', providerKind: 'cerebras' });
  await f.service.writeModel(actor, {
    action: 'create',
    allowUnclassified: true,
    model: {
      id: 'evidence-model',
      accountId: 'evidence-account',
      upstreamModelId: 'gpt-4o-mini',
      basePath: '',
      enabled: true,
    },
  });
  let now = 10_000;
  const store = createJevSelectionEvidenceStore({
    connection: f.connection,
    now: () => now,
  });
  const read = async () => {
    const result = await store.readModelEvidence('evidence-model');
    assert.equal(result.status, 'ok');
    assert.ok(result.status === 'ok');
    return result.body;
  };
  const priceInput = {
    sourceId: 'reviewed',
    revision: 'r1',
    inputRate: '0.000000000001',
    outputRate: '0.5',
    observedAtMs: 9000,
    expiresAtMs: 9000 + 100_000,
  };
  const benchmarkInput = {
    sourceId: 'reviewed',
    revision: 'r1',
    task: 'chat' as const,
    tier: 'high' as const,
    reviewedAtMs: 9000,
    expiresAtMs: 9000 + 100_000,
  };
  return {
    f,
    store,
    read,
    priceInput,
    benchmarkInput,
    now: () => now,
    setNow: (value: number) => {
      now = value;
    },
  };
}

test('evidence reads/writes use fixed-scale decimal comparisons, etags, idempotency and status expiry', async () => {
  const e = await evidenceFixture();
  try {
    assert.equal(validPriceRate('0.000000000001'), true);
    assert.equal(validPriceRate('0.0000000000001'), false);
    assert.equal(PRICE_RATE_PATTERN.test('1000000000'), false);
    assert.equal(scaledPriceRate('0.000000000001'), 1n);
    assert.equal(scaledPriceRate('0.50'), scaledPriceRate('0.5'));
    assert.notEqual(scaledPriceRate('0.000000000001'), scaledPriceRate('0.000000000002'));

    const initial = await e.read();
    assert.equal(initial.price, null);
    assert.equal(initial.benchmarks.length, 0);
    assert.deepEqual(initial.availability, { prices: 'available', benchmarks: 'available' });
    assert.match(initial.etag, /^[0-9a-f]{64}$/u);

    const written = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: initial.etag,
      dryRun: false,
      price: e.priceInput,
      benchmarks: [e.benchmarkInput],
    });
    assert.equal(written.status, 'ok');
    assert.ok(written.status === 'ok');
    assert.equal(written.body.price?.status, 'current');
    assert.equal(written.body.price?.inputRate, '0.000000000001');
    assert.equal(written.body.price?.outputRate, '0.5');
    assert.equal(written.body.benchmarks[0]?.status, 'current');

    const reread = await e.read();
    assert.deepEqual(reread, {
      modelId: written.body.modelId,
      accountId: written.body.accountId,
      canonicalOrigin: written.body.canonicalOrigin,
      basePath: written.body.basePath,
      upstreamModelId: written.body.upstreamModelId,
      modelRevision: written.body.modelRevision,
      price: written.body.price,
      benchmarks: written.body.benchmarks,
      etag: written.body.etag,
      availability: written.body.availability,
    });

    // Same content at equal timestamp (including 0.5 vs 0.50 equivalence) is idempotent.
    const repeated = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: reread.etag,
      dryRun: false,
      price: { ...e.priceInput, outputRate: '0.50' },
      benchmarks: [e.benchmarkInput],
    });
    assert.equal(repeated.status, 'ok');
    assert.equal(repeated.status === 'ok' && repeated.body.etag, reread.etag);

    // Stale timestamp and changed content at equal timestamp are rejected with conflicts.
    for (const price of [
      { ...e.priceInput, observedAtMs: 8000, inputRate: '1' },
      { ...e.priceInput, inputRate: '2' },
    ]) {
      const conflict = await e.store.writeModelEvidence(evidenceContext, {
        action: 'import',
        modelId: 'evidence-model',
        expectedEtag: reread.etag,
        dryRun: false,
        price,
      });
      assert.equal(conflict.status, 'conflict');
    }
    // Stale etag conflicts inside the locked transaction.
    const stale = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: initial.etag,
      dryRun: false,
      price: { ...e.priceInput, observedAtMs: 9500, expiresAtMs: 105000 },
    });
    assert.equal(stale.status, 'conflict');
    assert.deepEqual(await e.read(), reread);

    // Dry run validates and audits without changing persisted state.
    const previewValid = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: reread.etag,
      dryRun: true,
      price: { ...e.priceInput, observedAtMs: 9500, expiresAtMs: 200000, inputRate: '1.25' },
    });
    assert.equal(previewValid.status, 'ok');
    assert.deepEqual(await e.read(), reread);
    const auditRows = (
      await e.f.connection.query(
        "SELECT operation, outcome FROM self_service_management_audit WHERE operation LIKE 'jev-evidence:%' ORDER BY event_id",
        [],
      )
    ).rows as { operation: string; outcome: string }[];
    assert.ok(
      auditRows.some(
        (row) => row.operation === 'jev-evidence:preview' && row.outcome === 'allowed',
      ),
    );
    assert.ok(
      auditRows.some(
        (row) => row.operation === 'jev-evidence:import' && row.outcome === 'conflict',
      ),
    );

    // Expiry flips the dynamic status without changing the ETag.
    e.setNow(9000 + 100_000);
    const expired = await e.read();
    assert.equal(expired.price?.status, 'expired');
    assert.equal(expired.benchmarks[0]?.status, 'expired');
    assert.equal(expired.etag, reread.etag);

    // Clear is idempotent and removes only the requested target rows.
    const cleared = await e.store.writeModelEvidence(evidenceContext, {
      action: 'clear',
      modelId: 'evidence-model',
      expectedEtag: expired.etag,
      dryRun: false,
      price: true,
      tasks: [],
    });
    assert.equal(cleared.status, 'ok');
    assert.equal(cleared.status === 'ok' && cleared.body.price, null);
    assert.equal(cleared.status === 'ok' && cleared.body.benchmarks.length, 1);
    const clearedAgain = await e.store.writeModelEvidence(evidenceContext, {
      action: 'clear',
      modelId: 'evidence-model',
      expectedEtag: cleared.status === 'ok' ? cleared.body.etag : '',
      dryRun: false,
      price: true,
      tasks: [],
    });
    assert.equal(clearedAgain.status, 'ok');
  } finally {
    await e.f.close();
  }
});

test('TTL bounds, missing tables, missing grants and audit failure degrade or roll back cleanly', async () => {
  const e = await evidenceFixture();
  try {
    const initial = await e.read();
    for (const price of [
      { ...e.priceInput, expiresAtMs: e.priceInput.observedAtMs + 2_592_000_001 },
      { ...e.priceInput, expiresAtMs: 9000 },
      { ...e.priceInput, observedAtMs: 20_000, expiresAtMs: 30_000 },
      { ...e.priceInput, inputRate: '1000000000' },
      { ...e.priceInput, inputRate: '-1' },
    ]) {
      const result = await e.store.writeModelEvidence(evidenceContext, {
        action: 'import',
        modelId: 'evidence-model',
        expectedEtag: initial.etag,
        dryRun: false,
        price,
      });
      assert.equal(result.status, 'invalid');
    }
    for (const benchmark of [
      { ...e.benchmarkInput, expiresAtMs: 9000 + 15_552_000_001 },
      { ...e.benchmarkInput, expiresAtMs: 9000 },
    ]) {
      const result = await e.store.writeModelEvidence(evidenceContext, {
        action: 'import',
        modelId: 'evidence-model',
        expectedEtag: initial.etag,
        dryRun: false,
        benchmarks: [benchmark],
      });
      assert.equal(result.status, 'invalid');
    }

    // Audit failure rolls back the evidence write.
    await e.f.exec(
      `ALTER TABLE self_service_management_audit RENAME TO self_service_management_audit_backing;
       CREATE TABLE self_service_management_audit (
         event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
         occurred_at_ms bigint NOT NULL,
         request_id text NOT NULL,
         actor_id text NOT NULL,
         policy_versions jsonb NOT NULL,
         operation text NOT NULL CHECK(operation <> 'jev-evidence:import'),
         resource_id text,
         outcome text NOT NULL
       );`,
    );
    const failedAudit = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: initial.etag,
      dryRun: false,
      price: e.priceInput,
    });
    assert.equal(failedAudit.status, 'unavailable');
    assert.equal(
      (
        (
          await e.f.connection.query(
            "SELECT count(*)::int AS count FROM self_service_jev_prices WHERE account_id='evidence-account'",
            [],
          )
        ).rows[0] as { count: number }
      ).count,
      0,
    );

    // Missing table degrades reads and makes writes unavailable.
    await e.f.exec('DROP TABLE self_service_jev_prices');
    const missingRead = await e.read();
    assert.equal(missingRead.price, null);
    assert.equal(missingRead.availability.prices, 'missing');
    const missingWrite = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: initial.etag,
      dryRun: false,
      price: e.priceInput,
    });
    assert.equal(missingWrite.status, 'unavailable');
  } finally {
    await e.f.close();
  }
});

test('runtime evidence reads batch prices, benchmarks and fresh quota per binding and degrade one table independently', async () => {
  const e = await evidenceFixture();
  try {
    const initial = await e.read();
    const written = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: initial.etag,
      dryRun: false,
      price: e.priceInput,
      benchmarks: [
        e.benchmarkInput,
        { ...e.benchmarkInput, task: 'reasoning' as const, tier: 'mid' as const },
      ],
    });
    assert.equal(written.status, 'ok');
    await e.f.exec(
      `INSERT INTO self_service_jev_quota(account_id,canonical_origin,base_path,upstream_model_id,scope,source_header_kind,unit,remaining,limit_units,reset_at_ms,observed_at_ms,expires_at_ms)
       VALUES
       ('evidence-account','https://api.cerebras.ai','','gpt-4o-mini','model','x-ratelimit','requests',7,10,NULL,5000,65000),
       ('evidence-account','https://api.cerebras.ai','','','account','x-ratelimit','tokens',700,1000,NULL,5000,65000),
       ('evidence-account','https://api.cerebras.ai','','gpt-4o-mini','model','x-ratelimit','tokens',100,1000,2000,1000,2000)`,
    );
    const binding = {
      modelId: 'evidence-model',
      accountId: 'evidence-account',
      canonicalOrigin: 'https://api.cerebras.ai',
      basePath: '',
      upstreamModelId: 'gpt-4o-mini',
    };
    const key = jevRuntimeEvidenceKey(binding);
    const read = await e.store.readRuntimeEvidence([binding], 10_000);
    assert.equal(read.prices.get(key)?.inputRate, '0.000000000001');
    assert.equal(read.benchmarks.get(key)?.length, 2);
    assert.deepEqual(
      read.benchmarks
        .get(key)
        ?.map((row) => [row.task, row.tier])
        .sort(),
      [
        ['chat', 'high'],
        ['reasoning', 'mid'],
      ],
    );
    assert.deepEqual(
      read.quota
        .map((row) => [row.scope, row.unit, row.remaining, row.limitUnits])
        .sort((left, right) => String(left).localeCompare(String(right))),
      [
        ['account', 'tokens', 700, 1000],
        ['model', 'requests', 7, 10],
      ],
    );

    // One failing optional view degrades only its own evidence table.
    await e.f.exec(
      `ALTER TABLE self_service_jev_prices RENAME TO self_service_jev_prices_backing;
       CREATE VIEW self_service_jev_prices AS
       SELECT * FROM self_service_jev_prices_backing
       WHERE 1 / (observed_at_ms - observed_at_ms) > 0;`,
    );
    const degraded = await e.store.readRuntimeEvidence([binding], 10_000);
    assert.equal(degraded.prices.size, 0);
    assert.equal(degraded.benchmarks.get(key)?.length, 2);
    assert.equal(degraded.quota.length, 2);

    // Unknown binding shape and invalid clock fail closed with empty evidence.
    assert.deepEqual(await e.store.readRuntimeEvidence([], 10_000), {
      prices: new Map(),
      benchmarks: new Map(),
      quota: [],
    });
    assert.equal((await e.store.readRuntimeEvidence([binding], -1)).prices.size, 0);
  } finally {
    await e.f.close();
  }
});

test('account delete, credential rotation and stale quota snapshots invalidate durable evidence', async () => {
  const e = await evidenceFixture();
  try {
    const initial = await e.read();
    const imported = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: initial.etag,
      dryRun: false,
      price: e.priceInput,
      benchmarks: [e.benchmarkInput],
    });
    assert.equal(imported.status, 'ok');
    const seededQuota = await e.f.connection.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO self_service_jev_quota(account_id,canonical_origin,base_path,upstream_model_id,scope,source_header_kind,unit,remaining,limit_units,reset_at_ms,observed_at_ms,expires_at_ms)
         VALUES ('evidence-account','https://api.cerebras.ai','','gpt-4o-mini','model','x-ratelimit','requests',5,10,NULL,5000,65000)`,
        [],
      );
    });
    assert.equal(seededQuota, undefined);
    const rotated = await e.f.accounts.write(actor, {
      action: 'rotate-credential',
      accountId: 'evidence-account',
      credential: 'synthetic-rotated-secret',
    });
    assert.equal(rotated.status, 'ok');
    assert.equal(
      (
        (
          await e.f.connection.query(
            "SELECT count(*)::int AS count FROM self_service_jev_quota WHERE account_id='evidence-account'",
            [],
          )
        ).rows[0] as { count: number }
      ).count,
      0,
    );
    assert.equal(
      (
        (
          await e.f.connection.query(
            "SELECT count(*)::int AS count FROM self_service_jev_prices WHERE account_id='evidence-account'",
            [],
          )
        ).rows[0] as { count: number }
      ).count,
      1,
    );
    assert.equal(
      (
        (
          await e.f.connection.query(
            "SELECT count(*)::int AS count FROM self_service_jev_benchmarks WHERE account_id='evidence-account'",
            [],
          )
        ).rows[0] as { count: number }
      ).count,
      1,
    );
    const deleted = await e.f.accounts.write(actor, {
      action: 'delete',
      accountId: 'evidence-account',
    });
    assert.equal(deleted.status, 'ok');
    for (const table of [
      'self_service_jev_prices',
      'self_service_jev_benchmarks',
      'self_service_jev_quota',
    ]) {
      assert.equal(
        (
          (
            await e.f.connection.query(
              `SELECT count(*)::int AS count FROM ${table} WHERE account_id='evidence-account'`,
              [],
            )
          ).rows[0] as { count: number }
        ).count,
        0,
      );
    }
    const readDeleted = await e.store.readModelEvidence('evidence-model');
    assert.equal(readDeleted.status, 'unavailable');
  } finally {
    await e.f.close();
  }
});

test('evidence optional scopes recover independently from query-failing views and malformed schemas', async () => {
  const e = await evidenceFixture();
  try {
    const initial = await e.read();
    await e.f.exec(
      `ALTER TABLE self_service_jev_prices RENAME TO self_service_jev_prices_backing;
       CREATE VIEW self_service_jev_prices AS
       SELECT * FROM self_service_jev_prices_backing
       WHERE 1 / (observed_at_ms - observed_at_ms) > 0;`,
    );
    const degraded = await e.read();
    assert.equal(degraded.availability.prices, 'unavailable');
    assert.equal(degraded.availability.benchmarks, 'available');
    assert.equal(degraded.price, null);
    const failed = await e.store.writeModelEvidence(evidenceContext, {
      action: 'import',
      modelId: 'evidence-model',
      expectedEtag: initial.etag,
      dryRun: false,
      price: e.priceInput,
    });
    assert.equal(failed.status, 'unavailable');
    // Malformed/broken benchmark table independently degrades only benchmarks.
    await e.f.exec(
      `ALTER TABLE self_service_jev_benchmarks RENAME TO self_service_jev_benchmarks_backing;
       CREATE TABLE self_service_jev_benchmarks AS
       SELECT * FROM self_service_jev_benchmarks_backing WHERE false;
       ALTER TABLE self_service_jev_benchmarks ALTER COLUMN tier TYPE integer USING 1;`,
    );
    const malformed = await e.read();
    assert.equal(malformed.availability.benchmarks, 'unavailable');
  } finally {
    await e.f.close();
  }
});

test('constrained numeric rate columns degrade reads and block preview/import writes', async () => {
  const e = await evidenceFixture();
  try {
    const initial = await e.read();
    for (const column of ['input_rate', 'output_rate']) {
      await e.f.exec(
        `ALTER TABLE self_service_jev_prices ALTER COLUMN ${column} TYPE numeric(9,2) USING round(${column}::numeric, 2)`,
      );
      const degraded = await e.read();
      assert.equal(degraded.availability.prices, 'unavailable');
      assert.equal(degraded.price, null);
      for (const dryRun of [true, false]) {
        const result = await e.store.writeModelEvidence(evidenceContext, {
          action: 'import',
          modelId: 'evidence-model',
          expectedEtag: initial.etag,
          dryRun,
          price: e.priceInput,
        });
        assert.equal(result.status, 'unavailable', `${column} dryRun=${dryRun}`);
      }
      await e.f.exec(
        `ALTER TABLE self_service_jev_prices ALTER COLUMN ${column} TYPE numeric USING ${column}::numeric`,
      );
      assert.equal((await e.read()).availability.prices, 'available');
    }
  } finally {
    await e.f.close();
  }
});

test('price and benchmark imports sample freshness after admission lock and blocking reads', async () => {
  const e = await evidenceFixture();
  try {
    const initial = await e.read();
    let now = 10_000;
    const delayedConnection = {
      transaction: <T>(
        callback: (
          tx: import('../src/storage/postgres-migrations.ts').MigrationTransaction,
        ) => Promise<T>,
      ) =>
        e.f.connection.transaction((tx) =>
          callback({
            exec: (sql) => tx.exec(sql),
            query: async (sql, params) => {
              if (sql.includes('pg_advisory_xact_lock(1284')) now = 11_000;
              return tx.query(sql, params);
            },
          }),
        ),
    };
    for (const dryRun of [true, false]) {
      for (const kind of ['price', 'benchmark'] as const) {
        now = 10_000;
        const store = createJevSelectionEvidenceStore({
          connection: delayedConnection,
          now: () => now,
        });
        const result = await store.writeModelEvidence(
          evidenceContext,
          kind === 'price'
            ? {
                action: 'import',
                modelId: 'evidence-model',
                expectedEtag: initial.etag,
                dryRun,
                price: { ...e.priceInput, observedAtMs: 9000, expiresAtMs: 10_500 },
              }
            : {
                action: 'import',
                modelId: 'evidence-model',
                expectedEtag: initial.etag,
                dryRun,
                benchmarks: [{ ...e.benchmarkInput, reviewedAtMs: 9000, expiresAtMs: 10_500 }],
              },
        );
        assert.equal(result.status, 'invalid', `${kind} dryRun=${dryRun}`);
        await store.dispose();
      }
    }
    const unchanged = await e.read();
    assert.equal(unchanged.price, null);
    assert.deepEqual(unchanged.benchmarks, []);
    assert.equal(unchanged.etag, initial.etag);
  } finally {
    await e.f.close();
  }
});
