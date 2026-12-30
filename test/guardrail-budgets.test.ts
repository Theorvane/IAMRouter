import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { utcCalendarDayWindow, utcCalendarMonthWindow } from '../src/policy/guardrail-policy.ts';
import {
  compareBudgetKeys,
  createGuardrailBudgetStore,
  encodeBudgetAlertDedupKey,
  encodeLengthDelimitedKey,
  evaluateAndBuildAlerts,
  evaluateBudgetAlert,
  expandBudgetRequirements,
  type GuardrailBudgetAlertEvaluationInput,
  GuardrailBudgetAlertValidationError,
  type GuardrailBudgetQueryable,
  type GuardrailBudgetScope,
  GuardrailBudgetValidationError,
  recordBudgetAlertIfNew,
  utcMinuteWindow,
} from '../src/usage/guardrail-budgets.ts';

const ORG_SCOPE = (
  caps: Omit<GuardrailBudgetScope, 'scopeKind' | 'scopeId'>,
): GuardrailBudgetScope => ({
  scopeKind: 'org',
  scopeId: 'org-1',
  ...caps,
});

const DEC_30 = Date.parse('2026-12-30T12:00:00.000Z');

async function setup() {
  const sql = await readFile(
    new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url),
    'utf8',
  );
  const db = new PGlite();
  await db.exec(sql);
  const store = createGuardrailBudgetStore(
    db as unknown as {
      query: (sql: string, params?: readonly unknown[]) => Promise<{ rows: readonly unknown[] }>;
      transaction: <T>(work: (tx: GuardrailBudgetQueryable) => Promise<T>) => Promise<T>;
    },
  );
  return { db, store, sql };
}

function reserveInput(
  overrides: Partial<
    Parameters<ReturnType<typeof createGuardrailBudgetStore>['reserveBudgets']>[0]
  > = {},
) {
  return {
    reservationId: 'res-1',
    requestId: 'req-1',
    orgId: 'org-1',
    nowMs: DEC_30,
    policyVersion: 1,
    scopes: [ORG_SCOPE({ dailyTokens: 1000 })],
    requested: { usdMicros: 0, tokens: 100, requests: 1 },
    ...overrides,
  };
}

test('requirements sort deterministically and multi-scope denial is atomic with no partial mutation', async () => {
  const requirements = expandBudgetRequirements(
    [
      {
        scopeKind: 'router',
        scopeId: 'router-z',
        dailyTokens: 50,
        alertThresholdPercent: 70,
      },
      ORG_SCOPE({ monthlyUsdMicros: 5000, dailyTokens: 1000 }),
      { scopeKind: 'key', scopeId: 'key-1', requestsPerDay: 10 },
    ],
    DEC_30,
  );
  assert.deepEqual(
    requirements.map((entry) => [
      entry.scopeKind,
      entry.scopeId,
      entry.metric,
      entry.windowKind,
      entry.windowKey,
      entry.cap,
    ]),
    [
      ['key', 'key-1', 'requests_day', 'day', 'utc-day:2026-12-30', 10],
      ['org', 'org-1', 'tokens', 'day', 'utc-day:2026-12-30', 1000],
      ['org', 'org-1', 'usd_micros', 'month', 'utc-month:2026-12', 5000],
      ['router', 'router-z', 'tokens', 'day', 'utc-day:2026-12-30', 50],
    ],
  );
  const sorted = [...requirements].sort(compareBudgetKeys);
  assert.deepEqual(sorted, requirements);

  const { db, store } = await setup();
  try {
    const lockKeys: string[] = [];
    const recordingStore = createGuardrailBudgetStore({
      query: async (sql, params) => {
        if (sql.includes('pg_advisory_xact_lock')) lockKeys.push(String(params?.[0]));
        return db.query(sql, params as unknown[]);
      },
      transaction: async (work) =>
        db.transaction(async (tx) => {
          const queryable: GuardrailBudgetQueryable = {
            query: async (sql, params) => {
              if (sql.includes('pg_advisory_xact_lock')) lockKeys.push(String(params?.[0]));
              return tx.query(sql, params as unknown[]);
            },
          };
          return work(queryable);
        }),
    });

    const denied = await recordingStore.reserveBudgets(
      reserveInput({
        scopes: [
          { scopeKind: 'key', scopeId: 'key-1', dailyTokens: 100 },
          ORG_SCOPE({ dailyTokens: 1000 }),
        ],
        requested: { usdMicros: 0, tokens: 150, requests: 1 },
      }),
    );
    assert.equal(denied.outcome, 'denied');
    assert.equal(denied.reasonCode, 'budget_exceeded');
    assert.ok(denied.outcome === 'denied' && denied.blocking);
    assert.deepEqual(
      denied.outcome === 'denied' && denied.blocking
        ? {
            scopeKind: denied.blocking.scopeKind,
            scopeId: denied.blocking.scopeId,
            metric: denied.blocking.metric,
            windowKind: denied.blocking.windowKind,
            windowKey: denied.blocking.windowKey,
            cap: denied.blocking.cap,
            used: denied.blocking.used,
            held: denied.blocking.held,
            unknownRetained: denied.blocking.unknownRetained,
            requested: denied.blocking.requested,
            projected: denied.blocking.projected,
            remaining: denied.blocking.remaining,
          }
        : null,
      {
        scopeKind: 'key',
        scopeId: 'key-1',
        metric: 'tokens',
        windowKind: 'day',
        windowKey: 'utc-day:2026-12-30',
        cap: 100,
        used: 0,
        held: 0,
        unknownRetained: 0,
        requested: 150,
        projected: 150,
        remaining: 0,
      },
    );
    // No window row was created for either scope on denial.
    const summary = await store.summarizeOutstanding({ nowMs: DEC_30 });
    assert.deepEqual(summary.windows, []);
    assert.equal(
      await store.getWindowState({
        scopeKind: 'org',
        scopeId: 'org-1',
        metric: 'tokens',
        windowKind: 'day',
        windowKey: 'utc-day:2026-12-30',
      }),
      null,
    );

    const windowLocks = lockKeys.filter((entry) => entry.startsWith('window:'));
    assert.equal(lockKeys[0], 'reservation:res-1');
    assert.deepEqual(windowLocks, [...windowLocks].sort());
    assert.equal(new Set(lockKeys).size, lockKeys.length);
  } finally {
    await db.close();
  }
});

