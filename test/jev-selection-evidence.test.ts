import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureJevPromptBudget } from '../src/routing/jev-limits.ts';
import {
  bucketBench,
  bucketCacheWarm,
  bucketCost,
  bucketInput,
  bucketLeftValue,
  bucketQuotaBounds,
  bucketReliability,
  bucketRoom,
  bucketSpeed,
  buildJevSelectionRow,
  combineLeftBuckets,
  compareJevSelectionRows,
  emptyJevSelectionRow,
  JEV_SELECTION_INSTRUCTION,
  JEV_SELECTION_OPTION_ORDER,
  type JevSelectionRow,
  renderJevSelectionRow,
  renderJevSelectionState,
  requestUsesReasoning,
  selectionRowFromEvidence,
  selectJevTask,
} from '../src/routing/jev-selection-evidence.ts';
import { createJevStrategy } from '../src/routing/owned-strategy.ts';
import { serializeJevDecisionWireBody } from '../src/routing/sanhouse-choice.ts';

test('selection buckets stay closed-set and unknown never rewards a candidate', () => {
  assert.equal(bucketBench('high'), 'high');
  assert.equal(bucketBench('mid'), 'mid');
  assert.equal(bucketBench('low'), 'low');
  assert.equal(bucketBench(null), 'unk');
  assert.equal(bucketBench(undefined), 'unk');

  assert.equal(
    bucketCost({ inputRate: '0.001', outputRate: '0', contextTokens: 1_000_000, outputTokens: 0 }),
    'low',
  );
  assert.equal(
    bucketCost({ inputRate: '0.01', outputRate: '0', contextTokens: 1_000_000, outputTokens: 0 }),
    'mid',
  );
  assert.equal(
    bucketCost({ inputRate: '0.1', outputRate: '0', contextTokens: 1_000_000, outputTokens: 0 }),
    'high',
  );
  assert.equal(
    bucketCost({ inputRate: '01', outputRate: '0', contextTokens: 1, outputTokens: 0 }),
    'unk',
  );
  assert.equal(
    bucketCost({ inputRate: '0', outputRate: '0', contextTokens: -1, outputTokens: 0 }),
    'unk',
  );

  assert.equal(bucketInput({ hasImage: true }), 'img');
  assert.equal(bucketInput({ hasImage: false, messageCount: 1 }), 'text');
  assert.equal(bucketInput({ hasImage: false, messageCount: 0 }), 'unk');

  assert.equal(
    bucketRoom({
      contextTokens: 10,
      outputTokens: 10,
      maxInputTokens: 100,
      maxOutputTokens: 100,
    }),
    'wide',
  );
  assert.equal(
    bucketRoom({
      contextTokens: 75,
      outputTokens: 10,
      maxInputTokens: 100,
      maxOutputTokens: 100,
    }),
    'near',
  );
  assert.equal(
    bucketRoom({ contextTokens: 10, outputTokens: 10, maxInputTokens: null, maxOutputTokens: 100 }),
    'unk',
  );

  assert.equal(bucketLeftValue({ remaining: 100, limit: 100, demand: 1 }), 'high');
  assert.equal(bucketLeftValue({ remaining: 25, limit: 100, demand: 1 }), 'low');
  assert.equal(bucketLeftValue({ remaining: 1, limit: 100, demand: 2 }), 'out');
  assert.equal(bucketLeftValue({ remaining: 10, limit: null, demand: 1 }), 'unk');
  assert.equal(bucketLeftValue({ remaining: -1, limit: 100, demand: 1 }), 'unk');

  assert.equal(combineLeftBuckets([]), 'unk');
  assert.equal(combineLeftBuckets(['unk', 'high']), 'high');
  assert.equal(combineLeftBuckets(['high', 'low']), 'low');
  assert.equal(combineLeftBuckets(['low', 'out']), 'out');
  assert.equal(bucketQuotaBounds([{ remaining: 10, limit: 10, unit: 'tokens' }], 5), 'high');
  assert.equal(bucketQuotaBounds([{ remaining: 10, limit: 10, unit: 'tokens' }], 11), 'out');
  assert.equal(bucketQuotaBounds([], 1), 'unk');

  assert.equal(bucketCacheWarm(true), 'yes');
  assert.equal(bucketCacheWarm(false), 'no');
  assert.equal(bucketCacheWarm(undefined), 'unk');

  const now = 100_000;
  const threeGood = [
    { at: now - 1000, ok200: true, latencyMs: 500 },
    { at: now - 2000, ok200: true, latencyMs: 600 },
    { at: now - 3000, ok200: true, latencyMs: 700 },
  ];
  assert.equal(bucketReliability(threeGood, now), 'good');
  assert.equal(bucketSpeed(threeGood, now), 'fast');
  const mostlyBad = [
    { at: now - 1000, ok200: false, latencyMs: 8000 },
    { at: now - 2000, ok200: false, latencyMs: 9000 },
    { at: now - 3000, ok200: true, latencyMs: 100 },
  ];
  assert.equal(bucketReliability(mostlyBad, now), 'poor');
  assert.equal(bucketSpeed(mostlyBad, now), 'slow');
  assert.equal(bucketReliability(threeGood.slice(0, 2), now), 'unk');
  assert.equal(bucketSpeed(threeGood.slice(0, 2), now), 'unk');
  assert.equal(
    bucketReliability(
      threeGood.map((entry) => ({ ...entry, at: now - 300_001 })),
      now,
    ),
    'unk',
  );
});

