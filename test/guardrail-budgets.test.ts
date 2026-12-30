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
              orgId: 'org-1',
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

const fiveScopes = (): GuardrailBudgetScope[] =>
  (
    [
      ['org', 'org-1'],
      ['principal', 'principal-1'],
      ['key', 'key-1'],
      ['router', 'router-1'],
      ['provider_account', 'account-1'],
    ] as const
  ).map(([scopeKind, scopeId]) => ({
    scopeKind,
    scopeId,
    dailyUsdMicros: 100,
    monthlyUsdMicros: 100,
    dailyTokens: 100,
    requestsPerDay: 100,
    requestsPerMinute: 100,
  }));

function concurrentReserveInputs(nowMs: number) {
  const scopes = fiveScopes();
  return [
    {
      reservationId: 'concurrent-a',
      requestId: 'req-concurrent-a',
      orgId: 'org-1',
      nowMs,
      policyVersion: 1,
      scopes,
      requested: { usdMicros: 60, tokens: 60, requests: 60 },
    },
    {
      reservationId: 'concurrent-b',
      requestId: 'req-concurrent-b',
      orgId: 'org-1',
      nowMs,
      policyVersion: 1,
      scopes: [...scopes].reverse(),
      requested: { usdMicros: 60, tokens: 60, requests: 60 },
    },
  ] as const;
}

test('Round 1 P1: concurrent reservations on one shared single-client executor serialize and exactly one wins', async () => {
  const sql = await readFile(
    new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url),
    'utf8',
  );
  const db = new PGlite();
  try {
    await db.exec(sql);
    const store = createGuardrailBudgetStore({
      query: (text, params) => db.query(text, params ? [...params] : []),
    });
    const [inputA, inputB] = concurrentReserveInputs(DEC_30);
    const results = await Promise.all([store.reserveBudgets(inputA), store.reserveBudgets(inputB)]);
    const outcomes = results.map((result) =>
      result.outcome === 'reserved' ? 'reserved' : result.reasonCode,
    );
    assert.equal(outcomes.filter((entry) => entry === 'reserved').length, 1);
    assert.equal(outcomes.filter((entry) => entry === 'budget_exceeded').length, 1);
    const denied = results.find((result) => result.outcome === 'denied');
    assert.equal(denied?.outcome === 'denied' && denied.reasonCode, 'budget_exceeded');
    const summary = await store.summarizeOutstanding();
    assert.equal(summary.windows.length, 25);
    for (const window of summary.windows) {
      assert.equal(window.held, 60, `${window.scopeKind}/${window.metric}/${window.windowKind}`);
      assert.equal(window.settled, 0);
      assert.equal(window.unknownRetained, 0);
    }
  } finally {
    await db.close();
  }
});

test('Round 1 P1: concurrent reservations on separate multi-connection client leases yield exactly one reservation', async () => {
  const sql = await readFile(
    new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url),
    'utf8',
  );
  const db = new PGlite();
  try {
    await db.exec(sql);
    const makeLeasedClient = () => ({
      query: (text: string, params?: readonly unknown[]) =>
        db.query(text, params ? [...params] : []),
      transaction: <T>(work: (tx: GuardrailBudgetQueryable) => Promise<T>): Promise<T> =>
        db.transaction(async (tx) => {
          const queryable: GuardrailBudgetQueryable = {
            query: (text, params) => tx.query(text, params ? [...params] : []),
          };
          return work(queryable);
        }),
    });
    const storeA = createGuardrailBudgetStore(makeLeasedClient());
    const storeB = createGuardrailBudgetStore(makeLeasedClient());
    const [inputA, inputB] = concurrentReserveInputs(DEC_30);
    const results = await Promise.all([
      storeA.reserveBudgets(inputA),
      storeB.reserveBudgets(inputB),
    ]);
    const outcomes = results.map((result) =>
      result.outcome === 'reserved' ? 'reserved' : result.reasonCode,
    );
    assert.equal(outcomes.filter((entry) => entry === 'reserved').length, 1);
    assert.equal(outcomes.filter((entry) => entry === 'budget_exceeded').length, 1);
    const summary = await storeA.summarizeOutstanding();
    assert.equal(summary.windows.length, 25);
    for (const window of summary.windows) {
      assert.equal(window.held, 60);
    }
  } finally {
    await db.close();
  }
});