test('null or omitted caps remain explicitly uncapped with no invented monetary defaults', async () => {
  const { db, store } = await setup();
  try {
    assert.deepEqual(
      expandBudgetRequirements(
        [
          ORG_SCOPE({
            dailyUsdMicros: null,
            dailyTokens: null,
            monthlyTokens: null,
            requestsPerMinute: null,
            requestsPerDay: null,
          }),
        ],
        DEC_30,
      ),
      [],
    );
    const result = await store.reserveBudgets(
      reserveInput({
        scopes: [
          ORG_SCOPE({
            dailyUsdMicros: null,
            monthlyTokens: null,
          }),
        ],
        requested: { usdMicros: 9_000_000_000, tokens: 9_000_000, requests: 500 },
      }),
    );
    assert.equal(result.outcome, 'reserved');
    assert.equal(result.outcome === 'reserved' && result.allocations.length, 0);
    assert.equal(result.outcome === 'reserved' && result.alerts.length, 0);

    const onlyConfiguredCap = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-2',
        requestId: 'req-2',
        scopes: [ORG_SCOPE({ dailyTokens: 10, dailyUsdMicros: null })],
        requested: { usdMicros: 9_000_000, tokens: 11, requests: 1 },
      }),
    );
    assert.equal(onlyConfiguredCap.outcome, 'denied');
    assert.equal(
      onlyConfiguredCap.outcome === 'denied' && onlyConfiguredCap.blocking?.metric,
      'tokens',
    );

    for (const bad of [
      reserveInput({ requested: { usdMicros: -1, tokens: 0, requests: 1 } }),
      reserveInput({ requested: { usdMicros: 1.5, tokens: 0, requests: 1 } }),
      reserveInput({ requested: { usdMicros: Number.NaN, tokens: 0, requests: 1 } }),
      reserveInput({ requested: { usdMicros: 0, tokens: Number.POSITIVE_INFINITY, requests: 1 } }),
      reserveInput({ reservationId: '' }),
      reserveInput({ reservationId: ' res-1 ' }),
      reserveInput({ unexpected: true } as never),
      reserveInput({
        scopes: [ORG_SCOPE({ dailyTokens: -1 })],
      }),
      reserveInput({
        scopes: [ORG_SCOPE({ requestsPerDay: 0 })],
      }),
      reserveInput({
        scopes: [ORG_SCOPE({ alertThresholdPercent: 100 })],
      }),
      reserveInput({
        scopes: [
          ORG_SCOPE({ dailyTokens: 1 }),
          { scopeKind: 'org', scopeId: 'org-2', dailyTokens: 1 },
        ],
      }),
      reserveInput({
        orgId: 'org-2',
        scopes: [ORG_SCOPE({ dailyTokens: 1 })],
      }),
      reserveInput({
        scopes: [
          { scopeKind: 'key', scopeId: 'key-1', dailyTokens: 1 },
          { scopeKind: 'key', scopeId: 'key-1', dailyTokens: 2 },
        ],
      }),
    ]) {
      await assert.rejects(
        store.reserveBudgets(bad),
        GuardrailBudgetValidationError,
        JSON.stringify(bad),
      );
    }
  } finally {
    await db.close();
  }
});

