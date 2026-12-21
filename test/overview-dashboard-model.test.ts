import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFreeSegments,
  buildRecentEvents,
  buildUsageSegments,
  classifyQuotaRow,
  countQuotaFilters,
  filterQuotaRows,
  type OverviewQuotaRowInput,
  resolveRoutingState,
  summarizeFreePool,
  summarizeProviderAccounts,
  summarizeRoutes,
} from '../src/management/overview-dashboard-model.ts';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

function row(
  overrides: Partial<OverviewQuotaRowInput> & { accountId: string },
): OverviewQuotaRowInput {
  return {
    label: overrides.accountId,
    kind: 'free',
    used: 0,
    limit: 100,
    remaining: 100,
    remainingPct: 100,
    unit: 'RPD',
    resetPolicy: 'midnight_utc',
    resetAtMs: NOW + 3_600_000,
    cooldownUntilMs: null,
    status: 'ok',
    ...overrides,
  };
}

const ROWS = [
  row({ accountId: 'ok-41', used: 41, remaining: 59, remainingPct: 59 }),
  row({ accountId: 'near-82', used: 82, remaining: 18, remainingPct: 18 }),
  row({ accountId: 'near-80-boundary', used: 80, remaining: 20, remainingPct: 20 }),
  row({ accountId: 'out', used: 100, remaining: 0, remainingPct: 0, status: 'out' }),
  row({
    accountId: 'cool',
    used: 30,
    remaining: 70,
    remainingPct: 70,
    status: 'out',
    cooldownUntilMs: NOW + 60_000,
  }),
  row({ accountId: 'ok-79', used: 79, remaining: 21, remainingPct: 21 }),
];

test('quota classification: >=80% used is near, out or zero remaining is exhausted, active cooldown wins', () => {
  const states = Object.fromEntries(ROWS.map((r) => [r.accountId, classifyQuotaRow(r, NOW)]));
  assert.deepEqual(states, {
    'ok-41': 'ok',
    'near-82': 'near',
    'near-80-boundary': 'near',
    out: 'exhausted',
    cool: 'cooldown',
    'ok-79': 'ok',
  });
  // Expired cooldown no longer counts as cooldown
  assert.equal(classifyQuotaRow(row({ accountId: 'x', cooldownUntilMs: NOW - 1 }), NOW), 'ok');
});

test('quota filters: All / Near limit / Exhausted & cooldown with lowest-remaining-first order', () => {
  assert.deepEqual(countQuotaFilters(ROWS, NOW), { all: 6, near: 2, exhausted: 2 });
  assert.deepEqual(
    filterQuotaRows(ROWS, 'all', NOW).map((r) => r.accountId),
    ['out', 'near-82', 'near-80-boundary', 'ok-79', 'ok-41', 'cool'],
  );
  assert.deepEqual(
    filterQuotaRows(ROWS, 'near', NOW).map((r) => r.accountId),
    ['near-82', 'near-80-boundary'],
  );
  assert.deepEqual(
    filterQuotaRows(ROWS, 'exhausted', NOW).map((r) => r.accountId),
    ['out', 'cool'],
  );
});

test('free pool summary and free-only segments scale used capacity against total capacity', () => {
  const pool = {
    unit: 'RPD',
    totalCapacity: 2550,
    totalUsed: 1130,
    providers: [
      { providerId: 'groq', displayName: 'Groq', used: 820 },
      { providerId: 'google', displayName: 'Google AI Studio', used: 260 },
      { providerId: 'openrouter', displayName: 'OpenRouter', used: 50 },
    ],
  };
  assert.deepEqual(summarizeFreePool(pool), {
    unit: 'RPD',
    capacity: 2550,
    used: 1130,
    remaining: 1420,
    usedPct: 44.3,
    remainingPct: 55.7,
  });
  assert.equal(summarizeFreePool({ ...pool, totalCapacity: 0 }), null);
  const segs = buildFreeSegments(pool);
  assert.deepEqual(
    segs.map((s) => [s.key, s.slot]),
    [
      ['groq', 1],
      ['google', 2],
      ['openrouter', 3],
    ],
  );
  const width = segs.reduce((sum, s) => sum + s.width, 0);
  assert.ok(width >= 440 && width <= 445, `free bar must not fill to 100% (got ${width})`);
});