test('Round 1 P2: denied reservation IDs persist digest and denial outcome across release and conflict on changed payload', async () => {
  const { db, store } = await setup();
  try {
    const scopes = [ORG_SCOPE({ dailyTokens: 100 })];
    const first = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-fill',
        requestId: 'req-fill',
        scopes,
        requested: { usdMicros: 0, tokens: 100, requests: 1 },
      }),
    );
    assert.equal(first.outcome, 'reserved');
    const originalDenied = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-denied',
        requestId: 'req-denied',
        scopes,
        requested: { usdMicros: 0, tokens: 1, requests: 1 },
      }),
    );
    assert.equal(originalDenied.outcome, 'denied');
    assert.equal(
      originalDenied.outcome === 'denied' && originalDenied.reasonCode,
      'budget_exceeded',
    );
    assert.equal(originalDenied.outcome === 'denied' && originalDenied.replayed, false);
    const stored = await db.query<{
      status: string;
      payload_digest: string;
      denial_outcome: unknown;
      revision: number;
      settled_usd_micros: number | null;
      settled_tokens: number | null;
    }>(
      `SELECT status, payload_digest, denial_outcome, revision,
         settled_usd_micros, settled_tokens
       FROM guardrail_budget_reservation WHERE reservation_id = 'res-denied'`,
    );
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0]?.status, 'denied');
    assert.equal(typeof stored.rows[0]?.payload_digest, 'string');
    assert.ok(stored.rows[0]?.denial_outcome);
    assert.equal(stored.rows[0]?.revision, 1);
    assert.equal(stored.rows[0]?.settled_usd_micros, null);
    assert.equal(stored.rows[0]?.settled_tokens, null);
    assert.equal((await store.getReservation('res-denied'))?.status, 'denied');

    const released = await store.releaseReservation({
      reservationId: 'res-fill',
      reason: 'provider rejected before contact',
      releasedAtMs: DEC_30,
    });
    assert.equal(released.ok, true);
    assert.equal(
      (
        await store.getWindowState({
          scopeKind: 'org',
          scopeId: 'org-1',
          metric: 'tokens',
          windowKind: 'day',
          windowKey: 'utc-day:2026-12-30',
        })
      )?.held,
      0,
    );

    const replay = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-denied',
        requestId: 'req-denied',
        scopes,
        requested: { usdMicros: 0, tokens: 1, requests: 1 },
      }),
    );
    assert.equal(replay.outcome, 'denied');
    assert.equal(replay.outcome === 'denied' && replay.reasonCode, 'budget_exceeded');
    assert.equal(replay.outcome === 'denied' && replay.replayed, true);
    assert.deepEqual(
      replay.outcome === 'denied' ? replay.blocking : null,
      originalDenied.outcome === 'denied' ? originalDenied.blocking : null,
    );
    assert.equal(
      (
        await store.getWindowState({
          scopeKind: 'org',
          scopeId: 'org-1',
          metric: 'tokens',
          windowKind: 'day',
          windowKey: 'utc-day:2026-12-30',
        })
      )?.held,
      0,
    );
    assert.equal((await store.getReservation('res-denied'))?.status, 'denied');

    const conflict = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-denied',
        requestId: 'req-denied',
        scopes,
        requested: { usdMicros: 0, tokens: 2, requests: 1 },
      }),
    );
    assert.equal(conflict.outcome, 'denied');
    assert.equal(conflict.outcome === 'denied' && conflict.reasonCode, 'reservation_conflict');
    assert.equal((await store.getReservation('res-denied'))?.status, 'denied');
  } finally {
    await db.close();
  }
});