test('selection task derivation requires explicit reasoning or trusted code and vision wins', () => {
  assert.equal(selectJevTask({ hasImage: true, reasoningEffort: 'high' }), 'vision');
  assert.equal(selectJevTask({ hasImage: false, reasoningEffort: 'high' }), 'reasoning');
  assert.equal(selectJevTask({ hasImage: false, reasoning: { enabled: true } }), 'reasoning');
  assert.equal(selectJevTask({ hasImage: false, reasoning: { max_tokens: 64 } }), 'reasoning');
  assert.equal(selectJevTask({ hasImage: false, reasoningEffort: 'none' }), 'chat');
  assert.equal(
    selectJevTask({ hasImage: false, reasoningEffort: 'high', reasoning: { enabled: false } }),
    'chat',
  );
  assert.equal(selectJevTask({ hasImage: false, trustedTask: 'code' }), 'code');
  assert.equal(
    selectJevTask({ hasImage: false, trustedTask: 'chat', reasoningEffort: 'high' }),
    'chat',
  );
  assert.equal(requestUsesReasoning({ reasoning: { exclude: true, effort: 'high' } }), false);
});

test('deterministic rank compares bench, reliability, localLeft, provLeft, cost, speed, room, cacheWarm, then ASCII id', () => {
  const base: JevSelectionRow = {
    bench: 'unk',
    cost: 'unk',
    input: 'unk',
    tools: 'no',
    room: 'unk',
    speed: 'unk',
    reliability: 'unk',
    localLeft: 'unk',
    provLeft: 'unk',
    cacheWarm: 'unk',
  };
  const ranked = (patch: Partial<JevSelectionRow>, id = 'same') => ({
    id,
    row: { ...base, ...patch },
  });
  const compare = (left: ReturnType<typeof ranked>, right: ReturnType<typeof ranked>) =>
    compareJevSelectionRows(left, right);
  assert.ok(compare(ranked({ bench: 'high' }), ranked({ bench: 'mid' })) < 0);
  assert.ok(compare(ranked({ bench: 'unk' }), ranked({ bench: 'low' })) > 0);
  assert.ok(compare(ranked({ reliability: 'good' }), ranked({ reliability: 'poor' })) < 0);
  assert.ok(compare(ranked({ localLeft: 'high' }), ranked({ localLeft: 'low' })) < 0);
  assert.ok(compare(ranked({ provLeft: 'low' }), ranked({ provLeft: 'out' })) < 0);
  assert.ok(compare(ranked({ cost: 'low' }), ranked({ cost: 'high' })) < 0);
  assert.ok(compare(ranked({ speed: 'fast' }), ranked({ speed: 'slow' })) < 0);
  assert.ok(compare(ranked({ room: 'wide' }), ranked({ room: 'near' })) < 0);
  assert.ok(compare(ranked({ cacheWarm: 'yes' }), ranked({ cacheWarm: 'no' })) < 0);
  assert.ok(compare(ranked({ cacheWarm: 'no' }), ranked({ cacheWarm: 'unk' })) < 0);
  // Earlier bucket dominates every later bucket.
  assert.ok(
    compare(ranked({ bench: 'low', cost: 'high' }), ranked({ bench: 'unk', cost: 'low' })) < 0,
  );
  assert.ok(compare(ranked({}, 'alpha'), ranked({}, 'beta')) < 0);
  assert.equal(compare(ranked({}, 'same'), ranked({}, 'same')), 0);
});

