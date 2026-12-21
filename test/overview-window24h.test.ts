import assert from 'node:assert/strict';
import test from 'node:test';
import { readOverviewSummary } from '../src/management/overview-summary.ts';
import { buildUsageRecord } from '../src/usage/record-usage.ts';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const HOUR = 3_600_000;

function record(input: {
  principalId: string;
  requestId: string;
  attemptId: string;
  occurredAt: number;
  outcome: 'succeeded' | 'failed' | 'unknown';
  latencyMs: number | null;
}) {
  return buildUsageRecord({
    principalId: input.principalId,
    credentialId: `cred-${input.principalId}`,
    policyVersions: [{ id: 'policy-1', version: '1' }],
    requestId: input.requestId,
    attemptId: input.attemptId,
    modelAlias: 'auto',
    routeKind: 'delegated',
    upstreamModelId: 'gpt-test',
    selectedCandidateId: null,
    actualInferenceProviderId: 'openai',
    occurredAt: input.occurredAt,
    latencyMs: input.latencyMs,
    outcome: input.outcome,
    possiblyBilled: true,
    possibleDuplicate: false,
    providerUsage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}

const RECORDS = [
  // req-a: first attempt failed, fallback attempt succeeded (inside 24h)
  record({
    principalId: 'human:member',
    requestId: 'req-a',
    attemptId: 'a2',
    occurredAt: NOW - HOUR,
    outcome: 'succeeded',
    latencyMs: 300,
  }),
  record({
    principalId: 'human:member',
    requestId: 'req-a',
    attemptId: 'a1',
    occurredAt: NOW - HOUR - 1000,
    outcome: 'failed',
    latencyMs: 100,
  }),
  // req-b: single successful attempt by another principal (inside 24h)
  record({
    principalId: 'human:other',
    requestId: 'req-b',
    attemptId: 'b1',
    occurredAt: NOW - 2 * HOUR,
    outcome: 'succeeded',
    latencyMs: 200,
  }),
  // req-c: outside the 24h window
  record({
    principalId: 'human:member',
    requestId: 'req-c',
    attemptId: 'c1',
    occurredAt: NOW - 30 * HOUR,
    outcome: 'failed',
    latencyMs: 900,
  }),
];

function fakeClient(rows: readonly unknown[]) {
  return {
    async query(sql: string, params: readonly unknown[]) {
      if (sql.includes('FROM usage_records')) {
        const filtered = sql.includes('principal_id = $1')
          ? rows.filter((r) => (r as { principalId: string }).principalId === params[0])
          : rows;
        return { rows: filtered.map((r) => ({ record: r })) };
      }
      return { rows: [] };
    },
  };
}

const adminActor = {
  id: 'human:admin',
  statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
  policyVersions: [],
};
const memberActor = {
  id: 'human:member',
  statements: [
    {
      effect: 'Allow' as const,
      actions: ['usage:ReadSelf'],
      resources: ['principal:human:member'],
    },
  ],
  policyVersions: [],
};

test('overview window24h counts only in-window requests, attempts and fallback attempts (admin scope)', async () => {
  const result = await readOverviewSummary(fakeClient(RECORDS), adminActor, NOW);
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  assert.deepEqual(result.body.kpis.window24h, {
    requests: 2,
    attempts: 3,
    succeeded: 2,
    failed: 1,
    successRatePct: 100,
    avgLatencyMs: 200,
    fallbackAttempts: 1,
    truncated: false,
  });
});

test('overview window24h stays principal-scoped for self-scope members', async () => {
  const result = await readOverviewSummary(fakeClient(RECORDS), memberActor, NOW);
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  assert.equal(result.body.scope, 'self');
  assert.deepEqual(result.body.kpis.window24h, {
    requests: 1,
    attempts: 2,
    succeeded: 1,
    failed: 1,
    successRatePct: 100,
    avgLatencyMs: 200,
    fallbackAttempts: 1,
    truncated: false,
  });
  assert.equal(result.body.providerQuotas.length, 0);
});

test('overview window24h reports truncated when the bounded read is entirely inside 24h', async () => {
  const many = Array.from({ length: 2000 }, (_, i) =>
    record({
      principalId: 'human:member',
      requestId: `req-${i}`,
      attemptId: 'x1',
      occurredAt: NOW - 1000 - i,
      outcome: 'succeeded',
      latencyMs: 10,
    }),
  );
  const result = await readOverviewSummary(fakeClient(many), adminActor, NOW);
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  assert.equal(result.body.kpis.window24h.requests, 2000);
  assert.equal(result.body.kpis.window24h.truncated, true);
});

test('overview window24h is empty and null-rated with no records', async () => {
  const result = await readOverviewSummary(fakeClient([]), adminActor, NOW);
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  assert.deepEqual(result.body.kpis.window24h, {
    requests: 0,
    attempts: 0,
    succeeded: 0,
    failed: 0,
    successRatePct: null,
    avgLatencyMs: null,
    fallbackAttempts: 0,
    truncated: false,
  });
});