test('Round 1 P2: transition payloads replay partial settle, markUnknown, release and reconcile exactly and reject changed fields', async () => {
  const { db, store } = await setup();
  try {
    const scopes = [ORG_SCOPE({ dailyUsdMicros: 1_000_000, dailyTokens: 1_000_000 })];
    const requested = { usdMicros: 500, tokens: 500, requests: 1 };

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-partial',
        requestId: 'req-partial',
        scopes,
        requested,
      }),
    );
    const partial = await store.settleReservation({
      reservationId: 'res-partial',
      actualUsdMicros: 10,
      actualTokens: null,
      settledAtMs: DEC_30,
    });
    assert.equal(partial.ok, true);
    assert.equal(partial.ok && partial.status, 'unknown_retained');
    assert.equal(partial.ok && partial.revision, 2);
    const partialReplay = await store.settleReservation({
      reservationId: 'res-partial',
      actualUsdMicros: 10,
      actualTokens: null,
      settledAtMs: DEC_30,
    });
    assert.equal(partialReplay.ok, true);
    assert.equal(partialReplay.ok && partialReplay.status, 'unknown_retained');
    assert.equal(partialReplay.ok && partialReplay.revision, 2);
    assert.equal(partialReplay.ok && partialReplay.replayed, true);
    const partialConflict = await store.settleReservation({
      reservationId: 'res-partial',
      actualUsdMicros: 11,
      actualTokens: null,
      settledAtMs: DEC_30,
    });
    assert.equal(partialConflict.ok, false);
    assert.equal(
      partialConflict.ok === false && partialConflict.reasonCode,
      'reservation_conflict',
    );
    const partialRow = await db.query<{
      transition_kind: string;
      transition_payload: { kind?: string; actualUsdMicros?: number; actualTokens?: null };
      transition_digest: string;
      revision: number;
    }>(
      `SELECT transition_kind, transition_payload, transition_digest, revision
       FROM guardrail_budget_reservation WHERE reservation_id = 'res-partial'`,
    );
    assert.equal(partialRow.rows[0]?.transition_kind, 'settle');
    assert.equal(partialRow.rows[0]?.transition_payload.kind, 'settle');
    assert.equal(partialRow.rows[0]?.transition_payload.actualUsdMicros, 10);
    assert.equal(partialRow.rows[0]?.transition_payload.actualTokens, null);
    assert.equal(typeof partialRow.rows[0]?.transition_digest, 'string');
    assert.equal(partialRow.rows[0]?.revision, 2);
    assert.equal(
      (
        await store.getWindowState({
          scopeKind: 'org',
          scopeId: 'org-1',
          metric: 'usd_micros',
          windowKind: 'day',
          windowKey: 'utc-day:2026-12-30',
        })
      )?.unknownRetained,
      500,
    );

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-mark',
        requestId: 'req-mark',
        scopes,
        requested,
      }),
    );
    const marked = await store.markReservationUnknown({
      reservationId: 'res-mark',
      markedAtMs: DEC_30,
    });
    assert.equal(marked.ok && marked.status, 'unknown_retained');
    const markedReplay = await store.markReservationUnknown({
      reservationId: 'res-mark',
      markedAtMs: DEC_30,
    });
    assert.equal(markedReplay.ok && markedReplay.replayed, true);
    assert.equal(markedReplay.ok && markedReplay.revision, 2);
    const markRow = await db.query<{
      transition_kind: string;
      transition_payload: { kind?: string };
    }>(
      `SELECT transition_kind, transition_payload
       FROM guardrail_budget_reservation WHERE reservation_id = 'res-mark'`,
    );
    assert.equal(markRow.rows[0]?.transition_kind, 'mark_unknown');
    assert.equal(markRow.rows[0]?.transition_payload.kind, 'mark_unknown');

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-rel',
        requestId: 'req-rel',
        scopes,
        requested,
      }),
    );
    const released = await store.releaseReservation({
      reservationId: 'res-rel',
      reason: 'abort-a',
      releasedAtMs: DEC_30,
    });
    assert.equal(released.ok && released.status, 'released');
    const releaseReplay = await store.releaseReservation({
      reservationId: 'res-rel',
      reason: 'abort-a',
      releasedAtMs: DEC_30,
    });
    assert.equal(releaseReplay.ok && releaseReplay.replayed, true);
    const releaseConflict = await store.releaseReservation({
      reservationId: 'res-rel',
      reason: 'abort-b',
      releasedAtMs: DEC_30,
    });
    assert.equal(releaseConflict.ok, false);
    assert.equal(
      releaseConflict.ok === false && releaseConflict.reasonCode,
      'reservation_conflict',
    );
    const releaseRow = await db.query<{
      transition_kind: string;
      transition_payload: { kind?: string; reason?: string };
      revision: number;
    }>(
      `SELECT transition_kind, transition_payload, revision
       FROM guardrail_budget_reservation WHERE reservation_id = 'res-rel'`,
    );
    assert.equal(releaseRow.rows[0]?.transition_kind, 'release');
    assert.equal(releaseRow.rows[0]?.transition_payload.kind, 'release');
    assert.equal(releaseRow.rows[0]?.transition_payload.reason, 'abort-a');
    assert.equal(releaseRow.rows[0]?.revision, 2);

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-rec',
        requestId: 'req-rec',
        scopes,
        requested,
      }),
    );
    await store.markReservationUnknown({ reservationId: 'res-rec', markedAtMs: DEC_30 });
    const reconciled = await store.reconcileUnknownReservation({
      reservationId: 'res-rec',
      authoritativeUsdMicros: 7,
      authoritativeTokens: 8,
      reconciledBy: 'operator-1',
      reconciledAtMs: DEC_30,
      reason: 'audit-1',
      expectedRevision: 2,
    });
    assert.equal(reconciled.ok && reconciled.status, 'settled');
    assert.equal(reconciled.ok && reconciled.revision, 3);
    const reconcileReplay = await store.reconcileUnknownReservation({
      reservationId: 'res-rec',
      authoritativeUsdMicros: 7,
      authoritativeTokens: 8,
      reconciledBy: 'operator-1',
      reconciledAtMs: DEC_30,
      reason: 'audit-1',
    });
    assert.equal(reconcileReplay.ok && reconcileReplay.replayed, true);
    assert.equal(reconcileReplay.ok && reconcileReplay.revision, 3);
    const reconcileConflict = await store.reconcileUnknownReservation({
      reservationId: 'res-rec',
      authoritativeUsdMicros: 7,
      authoritativeTokens: 8,
      reconciledBy: 'operator-1',
      reconciledAtMs: DEC_30,
      reason: 'audit-2',
    });
    assert.equal(reconcileConflict.ok, false);
    assert.equal(
      reconcileConflict.ok === false && reconcileConflict.reasonCode,
      'reservation_conflict',
    );
    const reconcileRow = await db.query<{
      transition_kind: string;
      transition_payload: {
        kind?: string;
        authoritativeUsdMicros?: number;
        authoritativeTokens?: number;
        reconciledBy?: string;
        reconciliationReason?: string;
      };
      transition_digest: string;
      revision: number;
    }>(
      `SELECT transition_kind, transition_payload, transition_digest, revision
       FROM guardrail_budget_reservation WHERE reservation_id = 'res-rec'`,
    );
    assert.equal(reconcileRow.rows[0]?.transition_kind, 'reconcile');
    assert.equal(reconcileRow.rows[0]?.transition_payload.kind, 'reconcile');
    assert.equal(reconcileRow.rows[0]?.transition_payload.authoritativeUsdMicros, 7);
    assert.equal(reconcileRow.rows[0]?.transition_payload.authoritativeTokens, 8);
    assert.equal(reconcileRow.rows[0]?.transition_payload.reconciledBy, 'operator-1');
    assert.equal(reconcileRow.rows[0]?.transition_payload.reconciliationReason, 'audit-1');
    assert.equal(typeof reconcileRow.rows[0]?.transition_digest, 'string');
    assert.equal(reconcileRow.rows[0]?.revision, 3);
    const reconciledWindow = await store.getWindowState({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'usd_micros',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
    });
    assert.equal(reconciledWindow?.settled, 7);
    assert.equal(reconciledWindow?.unknownRetained, 1000);
  } finally {
    await db.close();
  }
});