test('reservation replay is idempotent and conflicting replay fails closed', async () => {
  const { db, store } = await setup();
  try {
    const first = await store.reserveBudgets(reserveInput());
    assert.equal(first.outcome, 'reserved');
    assert.equal(first.outcome === 'reserved' && first.replayed, false);
    assert.equal(first.outcome === 'reserved' && first.status, 'held');
    assert.equal(first.outcome === 'reserved' && first.revision, 1);
    const orgWindowKey = {
      scopeKind: 'org' as const,
      scopeId: 'org-1',
      metric: 'tokens' as const,
      windowKind: 'day' as const,
      windowKey: 'utc-day:2026-12-30',
    };
    assert.equal((await store.getWindowState(orgWindowKey))?.held, 100);

    const replay = await store.reserveBudgets(
      reserveInput({ nowMs: Date.parse('2026-12-31T23:59:00.000Z') }),
    );
    assert.equal(replay.outcome, 'reserved');
    assert.equal(replay.outcome === 'reserved' && replay.replayed, true);
    assert.equal(replay.outcome === 'reserved' && replay.windowDayKey, 'utc-day:2026-12-30');
    assert.equal(replay.outcome === 'reserved' && replay.windowMonthKey, 'utc-month:2026-12');
    assert.equal((await store.getWindowState(orgWindowKey))?.held, 100);
    assert.equal(
      await store.getWindowState({
        ...orgWindowKey,
        windowKey: 'utc-day:2026-12-31',
      }),
      null,
    );

    for (const conflicting of [
      reserveInput({ requested: { usdMicros: 0, tokens: 200, requests: 1 } }),
      reserveInput({ requestId: 'req-other' }),
      reserveInput({ scopes: [ORG_SCOPE({ dailyTokens: 2000 })] }),
    ]) {
      const conflict = await store.reserveBudgets(conflicting);
      assert.equal(conflict.outcome, 'denied');
      assert.equal(conflict.outcome === 'denied' && conflict.reasonCode, 'reservation_conflict');
    }
    await assert.rejects(
      store.reserveBudgets(reserveInput({ orgId: 'org-other' })),
      GuardrailBudgetValidationError,
    );
    assert.equal((await store.getWindowState(orgWindowKey))?.held, 100);
    assert.equal((await store.summarizeOutstanding()).reservations.length, 1);
  } finally {
    await db.close();
  }
});

test('integer alert thresholds hit exact 80% and 100% boundaries without floating-point drift and reserve hard-stops cap + 1', async () => {
  const cap = 10_000;
  const base: GuardrailBudgetAlertEvaluationInput = {
    scopeKind: 'org',
    scopeId: 'org-1',
    metric: 'tokens',
    windowKind: 'day',
    windowKey: 'utc-day:2026-12-30',
    cap,
    settled: 7_999,
    held: 0,
    unknownRetained: 0,
    policyVersion: 1,
    occurredAtMs: DEC_30,
  };
  assert.deepEqual(evaluateBudgetAlert(base), []);
  const at80 = evaluateBudgetAlert({ ...base, settled: 8_000 });
  assert.equal(at80.length, 1);
  assert.equal(at80[0]?.kind, 'threshold_alert');
  assert.equal(at80[0]?.thresholdPercent, 80);
  assert.equal(at80[0]?.projected, 8_000);
  const at100 = evaluateBudgetAlert({ ...base, settled: 10_000 });
  assert.deepEqual(
    at100.map((event) => [event.kind, event.thresholdPercent]),
    [
      ['threshold_alert', 80],
      ['hard_stop', 100],
    ],
  );
  const custom = evaluateBudgetAlert({
    ...base,
    settled: 6_999,
    alertThresholdPercent: 70,
  });
  assert.deepEqual(custom, []);
  assert.equal(
    evaluateBudgetAlert({ ...base, settled: 7_000, alertThresholdPercent: 70 })[0]
      ?.thresholdPercent,
    70,
  );

  // Exact integer check: 80% of 1_000_000_007 is not representable in binary floating point.
  const wideCap = 1_000_000_007;
  assert.deepEqual(
    evaluateBudgetAlert({
      ...base,
      cap: wideCap,
      settled: 800_000_005,
      alertThresholdPercent: 80,
    }),
    [],
  );
  assert.equal(
    evaluateBudgetAlert({
      ...base,
      cap: wideCap,
      settled: 800_000_006,
      alertThresholdPercent: 80,
    })[0]?.kind,
    'threshold_alert',
  );
  assert.equal(evaluateBudgetAlert({ ...base, cap: 0, settled: 0 }).length, 0);
  assert.ok(
    evaluateBudgetAlert({ ...base, cap: 0, settled: 0, requestedAmount: 1 }).some(
      (event) => event.kind === 'hard_stop',
    ),
  );

  const { db, store } = await setup();
  try {
    const alertScopes = [ORG_SCOPE({ dailyTokens: 10_000 })];
    const r1 = await store.reserveBudgets(
      reserveInput({
        scopes: alertScopes,
        requested: { usdMicros: 0, tokens: 7_999, requests: 1 },
      }),
    );
    assert.equal(r1.outcome, 'reserved');
    assert.equal(r1.outcome === 'reserved' && r1.alerts.length, 0);

    const r2 = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-2',
        requestId: 'req-2',
        scopes: alertScopes,
        requested: { usdMicros: 0, tokens: 1, requests: 0 },
      }),
    );
    assert.equal(r2.outcome, 'reserved');
    assert.deepEqual(r2.outcome === 'reserved' && r2.alerts.map((event) => event.kind), [
      'threshold_alert',
    ]);

    const r3 = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-3',
        requestId: 'req-3',
        scopes: alertScopes,
        requested: { usdMicros: 0, tokens: 2_000, requests: 0 },
      }),
    );
    assert.equal(r3.outcome, 'reserved');
    assert.deepEqual(r3.outcome === 'reserved' && r3.alerts.map((event) => event.kind), [
      'threshold_alert',
      'hard_stop',
    ]);

    const denied = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-4',
        requestId: 'req-4',
        scopes: alertScopes,
        requested: { usdMicros: 0, tokens: 1, requests: 0 },
      }),
    );
    assert.equal(denied.outcome, 'denied');
    assert.equal(denied.outcome === 'denied' && denied.reasonCode, 'budget_exceeded');
    assert.equal(denied.outcome === 'denied' && denied.blocking?.projected, 10_001);
  } finally {
    await db.close();
  }
});