test('all-usage segments keep top 4 providers and fold the rest into one others bucket', () => {
  const { totalTokens, segments } = buildUsageSegments([
    { providerId: 'a', displayName: 'A', tokens: 500, isFreeTier: true },
    { providerId: 'b', displayName: 'B', tokens: 200, isFreeTier: false },
    { providerId: 'c', displayName: 'C', tokens: 100, isFreeTier: true },
    { providerId: 'd', displayName: 'D', tokens: 100, isFreeTier: true },
    { providerId: 'e', displayName: 'E', tokens: 60, isFreeTier: true },
    { providerId: 'f', displayName: 'F', tokens: 40, isFreeTier: false },
    { providerId: 'zero', displayName: 'Zero', tokens: 0, isFreeTier: true },
  ]);
  assert.equal(totalTokens, 1000);
  assert.deepEqual(
    segments.map((s) => [s.key, s.slot, s.folded]),
    [
      ['a', 1, 0],
      ['b', 2, 0],
      ['c', 3, 0],
      ['d', 4, 0],
      ['__others__', 'other', 2],
    ],
  );
  assert.equal(
    segments.reduce((sum, s) => sum + s.width, 0),
    1000,
  );
  assert.deepEqual(buildUsageSegments([]).segments, []);
});

test('routes, routing state and provider-account summaries', () => {
  const routes = summarizeRoutes([
    {
      alias: 'auto',
      strategy: 'jev-research',
      candidates: [
        { providerId: 'cerebras', priority: 20 },
        { providerId: 'groq', priority: 10 },
      ],
    },
    { alias: 'auto:coding', strategy: 'priority', candidates: [{ providerId: 'openrouter' }] },
    { alias: 'fast', strategy: 'latency', candidates: [] },
    { alias: 'extra', strategy: 'weighted', candidates: [] },
  ]);
  assert.equal(routes.total, 4);
  assert.equal(routes.jevRoutes, 1);
  assert.equal(routes.rows.length, 3);
  assert.deepEqual(routes.rows[0], {
    alias: 'auto',
    strategy: 'jev-research',
    jev: true,
    chain: ['groq', 'cerebras'],
  });
  assert.equal(
    resolveRoutingState({ published: true, routeCount: 4, jevConfigured: true, jevRouteCount: 1 }),
    'live',
  );
  assert.equal(
    resolveRoutingState({ published: true, routeCount: 4, jevConfigured: false, jevRouteCount: 1 }),
    'configured',
  );
  assert.equal(
    resolveRoutingState({ published: false, routeCount: 0, jevConfigured: true, jevRouteCount: 0 }),
    'off',
  );
  assert.deepEqual(
    summarizeProviderAccounts([
      { enabled: true, billingTier: 'free', quotaLimit: 1000 },
      { enabled: true, billingTier: 'payg', quotaLimit: null },
      { enabled: true, billingTier: 'capped', quotaLimit: 500 },
      { enabled: false, billingTier: 'free', quotaLimit: 100 },
    ]),
    { enabled: 3, total: 4, quotaLimited: 2, unlimited: 1 },
  );
});

test('recent events list quota alerts first, then newest failed requests, without principal ids', () => {
  const events = buildRecentEvents({
    quotas: ROWS,
    activity: [
      {
        requestId: 'r1',
        occurredAt: NOW - 5000,
        modelAlias: 'auto',
        outcome: 'failed',
        latencyMs: 10,
      },
      {
        requestId: 'r2',
        occurredAt: NOW - 1000,
        modelAlias: 'auto',
        outcome: 'succeeded',
        latencyMs: 10,
      },
      {
        requestId: 'r3',
        occurredAt: NOW - 2000,
        modelAlias: 'fast',
        outcome: 'failed',
        latencyMs: null,
      },
    ],
    nowMs: NOW,
    limit: 10,
  });
  assert.deepEqual(
    events.map((e) => e.kind),
    [
      'quota-cooldown',
      'quota-exhausted',
      'quota-near',
      'quota-near',
      'request-failed',
      'request-failed',
    ],
  );
  const last = events.at(-1);
  assert.ok(last && last.kind === 'request-failed');
  assert.equal(last.modelAlias, 'auto');
  assert.equal(JSON.stringify(events).includes('principal'), false);
  assert.deepEqual(buildRecentEvents({ quotas: [], activity: [], nowMs: NOW }), []);
});