test('Round 1 P2: outstanding summary keeps held/unknown mixed rows without settled-only rows and isolates principal detail', async () => {
  const { db, store } = await setup();
  try {
    const scopes = [ORG_SCOPE({ dailyTokens: 1000 })];
    await store.reserveBudgets(
      reserveInput({
        reservationId: 'mixed-settled',
        requestId: 'req-mixed-settled',
        scopes,
        requested: { usdMicros: 0, tokens: 20, requests: 0 },
      }),
    );
    await store.settleReservation({
      reservationId: 'mixed-settled',
      actualUsdMicros: 0,
      actualTokens: 20,
      settledAtMs: DEC_30,
    });
    await store.reserveBudgets(
      reserveInput({
        reservationId: 'mixed-held',
        requestId: 'req-mixed-held',
        scopes,
        requested: { usdMicros: 0, tokens: 50, requests: 0 },
      }),
    );
    await store.reserveBudgets(
      reserveInput({
        reservationId: 'settled-only',
        requestId: 'req-settled-only',
        scopes: [{ scopeKind: 'key', scopeId: 'key-settled', dailyTokens: 100 }],
        requested: { usdMicros: 0, tokens: 10, requests: 0 },
      }),
    );
    await store.settleReservation({
      reservationId: 'settled-only',
      actualUsdMicros: 0,
      actualTokens: 10,
      settledAtMs: DEC_30,
    });
    const mixed = await store.summarizeOutstanding({ includeSettled: false });
    assert.equal(mixed.windows.length, 1);
    assert.equal(mixed.windows[0]?.scopeKind, 'org');
    assert.equal(mixed.windows[0]?.settled, 20);
    assert.equal(mixed.windows[0]?.held, 50);
    assert.equal(mixed.totals.settled, 20);
    assert.equal(mixed.totals.held, 50);

    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-p',
        requestId: 'req-p',
        scopes: [{ scopeKind: 'principal', scopeId: 'p', dailyTokens: 1000 }],
        requested: { usdMicros: 0, tokens: 100, requests: 0 },
      }),
    );
    await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-q',
        requestId: 'req-q',
        scopes: [{ scopeKind: 'principal', scopeId: 'q', dailyTokens: 1000 }],
        requested: { usdMicros: 0, tokens: 200, requests: 0 },
      }),
    );
    const isolated = await store.summarizeOutstanding({
      scopeKind: 'principal',
      scopeId: 'p',
      metric: 'tokens',
    });
    assert.equal(isolated.windows.length, 1);
    assert.equal(isolated.windows[0]?.scopeId, 'p');
    assert.equal(isolated.windows[0]?.held, 100);
    assert.equal(isolated.reservations.length, 1);
    assert.equal(isolated.reservations[0]?.reservationId, 'res-p');
    assert.equal(isolated.reservations[0]?.requestId, 'req-p');
    assert.ok(isolated.reservations[0]?.allocations.length);
    for (const allocation of isolated.reservations[0]?.allocations ?? []) {
      assert.equal(allocation.scopeKind, 'principal');
      assert.equal(allocation.scopeId, 'p');
      assert.equal(allocation.metric, 'tokens');
    }
    const serialized = JSON.stringify(isolated);
    assert.equal(serialized.includes('req-q'), false);
    assert.equal(serialized.includes('res-q'), false);
  } finally {
    await db.close();
  }
});