test('alert dedup key encoding is delimiter collision safe and durable inserts emit strictly once per policy version and window', async () => {
  assert.notEqual(encodeLengthDelimitedKey(['a:b', 'c']), encodeLengthDelimitedKey(['a', 'b:c']));
  assert.notEqual(encodeLengthDelimitedKey(['a|b', 'c']), encodeLengthDelimitedKey(['a', 'b|c']));
  const dedupBase = {
    scopeKind: 'org' as const,
    scopeId: 'org-1',
    metric: 'tokens' as const,
    windowKind: 'day' as const,
    windowKey: 'utc-day:2026-12-30',
    thresholdPercent: 80,
    policyVersion: 1,
  };
  assert.notEqual(
    encodeBudgetAlertDedupKey(dedupBase),
    encodeBudgetAlertDedupKey({ ...dedupBase, scopeId: 'org-1:utc-day' }),
  );
  assert.notEqual(
    encodeBudgetAlertDedupKey(dedupBase),
    encodeBudgetAlertDedupKey({ ...dedupBase, policyVersion: 2 }),
  );
  assert.notEqual(
    encodeBudgetAlertDedupKey(dedupBase),
    encodeBudgetAlertDedupKey({ ...dedupBase, windowKey: 'utc-day:2026-12-31' }),
  );

  const { db, store } = await setup();
  try {
    const event = evaluateBudgetAlert({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
      cap: 1000,
      settled: 800,
      held: 0,
      unknownRetained: 0,
      policyVersion: 1,
      occurredAtMs: DEC_30,
    })[0];
    assert.ok(event);
    assert.equal(JSON.stringify(event).includes('prompt'), false);
    assert.equal(JSON.stringify(event).includes('sk-'), false);

    const results = await Promise.all([
      store.recordBudgetAlertIfNew(event),
      store.recordBudgetAlertIfNew(event),
      store.recordBudgetAlertIfNew(event),
    ]);
    assert.equal(results.filter((entry) => entry.inserted).length, 1);
    assert.equal(results.filter((entry) => !entry.inserted).length, 2);

    const nextPolicy = evaluateBudgetAlert({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
      cap: 1000,
      settled: 800,
      held: 0,
      unknownRetained: 0,
      policyVersion: 2,
      occurredAtMs: DEC_30,
    })[0];
    assert.ok(nextPolicy);
    assert.equal((await recordBudgetAlertIfNew(db as never, nextPolicy)).inserted, true);
    assert.equal((await recordBudgetAlertIfNew(db as never, nextPolicy)).inserted, false);

    const nextWindow = evaluateBudgetAlert({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-31',
      cap: 1000,
      settled: 800,
      held: 0,
      unknownRetained: 0,
      policyVersion: 1,
      occurredAtMs: Date.parse('2026-12-31T00:00:00.000Z'),
    })[0];
    assert.ok(nextWindow);
    assert.equal((await store.recordBudgetAlertIfNew(nextWindow)).inserted, true);

    const rows = await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM guardrail_budget_alert',
    );
    assert.equal(rows.rows[0]?.count, 3);

    await assert.rejects(
      store.recordBudgetAlertIfNew({
        ...event,
        dedupKey: encodeLengthDelimitedKey(['wrong']),
      }),
      GuardrailBudgetAlertValidationError,
    );
  } finally {
    await db.close();
  }
});

