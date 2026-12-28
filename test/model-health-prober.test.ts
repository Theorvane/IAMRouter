import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createModelHealthProber,
  createModelHealthProbeScheduler,
  MAX_SAFE_TIMER_MS,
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

test('prober skips resolved transport failures after cancellation without recording them', async () => {
  for (const failure of [{ networkError: true }, { timeout: true }]) {
    const controller = new AbortController();
    const recorded: string[] = [];
    const prober = createModelHealthProber({
      transport: async () => {
        controller.abort();
        return failure;
      },
      recordResult: async (entry) => {
        recorded.push(entry.modelId);
      },
    });

    const result = await prober.runBatch({
      confirmBillingRisk: true,
      signal: controller.signal,
      targets: [{ accountId: 'a', modelId: 'm1', origin: 'https://api.example.test' }],
    });

    assert.deepEqual(result, { cancelled: true, skipped: 1, results: [] });
    assert.deepEqual(recorded, []);
  }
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

test('scheduler and prober reject timer delays that overflow Node setTimeout/setInterval', () => {
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  assert.equal(MAX_SAFE_TIMER_MS, 2_147_483_647);
  assert.throws(
    () =>
      createModelHealthProbeScheduler({
        enabled: true,
        confirmBillingRisk: true,
        intervalMs: thirtyDaysMs,
        runTick: async () => {},
      }),
    RangeError,
  );
  assert.throws(
    () =>
      createModelHealthProber({
        minIntervalMs: thirtyDaysMs,
        transport: async () => ({ httpStatus: 200 }),
      }),
    RangeError,
  );
});

test('prober snapshots confirmed targets synchronously so caller mutation cannot bypass cap or swap targets', async () => {
  const seenModels: string[] = [];
  const target = { accountId: 'acct-1', modelId: 'm-original', origin: 'https://api.example.test' };
  const targets = [target];

  const prober = createModelHealthProber({
    maxBatchSize: 1,
    minIntervalMs: 0,
    validateOrigin: async () => {
      // Mutate target object during async validation.
      target.modelId = 'm-swapped';
      target.accountId = 'acct-swapped';
      target.origin = 'https://evil.example.test';
    },
    transport: async (req) => {
      seenModels.push(`${req.accountId}:${req.modelId}:${req.origin}`);
      return { httpStatus: 200 };
    },
  });

  const promise = prober.runBatch({ targets, confirmBillingRisk: true });
  // Append a second item synchronously after calling runBatch.
  targets.push({ accountId: 'acct-2', modelId: 'm-extra', origin: 'https://api.example.test' });
  const outcome = await promise;

  assert.equal(outcome.results.length, 1);
  assert.deepEqual(seenModels, ['acct-1:m-original:https://api.example.test']);
});

test('prober rechecks AbortSignal after origin validation and does not dispatch or record spurious cooldown', async () => {
  const controller = new AbortController();
  let transportCalls = 0;
  let recordedCalls = 0;

  const prober = createModelHealthProber({
    minIntervalMs: 0,
    validateOrigin: async () => {
      controller.abort();
    },
    recordResult: async () => {
      recordedCalls += 1;
    },
    transport: async () => {
      transportCalls += 1;
      return { networkError: true };
    },
  });

  const res = await prober.runBatch({
    confirmBillingRisk: true,
    signal: controller.signal,
    targets: [{ accountId: 'acct-1', modelId: 'm1', origin: 'https://api.example.test' }],
  });

  assert.equal(transportCalls, 0);
  assert.equal(recordedCalls, 0);
  assert.equal(res.cancelled, true);
  assert.equal(res.skipped, 1);
  assert.equal(res.results.length, 0);

  // Abort combined with throwing validateOrigin must also cancel without recording origin_blocked.
  const controller2 = new AbortController();
  let recorded2 = 0;
  const prober2 = createModelHealthProber({
    minIntervalMs: 0,
    validateOrigin: async () => {
      controller2.abort();
      throw new Error('aborted during validation');
    },
    recordResult: async () => {
      recorded2 += 1;
    },
    transport: async () => ({ httpStatus: 200 }),
  });

  const res2 = await prober2.runBatch({
    confirmBillingRisk: true,
    signal: controller2.signal,
    targets: [{ accountId: 'acct-1', modelId: 'm1', origin: 'https://api.example.test' }],
  });
  assert.equal(recorded2, 0);
  assert.equal(res2.cancelled, true);
  assert.equal(res2.skipped, 1);
});

test('scheduler catches both sync throws and async rejections, emits safe code, and releases running flag', async () => {
  const errorCodes: string[] = [];
  let attempts = 0;
  const scheduler = createModelHealthProbeScheduler({
    enabled: true,
    confirmBillingRisk: true,
    intervalMs: 1_000,
    onTickError: (code) => {
      errorCodes.push(code);
    },
    runTick: () => {
      attempts += 1;
      if (attempts === 1) throw new Error('sync-secret-failure');
      if (attempts === 2) return Promise.reject(new Error('async-secret-failure'));
      return Promise.resolve();
    },
  });

  const started = scheduler.start();
  assert.deepEqual(started, { active: true });
  await new Promise((resolve) => setTimeout(resolve, 3_250));
  scheduler.stop();

  assert.ok(attempts >= 3, `expected running flag to recover, attempts=${attempts}`);
  assert.deepEqual(errorCodes, ['tick_failed', 'tick_failed']);
});

test('prober checks batch cap BEFORE reading or copying oversized target entries', async () => {
  let getterReads = 0;
  const targets = Array.from({ length: 500 }, (_, idx) => {
    const entry = {
      get accountId(): string {
        getterReads += 1;
        return `acct-${idx}`;
      },
      get modelId(): string {
        getterReads += 1;
        return `model-${idx}`;
      },
      get origin(): string {
        getterReads += 1;
        return 'https://api.example.test';
      },
    };
    return entry;
  });

  const prober = createModelHealthProber({
    maxBatchSize: 1,
    transport: async () => ({ httpStatus: 200 }),
  });

  await assert.rejects(
    () => prober.runBatch({ targets, confirmBillingRisk: true }),
    ProbeBatchLimitExceededError,
  );
  assert.equal(getterReads, 0);
});

test('scheduler catches async rejecting onTickError observer and runs subsequent ticks', async () => {
  let tickCount = 0;
  let observerCalls = 0;
  const scheduler = createModelHealthProbeScheduler({
    enabled: true,
    confirmBillingRisk: true,
    intervalMs: 1_000,
    onTickError: (async () => {
      observerCalls += 1;
      throw new Error('async-observer-secret-failure');
    }) as unknown as (code: 'tick_failed') => void,
    runTick: async () => {
      tickCount += 1;
      if (tickCount === 1) throw new Error('tick-failure');
    },
  });

  scheduler.start();
  await new Promise((resolve) => setTimeout(resolve, 2_250));
  scheduler.stop();

  assert.equal(observerCalls, 1);
  assert.ok(tickCount >= 2, `expected next tick to run, tickCount=${tickCount}`);
});

test('single-target runtime prober admits one target and rejects two with identical validation', async () => {
  const outcomes: unknown[] = [];
  const prober = createModelHealthProber({
    maxBatchSize: 1,
    minIntervalMs: 0,
    now: () => 1_700_000_000_000,
    validateOrigin: async () => {},
    recordResult: async (entry) => {
      outcomes.push(entry);
    },
    transport: async (request) => ({ httpStatus: request.modelId === 'ok' ? 200 : 404 }),
  });
  const accepted = await prober.runBatch({
    confirmBillingRisk: true,
    targets: [{ accountId: 'acct-1', modelId: 'ok', origin: 'https://provider.example.com' }],
  });
  assert.equal(accepted.results[0]?.status, 'ok');
  assert.equal((outcomes[0] as { source?: string; recordHistory?: boolean }).source, 'probe');
  assert.equal((outcomes[0] as { recordHistory?: boolean }).recordHistory, true);
  await assert.rejects(
    () =>
      prober.runBatch({
        confirmBillingRisk: true,
        targets: [
          { accountId: 'acct-1', modelId: 'ok', origin: 'https://provider.example.com' },
          { accountId: 'acct-1', modelId: 'missing', origin: 'https://provider.example.com' },
        ],
      }),
    ProbeBatchLimitExceededError,
  );
  assert.equal(outcomes.length, 1);
});
