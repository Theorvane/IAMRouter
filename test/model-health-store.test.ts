import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  MODEL_HEALTH_REASON_CODES,
  type ModelHealthReasonCode,
} from '../src/routing/model-health-policy.ts';
import { createModelHealthStore, modelHealthKey } from '../src/storage/model-health-store.ts';

async function setupDb() {
  const db = new PGlite();
  const auditSql = await readFile(
    new URL('../migrations/003_gateway_audit.sql', import.meta.url),
    'utf8',
  );
  const healthSql = await readFile(
    new URL('../contracts/sql/model-health.sql', import.meta.url),
    'utf8',
  );
  await db.exec(auditSql);
  await db.exec(healthSql);
  const connection = {
    query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
  };
  return { db, connection, store: createModelHealthStore(connection) };
}

test('model-health SQL contract applies idempotently and revokes PUBLIC access', async () => {
  const { db } = await setupDb();
  const healthSql = await readFile(
    new URL('../contracts/sql/model-health.sql', import.meta.url),
    'utf8',
  );
  await db.exec(healthSql);
  const grants = await db.query<{ grantee: string }>(
    `SELECT grantee FROM information_schema.role_table_grants
     WHERE table_name IN ('model_health_state', 'model_health_probe_events')
       AND grantee = 'PUBLIC'`,
  );
  assert.equal(grants.rows.length, 0);
  await db.close();
});

test('model-health store records failures, clears cooldown on ok, expires, and resets cleanly', async () => {
  const { db, store } = await setupDb();
  const t0 = 1_750_000_000_000;

  const fail1 = await store.recordHealthResult({
    accountId: 'acct-a',
    modelId: 'vendor/missing',
    status: 'not_found',
    cooldownKind: 'long',
    cooldownUntilMs: t0 + 86_400_000,
    httpStatus: 404,
    reasonCode: 'http_404',
    checkedAtMs: t0,
    source: 'runtime',
    latencyMs: 120,
    recordHistory: true,
  });
  assert.equal(fail1.status, 'not_found');
  assert.equal(fail1.consecutiveFailures, 1);
  assert.equal(await store.isCoolingDown('acct-a', 'vendor/missing', t0 + 1000), true);
  assert.equal(await store.isCoolingDown('acct-a', 'vendor/missing', t0 + 86_400_000), false);

  const fail2 = await store.recordHealthResult({
    accountId: 'acct-a',
    modelId: 'vendor/missing',
    status: 'not_found',
    cooldownKind: 'long',
    cooldownUntilMs: t0 + 90_000_000,
    httpStatus: 404,
    reasonCode: 'http_404',
    checkedAtMs: t0 + 5_000,
    source: 'probe',
    recordHistory: true,
  });
  assert.equal(fail2.consecutiveFailures, 2);

  await store.recordHealthResult({
    accountId: 'acct-b',
    modelId: 'vendor/rate-limited',
    status: 'rate_limited',
    cooldownKind: 'short',
    cooldownUntilMs: t0 + 30_000,
    httpStatus: 429,
    reasonCode: 'http_429',
    checkedAtMs: t0,
    source: 'runtime',
  });

  const mapAll = await store.getHealthMap();
  assert.equal(mapAll.size, 2);
  assert.equal(mapAll.get(modelHealthKey('acct-a', 'vendor/missing'))?.status, 'not_found');
  assert.equal(mapAll.get(modelHealthKey('acct-b', 'vendor/rate-limited'))?.status, 'rate_limited');

  const mapFiltered = await store.getHealthMap(['acct-b']);
  assert.equal(mapFiltered.size, 1);
  assert.ok(mapFiltered.has(modelHealthKey('acct-b', 'vendor/rate-limited')));

  const expiredCount = await store.clearExpiredCooldowns(t0 + 60_000);
  assert.equal(expiredCount, 1);
  assert.equal(await store.isCoolingDown('acct-b', 'vendor/rate-limited', t0 + 60_000), false);
  assert.equal(await store.isCoolingDown('acct-a', 'vendor/missing', t0 + 60_000), true);

  const reset = await store.resetHealth('acct-a', 'vendor/missing', t0 + 65_000);
  assert.ok(reset);
  assert.equal(reset.status, 'unverified');
  assert.equal(reset.cooldownKind, 'none');
  assert.equal(reset.cooldownUntilMs, null);
  assert.equal(reset.consecutiveFailures, 0);
  assert.equal(reset.manualOverride, true);
  assert.equal(reset.lastSource, 'manual_reset');
  assert.equal(await store.isCoolingDown('acct-a', 'vendor/missing', t0 + 65_000), false);

  const recovered = await store.recordHealthResult({
    accountId: 'acct-a',
    modelId: 'vendor/missing',
    status: 'ok',
    cooldownKind: 'none',
    cooldownUntilMs: null,
    httpStatus: 200,
    reasonCode: 'http_200',
    checkedAtMs: t0 + 70_000,
    source: 'probe',
  });
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.lastOkAtMs, t0 + 70_000);
  assert.equal(recovered.manualOverride, false);
  assert.equal(recovered.consecutiveFailures, 0);

  const history = await db.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM model_health_probe_events',
  );
  assert.equal(history.rows[0]?.count, '2');
  assert.equal(await store.resetHealth('acct-z', 'never-seen', t0), undefined);
  await db.close();
});