test('UTC day, month and leap-year rollover retain held and unknown reservations and never settle from estimates', async () => {
  const { db, store } = await setup();
  try {
    const dec31 = Date.parse('2026-12-31T23:59:59.999Z');
    const jan1 = Date.parse('2027-01-01T00:00:00.000Z');
    const oldReservation = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-old',
        requestId: 'req-old',
        nowMs: dec31,
        scopes: [ORG_SCOPE({ dailyTokens: 1000, monthlyTokens: 5000 })],
        requested: { usdMicros: 0, tokens: 600, requests: 1 },
      }),
    );
    assert.equal(oldReservation.outcome, 'reserved');
    assert.equal(
      oldReservation.outcome === 'reserved' && oldReservation.windowDayKey,
      'utc-day:2026-12-31',
    );
    assert.equal(
      oldReservation.outcome === 'reserved' && oldReservation.windowMonthKey,
      'utc-month:2026-12',
    );

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-new-day',
        requestId: 'req-new-day',
        nowMs: jan1,
        scopes: [ORG_SCOPE({ dailyTokens: 1000, monthlyTokens: 5000 })],
        requested: { usdMicros: 0, tokens: 600, requests: 1 },
      }),
    );
    const dayOld = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-31',
    });
    const monthOld = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'month',
      windowKey: 'utc-month:2026-12',
    });
    assert.equal(dayOld?.held, 600);
    assert.equal(monthOld?.held, 600);

    const dec31Summary = await store.summarizeOutstanding({ nowMs: jan1 });
    assert.equal(dec31Summary.totals.held, 2400);
    assert.equal(dec31Summary.carriedAcrossRollover.held, 1200);
    assert.equal(dec31Summary.reservations.length, 2);
    assert.equal(
      dec31Summary.reservations.find((entry) => entry.reservationId === 'res-old')
        ?.carriedAcrossRollover,
      true,
    );
    assert.equal(
      dec31Summary.reservations.find((entry) => entry.reservationId === 'res-new-day')
        ?.carriedAcrossRollover,
      false,
    );

    // Mark old reservation unknown after rollover: liability stays in the original window.
    const unknown = await store.settleReservation({
      reservationId: 'res-old',
      actualUsdMicros: null,
      actualTokens: null,
      settledAtMs: jan1,
    });
    assert.equal(unknown.ok, true);
    assert.equal(unknown.ok && unknown.status, 'unknown_retained');
    assert.equal(unknown.ok && unknown.revision, 2);
    const dayOldUnknown = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-31',
    });
    assert.equal(dayOldUnknown?.held, 0);
    assert.equal(dayOldUnknown?.settled, 0);
    assert.equal(dayOldUnknown?.unknownRetained, 600);
    const newDayState = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2027-01-01',
    });
    assert.equal(newDayState?.held, 600);
    assert.equal(newDayState?.unknownRetained, 0);

    const releaseUnknown = await store.releaseReservation({
      reservationId: 'res-old',
      reason: 'attempted release',
      releasedAtMs: jan1,
    });
    assert.equal(releaseUnknown.ok, false);
    assert.equal(releaseUnknown.ok === false && releaseUnknown.reasonCode, 'invalid_state');
    assert.equal(
      (
        await store.getWindowState({
          scopeKind: 'org',
          scopeId: 'org-1',
          metric: 'tokens',
          windowKind: 'day',
          windowKey: 'utc-day:2026-12-31',
        })
      )?.unknownRetained,
      600,
    );

    const reconciled = await store.reconcileUnknownReservation({
      reservationId: 'res-old',
      authoritativeUsdMicros: 0,
      authoritativeTokens: 450,
      reconciledBy: 'operator-1',
      reconciledAtMs: jan1,
    });
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.ok && reconciled.status, 'settled');
    assert.equal(reconciled.ok && reconciled.settledTokens, 450);
    assert.equal(reconciled.ok && reconciled.revision, 3);
    const dayOldReconciled = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-31',
    });
    assert.equal(dayOldReconciled?.unknownRetained, 0);
    assert.equal(dayOldReconciled?.settled, 450);

    // Month rollover after unknown retention: old month never drops.
    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-feb',
        requestId: 'req-feb',
        nowMs: Date.parse('2028-02-28T12:00:00.000Z'),
        scopes: [ORG_SCOPE({ monthlyTokens: 5000 })],
        requested: { usdMicros: 0, tokens: 700, requests: 1 },
      }),
    );
    assert.equal(
      utcCalendarMonthWindow(Date.parse('2028-02-28T12:00:00.000Z')).key,
      'utc-month:2028-02',
    );
    assert.equal(
      utcCalendarDayWindow(Date.parse('2028-02-29T00:00:00.000Z')).key,
      'utc-day:2028-02-29',
    );
    assert.equal(
      utcCalendarMonthWindow(Date.parse('2028-03-01T00:00:00.000Z')).key,
      'utc-month:2028-03',
    );
    const leap = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-leap',
        requestId: 'req-leap',
        nowMs: Date.parse('2028-02-29T00:00:00.000Z'),
        scopes: [ORG_SCOPE({ dailyTokens: 1000, monthlyTokens: 5000 })],
        requested: { usdMicros: 0, tokens: 700, requests: 1 },
      }),
    );
    assert.equal(leap.outcome === 'reserved' && leap.windowDayKey, 'utc-day:2028-02-29');
    assert.equal(leap.outcome === 'reserved' && leap.windowMonthKey, 'utc-month:2028-02');
    const march = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-march',
        requestId: 'req-march',
        nowMs: Date.parse('2028-03-01T00:00:00.000Z'),
        scopes: [ORG_SCOPE({ monthlyTokens: 5000 })],
        requested: { usdMicros: 0, tokens: 4900, requests: 1 },
      }),
    );
    assert.equal(march.outcome === 'reserved' && march.windowMonthKey, 'utc-month:2028-03');
    const febMonthState = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'month',
      windowKey: 'utc-month:2028-02',
    });
    assert.equal(febMonthState?.held, 1400);
    const leapDayState = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2028-02-29',
    });
    assert.equal(leapDayState?.held, 700);
  } finally {
    await db.close();
  }
});