test('Round 1 P2: SQL single-org consistency spans window buckets and reservation JSON org context', async () => {
  const { db, sql } = await setup();
  try {
    await db.exec(`
      INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, updated_at
      ) VALUES ('org', 'org-1', 'tokens', 'day', 'utc-day:2026-12-30', '2026-12-30T00:00:00Z');
    `);
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, updated_at
      ) VALUES ('org', 'org-2', 'usd_micros', 'month', 'utc-month:2026-12', '2026-12-30T00:00:00Z')`),
    );
    await db.exec(`INSERT INTO guardrail_budget_window (
      scope_kind, scope_id, metric, window_kind, window_key, updated_at
    ) VALUES ('org', 'org-1', 'usd_micros', 'month', 'utc-month:2026-12', '2026-12-30T00:00:00Z')`);

    const insertReservation = (id: string, scopesJson: Record<string, unknown>) =>
      db.query(
        `INSERT INTO guardrail_budget_reservation (
          reservation_id, request_id, status, scopes_json, requested_usd_micros,
          requested_tokens, window_day_key, window_month_key, payload_digest,
          created_at, updated_at
        ) VALUES ($1, 'req-1', 'held', $2::jsonb, 0, 1,
          'utc-day:2026-12-30', 'utc-month:2026-12', 'digest-1',
          '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')`,
        [id, JSON.stringify(scopesJson)],
      );
    const validPayload = {
      orgId: 'org-1',
      scopes: [{ scopeKind: 'org', scopeId: 'org-1' }],
      allocations: [
        {
          scopeKind: 'org',
          scopeId: 'org-1',
          metric: 'tokens',
          windowKind: 'day',
          windowKey: 'utc-day:2026-12-30',
          amount: 1,
          cap: 100,
        },
      ],
    };
    await insertReservation('res-json-ok', validPayload);
    await assert.rejects(insertReservation('res-json-bad', { ...validPayload, orgId: 'org-2' }));
    await assert.rejects(
      db.exec(
        `UPDATE guardrail_budget_reservation
         SET scopes_json = jsonb_set(scopes_json, '{orgId}', '"org-2"')
         WHERE reservation_id = 'res-json-ok'`,
      ),
    );
    await assert.rejects(
      db.query(
        `UPDATE guardrail_budget_reservation
         SET scopes_json = '{"orgId":null,"scopes":[{"scopeKind":"org","scopeId":"org-1"}],"allocations":[]}'::jsonb
         WHERE reservation_id = 'res-json-ok'`,
      ),
    );

    const zeroOrgDb = new PGlite();
    try {
      await zeroOrgDb.exec(sql);
      await zeroOrgDb.exec(`INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, updated_at
      ) VALUES ('principal', 'p', 'tokens', 'day', 'utc-day:2026-12-30', '2026-12-30T00:00:00Z')`);
      await zeroOrgDb.exec(`INSERT INTO guardrail_budget_window (
        scope_kind, scope_id, metric, window_kind, window_key, updated_at
      ) VALUES ('org', 'org-1', 'tokens', 'day', 'utc-day:2026-12-30', '2026-12-30T00:00:00Z')`);
    } finally {
      await zeroOrgDb.close();
    }
  } finally {
    await db.close();
  }
});

test('Round 1 P3: MAX_SAFE_INTEGER cap plus one returns clean denial with exact bigint projected hard_stop alert', async () => {
  const { db, store } = await setup();
  try {
    const cap = Number.MAX_SAFE_INTEGER;
    const scopes = [ORG_SCOPE({ dailyTokens: cap })];
    const fill = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-max',
        requestId: 'req-max',
        scopes,
        requested: { usdMicros: 0, tokens: cap, requests: 0 },
      }),
    );
    assert.equal(fill.outcome, 'reserved');
    const overflow = await store.reserveBudgets(
      reserveInput({
        reservationId: 'res-max-plus-one',
        requestId: 'req-max-plus-one',
        scopes,
        requested: { usdMicros: 0, tokens: 1, requests: 0 },
      }),
    );
    assert.equal(overflow.outcome, 'denied');
    assert.equal(overflow.outcome === 'denied' && overflow.reasonCode, 'budget_exceeded');
    assert.ok(overflow.outcome === 'denied' && overflow.blocking);
    assert.equal(overflow.outcome === 'denied' && overflow.blocking?.cap, cap);
    assert.equal(overflow.outcome === 'denied' && overflow.blocking?.held, cap);
    assert.equal(overflow.outcome === 'denied' && overflow.blocking?.requested, 1);
    assert.equal(overflow.outcome === 'denied' && overflow.blocking?.projected, '9007199254740992');
    const hardStop =
      overflow.outcome === 'denied'
        ? overflow.alerts.find((event) => event.kind === 'hard_stop')
        : undefined;
    assert.ok(hardStop);
    assert.equal(hardStop?.projected, '9007199254740992');
    const exactEvent = evaluateBudgetAlert({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
      cap,
      settled: cap,
      held: 0,
      unknownRetained: 0,
      requestedAmount: 1,
      policyVersion: 9,
      occurredAtMs: DEC_30,
    }).find((event) => event.kind === 'hard_stop');
    assert.ok(exactEvent);
    assert.equal(exactEvent?.projected, '9007199254740992');
    assert.equal((await recordBudgetAlertIfNew(db, exactEvent)).inserted, true);
    const alertRow = await db.query<{ projected: string }>(
      `SELECT projected::text AS projected FROM guardrail_budget_alert
       WHERE dedup_key = $1`,
      [exactEvent?.dedupKey],
    );
    assert.deepEqual(alertRow.rows, [{ projected: '9007199254740992' }]);
    assert.equal(
      (
        await store.getWindowState({
          scopeKind: 'org',
          scopeId: 'org-1',
          metric: 'tokens',
          windowKind: 'day',
          windowKey: 'utc-day:2026-12-30',
        })
      )?.held,
      cap,
    );
  } finally {
    await db.close();
  }
});

test('transaction ledger serializes complete reservations and subsequent reads', async () => {
  const { db, store } = await setup();
  try {
    const [a, b] = concurrentReserveInputs(DEC_30);
    const [first, second, snapshot] = await store.transaction((ledger) =>
      Promise.all([
        ledger.reserveBudgets(a),
        ledger.reserveBudgets(b),
        ledger.summarizeOutstanding(),
      ]),
    );
    assert.equal(first.outcome, 'reserved');
    assert.equal(second.outcome, 'denied');
    assert.equal(snapshot.windows.length, 25);
    for (const window of snapshot.windows) assert.equal(window.held, 60);
    assert.deepEqual(await store.summarizeOutstanding(), snapshot);
  } finally {
    await db.close();
  }
});

test('a transaction ledger cannot access the client after callback exit', async () => {
  const { db } = await setup();
  const store = createGuardrailBudgetStore({
    query: (sql, params) => db.query(sql, params ? [...params] : []),
  });
  try {
    const expired = await store.transaction(async (ledger) => ledger);
    await assert.rejects(expired.summarizeOutstanding(), /closed/);
    await assert.rejects(expired.reserveBudgets(reserveInput()), /closed/);
    assert.equal(await store.getReservation('res-1'), null);
  } finally {
    await db.close();
  }
});

for (const scenario of ['principal', 'empty', 'denial'] as const) {
  test(`zero-org reservation supports ${scenario} and replay without installing an org`, async () => {
    const { db, store } = await setup();
    try {
      const { orgId: _orgId, ...input } = reserveInput({
        scopes:
          scenario === 'empty'
            ? []
            : [
                {
                  scopeKind: 'principal',
                  scopeId: 'p',
                  dailyTokens: scenario === 'denial' ? 50 : 100,
                },
              ],
      });
      const first = await store.reserveBudgets(input);
      assert.equal(first.outcome, scenario === 'denial' ? 'denied' : 'reserved');
      const replay = await store.reserveBudgets(input);
      assert.equal(replay.outcome, first.outcome);
      assert.equal(replay.replayed, true);
      assert.deepEqual(
        (await db.query('SELECT org_id FROM guardrail_budget_org_singleton')).rows,
        [],
      );
    } finally {
      await db.close();
    }
  });
}

test('reservation-only org claim excludes a different first window and invalid org entries', async () => {
  const { db, store } = await setup();
  try {
    await store.reserveBudgets(reserveInput({ scopes: [] }));
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_budget_window
      (scope_kind,scope_id,metric,window_kind,window_key,updated_at)
      VALUES ('org','other','tokens','month','utc-month:2026-12',now())`),
      { code: '23514' },
    );
    assert.deepEqual((await db.query('SELECT org_id FROM guardrail_budget_org_singleton')).rows, [
      { org_id: 'org-1' },
    ]);
    for (const payload of [
      { orgId: '' },
      { orgId: null, scopes: [{ scopeKind: 'org' }] },
      { orgId: null, allocations: [{ scopeKind: 'org', scopeId: 'org-1' }] },
      { orgId: '1', scopes: [{ scopeKind: 'org', scopeId: 1 }] },
    ]) {
      await assert.rejects(
        db.query(
          'UPDATE guardrail_budget_reservation SET scopes_json=$1::jsonb, revision=revision+1',
          [JSON.stringify(payload)],
        ),
        { code: '23514' },
      );
    }
  } finally {
    await db.close();
  }
});