test('Layer 3 queries real gateway_audit_events schema within bounded time window', async () => {
  const { db, store } = await setupDb();
  const now = 1_750_000_000_000;
  const day = 86_400_000;

  const insert = (
    occurredAtMs: number,
    kind: string,
    requestId: string,
    details: Record<string, unknown>,
  ) =>
    db.query(
      `INSERT INTO gateway_audit_events
         (occurred_at_ms, kind, request_id, principal_id, credential_id, policy_versions, details)
       VALUES ($1, $2, $3, 'human:alice', 'cred-1', '[{"id":"p","version":"1"}]'::jsonb, $4::jsonb)`,
      [occurredAtMs, kind, requestId, JSON.stringify(details)],
    );

  // Recent managed successes (two for cand-1)
  await insert(now - 1_000, 'attempt', 'req-1', {
    routeVersion: 'v1',
    modelAlias: 'router-chat',
    candidateId: 'cand-1',
    outcome: 'succeeded',
  });
  await insert(now - 500, 'attempt', 'req-2', {
    routeVersion: 'v1',
    modelAlias: 'router-chat',
    candidateId: 'cand-1',
    outcome: 'succeeded',
  });
  // Recent delegated success
  await insert(now - 2_000, 'delegated-attempt', 'req-3', {
    routeVersion: 'v1',
    modelAlias: 'legacy-alias',
    upstreamModelId: 'openai/gpt-4o-mini',
    candidateIds: ['d1'],
    authorizedProviderSlugs: ['openai'],
    outcome: 'succeeded',
  });
  // Failed attempt (must be excluded)
  await insert(now - 100, 'attempt', 'req-4', {
    routeVersion: 'v1',
    modelAlias: 'router-chat',
    candidateId: 'cand-failed',
    outcome: 'failed',
    failureCategory: 'server-error',
  });
  // Stale success outside 30-day window (must be excluded)
  await insert(now - 45 * day, 'attempt', 'req-5', {
    routeVersion: 'v1',
    modelAlias: 'router-chat',
    candidateId: 'cand-stale',
    outcome: 'succeeded',
  });

  const verified = await store.loadVerifiedModelsFromAudit({
    nowMs: now,
    sinceMs: now - 30 * day,
    limit: 50,
    scanLimit: 100,
    resolveTarget: (row) => {
      if (row.candidateId === 'cand-1') {
        return { accountId: 'acct-primary', modelId: 'gpt-4o-mini' };
      }
      return undefined;
    },
  });

  assert.equal(verified.length, 2);
  assert.deepEqual(verified[0], {
    modelAlias: 'router-chat',
    candidateId: 'cand-1',
    upstreamModelId: null,
    accountId: 'acct-primary',
    modelId: 'gpt-4o-mini',
    lastSuccessAtMs: now - 500,
    successCount: 2,
  });
  assert.deepEqual(verified[1], {
    modelAlias: 'legacy-alias',
    candidateId: null,
    upstreamModelId: 'openai/gpt-4o-mini',
    accountId: null,
    modelId: null,
    lastSuccessAtMs: now - 2_000,
    successCount: 1,
  });
  await db.close();
});