test('settlement, release and reconciliation enforce idempotency, state machines and monotonic revisions', async () => {
  const { db, store } = await setup();
  try {
    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-settle',
        requestId: 'req-settle',
        scopes: [ORG_SCOPE({ dailyUsdMicros: 10_000, dailyTokens: 1000, requestsPerDay: 10 })],
        requested: { usdMicros: 4000, tokens: 400, requests: 1 },
      }),
    );
    const settled = await store.settleReservation({
      reservationId: 'res-settle',
      actualUsdMicros: 3500,
      actualTokens: 380,
      settledAtMs: DEC_30,
      expectedRevision: 1,
    });
    assert.equal(settled.ok, true);
    assert.equal(settled.ok && settled.status, 'settled');
    assert.equal(settled.ok && settled.revision, 2);
    assert.equal(settled.ok && settled.settledUsdMicros, 3500);
    assert.equal(settled.ok && settled.settledTokens, 380);
    const replay = await store.settleReservation({
      reservationId: 'res-settle',
      actualUsdMicros: 3500,
      actualTokens: 380,
      settledAtMs: DEC_30,
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.ok && replay.replayed, true);
    assert.equal(replay.ok && replay.revision, 2);
    const conflict = await store.settleReservation({
      reservationId: 'res-settle',
      actualUsdMicros: 3600,
      actualTokens: 380,
      settledAtMs: DEC_30,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.ok === false && conflict.reasonCode, 'reservation_conflict');
    const stale = await store.settleReservation({
      reservationId: 'res-settle',
      actualUsdMicros: 3500,
      actualTokens: 380,
      settledAtMs: DEC_30,
      expectedRevision: 1,
    });
    assert.equal(stale.ok, true);
    assert.equal(stale.ok && stale.replayed, true);
    const usdWindow = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'usd_micros',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
    });
    assert.equal(usdWindow?.held, 0);
    assert.equal(usdWindow?.settled, 3500);
    const reqWindow = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'requests_day',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
    });
    assert.equal(reqWindow?.settled, 1);

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-release',
        requestId: 'req-release',
        scopes: [ORG_SCOPE({ dailyTokens: 1000 })],
        requested: { usdMicros: 0, tokens: 100, requests: 1 },
      }),
    );
    const released = await store.releaseReservation({
      reservationId: 'res-release',
      reason: 'provider rejected before contact',
      releasedAtMs: DEC_30,
    });
    assert.equal(released.ok, true);
    assert.equal(released.ok && released.status, 'released');
    const releaseReplay = await store.releaseReservation({
      reservationId: 'res-release',
      reason: 'provider rejected before contact',
      releasedAtMs: DEC_30,
    });
    assert.equal(releaseReplay.ok, true);
    assert.equal(releaseReplay.ok && releaseReplay.replayed, true);
    const releaseConflict = await store.releaseReservation({
      reservationId: 'res-release',
      reason: 'different reason',
      releasedAtMs: DEC_30,
    });
    assert.equal(releaseConflict.ok, false);
    assert.equal(
      releaseConflict.ok === false && releaseConflict.reasonCode,
      'reservation_conflict',
    );
    assert.equal(
      (
        await store.releaseReservation({
          reservationId: 'res-release',
          reason: '   ',
          releasedAtMs: DEC_30,
        })
      ).ok,
      false,
    );

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-unknown',
        requestId: 'req-unknown',
        scopes: [ORG_SCOPE({ dailyTokens: 1000 })],
        requested: { usdMicros: 0, tokens: 100, requests: 1 },
      }),
    );
    const marked = await store.markReservationUnknown({
      reservationId: 'res-unknown',
      markedAtMs: DEC_30,
    });
    assert.equal(marked.ok, true);
    assert.equal(marked.ok && marked.status, 'unknown_retained');
    const markReplay = await store.markReservationUnknown({
      reservationId: 'res-unknown',
      markedAtMs: DEC_30,
    });
    assert.equal(markReplay.ok, true);
    assert.equal(markReplay.ok && markReplay.replayed, true);
    const reconcileStale = await store.reconcileUnknownReservation({
      reservationId: 'res-unknown',
      authoritativeUsdMicros: 0,
      authoritativeTokens: 90,
      reconciledBy: 'operator-1',
      reconciledAtMs: DEC_30,
      expectedRevision: 1,
    });
    assert.equal(reconcileStale.ok, false);
    assert.equal(reconcileStale.ok === false && reconcileStale.reasonCode, 'revision_conflict');
    const reconcileReleased = await store.reconcileUnknownReservation({
      reservationId: 'res-unknown',
      authoritativeUsdMicros: null,
      authoritativeTokens: null,
      reconciledBy: 'operator-1',
      reconciledAtMs: DEC_30,
      reason: 'provider confirmed no billing',
      expectedRevision: 2,
    });
    assert.equal(reconcileReleased.ok, true);
    assert.equal(reconcileReleased.ok && reconcileReleased.status, 'released');
    const reconcileMissingReason = await (async () => {
      await store.reserveBudgets(
        reserveInput({
          reservationId: 'res-unknown-2',
          requestId: 'req-unknown-2',
          scopes: [ORG_SCOPE({ dailyTokens: 1000 })],
          requested: { usdMicros: 0, tokens: 10, requests: 1 },
        }),
      );
      await store.markReservationUnknown({
        reservationId: 'res-unknown-2',
        markedAtMs: DEC_30,
      });
      return store.reconcileUnknownReservation({
        reservationId: 'res-unknown-2',
        authoritativeUsdMicros: null,
        authoritativeTokens: null,
        reconciledBy: 'operator-1',
        reconciledAtMs: DEC_30,
      });
    })();
    assert.equal(reconcileMissingReason.ok, false);
    assert.equal(
      reconcileMissingReason.ok === false && reconcileMissingReason.reasonCode,
      'invalid_input',
    );

    assert.equal(await store.getReservation('missing'), null);
  } finally {
    await db.close();
  }
});