test('selection rows and renderer preserve cacheWarm slot, exact option order, and 291/372 token fixture', () => {
  const noCache = buildJevSelectionRow({
    hasImage: false,
    hasTools: false,
    messageCount: 1,
    contextTokens: 12,
    outputTokens: 512,
    nowMs: 100_000,
    benchmark: 'high',
    price: { inputRate: '0.01', outputRate: '0.02' },
    localQuota: { remaining: 100, limit: 100, unit: 'requests' },
    providerQuota: [{ remaining: 30, limit: 100, unit: 'tokens' }],
    maxInputTokens: 128_000,
    maxOutputTokens: 8192,
    recentOutcomes: [
      { at: 99_000, ok200: true, latencyMs: 500 },
      { at: 98_000, ok200: true, latencyMs: 500 },
      { at: 97_000, ok200: true, latencyMs: 500 },
    ],
    demandTokens: 12,
  });
  assert.deepEqual(noCache, {
    bench: 'high',
    cost: 'low',
    input: 'text',
    tools: 'no',
    room: 'wide',
    speed: 'fast',
    reliability: 'good',
    localLeft: 'high',
    provLeft: 'low',
    cacheWarm: 'unk',
  });
  assert.equal(selectionRowFromEvidence({ selection: noCache, cacheWarm: true }).cacheWarm, 'yes');
  assert.equal(selectionRowFromEvidence({ selection: noCache, cacheWarm: false }).cacheWarm, 'no');
  assert.equal(selectionRowFromEvidence({ selection: noCache }).cacheWarm, 'unk');
  assert.equal(renderJevSelectionRow(noCache), 'high low text no wide fast good high low unk');

  const rows = Array.from({ length: 8 }, () => emptyJevSelectionRow());
  const state = renderJevSelectionState({
    task: 'chat',
    tools: 'no',
    contextTokens: 12_000,
    outputTokens: 512,
    rows,
  });
  const lines = state.split('\n');
  assert.equal(lines[0], 'task=chat tools=no ctx=12000 out=512 stream=no');
  assert.equal(lines[1], JEV_SELECTION_OPTION_ORDER);
  assert.equal(lines.length, 10);
  const options = Array.from(
    { length: 8 },
    (_, index) => `model-${String(index).padStart(4, '0')}`,
  );
  const budget = measureJevPromptBudget({
    stateJson: state,
    instruction: JEV_SELECTION_INSTRUCTION,
    options,
    maxWireStateChars: 1200,
    maxOptions: 8,
    compact: true,
  });
  assert.equal(budget.ok, true);
  assert.equal(budget.headTokens, 291);
  assert.equal(budget.renderedTokens, 372);
  assert.ok(budget.headTokens <= 350 && budget.renderedTokens <= 400);
});

