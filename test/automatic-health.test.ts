import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHealthCollector } from '../src/routing/automatic-health.ts';

const destination = {
  id: 'route-a',
  transportProviderId: 'openrouter',
  providerId: 'openai',
  upstreamModelId: 'openai/model',
};
const policy = {
  version: 'health-v1',
  mode: 'passive' as const,
  windowMs: 100,
  freshnessMs: 50,
  minimumSamples: 2,
  maxSamples: 3,
  maxFailurePermille: 0,
  pollIntervalMs: 10,
  timeoutMs: 10,
  backoffBaseMs: 20,
  backoffMaxMs: 40,
};
function fixture(overrides = {}) {
  let now = 100;
  const collector = createHealthCollector({
    destinations: [destination],
    policy: { ...policy, ...overrides },
    now: () => now,
  });
  return {
    collector,
    time: (value: number) => {
      now = value;
    },
  };
}
test('explicit empty health registry polls without source reads and closes or cancels cleanly', async () => {
  for (const stop of ['close', 'abort']) {
    let reads = 0;
    const collector = createHealthCollector({
      policy: { ...policy, mode: 'status' },
      destinations: [],
      now: () => 100,
      readStatus: async () => {
        reads++;
        throw new Error('No destination may be contacted');
      },
    });
    const abort = new AbortController();
    const running = collector.run(abort.signal);
    assert.throws(() => collector.evidence('unregistered'));
    await assert.rejects(collector.collect('unregistered'));
    if (stop === 'close') collector.close();
    else abort.abort();
    await running;
    collector.close();
    await collector.run(AbortSignal.abort());
    assert.equal(reads, 0);
  }
});
test('missing, insufficient, failed and stale passive evidence never becomes healthy', () => {
  const { collector: c, time } = fixture();
  assert.equal(c.evidence('route-a').healthy, false);
  assert.equal(c.ingest('route-a', { id: 'one', observedAt: 99, outcome: 'success' }), true);
  assert.equal(c.evidence('route-a').healthy, false);
  c.ingest('route-a', { id: 'two', observedAt: 100, outcome: 'success' });
  assert.equal(c.evidence('route-a').healthy, true);
  assert.equal(c.evidence('route-a').policyVersion, 'health-v1');
  time(101);
  c.ingest('route-a', { id: 'three', observedAt: 101, outcome: 'failure' });
  assert.equal(c.evidence('route-a').healthy, false);
  time(151);
  assert.equal(c.evidence('route-a').healthy, false);
});
test('explicit threshold, capacity and immutable captured observations', () => {
  const { collector: c, time } = fixture({ maxFailurePermille: 500, maxSamples: 2 });
  const event = { id: 'one', observedAt: 99, outcome: 'failure' };
  c.ingest('route-a', event);
  event.outcome = 'success';
  c.ingest('route-a', { id: 'two', observedAt: 100, outcome: 'success' });
  assert.equal(c.evidence('route-a').healthy, true);
  time(101);
  c.ingest('route-a', { id: 'three', observedAt: 101, outcome: 'failure' });
  time(102);
  c.ingest('route-a', { id: 'four', observedAt: 102, outcome: 'failure' });
  assert.equal(c.evidence('route-a').healthy, false);
});
test('reject future, stale, duplicate, out-of-order and content-bearing events', () => {
  const { collector: c } = fixture();
  for (const event of [
    { id: 'a', observedAt: 101, outcome: 'success' },
    { id: 'b', observedAt: 50, outcome: 'success' },
    { id: 'c', observedAt: 100, outcome: 'success', prompt: 'private fixture' },
  ])
    assert.equal(c.ingest('route-a', event), false);
  assert.equal(c.ingest('route-a', { id: 'a', observedAt: 99, outcome: 'success' }), true);
  assert.equal(c.ingest('route-a', { id: 'a', observedAt: 100, outcome: 'success' }), false);
  assert.equal(c.ingest('route-a', { id: 'b', observedAt: 98, outcome: 'success' }), false);
  assert.throws(() => c.evidence('caller-added'));
});
test('invalid or missing policy/source/registry settings reject rather than invent defaults', () => {
  for (const change of [
    { freshnessMs: 0 },
    { minimumSamples: 4 },
    { maxFailurePermille: 1001 },
    { timeoutMs: 2 ** 31 },
    { backoffMaxMs: 1 },
    { mode: 'status' },
    { version: '' },
  ])
    assert.throws(() => fixture(change));
  assert.throws(() =>
    createHealthCollector({ policy, destinations: [destination, destination], now: () => 100 }),
  );
});
test('status timestamps are preserved; both sources are required', async () => {
  let now = 100;
  const c = createHealthCollector({
    policy: { ...policy, mode: 'both' },
    destinations: [destination],
    now: () => now,
    readStatus: async (target) => {
      assert.deepEqual(target, destination);
      return { observedAt: 95, state: 'operational' };
    },
  });
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').healthy, false);
  c.ingest('route-a', { id: 'a', observedAt: 99, outcome: 'success' });
  c.ingest('route-a', { id: 'b', observedAt: 100, outcome: 'success' });
  assert.equal(c.evidence('route-a').healthy, true);
  assert.equal(c.evidence('route-a').statusObservedAt, 95);
  now = 145;
  assert.equal(c.evidence('route-a').healthy, false);
});
test('source failure invalidates prior success and uses capped backoff', async () => {
  let now = 100,
    calls = 0;
  const c = createHealthCollector({
    policy: { ...policy, mode: 'status' },
    destinations: [destination],
    now: () => now,
    readStatus: async () => {
      calls++;
      if (calls > 1) throw new Error('private source failure');
      return { observedAt: now, state: 'operational' };
    },
  });
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').healthy, true);
  now = 110;
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').healthy, false);
  now = 129;
  await c.collect('route-a');
  assert.equal(calls, 2);
  now = 130;
  await c.collect('route-a');
  assert.equal(calls, 3);
  now = 169;
  await c.collect('route-a');
  assert.equal(calls, 3);
  now = 170;
  await c.collect('route-a');
  assert.equal(calls, 4);
});
test('timeout fences late success and prevents overlap with an uncooperative reader', async () => {
  let finish: (value: unknown) => void = () => {},
    calls = 0;
  let signal: AbortSignal | undefined;
  const c = createHealthCollector({
    policy: { ...policy, mode: 'status' },
    destinations: [destination],
    now: () => 100,
    readStatus: async (_target, inputSignal) => {
      signal = inputSignal;
      calls++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await c.collect('route-a');
  assert.equal(signal?.aborted, true);
  await c.collect('route-a');
  assert.equal(calls, 1);
  finish({ observedAt: 100, state: 'operational' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(c.evidence('route-a').healthy, false);
  c.close();
});
test('cancellation, close and backward clock fence observations and running loops', async () => {
  let now = 100;
  const c = createHealthCollector({
    policy: { ...policy, mode: 'status' },
    destinations: [destination],
    now: () => now,
    readStatus: async () => ({ observedAt: now, state: 'operational' }),
  });
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').healthy, true);
  now = 90;
  assert.equal(c.evidence('route-a').healthy, false);
  const abort = new AbortController();
  const run = c.run(abort.signal);
  await assert.rejects(c.run(abort.signal));
  abort.abort();
  await run;
  c.close();
  now = 1000;
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').healthy, false);
});
test('malformed, future, stale and negative status metadata fail closed', async () => {
  for (const response of [
    { observedAt: 101, state: 'operational' },
    { observedAt: 50, state: 'operational' },
    { observedAt: 100, state: 'degraded' },
    { observedAt: 100, state: 'operational', raw: 'private fixture' },
  ]) {
    const c = createHealthCollector({
      policy: { ...policy, mode: 'status' },
      destinations: [destination],
      now: () => 100,
      readStatus: async () => response,
    });
    await c.collect('route-a');
    assert.equal(c.evidence('route-a').healthy, false);
    c.close();
  }
});

test('older or conflicting status metadata cannot reverse a newer outage', async () => {
  let now = 100;
  let response = { observedAt: 100, state: 'unavailable' };
  const c = createHealthCollector({
    policy: { ...policy, mode: 'status' },
    destinations: [destination],
    now: () => now,
    readStatus: async () => response,
  });
  await c.collect('route-a');
  now = 110;
  response = { observedAt: 99, state: 'operational' };
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').healthy, false);
  now = 130;
  response = { observedAt: 100, state: 'operational' };
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').healthy, false);
});

test('in-flight cancellation aborts the source and late completion cannot restore health', async () => {
  let finish: (value: unknown) => void = () => {};
  let entered: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const c = createHealthCollector({
    policy: { ...policy, mode: 'status', timeoutMs: 100 },
    destinations: [destination],
    now: () => 100,
    readStatus: async (_destination, signal) => {
      entered();
      assert.equal(signal.aborted, false);
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const controller = new AbortController();
  const collection = c.collect('route-a', controller.signal);
  await started;
  controller.abort();
  await collection;
  finish({ observedAt: 100, state: 'operational' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(c.evidence('route-a').healthy, false);
});

test('automatic loop collects without inference and stops during its wait', async () => {
  let calls = 0;
  let enter: () => void = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const c = createHealthCollector({
    policy: { ...policy, mode: 'status' },
    destinations: [destination],
    now: () => 100,
    readStatus: async () => {
      calls++;
      enter();
      return { observedAt: 100, state: 'operational' };
    },
  });
  const controller = new AbortController();
  const running = c.run(controller.signal);
  await entered;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(c.evidence('route-a').healthy, true);
  controller.abort();
  await running;
  assert.equal(calls, 1);
  c.close();
});

test('capture registry and policy once; passive mode has no status side effects', async () => {
  const registration = { ...destination };
  const settings = { ...policy, minimumSamples: 1 };
  let calls = 0;
  const c = createHealthCollector({
    policy: settings,
    destinations: [registration],
    now: () => 100,
    readStatus: async () => {
      calls++;
      throw new Error('must not call');
    },
  });
  registration.providerId = 'caller-added';
  settings.maxFailurePermille = 1000;
  c.ingest('route-a', { id: 'a', observedAt: 100, outcome: 'failure' });
  await c.collect('route-a');
  assert.equal(c.evidence('route-a').destination.providerId, 'openai');
  assert.equal(c.evidence('route-a').healthy, false);
  assert.equal(calls, 0);
  assert.deepEqual(Object.keys(c.evidence('route-a')).sort(), [
    'destination',
    'healthy',
    'passiveObservedAt',
    'policyVersion',
    'reason',
    'statusObservedAt',
  ]);
});

test('untrusted accessors are not evaluated or retained', () => {
  const { collector } = fixture();
  let accessed = false;
  const event = {
    id: 'a',
    outcome: 'success',
    get observedAt() {
      accessed = true;
      throw new Error('private source');
    },
  };
  assert.equal(collector.ingest('route-a', event), false);
  assert.equal(accessed, false);
  assert.equal(collector.evidence('route-a').healthy, false);
});