test('store preserves newer health decisions and manual resets against stale updates', async () => {
  const { db, store } = await setupDb();
  const unauthorized = await store.recordHealthResult({
    accountId: 'acct-a',
    modelId: 'vendor/model-1',
    status: 'unauthorized',
    cooldownKind: 'long',
    cooldownUntilMs: 200 + 86_400_000,
    httpStatus: 403,
    reasonCode: 'http_403',
    checkedAtMs: 200,
    source: 'runtime',
  });
  assert.equal(unauthorized.status, 'unauthorized');

  // Older audit_backfill must NOT clear the newer unauthorized cooldown or regress timestamps.
  const retainedAfterBackfill = await store.recordHealthResult({
    accountId: 'acct-a',
    modelId: 'vendor/model-1',
    status: 'ok',
    cooldownKind: 'none',
    cooldownUntilMs: null,
    httpStatus: 200,
    reasonCode: 'http_200',
    checkedAtMs: 100,
    source: 'audit_backfill',
  });
  assert.equal(retainedAfterBackfill.status, 'unauthorized');
  assert.equal(retainedAfterBackfill.cooldownUntilMs, 200 + 86_400_000);
  assert.equal(retainedAfterBackfill.lastCheckedAtMs, 200);
  assert.equal(retainedAfterBackfill.lastOkAtMs, null);
  assert.equal(retainedAfterBackfill.lastSource, 'runtime');

  // Manual reset at t=300 must not be overwritten by older observations or same-time backfill.
  const reset = await store.resetHealth('acct-a', 'vendor/model-1', 300);
  assert.ok(reset);
  assert.equal(reset.lastCheckedAtMs, 300);

  const retainedAfterStaleProbe = await store.recordHealthResult({
    accountId: 'acct-a',
    modelId: 'vendor/model-1',
    status: 'error',
    cooldownKind: 'short',
    cooldownUntilMs: 30_250,
    httpStatus: 503,
    reasonCode: 'http_5xx',
    checkedAtMs: 250,
    source: 'probe',
  });
  assert.equal(retainedAfterStaleProbe.status, 'unverified');
  assert.equal(retainedAfterStaleProbe.manualOverride, true);
  assert.equal(retainedAfterStaleProbe.lastCheckedAtMs, 300);

  const retainedAfterTiedBackfill = await store.recordHealthResult({
    accountId: 'acct-a',
    modelId: 'vendor/model-1',
    status: 'ok',
    cooldownKind: 'none',
    cooldownUntilMs: null,
    httpStatus: 200,
    reasonCode: 'http_200',
    checkedAtMs: 300,
    source: 'audit_backfill',
  });
  assert.equal(retainedAfterTiedBackfill.status, 'unverified');
  assert.equal(retainedAfterTiedBackfill.manualOverride, true);

  // Same-timestamp live runtime failure beats audit_backfill success.
  await store.recordHealthResult({
    accountId: 'acct-b',
    modelId: 'vendor/model-2',
    status: 'ok',
    cooldownKind: 'none',
    cooldownUntilMs: null,
    httpStatus: 200,
    reasonCode: 'http_200',
    checkedAtMs: 500,
    source: 'audit_backfill',
  });
  const liveWinsTie = await store.recordHealthResult({
    accountId: 'acct-b',
    modelId: 'vendor/model-2',
    status: 'not_found',
    cooldownKind: 'long',
    cooldownUntilMs: 500 + 86_400_000,
    httpStatus: 404,
    reasonCode: 'http_404',
    checkedAtMs: 500,
    source: 'runtime',
  });
  assert.equal(liveWinsTie.status, 'not_found');
  assert.equal(liveWinsTie.lastSource, 'runtime');
  await db.close();
});