test('outstanding and carried totals preserve micro-USD above the safe integer limit', async () => {
  const { db, store } = await setup();
  try {
    const day = 86400000;
    for (const [index, usdMicros] of [Number.MAX_SAFE_INTEGER, 2].entries()) {
      const result = await store.reserveBudgets(
        reserveInput({
          reservationId: `usd-${index}`,
          requestId: `request-${index}`,
          nowMs: DEC_30 + index * day,
          scopes: [
            { scopeKind: 'principal', scopeId: 'p', dailyUsdMicros: Number.MAX_SAFE_INTEGER },
          ],
          requested: { usdMicros, tokens: 0, requests: 0 },
        }),
      );
      assert.equal(result.outcome, 'reserved');
    }
    const summary = await store.summarizeOutstanding({
      includeSettled: false,
      nowMs: DEC_30 + 2 * day,
    });
    assert.equal(summary.totals.held, '9007199254740993');
    assert.equal(summary.totals.outstanding, '9007199254740993');
    assert.equal(summary.carriedAcrossRollover.held, '9007199254740993');
  } finally {
    await db.close();
  }
});

test('alert counters accept PostgreSQL bigint max and reject overflow before SQL', async () => {
  const { db } = await setup();
  try {
    const base = evaluateBudgetAlert({
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
      cap: 1,
      settled: 1,
      held: 0,
      unknownRetained: 0,
      policyVersion: 1,
      occurredAtMs: DEC_30,
    }).find((event) => event.kind === 'hard_stop');
    assert.ok(base);
    const max = '9223372036854775807';
    for (const field of ['projected', 'cap', 'settled', 'held', 'unknownRetained']) {
      await assert.rejects(
        recordBudgetAlertIfNew(
          { query: async () => assert.fail('overflow reached SQL') },
          { ...base, [field]: '9223372036854775808' },
        ),
        GuardrailBudgetAlertValidationError,
      );
    }
    const event = {
      ...base,
      projected: max,
      cap: max,
      held: max,
      settled: '0',
      unknownRetained: '0',
    };
    assert.equal((await recordBudgetAlertIfNew(db, event)).inserted, true);
    assert.deepEqual(
      (await db.query('SELECT projected::text,cap::text,held::text FROM guardrail_budget_alert'))
        .rows,
      [{ projected: max, cap: max, held: max }],
    );
  } finally {
    await db.close();
  }
});