test('SQL contract enforces non-deferrable keys, state checks, single-org consistency, unique alert dedup and monotonic revisions', async () => {
  const { db, sql } = await setup();
  try {
    assert.match(
      sql,
      /PRIMARY KEY \(scope_kind, scope_id, metric, window_kind, window_key\) NOT DEFERRABLE/,
    );
    assert.match(sql, /reservation_id text PRIMARY KEY NOT DEFERRABLE/);
    assert.match(sql, /dedup_key text PRIMARY KEY NOT DEFERRABLE/);
    assert.match(
      sql,
      /UNIQUE \(scope_kind, scope_id, metric, window_kind, window_key, threshold_percent, policy_version\) NOT DEFERRABLE/,
    );
    assert.match(sql, /WHERE status IN \('held','unknown_retained'\)/);
    assert.match(sql, /NEW\.revision <= OLD\.revision/);
    assert.match(
      sql,
      /REVOKE ALL ON guardrail_budget_window, guardrail_budget_reservation, guardrail_budget_alert FROM PUBLIC/,
    );

    await db.exec(`
      INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, settled, held,
        unknown_retained, revision, updated_at
      ) VALUES ('org', 'org-1', 'tokens', 'day', 'utc-day:2026-12-30', 1, 2, 3, 2, '2026-12-30T00:00:00Z');
    `);
    const windowRow = await db.query<{
      settled: number;
      held: number;
      unknown_retained: number;
      revision: number;
    }>(
      "SELECT settled, held, unknown_retained, revision FROM guardrail_budget_window WHERE scope_kind='org' AND scope_id='org-1'",
    );
    assert.deepEqual(windowRow.rows, [{ settled: 1, held: 2, unknown_retained: 3, revision: 2 }]);
    await assert.rejects(
      db.exec(
        "UPDATE guardrail_budget_window SET revision=1 WHERE scope_kind='org' AND scope_id='org-1'",
      ),
    );
    await assert.rejects(
      db.exec(
        "UPDATE guardrail_budget_window SET revision=2 WHERE scope_kind='org' AND scope_id='org-1'",
      ),
    );
    await db.exec(
      "UPDATE guardrail_budget_window SET revision=3 WHERE scope_kind='org' AND scope_id='org-1'",
    );
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, settled, updated_at
      ) VALUES ('org', 'org-2', 'tokens', 'day', 'utc-day:2026-12-30', 0, '2026-12-30T00:00:00Z')`),
    );
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, updated_at
      ) VALUES ('key', 'key-1', 'tokens', 'minute', 'utc-minute:2026-12-30T12:00', '2026-12-30T00:00:00Z')`),
    );
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, held, updated_at
      ) VALUES ('key', 'key-1', 'tokens', 'day', 'utc-day:2026-12-30', -1, '2026-12-30T00:00:00Z')`),
    );

    const insertReservation = (options: {
      id: string;
      status?: string;
      scopesJson?: string;
      settledUsd?: number | null;
      settledTokens?: number | null;
      reason?: string | null;
      revision?: number;
    }) =>
      db.query(
        `INSERT INTO guardrail_budget_reservation (
          reservation_id, request_id, status, scopes_json, requested_usd_micros,
          requested_tokens, settled_usd_micros, settled_tokens, window_day_key,
          window_month_key, payload_digest, revision, reconciliation_reason,
          reconciled_by, created_at, updated_at
        ) VALUES ($1, 'req-1', $2, $3::jsonb, 100, 100, $4, $5,
          'utc-day:2026-12-30', 'utc-month:2026-12', 'digest-1', $6, $7, NULL,
          '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')`,
        [
          options.id,
          options.status ?? 'held',
          options.scopesJson ??
            JSON.stringify({
              scopes: [{ scopeKind: 'org', scopeId: 'org-1' }],
              allocations: [],
            }),
          options.settledUsd ?? null,
          options.settledTokens ?? null,
          options.revision ?? 2,
          options.reason ?? null,
        ],
      );
    await insertReservation({ id: 'sql-held' });
    await assert.rejects(insertReservation({ id: 'sql-bad-settled', status: 'settled' }));
    await assert.rejects(
      insertReservation({ id: 'sql-bad-released', status: 'released', reason: null }),
    );
    await assert.rejects(
      insertReservation({
        id: 'sql-bad-multi-org',
        scopesJson: JSON.stringify({
          scopes: [
            { scopeKind: 'org', scopeId: 'org-1' },
            { scopeKind: 'org', scopeId: 'org-2' },
          ],
        }),
      }),
    );
    await assert.rejects(
      db.exec("UPDATE guardrail_budget_reservation SET revision=1 WHERE reservation_id='sql-held'"),
    );
    await assert.rejects(
      db.exec("UPDATE guardrail_budget_reservation SET revision=2 WHERE reservation_id='sql-held'"),
    );
    await db.exec(
      "UPDATE guardrail_budget_reservation SET revision=3 WHERE reservation_id='sql-held'",
    );

    const insertAlert = (options: {
      dedupKey: string;
      thresholdPercent?: number;
      policyVersion?: number;
      kind?: string;
      projected?: number;
      windowKey?: string;
    }) =>
      db.query(
        `INSERT INTO guardrail_budget_alert (
          dedup_key, scope_kind, scope_id, metric, window_kind, window_key,
          threshold_percent, policy_version, kind, cap, settled, held,
          unknown_retained, projected, occurred_at
        ) VALUES ($1, 'org', 'org-1', 'tokens', 'day', $2, $3, $4, $5,
          1000, 800, 0, 0, $6, '2026-12-30T00:00:00Z')`,
        [
          options.dedupKey,
          options.windowKey ?? 'utc-day:2026-12-30',
          options.thresholdPercent ?? 80,
          options.policyVersion ?? 1,
          options.kind ?? 'threshold_alert',
          options.projected ?? 800,
        ],
      );
    await insertAlert({ dedupKey: 'dedup-1' });
    await assert.rejects(insertAlert({ dedupKey: 'dedup-1' }));
    await assert.rejects(insertAlert({ dedupKey: 'dedup-2' }));
    await assert.rejects(
      insertAlert({ dedupKey: 'dedup-3', thresholdPercent: 100, kind: 'threshold_alert' }),
    );
    await assert.rejects(
      insertAlert({ dedupKey: 'dedup-4', thresholdPercent: 101, kind: 'threshold_alert' }),
    );
    await insertAlert({
      dedupKey: 'dedup-5',
      thresholdPercent: 100,
      kind: 'hard_stop',
      policyVersion: 2,
      windowKey: 'utc-day:2026-12-31',
    });
    const index = await db.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'guardrail_budget_reservation'",
    );
    assert.ok(
      index.rows.some((row) =>
        row.indexname.includes('guardrail_budget_reservation_outstanding_idx'),
      ),
    );
  } finally {
    await db.close();
  }
});

test('minute window keys are deterministic UTC buckets and evaluateAndBuildAlerts dedups across scope and metric', async () => {
  const minute = utcMinuteWindow(Date.parse('2026-12-30T12:34:59.999Z'));
  assert.equal(minute.key, 'utc-minute:2026-12-30T12:34');
  assert.equal(minute.startIso, '2026-12-30T12:34:00.000Z');
  assert.equal(minute.endIso, '2026-12-30T12:35:00.000Z');
  assert.throws(() => utcMinuteWindow(Number.NaN));

  const events = evaluateAndBuildAlerts([
    {
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
      cap: 1000,
      settled: 800,
      held: 0,
      unknownRetained: 0,
      policyVersion: 1,
      occurredAtMs: DEC_30,
    },
    {
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'usd_micros',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
      cap: 1000,
      settled: 500,
      held: 0,
      unknownRetained: 0,
      policyVersion: 1,
      occurredAtMs: DEC_30,
    },
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.metric, 'tokens');
  assert.equal(new Set(events.map((event) => event.dedupKey)).size, 1);
});