test('compact Jev handles 0, 1, 8, 16, 40 and 126 candidates deterministically with singleton skip', async () => {
  for (const count of [0, 1, 8, 16, 40, 126]) {
    const candidates = Array.from({ length: count }, (_, index) => ({
      id: `candidate-${String((index * 37) % Math.max(1, count)).padStart(3, '0')}-${index}`,
      priority: 0,
      providerId: `provider-${index % 3}`,
      upstreamModelId: `org/model-${String(index).padStart(3, '0')}`,
    }));
    let fetches = 0;
    let wire: { options: readonly string[]; state: string; instruction: string } | undefined;
    const strategy = createJevStrategy({
      enabled: true,
      environment: 'research',
      compactChoice: true,
      requestState: {
        signals: {
          hasTools: false,
          hasImage: false,
          messageCount: 1,
          estimatedContextTokens: 12,
          isToolContinuation: false,
          requestedMaxOutput: 512,
        },
        evidence: {},
      },
      decode: (_body, options) => options[0],
      fetchDecision: async (request) => {
        fetches++;
        wire = JSON.parse(serializeJevDecisionWireBody(request));
        return {};
      },
    });
    const selected = await strategy.selectDetailed?.(candidates);
    if (count === 0) {
      assert.equal(selected?.candidateId, undefined);
      assert.equal(fetches, 0);
    } else if (count === 1) {
      assert.equal(fetches, 0);
      assert.equal(selected?.jevDecision?.outcome, 'single-candidate');
      assert.equal(selected?.jevDecision?.choice, null);
    } else {
      assert.equal(fetches, 1, `count=${count}`);
      assert.ok(wire);
      assert.ok(wire.options.length >= 2 && wire.options.length <= 8);
      assert.equal(wire.options.length, Math.min(count, 8));
      assert.equal(new Set(wire.options).size, wire.options.length);
      assert.equal(wire.state.split('\n')[0], 'task=chat tools=no ctx=12 out=512 stream=no');
      assert.equal(wire.state.split('\n').length, wire.options.length + 2);
      const budget = measureJevPromptBudget({
        stateJson: wire.state,
        instruction: wire.instruction,
        options: wire.options,
        maxWireStateChars: 1200,
        maxOptions: 8,
        compact: true,
      });
      assert.equal(budget.ok, true, `count=${count}`);
      assert.ok(selected?.candidateId);
      assert.ok(candidates.some((candidate) => candidate.id === selected.candidateId));
    }
  }
});

test('compact Jev restricts Choice to lowest priority and best fallback tier never crossing stages', async () => {
  let seen: { options: string[]; state: string } | undefined;
  let calls = 0;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 12,
        isToolContinuation: false,
        requestedMaxOutput: 512,
      },
      evidence: {},
    },
    decode: (_body, options) => options[0],
    fetchDecision: async (request) => {
      calls++;
      seen = JSON.parse(serializeJevDecisionWireBody(request));
      return {};
    },
  });
  const selected = await strategy.selectDetailed?.([
    { id: 'later-a', priority: 1, providerId: 'p2', upstreamModelId: 'org/later-a' },
    { id: 'later-b', priority: 1, providerId: 'p3', upstreamModelId: 'org/later-b' },
    {
      id: 'tier1-a',
      priority: 0,
      fallbackTier: 1,
      providerId: 'p1',
      upstreamModelId: 'org/tier1-a',
    },
    {
      id: 'tier1-b',
      priority: 0,
      fallbackTier: 1,
      providerId: 'p1',
      upstreamModelId: 'org/tier1-b',
    },
    {
      id: 'tier0-a',
      priority: 0,
      fallbackTier: 0,
      providerId: 'p0',
      upstreamModelId: 'org/tier0-a',
    },
    {
      id: 'tier0-b',
      priority: 0,
      fallbackTier: 0,
      providerId: 'p0',
      upstreamModelId: 'org/tier0-b',
    },
  ]);
  assert.equal(calls, 1);
  assert.ok(seen);
  assert.deepEqual(seen.options, ['tier0-a', 'tier0-b']);
  assert.ok(!JSON.stringify(seen).includes('later-'));
  assert.ok(!JSON.stringify(seen).includes('tier1-'));
  assert.equal(selected?.candidateId, 'tier0-a');
});