test('store and SQL reject reason codes outside the shared closed-set allowlist', async () => {
  const { db, store } = await setupDb();
  await assert.rejects(
    () =>
      store.recordHealthResult({
        accountId: 'acct-a',
        modelId: 'vendor/model-1',
        status: 'error',
        cooldownKind: 'short',
        cooldownUntilMs: 30_000,
        reasonCode: 'not_in_enum' as unknown as ModelHealthReasonCode,
        checkedAtMs: 1_000,
        source: 'probe',
      }),
    RangeError,
  );
  await assert.rejects(() =>
    db.query(
      `INSERT INTO model_health_state (
         account_id, model_id, status, cooldown_kind, cooldown_until_ms,
         reason_code, last_checked_at_ms, updated_at_ms
       ) VALUES ('a', 'm', 'error', 'short', 30000, 'not_in_enum', 1000, 1000)`,
    ),
  );
  for (const code of MODEL_HEALTH_REASON_CODES) {
    await db.query(
      `INSERT INTO model_health_probe_events (
         account_id, model_id, probed_at_ms, status, reason_code, cooldown_kind, cooldown_until_ms
       ) VALUES ('a', 'm', 1000, 'error', $1, 'none', NULL)`,
      [code],
    );
  }
  await db.close();
});

test('Layer 3 optional partial index enables bounded index scan on gateway_audit_events', async () => {
  const { db } = await setupDb();
  const now = 1_750_000_000_000;
  await db.query(
    `INSERT INTO gateway_audit_events
       (occurred_at_ms, kind, request_id, principal_id, credential_id, policy_versions, details)
     SELECT $1::bigint + g,
            'attempt',
            'req-' || g,
            'human:alice',
            'cred-1',
            '[{"id":"p","version":"1"}]'::jsonb,
            jsonb_build_object(
              'routeVersion', 'v1',
              'modelAlias', 'router-chat',
              'candidateId', 'cand-' || g,
              'outcome', 'succeeded'
            )
     FROM generate_series(1, 500) AS g`,
    [now - 10_000],
  );
  await db.exec(`
    CREATE INDEX IF NOT EXISTS gateway_audit_succeeded_time_idx
      ON gateway_audit_events (occurred_at_ms DESC, event_id DESC)
      WHERE kind IN ('attempt', 'delegated-attempt')
        AND details->>'outcome' = 'succeeded';
    ANALYZE gateway_audit_events;
  `);
  const explain = await db.query<{ 'QUERY PLAN': string }>(
    `EXPLAIN (ANALYZE, BUFFERS false)
     SELECT event_id, occurred_at_ms, details->>'modelAlias'
     FROM gateway_audit_events
     WHERE kind IN ('attempt', 'delegated-attempt')
       AND details->>'outcome' = 'succeeded'
       AND occurred_at_ms >= $1::bigint
       AND occurred_at_ms <= $2::bigint
       AND details->>'modelAlias' IS NOT NULL
     ORDER BY occurred_at_ms DESC, event_id DESC
     LIMIT 1`,
    [now - 86_400_000, now],
  );
  const planText = explain.rows.map((row) => row['QUERY PLAN']).join('\n');
  assert.ok(
    planText.includes('gateway_audit_succeeded_time_idx'),
    `expected index scan:\n${planText}`,
  );
  await db.close();
});