for (const mode of ['caught', 'allSettled', 'uncaught'] as const) {
  test(`transaction rejects SQL failure (${mode}) and rolls back every hold`, async () => {
    const { db, store: managed } = await setup();
    const commands: string[] = [];
    const manual = createGuardrailBudgetStore({
      query: (sql, params) => {
        if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) commands.push(sql);
        return db.query(sql, params ? [...params] : []);
      },
    });
    const first = reserveInput();
    const second = reserveInput({
      orgId: 'org-2',
      reservationId: 'res-2',
      requestId: 'req-2',
      scopes: [{ scopeKind: 'org', scopeId: 'org-2', monthlyTokens: 1000 }],
    });
    try {
      for (const store of [manual, managed]) {
        await assert.rejects(
          store.transaction(async (ledger) => {
            if (mode === 'allSettled') {
              const results = await Promise.allSettled([
                ledger.reserveBudgets(first),
                ledger.reserveBudgets(second),
              ]);
              assert.equal(results[0].status, 'fulfilled');
              assert.equal(results[1].status, 'rejected');
              return results[0].value;
            }
            const accepted = await ledger.reserveBudgets(first);
            assert.equal(accepted.outcome, 'reserved');
            if (mode === 'caught')
              await assert.rejects(ledger.reserveBudgets(second), { code: '23514' });
            else await ledger.reserveBudgets(second);
            return accepted;
          }),
          { code: '23514' },
        );
        assert.equal(await store.getReservation(first.reservationId), null);
        assert.deepEqual((await store.summarizeOutstanding()).windows, []);
      }
      assert.deepEqual(commands, ['BEGIN', 'ROLLBACK']);
    } finally {
      await db.close();
    }
  });
}

