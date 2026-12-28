import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createModelHealthProber,
  createModelHealthProbeScheduler,
  ProbeBatchLimitExceededError,
  ProbeConfirmationRequiredError,
} from '../src/gateway/model-health-prober.ts';

test('prober fails closed without confirmBillingRisk: true', async () => {
  let calls = 0;
  const prober = createModelHealthProber({
    transport: async () => {
      calls += 1;
      return { httpStatus: 200 };
    },
  });
  await assert.rejects(
    () =>
      prober.runBatch({
        targets: [{ accountId: 'acct-1', modelId: 'm1', origin: 'https://api.example.test' }],
        confirmBillingRisk: false,
      }),
    ProbeConfirmationRequiredError,
  );
  assert.equal(calls, 0);
});

test('prober enforces bounded batch cap and refuses bulk probing over 2,218+ models', async () => {
  let calls = 0;
  const prober = createModelHealthProber({
    maxBatchSize: 5,
    transport: async () => {
      calls += 1;
      return { httpStatus: 200 };
    },
  });
  const targets = Array.from({ length: 6 }, (_, idx) => ({
    accountId: 'acct-1',
    modelId: `model-${idx}`,
    origin: 'https://api.example.test',
  }));
  await assert.rejects(
    () => prober.runBatch({ targets, confirmBillingRisk: true }),
    ProbeBatchLimitExceededError,
  );
  assert.equal(calls, 0);
});

test('prober enforces per-account concurrency=1, rate limit interval, and maxTokens=1', async () => {
  let now = 1_750_000_000_000;
  const sleeps: number[] = [];
  let inFlightAcct1 = 0;
  let maxInFlightAcct1 = 0;
  const seenMaxTokens: number[] = [];

  const prober = createModelHealthProber({
    minIntervalMs: 2_000,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    transport: async (req) => {
      seenMaxTokens.push(req.maxTokens);
      if (req.accountId === 'acct-1') {
        inFlightAcct1 += 1;
        maxInFlightAcct1 = Math.max(maxInFlightAcct1, inFlightAcct1);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (req.accountId === 'acct-1') {
        inFlightAcct1 -= 1;
      }
      now += 100;
      return { httpStatus: 200 };
    },
  });

  const [runA, runB] = await Promise.all([
    prober.runBatch({
      confirmBillingRisk: true,
      targets: [
        { accountId: 'acct-1', modelId: 'm1', origin: 'https://api.example.test' },
        { accountId: 'acct-1', modelId: 'm2', origin: 'https://api.example.test' },
      ],
    }),
    prober.runBatch({
      confirmBillingRisk: true,
      targets: [{ accountId: 'acct-1', modelId: 'm3', origin: 'https://api.example.test' }],
    }),
  ]);

  assert.equal(maxInFlightAcct1, 1);
  assert.deepEqual(seenMaxTokens, [1, 1, 1]);
  assert.equal(runA.results.length + runB.results.length, 3);
  assert.ok(sleeps.length >= 2);
  assert.ok(sleeps.every((ms) => ms > 0 && ms <= 2_000));
});

test('prober classifies statuses, blocks bad origins, records results, and never leaks bodies or keys', async () => {
  const recorded: unknown[] = [];
  const prober = createModelHealthProber({
    minIntervalMs: 0,
    now: () => 1_750_000_000_000,
    validateOrigin: (origin) => {
      if (origin.includes('127.0.0.1')) {
        throw new Error('blocked internal address sk-leak-123');
      }
    },
    recordResult: async (entry) => {
      recorded.push(entry);
    },
    transport: async (req) => {
      if (req.modelId === 'm-ok') return { httpStatus: 200 };
      if (req.modelId === 'm-404') return { httpStatus: 404, errorMessage: 'raw-body-secret-key' };
      if (req.modelId === 'm-403') return { httpStatus: 403, errorMessage: 'Bearer secret-token' };
      if (req.modelId === 'm-429') return { httpStatus: 429, retryAfterSeconds: 60 };
      if (req.modelId === 'm-nonchat') {
        return { httpStatus: 422, errorMessage: 'not a chat model; use /v1/embeddings sk-nope' };
      }
      return { httpStatus: 502, errorMessage: 'upstream trace secret' };
    },
  });

  const result = await prober.runBatch({
    confirmBillingRisk: true,
    targets: [
      { accountId: 'a', modelId: 'm-ok', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm-404', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm-403', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm-429', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm-nonchat', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm-502', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm-ssrf', origin: 'http://127.0.0.1:9999' },
    ],
  });

  assert.equal(result.cancelled, false);
  assert.equal(result.skipped, 0);
  assert.deepEqual(
    result.results.map((r) => [r.modelId, r.status, r.reasonCode]),
    [
      ['m-ok', 'ok', 'http_200'],
      ['m-404', 'not_found', 'http_404'],
      ['m-403', 'unauthorized', 'http_403'],
      ['m-429', 'rate_limited', 'http_429'],
      ['m-nonchat', 'non_chat', 'modality_mismatch'],
      ['m-502', 'error', 'http_5xx'],
      ['m-ssrf', 'error', 'origin_blocked'],
    ],
  );
  assert.equal(recorded.length, 7);
  const serialized = JSON.stringify({ result, recorded });
  for (const forbidden of [
    'raw-body-secret-key',
    'secret-token',
    'sk-nope',
    'sk-leak-123',
    'upstream trace secret',
  ]) {
    assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
  }
});

test('prober cancels cleanly via AbortSignal without recording false errors', async () => {
  const controller = new AbortController();
  const recorded: string[] = [];
  const prober = createModelHealthProber({
    minIntervalMs: 0,
    recordResult: async (entry) => {
      recorded.push(entry.modelId);
    },
    transport: async (req) => {
      if (req.modelId === 'm1') {
        controller.abort();
      }
      return { httpStatus: 200 };
    },
  });

  const result = await prober.runBatch({
    confirmBillingRisk: true,
    signal: controller.signal,
    targets: [
      { accountId: 'a', modelId: 'm1', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm2', origin: 'https://api.example.test' },
      { accountId: 'a', modelId: 'm3', origin: 'https://api.example.test' },
    ],
  });

  assert.equal(result.cancelled, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.skipped, 2);
  assert.deepEqual(recorded, ['m1']);
});

test('optional background scheduler defaults to disabled and fails closed without billing risk ack', () => {
  let runs = 0;
  const disabled = createModelHealthProbeScheduler({
    intervalMs: 60_000,
    runTick: async () => {
      runs += 1;
    },
  });
  assert.deepEqual(disabled.start(), { active: false });
  assert.equal(runs, 0);
  disabled.stop();

  assert.throws(
    () =>
      createModelHealthProbeScheduler({
        enabled: true,
        confirmBillingRisk: false,
        intervalMs: 60_000,
        runTick: async () => {
          runs += 1;
        },
      }),
    ProbeConfirmationRequiredError,
  );
});