test('near-limit filter and alerts use the 80% threshold, not the server 25%-remaining warn status (#1196 review P2)', async () => {
  const { evaluateQuotaStatus } = await import('../src/providers/provider-catalog.ts');
  const fromServer = (
    accountId: string,
    used: number,
    limit: number,
    cooldownUntilMs: number | null = null,
  ) => {
    const evaluated = evaluateQuotaStatus({ used, limit, cooldownUntilMs, nowMs: NOW });
    return row({ accountId, used, limit, cooldownUntilMs, ...evaluated });
  };
  const warn75 = fromServer('warn-75', 750, 1000);
  assert.equal(warn75.status, 'warn', 'server marks 75% used (25% remaining) as warn');
  assert.equal(
    classifyQuotaRow(fromServer('below-80', 799, 1000), NOW),
    'ok',
    'display rounding must not promote 79.9% used into the 80% category',
  );
  const rows = [
    warn75,
    fromServer('near-80', 800, 1000),
    fromServer('out', 1000, 1000),
    fromServer('cool', 100, 1000, NOW + 60_000),
  ];
  assert.equal(classifyQuotaRow(warn75, NOW), 'ok');
  assert.equal(classifyQuotaRow(rows[1] as OverviewQuotaRowInput, NOW), 'near');
  assert.equal(classifyQuotaRow(rows[2] as OverviewQuotaRowInput, NOW), 'exhausted');
  assert.equal(classifyQuotaRow(rows[3] as OverviewQuotaRowInput, NOW), 'cooldown');
  assert.deepEqual(countQuotaFilters(rows, NOW), { all: 4, near: 1, exhausted: 2 });
  assert.deepEqual(
    filterQuotaRows(rows, 'near', NOW).map((r) => r.accountId),
    ['near-80'],
  );
  const events = buildRecentEvents({ quotas: rows, activity: [], nowMs: NOW, limit: 10 });
  assert.deepEqual(
    events.map((e) => e.key),
    ['quota:cool', 'quota:out', 'quota:near-80'],
  );
});

test('usage bar geometry stays inside the 1000-unit viewBox and keeps the others bucket under extreme skew (#1196 review P3)', () => {
  const providers = [1_000_000_000, 1, 1, 1, 1, 1].map((tokens, i) => ({
    providerId: `p${i}`,
    displayName: `P${i}`,
    tokens,
    isFreeTier: false,
  }));
  const { totalTokens, segments } = buildUsageSegments(providers);
  assert.equal(totalTokens, 1_000_000_005);
  assert.deepEqual(
    segments.map((s) => s.key),
    ['p0', 'p1', 'p2', 'p3', '__others__'],
  );
  assert.equal(segments.at(-1)?.folded, 2);
  let cursor = 0;
  for (const s of segments) {
    assert.ok(s.width >= 0, `${s.key} width is non-negative`);
    assert.equal(s.x, cursor, `${s.key} starts where the previous segment ended`);
    cursor += s.width;
  }
  assert.ok(cursor <= 1000, `segment widths sum to ${cursor}, beyond the viewBox`);
  assert.equal(cursor, 1000, 'all-usage bar fills the track exactly');

  const free = buildFreeSegments({
    unit: 'RPD',
    totalCapacity: 10_000,
    totalUsed: 9_996,
    providers: [9_990, 1, 1, 1, 1, 1, 1].map((used, i) => ({
      providerId: `f${i}`,
      displayName: `F${i}`,
      used,
    })),
  });
  assert.equal(free.length, 5);
  assert.equal(free.at(-1)?.folded, 3);
  assert.ok(free.reduce((sum, s) => sum + s.width, 0) <= 1000);
});