test('transaction rejects a ROLLBACK command tag from COMMIT', async () => {
  const store = createGuardrailBudgetStore({
    query: async (sql) => ({ rows: [], command: sql === 'COMMIT' ? 'ROLLBACK' : sql }),
  });
  await assert.rejects(
    store.transaction(async () => 'reserved'),
    /transaction aborted/i,
  );
});

test('authoritative overrun stays exact in one window, summaries, alerts and denial replay', async () => {
  const { db, store } = await setup();
  const cap = Number.MAX_SAFE_INTEGER;
  const input = (id: string, usdMicros: number) =>
    reserveInput({
      reservationId: id,
      requestId: id,
      scopes: [{ scopeKind: 'principal', scopeId: 'p', dailyUsdMicros: cap }],
      requested: { usdMicros, tokens: 0, requests: 0 },
    });
  try {
    for (const request of [input('first', cap - 2), input('second', 1), input('held', 1)]) {
      assert.equal((await store.reserveBudgets(request)).outcome, 'reserved');
    }
    for (const [reservationId, actualUsdMicros] of [
      ['first', cap - 2],
      ['second', 4],
    ] as const) {
      assert.equal(
        (
          await store.settleReservation({
            reservationId,
            actualUsdMicros,
            actualTokens: 0,
            settledAtMs: DEC_30 + 1,
          })
        ).ok,
        true,
      );
    }
    const summary = await store.summarizeOutstanding({ includeSettled: false });
    assert.deepEqual(summary.totals, {
      settled: '9007199254740993',
      held: 1,
      unknownRetained: 0,
      outstanding: 1,
    });
    assert.equal(summary.windows[0]?.settled, '9007199254740993');
    const key = {
      scopeKind: 'principal',
      scopeId: 'p',
      metric: 'usd_micros',
      windowKind: 'day',
      windowKey: 'utc-day:2026-12-30',
    } as const;
    assert.equal((await store.getWindowState(key))?.settled, '9007199254740993');
    for (const replayed of [false, true]) {
      const denial = await store.reserveBudgets({ ...input('blocked', 1), policyVersion: 2 });
      assert.equal(denial.outcome, 'denied');
      assert.equal(denial.reasonCode, 'budget_exceeded');
      assert.equal(denial.replayed, replayed);
      assert.equal(denial.blocking?.settled, '9007199254740993');
      assert.equal(denial.blocking?.used, '9007199254740994');
      assert.equal(denial.blocking?.projected, '9007199254740995');
      assert.equal(
        denial.alerts.find((event) => event.kind === 'hard_stop')?.projected,
        '9007199254740995',
      );
    }
    assert.deepEqual(
      (
        await db.query(
          "SELECT settled::text, projected::text FROM guardrail_budget_alert WHERE policy_version=2 AND kind='hard_stop'",
        )
      ).rows,
      [{ settled: '9007199254740993', projected: '9007199254740995' }],
    );
  } finally {
    await db.close();
  }
});

test('SQL bigint maximum counters remain readable and projections beyond storage still deny', async () => {
  const { db, store } = await setup();
  try {
    const max = '9223372036854775807';
    await store.reserveBudgets(reserveInput());
    await db.exec(
      `UPDATE guardrail_budget_window SET held=${max},unknown_retained=${max},settled=${max},revision=revision+1`,
    );
    const summary = await store.summarizeOutstanding({ includeSettled: false });
    assert.deepEqual(summary.totals, {
      held: max,
      unknownRetained: max,
      settled: max,
      outstanding: '18446744073709551614',
    });
    const denial = await store.reserveBudgets(
      reserveInput({ reservationId: 'overflow', requestId: 'overflow' }),
    );
    assert.equal(denial.outcome, 'denied');
    assert.equal(denial.reasonCode, 'budget_exceeded');
    assert.equal(denial.blocking?.projected, '27670116110564327521');
    assert.deepEqual(denial.alerts, []);
  } finally {
    await db.close();
  }
});
