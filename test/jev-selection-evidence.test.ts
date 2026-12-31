import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureJevPromptBudget } from '../src/routing/jev-limits.ts';
import {
  appendRollingAttempt,
  bucketBench,
  bucketCacheWarm,
  bucketCost,
  bucketInput,
  bucketLeftValue,
  bucketQuotaBounds,
  bucketReliability,
  bucketRollingLatency,
  bucketRoom,
  bucketSpeed,
  buildJevSelectionRow,
  classifyRoutingPrompt,
  combineLeftBuckets,
  compareJevSelectionRows,
  compareJevSelectionRowsWithRolling,
  compareRollingLatencyBuckets,
  emptyJevSelectionRow,
  evaluateCandidateTierAndLanguage,
  isSmallDenseModelId,
  JEV_SELECTION_INSTRUCTION,
  JEV_SELECTION_OPTION_ORDER,
  type JevSelectionRow,
  ROLLING_RELIABILITY_MAX_ATTEMPTS,
  ROLLING_RELIABILITY_WINDOW_MS,
  type RollingAttemptSample,
  type RoutingCandidateEvidence,
  type RoutingPromptClassification,
  renderJevSelectionRow,
  renderJevSelectionState,
  renderLegacyJevSelectionState,
  requestUsesReasoning,
  selectionRowFromEvidence,
  selectJevTask,
  summarizeRollingReliability,
} from '../src/routing/jev-selection-evidence.ts';
import { createJevStrategy } from '../src/routing/owned-strategy.ts';
import type { ReviewedRoutingExclusionSeed } from '../src/routing/reviewed-routing-exclusions.ts';
import {
  compileReviewedRoutingQualityManifest,
  REVIEWED_ROUTING_QUALITY_CATALOG,
  resolveReviewedRoutingQualityCandidate,
  validateReviewedRoutingQualityManifest,
} from '../src/routing/reviewed-routing-quality.ts';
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
    vision: 'unk',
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
    vision: 'unk',
  });
  assert.equal(selectionRowFromEvidence({ selection: noCache, cacheWarm: true }).cacheWarm, 'yes');
  assert.equal(selectionRowFromEvidence({ selection: noCache, cacheWarm: false }).cacheWarm, 'no');
  assert.equal(selectionRowFromEvidence({ selection: noCache }).cacheWarm, 'unk');
  assert.equal(renderJevSelectionRow(noCache), 'high low text no wide fast good high low unk');

  const rows = Array.from({ length: 8 }, () => emptyJevSelectionRow());
  const state = renderLegacyJevSelectionState({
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

  const v3State = renderJevSelectionState({
    task: 'chat',
    languages: ['ko'],
    needsImage: false,
    tools: false,
    contextDemand: 'mid',
    outputDemand: 'low',
    options: [
      { id: 'A', row: noCache },
      { id: 'B', row: emptyJevSelectionRow() },
    ],
  });
  const parsedV3 = JSON.parse(v3State) as {
    task: string;
    languages: string[];
    needsImage: boolean;
    tools: boolean;
    contextDemand: string;
    outputDemand: string;
    v: number;
    cols: string[];
    rows: string[];
  };
  assert.equal(parsedV3.v, 3);
  assert.equal(parsedV3.task, 'chat');
  assert.deepEqual(parsedV3.languages, ['ko']);
  assert.equal(parsedV3.needsImage, false);
  assert.equal(parsedV3.tools, false);
  assert.deepEqual(parsedV3.cols, [
    'id',
    'taskTier',
    'speed',
    'reliability',
    'estimatedCost',
    'vision',
    'localRemaining',
    'providerRemaining',
    'room',
    'warmth',
  ]);
  assert.equal(parsedV3.rows[0], 'A high fast good low unk high low wide unk');
  const v3Budget = measureJevPromptBudget({
    stateJson: v3State,
    instruction: JEV_SELECTION_INSTRUCTION,
    options: ['A', 'B'],
    maxWireStateChars: 1200,
    maxOptions: 8,
    compact: true,
  });
  assert.equal(v3Budget.ok, true);
  assert.ok(v3State.length <= 1200);
  assert.ok(v3Budget.headTokens <= 350 && v3Budget.renderedTokens <= 400);
  assert.ok(!v3State.includes('private prompt'));
  assert.ok(!v3State.includes('sk-'));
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
      const expectedOptions = Math.min(count, 7);
      assert.ok(wire.options.length >= 2 && wire.options.length <= 8);
      assert.equal(wire.options.length, expectedOptions);
      assert.equal(new Set(wire.options).size, wire.options.length);
      assert.deepEqual(wire.options, [...'ABCDEFG']);
      const parsedState = JSON.parse(wire.state) as {
        task: string;
        languages: string[];
        needsImage: boolean;
        tools: boolean;
        contextDemand: string;
        outputDemand: string;
        rows: string[];
      };
      assert.equal(parsedState.task, 'chat');
      assert.deepEqual(parsedState.languages, []);
      assert.equal(parsedState.needsImage, false);
      assert.equal(parsedState.tools, false);
      assert.equal(parsedState.contextDemand, 'low');
      assert.equal(parsedState.outputDemand, 'low');
      assert.deepEqual(
        parsedState.rows.map((row) => row.split(' ')[0]),
        wire.options,
      );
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
  assert.deepEqual(seen.options, ['A', 'B']);
  const parsedSeen = JSON.parse(seen.state) as { rows: string[] };
  assert.deepEqual(
    parsedSeen.rows.map((row) => row.split(' ')[0]),
    ['A', 'B'],
  );
  assert.ok(!JSON.stringify(seen).includes('later-'));
  assert.ok(!JSON.stringify(seen).includes('tier1-'));
  assert.equal(selected?.candidateId, 'tier0-a');
});

test('prompt classifier flags the live Korean React/JSX incident as Korean code complex without retaining raw text', () => {
  const result = classifyRoutingPrompt({ text: '리액트코드로 화면짜려는데 설명해줘' });
  assert.equal(result.language, 'ko');
  assert.deepEqual([...result.requiredLanguages], ['ko']);
  assert.equal(result.task, 'code');
  assert.equal(result.complexity, 'complex');
  assert.ok(result.easyVetoes.includes('korean'));
  assert.ok(result.easyVetoes.includes('code_cue'));
  assert.ok(result.easyVetoes.includes('open_question'));
  assert.ok(!JSON.stringify(result).includes('화면'));
  assert.ok(!JSON.stringify(result).includes('리액트'));
});

test('prompt classifier allows only anchored reviewed greetings and arithmetic as easy', () => {
  for (const text of ['hello', 'Hi!', 'hey', 'good morning.', 'thanks', 'thank you']) {
    const result = classifyRoutingPrompt({ text });
    assert.equal(result.language, 'en', text);
    assert.deepEqual([...result.requiredLanguages], ['en'], text);
    assert.equal(result.task, 'easy', text);
    assert.equal(result.complexity, 'easy', text);
    assert.deepEqual([...result.easyVetoes], [], text);
  }

  for (const text of [
    '안녕',
    '안녕하세요',
    '안녕하세요!',
    '반가워요',
    '좋은 아침',
    '고마워요',
    '감사합니다',
  ]) {
    const result = classifyRoutingPrompt({ text });
    assert.equal(result.language, 'ko', text);
    assert.deepEqual([...result.requiredLanguages], ['ko'], text);
    assert.equal(result.task, 'easy', text);
    assert.equal(result.complexity, 'easy', text);
    assert.deepEqual([...result.easyVetoes], [], text);
  }

  for (const text of ['2 + 2', 'what is 7 * 8?', 'calculate 8 / 2']) {
    const result = classifyRoutingPrompt({ text });
    assert.equal(result.language, 'en', text);
    assert.equal(result.task, 'easy', text);
    assert.equal(result.complexity, 'easy', text);
    assert.deepEqual([...result.easyVetoes], [], text);
  }

  const twoOperations = classifyRoutingPrompt({ text: 'what is 7 * 8 + 2?' });
  assert.notEqual(twoOperations.complexity, 'easy');
  assert.ok(twoOperations.easyVetoes.includes('open_question'));
});

test('prompt classifier keeps non-greeting Korean prompts strict and requires high tier', () => {
  const explain = classifyRoutingPrompt({ text: '한국어 설명해줘' });
  assert.equal(explain.language, 'ko');
  assert.deepEqual([...explain.requiredLanguages], ['ko']);
  assert.equal(explain.complexity, 'standard');
  assert.equal(explain.task, 'chat');
  assert.ok(explain.easyVetoes.includes('korean'));
  assert.ok(explain.easyVetoes.includes('open_question'));

  const greetingWithHistory = classifyRoutingPrompt({ text: '안녕하세요', hasPriorHistory: true });
  assert.equal(greetingWithHistory.language, 'ko');
  assert.equal(greetingWithHistory.complexity, 'standard');
  assert.ok(greetingWithHistory.easyVetoes.includes('prior_history'));

  const extraKoreanGreeting = classifyRoutingPrompt({ text: '안녕하세요 반갑습니다' });
  assert.notEqual(extraKoreanGreeting.complexity, 'easy');
  assert.ok(extraKoreanGreeting.easyVetoes.includes('korean'));

  const now = 1_000_000;
  const evidence = {
    tier: 'high' as const,
    supportedLanguages: ['ko'],
    verifiedAtMs: now - 10_000,
    expiresAtMs: now + 60_000,
    upstreamModelId: 'qwen/qwen4-35b-a3b',
  };
  assert.equal(
    evaluateCandidateTierAndLanguage({ prompt: explain, evidence, nowMs: now }).requiredTier,
    'high',
  );
  assert.equal(
    evaluateCandidateTierAndLanguage({ prompt: explain, evidence, nowMs: now }).allowed,
    true,
  );
  assert.equal(
    evaluateCandidateTierAndLanguage({
      prompt: greetingWithHistory,
      evidence,
      nowMs: now,
    }).requiredTier,
    'high',
  );
});

test('prompt classifier requires both source and target languages for translation', () => {
  const spanish = classifyRoutingPrompt({ text: "translate 'hello' to spanish" });
  assert.equal(spanish.language, 'en');
  assert.ok(spanish.requiredLanguages.includes('en'));
  assert.ok(spanish.requiredLanguages.includes('es'));
  assert.equal(spanish.task, 'easy');
  assert.equal(spanish.complexity, 'easy');
  assert.deepEqual([...spanish.easyVetoes], []);

  const korean = classifyRoutingPrompt({ text: "translate 'hello' to korean" });
  assert.ok(korean.requiredLanguages.includes('en'));
  assert.ok(korean.requiredLanguages.includes('ko'));
  assert.notEqual(korean.complexity, 'easy');
  assert.ok(korean.easyVetoes.includes('korean'));

  for (const text of [
    "translate 'hello'",
    "translate 'hello' to",
    "translate 'hello' to klingon",
  ]) {
    const missing = classifyRoutingPrompt({ text });
    assert.equal(missing.language, 'unknown', text);
    assert.notEqual(missing.complexity, 'easy', text);
    assert.ok(missing.easyVetoes.includes('translation_missing_pair'), text);
    assert.ok(missing.easyVetoes.includes('unknown_language'), text);
  }

  const longer = classifyRoutingPrompt({ text: "translate 'good morning friend' to spanish" });
  assert.notEqual(longer.complexity, 'easy');
  assert.ok(longer.requiredLanguages.includes('en'));
  assert.ok(longer.requiredLanguages.includes('es'));

  const sameLanguage = classifyRoutingPrompt({ text: "translate 'hello' to english" });
  assert.notEqual(sameLanguage.complexity, 'easy');
});

test('prompt classifier keeps short open questions standard and applies code, multi-step, and context vetoes', () => {
  for (const text of ['why is the sky blue?', 'explain closures']) {
    const result = classifyRoutingPrompt({ text });
    assert.equal(result.language, 'en', text);
    assert.equal(result.task, 'chat', text);
    assert.equal(result.complexity, 'standard', text);
    assert.ok(result.easyVetoes.includes('open_question'), text);
  }

  const fenced = classifyRoutingPrompt({ text: '```ts\nconst x = 1\n```' });
  assert.equal(fenced.task, 'code');
  assert.equal(fenced.complexity, 'complex');
  assert.ok(fenced.easyVetoes.includes('code_cue'));

  const jsx = classifyRoutingPrompt({ text: '<div>hello</div>' });
  assert.equal(jsx.task, 'code');
  assert.equal(jsx.complexity, 'complex');
  assert.ok(jsx.easyVetoes.includes('code_cue'));

  const reactWord = classifyRoutingPrompt({ text: 'please explain react hooks' });
  assert.equal(reactWord.task, 'code');
  assert.equal(reactWord.complexity, 'complex');
  assert.ok(reactWord.easyVetoes.includes('code_cue'));

  const numbered = classifyRoutingPrompt({ text: '1. install dependencies 2. run tests' });
  assert.equal(numbered.complexity, 'complex');
  assert.ok(numbered.easyVetoes.includes('multi_step'));

  const clauses = classifyRoutingPrompt({ text: 'explain closures; show examples' });
  assert.equal(clauses.complexity, 'complex');
  assert.ok(clauses.easyVetoes.includes('multi_step'));

  const mixed = classifyRoutingPrompt({ text: '안녕 React 컴포넌트' });
  assert.equal(mixed.language, 'mixed');
  assert.ok(mixed.requiredLanguages.includes('ko'));
  assert.ok(mixed.requiredLanguages.includes('en'));
  assert.equal(mixed.task, 'code');
  assert.equal(mixed.complexity, 'complex');
  assert.ok(mixed.easyVetoes.includes('mixed_script'));
  assert.ok(mixed.easyVetoes.includes('korean'));
  assert.ok(mixed.easyVetoes.includes('code_cue'));

  const unknown = classifyRoutingPrompt({ text: 'привет' });
  assert.equal(unknown.language, 'unknown');
  assert.equal(unknown.complexity, 'standard');
  assert.ok(unknown.easyVetoes.includes('unknown_language'));

  const explicitKorean = classifyRoutingPrompt({ text: 'hello', explicitOutputLanguage: 'ko-KR' });
  assert.ok(explicitKorean.requiredLanguages.includes('en'));
  assert.ok(explicitKorean.requiredLanguages.includes('ko'));
  assert.notEqual(explicitKorean.complexity, 'easy');
  assert.ok(explicitKorean.easyVetoes.includes('korean'));

  const invalidExplicit = classifyRoutingPrompt({
    text: 'hello',
    explicitOutputLanguage: 'not a code!',
  });
  assert.equal(invalidExplicit.language, 'unknown');
  assert.ok(invalidExplicit.easyVetoes.includes('unknown_language'));

  const long = classifyRoutingPrompt({
    text: 'hello '.repeat(12),
  });
  assert.ok(long.easyVetoes.includes('length'));
  assert.notEqual(long.complexity, 'easy');

  const prior = classifyRoutingPrompt({ text: 'hello', hasPriorHistory: true });
  assert.equal(prior.complexity, 'standard');
  assert.ok(prior.easyVetoes.includes('prior_history'));

  const tools = classifyRoutingPrompt({ text: 'hello', hasTools: true });
  assert.ok(tools.easyVetoes.includes('tools'));
  assert.notEqual(tools.complexity, 'easy');

  const images = classifyRoutingPrompt({ text: 'hello', hasImages: true });
  assert.equal(images.task, 'vision');
  assert.equal(images.complexity, 'complex');
  assert.ok(images.easyVetoes.includes('images'));

  const reasoning = classifyRoutingPrompt({ text: 'hello', hasReasoning: true });
  assert.equal(reasoning.task, 'reasoning');
  assert.equal(reasoning.complexity, 'complex');
  assert.ok(reasoning.easyVetoes.includes('reasoning'));

  const truncated = classifyRoutingPrompt({ text: 'hello', truncated: true });
  assert.ok(truncated.easyVetoes.includes('truncated'));
  assert.notEqual(truncated.complexity, 'easy');
});

test('explicit coding verbs and reasoning directives require their matching high task', () => {
  for (const text of [
    'Implement quick-sort',
    'Implement bubble sort',
    'Create an insertion-sort algorithm',
    'Build a hash-map',
    'Write tests',
    'Implement quicksort',
    'Write quicksort',
    'Build a binary search tree',
    'Implement a linked list',
    'Debug this sorting algorithm',
    'Refactor my module',
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'code', text);
    assert.equal(prompt.complexity, 'complex', text);
    const mid = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(mid.requiredTier, 'high', text);
    assert.equal(mid.allowed, false, text);
    assert.equal(mid.reason, 'tier_below_required', text);
  }

  for (const text of [
    'Reason step by step about why the sky is blue',
    'Reason through this step by step',
    'Explain your reasoning step by step',
    'Walk through your reasoning',
    'Think carefully',
    'Solve this step-by-step',
    'Use chain-of-thought',
    'Think step by step and solve this puzzle',
    'Use chain of thought to solve this',
    'Prove that the square root of 2 is irrational',
    'Derive the quadratic formula',
    'Analyze logically whether this argument holds',
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'reasoning', text);
    assert.equal(prompt.complexity, 'complex', text);
    const mid = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(mid.requiredTier, 'high', text);
    assert.equal(mid.allowed, false, text);
    assert.equal(mid.reason, 'tier_below_required', text);
  }

  const sky = classifyRoutingPrompt({ text: 'why is the sky blue?' });
  assert.equal(sky.task, 'chat');
  assert.equal(sky.complexity, 'standard');
  assert.equal(
    evaluateCandidateTierAndLanguage({ prompt: sky, evidence: midEnglish, nowMs: 1_000_000 })
      .allowed,
    true,
  );
});

for (const text of [
  'Reply in two sentences',
  'Explain what happened in 2024',
  'Explain why leaves change color in autumn',
  'Reply in the morning',
  'Reply in plain language',
  'Write a function in Kotlin language',
  'Write a function in Kotlin',
  'Write a query in PostgreSQL',
]) {
  test(`ordinary context and programming targets preserve English coverage for ${text}`, () => {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'en');
    assert.deepEqual(prompt.requiredLanguages, ['en']);
    assert.equal(prompt.task, text.startsWith('Write') ? 'code' : 'chat');
  });
}

for (const text of [
  'Explain what happened in the Korean\nWar',
  'Explain why so many different languages are spoken in Latin\nAmerica',
  'Explain why so many ancient temples are located in the Greek\r\n  islands',
  'Explain the role of women in the French\nRevolution',
  'Explain daily life in the Roman\nEmpire',
  'Explain the role of Zeus in Greek mythology',
  'Explain how rhyme works in Latin poetry',
  'Explain the role of masks in Japanese theater',
  'Explain Latin poetry in English',
  'Explain the forms used in Korean calligraphy',
  'Explain how precedent works in French law',
  'Explain the costumes in Japanese theatre',
  'Explain why so many different languages are spoken in Latin America',
  'Explain why so many ancient temples are located in the Greek islands',
  'Explain what happened in the Korean War',
  'Explain the role of women in the French Revolution',
  'Explain the symptoms seen in Spanish flu',
  'Explain pricing in Japanese yen',
  'Explain trends in the German economy',
  'Explain the landscape in the Russian Federation',
  'Explain the geography in French Polynesia',
  'Explain the difference in Korean cuisine',
  'Explain migration in the Korean peninsula',
  'Explain the ingredients in French toast',
  'Explain the origins of the name in German shepherd breeds',
  'Explain irregular verbs in English grammar',
  'Explain case endings in Greek grammar',
  'Explain history of the Roman Empire',
  'Explain the Korean War in English',
  'Reply in plain English',
]) {
  test(`English chat needs no additional language coverage for ${text}`, () => {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'en');
    assert.deepEqual(prompt.requiredLanguages, ['en']);
    assert.equal(
      evaluateCandidateTierAndLanguage({ prompt, evidence: midEnglish, nowMs: 1_000_000 }).allowed,
      true,
    );
  });
}

const outputSuffixes = [
  'every time',
  'each time',
  'exclusively',
  'starting now',
  'regardless of the input language',
];

for (const text of [
  ...outputSuffixes.map((suffix) => `Reply in Finnish ${suffix}`),
  'Reply in "Finnish" War',
  'Reply in Finnish\nPlease keep it short.',
  'Respond in English\ntext and Finnish text.',
  'Respond in English\r\n  text and Finnish text.',
  'Reply in Latin\nAmerica',
  'Explain the background and reply in Latin\nAmerica is the subject.',
  'Explain what happened in Latin\n\nAmerica',
  'Reply in Finnish Only',
  'Reply in Finnish\r\nPoetry is the topic.',
  'Explain how rhyme works in Latin',
  'Reply in formal Finnish',
  'Reply in Finnish to this question',
  'Reply in Finnish from now on',
  'REPLY IN FINNISH EXCLUSIVELY',
  'Reply in English and Finnish throughout this conversation',
  'Reply in Latin',
  'Answer in English and polite Finnish',
]) {
  test(`unsupported language targets deny for ${text}`, () => {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'unknown');
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high' },
      nowMs: 1_000_000,
    });
    assert.equal(gate.allowed, false);
    assert.equal(gate.reason, 'language_unknown');
  });
}

for (const text of [
  ...outputSuffixes.flatMap((suffix) => [
    `Reply in Korean ${suffix}`,
    `Reply in "Korean" ${suffix}`,
    `Reply in English and Korean ${suffix}`,
    `Reply in Korean and English ${suffix}`,
  ]),
  'Reply in Korean\nPlease keep it short.',
  'Reply in Korean\nHistory is the topic.',
  'Reply in Korean\nWar',
  'Explain in Korean\nWar is the topic.',
  'Explain what happened in the Korean\nHistory',
  'Explain what happened in the Korean\n\nWar',
  'Reply in Korean Only',
  'Reply in Korean\nKeep it formal',
  'Reply in Korean\r\n  History is the topic.',
  'Reply in Korean\u2028Poetry is the topic.',
  'Reply in Korean\nmythology is the topic.',
  'Reply in Korean Please keep it short.',
  'Reply in Korean Strictly',
  'Reply in English and Korean Every time',
  'Reply in English and\nKorean',
  'Reply in\nKorean',
  'Explain Greek mythology in Korean',
  'Reply in Korean strictly',
  'Answer in Korean unconditionally',
  'Respond in Korean without exception',
  'Reply in "Korean" War',
  'Reply in Korean Summary',
  'Reply in Korean Response',
  'Reply in Korean AND English',
  'REPLY IN KOREAN ONLY',
  'REPLY IN ENGLISH AND KOREAN EVERY TIME',
  'Reply in Korean to this question',
  'Reply in Korean from now on',
  'Reply in English and Korean from now on',
  'Reply in Korean and English from now on',
  'Reply in Korean at all times',
  'Answer in Korean during this chat',
  'Respond in Korean going forward',
  'Reply in Korean here',
  'Answer in formal Korean whenever possible',
  'Reply in "Korean" until tomorrow',
  'Reply in Korean this time',
  'Respond in Korean kindly',
]) {
  test(`output language survives a following phrase in ${text}`, () => {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'en');
    assert.deepEqual(prompt.requiredLanguages, ['en', 'ko']);
    const evidence = { ...midEnglish, supportedLanguages: ['en', 'ko'] };
    const mid = evaluateCandidateTierAndLanguage({ prompt, evidence, nowMs: 1_000_000 });
    assert.equal(mid.requiredTier, 'high');
    assert.equal(mid.allowed, false);
    assert.equal(mid.reason, 'tier_below_required');
    assert.equal(
      evaluateCandidateTierAndLanguage({
        prompt,
        evidence: { ...evidence, tier: 'high' },
        nowMs: 1_000_000,
      }).allowed,
      true,
    );
  });
}

test('output language heads include direct, modified, quoted and coordinated names', () => {
  assert.deepEqual(classifyRoutingPrompt({ text: 'Explain in Greek' }).requiredLanguages, [
    'en',
    'el',
  ]);
  assert.deepEqual(classifyRoutingPrompt({ text: 'Reply in Greek' }).requiredLanguages, [
    'en',
    'el',
  ]);
  assert.deepEqual(
    classifyRoutingPrompt({ text: 'Reply in either polite French or formal Greek' })
      .requiredLanguages,
    ['en', 'fr', 'el'],
  );
  assert.deepEqual(
    classifyRoutingPrompt({ text: 'Answer in both standard "Greek" and simple `Korean`' })
      .requiredLanguages,
    ['en', 'el', 'ko'],
  );
});

test('output lists require every language and distinguish formats from unresolved names', () => {
  for (const text of [
    'Reply in brief',
    'Answer in detail',
    'Respond in JSON',
    'Write in markdown',
    'Write in short sentences',
    'Reply in plain text',
    'Answer in full',
    'Write a short poem in English',
    'Write an essay',
    'Write an email',
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'chat', text);
    assert.deepEqual(prompt.requiredLanguages, ['en'], text);
    assert.equal(
      evaluateCandidateTierAndLanguage({ prompt, evidence: midEnglish, nowMs: 1_000_000 }).allowed,
      true,
      text,
    );
  }
  for (const text of [
    'Answer in Finnish',
    'Reply in Finnish',
    'Respond in Klingon',
    'Answer in Elvish language',
    'Answer in Zorbish language',
    'Respond in "Zorbish language"',
    'Respond in English, Swahili and Welsh',
    'Reply in JSON in Icelandic',
    'Translate cat into Zorbish',
    'Translate cat into Zorbish and reply in formal Korean translation',
    'Respond in Korean and Klingon',
    'Write a concise summary in "Klingon"',
  ]) {
    assert.equal(classifyRoutingPrompt({ text }).language, 'unknown', text);
  }
  assert.deepEqual(
    classifyRoutingPrompt({ text: 'Reply in French in JSON in "Korean" and Japanese' })
      .requiredLanguages,
    ['en', 'fr', 'ko', 'ja'],
  );
  assert.deepEqual(
    classifyRoutingPrompt({ text: 'Write a concise summary in French' }).requiredLanguages,
    ['en', 'fr'],
  );
  assert.deepEqual(
    classifyRoutingPrompt({ text: 'Reply in Korean, Japanese, and French' }).requiredLanguages,
    ['en', 'ko', 'ja', 'fr'],
  );
});

test('explicit output-language directives add required languages and keep Korean high-only', () => {
  for (const text of [
    'Respond in English\ntext and Korean text.',
    'Respond in English\r\n  text and Korean text.',
    'Respond in English\nlanguage and Korean language.',
    'Respond in English\nsummary and "Korean" text.',
    'Reply in formal Korean',
    'Answer in simple Korean only',
    'Reply in both English and Korean',
    'Answer in plain formal Korean please',
    'Reply in formal Korean translation',
    'Reply in brief and Korean',
    'Reply in natural Korean script',
    'Reply in both clear English and polite Korean',
    'Reply in concise Korean for beginners',
    'Explain the Korean War in Korean',
    'Respond in Korean only',
    'Reply in Korean',
    'Answer in Korean',
    'Write the answer in Korean',
    'Explain this in Korean',
    'Output only in Korean',
    'Respond only in Korean',
    'Please respond in Korean',
    'Reply in English and Korean',
    'Reply in JSON and Korean',
    'Reply in JSON in Korean',
    'Reply in English language and Korean',
    'Reply in brief in Korean',
    'Write a short poem about the blue sea in Korean',
    'Answer in brief in English and `Korean`',
    'Answer in "Korean" only',
    "Reply in 'Korean'",
    'Respond in `Korean`',
    'Write a short poem in Korean',
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'en', text);
    assert.ok(prompt.requiredLanguages.includes('en'), text);
    assert.ok(prompt.requiredLanguages.includes('ko'), text);
    assert.equal(prompt.task, 'chat', text);
    assert.equal(prompt.complexity, 'standard', text);
    assert.ok(prompt.easyVetoes.includes('korean'), text);
    const mid = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, supportedLanguages: ['en', 'ko'] },
      nowMs: 1_000_000,
    });
    assert.equal(mid.requiredTier, 'high', text);
    assert.equal(mid.allowed, false, text);
    assert.equal(mid.reason, 'tier_below_required', text);
    const missing = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high', supportedLanguages: ['en'] },
      nowMs: 1_000_000,
    });
    assert.equal(missing.allowed, false, text);
    assert.equal(missing.reason, 'language_unsupported', text);
    const high = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high', supportedLanguages: ['en', 'ko'] },
      nowMs: 1_000_000,
    });
    assert.equal(high.allowed, true, text);
    assert.equal(high.requiredTier, 'high', text);
  }

  const detail = classifyRoutingPrompt({ text: 'Explain in detail' });
  assert.deepEqual(detail.requiredLanguages, ['en']);
  assert.equal(detail.task, 'chat');
});

test('small dense model detection ignores MoE active fragments and known large models', () => {
  assert.equal(isSmallDenseModelId('allam-2-7b'), true);
  assert.equal(isSmallDenseModelId('meta-llama/llama-3.1-8b-instruct'), true);
  assert.equal(isSmallDenseModelId('google/gemma-2-2b'), true);
  assert.equal(isSmallDenseModelId('microsoft/phi-3-mini'), true);
  assert.equal(isSmallDenseModelId('qwen/qwen4-35b-a3b'), false);
  assert.equal(isSmallDenseModelId('mistralai/mixtral-8x7b'), false);
  assert.equal(isSmallDenseModelId('deepseek-ai/DeepSeek-V3'), false);
  assert.equal(isSmallDenseModelId('meta-llama/llama-3.1-70b'), false);
  assert.equal(isSmallDenseModelId('microsoft/phi-3-medium'), false);
});

test('tier and language gate allows low only for verified easy coverage and caps weak candidates', () => {
  const now = 1_000_000;
  const baseEvidence = {
    tier: 'high' as const,
    supportedLanguages: ['en'],
    verifiedAtMs: now - 10_000,
    expiresAtMs: now + 60_000,
    upstreamModelId: 'org/model',
  };
  const easyEnglish = classifyRoutingPrompt({ text: 'hello' });
  const easyKorean = classifyRoutingPrompt({ text: '안녕하세요' });
  const standardEnglish = classifyRoutingPrompt({ text: 'why is the sky blue?' });
  const nonGreetingKorean = classifyRoutingPrompt({ text: '한국어 설명해줘' });
  const incident = classifyRoutingPrompt({ text: '리액트코드로 화면짜려는데 설명해줘' });
  const code = classifyRoutingPrompt({ text: '```ts\nconst x = 1\n```' });
  const reasoning = classifyRoutingPrompt({ text: 'hello', hasReasoning: true });
  const vision = classifyRoutingPrompt({ text: 'hello', hasImages: true });

  const smallDense = evaluateCandidateTierAndLanguage({
    prompt: easyEnglish,
    evidence: { ...baseEvidence, upstreamModelId: 'allam-2-7b' },
    nowMs: now,
  });
  assert.deepEqual(smallDense, {
    allowed: true,
    effectiveTier: 'low',
    requiredTier: 'low',
    reason: 'allowed',
  });

  assert.equal(
    evaluateCandidateTierAndLanguage({
      prompt: easyEnglish,
      evidence: { ...baseEvidence, upstreamModelId: 'qwen/qwen4-35b-a3b' },
      nowMs: now,
    }).effectiveTier,
    'high',
  );
  assert.equal(
    evaluateCandidateTierAndLanguage({
      prompt: easyEnglish,
      evidence: { ...baseEvidence, upstreamModelId: 'mistralai/mixtral-8x7b' },
      nowMs: now,
    }).effectiveTier,
    'high',
  );

  const koreanGreetingWithVerifiedKo = evaluateCandidateTierAndLanguage({
    prompt: easyKorean,
    evidence: {
      ...baseEvidence,
      supportedLanguages: ['ko'],
      upstreamModelId: 'allam-2-7b',
    },
    nowMs: now,
  });
  assert.deepEqual(koreanGreetingWithVerifiedKo, {
    allowed: true,
    effectiveTier: 'low',
    requiredTier: 'low',
    reason: 'allowed',
  });

  for (const supportedLanguages of [['en'], null, []]) {
    const denied = evaluateCandidateTierAndLanguage({
      prompt: easyKorean,
      evidence: {
        ...baseEvidence,
        supportedLanguages,
        upstreamModelId: 'allam-2-7b',
      },
      nowMs: now,
    });
    assert.equal(denied.allowed, false);
    assert.equal(denied.effectiveTier, 'low');
  }

  assert.equal(
    evaluateCandidateTierAndLanguage({
      prompt: easyKorean,
      evidence: { ...baseEvidence, supportedLanguages: ['en'], upstreamModelId: 'allam-2-7b' },
      nowMs: now,
    }).reason,
    'language_unsupported',
  );
  assert.equal(
    evaluateCandidateTierAndLanguage({
      prompt: easyKorean,
      evidence: { ...baseEvidence, supportedLanguages: null, upstreamModelId: 'allam-2-7b' },
      nowMs: now,
    }).reason,
    'supported_languages_missing',
  );

  const koreanHigh = evaluateCandidateTierAndLanguage({
    prompt: nonGreetingKorean,
    evidence: {
      ...baseEvidence,
      supportedLanguages: ['ko'],
      upstreamModelId: 'allam-2-7b',
    },
    nowMs: now,
  });
  assert.equal(koreanHigh.requiredTier, 'high');
  assert.equal(koreanHigh.effectiveTier, 'low');
  assert.equal(koreanHigh.allowed, false);
  assert.equal(koreanHigh.reason, 'tier_below_required');

  const incidentHigh = evaluateCandidateTierAndLanguage({
    prompt: incident,
    evidence: { ...baseEvidence, supportedLanguages: ['ko'], upstreamModelId: 'allam-2-7b' },
    nowMs: now,
  });
  assert.equal(incidentHigh.allowed, false);
  assert.equal(incidentHigh.requiredTier, 'high');

  for (const prompt of [code, reasoning, vision]) {
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...baseEvidence, supportedLanguages: ['en'], tier: 'mid' },
      nowMs: now,
    });
    assert.equal(gate.requiredTier, 'high', prompt.task);
    assert.equal(gate.allowed, false, prompt.task);
  }

  const standardLow = evaluateCandidateTierAndLanguage({
    prompt: standardEnglish,
    evidence: { ...baseEvidence, tier: 'low' },
    nowMs: now,
  });
  assert.equal(standardLow.requiredTier, 'mid');
  assert.equal(standardLow.allowed, false);

  const standardMid = evaluateCandidateTierAndLanguage({
    prompt: standardEnglish,
    evidence: { ...baseEvidence, tier: 'mid' },
    nowMs: now,
  });
  assert.equal(standardMid.allowed, true);
  assert.equal(standardMid.effectiveTier, 'mid');

  const explicitWeak = evaluateCandidateTierAndLanguage({
    prompt: standardEnglish,
    evidence: { ...baseEvidence, tier: 'high', explicitWeak: true },
    nowMs: now,
  });
  assert.equal(explicitWeak.effectiveTier, 'low');
  assert.equal(explicitWeak.allowed, false);

  const unknownNeverPromoted = evaluateCandidateTierAndLanguage({
    prompt: easyEnglish,
    evidence: {
      ...baseEvidence,
      tier: 'unknown',
      explicitWeak: true,
      upstreamModelId: 'allam-2-7b',
    },
    nowMs: now,
  });
  assert.equal(unknownNeverPromoted.effectiveTier, 'unknown');
  assert.equal(unknownNeverPromoted.allowed, false);
  assert.equal(unknownNeverPromoted.reason, 'tier_unknown');

  const caseNormalized = evaluateCandidateTierAndLanguage({
    prompt: easyEnglish,
    evidence: {
      ...baseEvidence,
      tier: 'mid',
      supportedLanguages: ['EN'],
    },
    nowMs: now,
  });
  assert.equal(caseNormalized.allowed, true);
  assert.equal(caseNormalized.effectiveTier, 'mid');
});

test('tier and language gate fails closed on conflicting, missing, invalid, future, and expired evidence', () => {
  const now = 1_000_000;
  const prompt = classifyRoutingPrompt({ text: 'hello' });
  const baseEvidence: RoutingCandidateEvidence = {
    tier: 'high',
    supportedLanguages: ['en'],
    verifiedAtMs: now - 10_000,
    expiresAtMs: now + 60_000,
    upstreamModelId: 'org/model',
  };
  const gate = (evidence: Partial<RoutingCandidateEvidence>) =>
    evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...baseEvidence, ...evidence },
      nowMs: now,
    });

  assert.equal(gate({ conflicting: true }).reason, 'evidence_conflicting');
  assert.equal(gate({ tier: 'unknown' as const }).reason, 'tier_unknown');
  assert.equal(gate({ supportedLanguages: null }).reason, 'supported_languages_missing');
  assert.equal(gate({ supportedLanguages: [] }).reason, 'supported_languages_missing');
  assert.equal(gate({ verifiedAtMs: null }).reason, 'verified_at_missing');
  assert.equal(gate({ verifiedAtMs: Number.NaN }).reason, 'verified_at_invalid');
  assert.equal(gate({ verifiedAtMs: now + 1 }).reason, 'verified_at_future');
  assert.equal(gate({ expiresAtMs: null }).reason, 'expires_at_missing');
  assert.equal(gate({ expiresAtMs: Number.NaN }).reason, 'expires_at_invalid');
  assert.equal(gate({ expiresAtMs: now }).reason, 'evidence_expired');
  assert.equal(gate({ expiresAtMs: now - 1 }).reason, 'evidence_expired');
  assert.equal(
    gate({ verifiedAtMs: now - 1_000, expiresAtMs: now - 5_000, conflicting: false }).reason,
    'evidence_expired',
  );
  assert.equal(
    evaluateCandidateTierAndLanguage({ prompt, evidence: baseEvidence, nowMs: Number.NaN }).reason,
    'now_invalid',
  );

  const unknownPrompt = classifyRoutingPrompt({ text: 'привет' });
  const unknownLanguage = evaluateCandidateTierAndLanguage({
    prompt: unknownPrompt,
    evidence: baseEvidence,
    nowMs: now,
  });
  assert.equal(unknownLanguage.allowed, false);
  assert.equal(unknownLanguage.reason, 'language_unknown');

  const mixedPrompt = classifyRoutingPrompt({ text: '안녕 React 컴포넌트' });
  const missingOne = evaluateCandidateTierAndLanguage({
    prompt: mixedPrompt,
    evidence: { ...baseEvidence, supportedLanguages: ['ko'] },
    nowMs: now,
  });
  assert.equal(missingOne.allowed, false);
  assert.equal(missingOne.reason, 'language_unsupported');
});

test('rolling reliability summary handles empty prior, exact smoothed score, band, and quarantine integer boundaries', () => {
  const now = 1_000_000;
  assert.equal(ROLLING_RELIABILITY_WINDOW_MS, 300_000);
  assert.equal(ROLLING_RELIABILITY_MAX_ATTEMPTS, 20);

  const empty = summarizeRollingReliability([], now);
  assert.equal(empty.n, 0);
  assert.equal(empty.ok, 0);
  assert.equal(empty.timeout, 0);
  assert.equal(empty.rateLimited429, 0);
  assert.equal(empty.server5xx, 0);
  assert.equal(empty.otherFailure, 0);
  assert.equal(empty.score, 0.5);
  assert.equal(empty.status, 'unknown');
  assert.equal(empty.band, 5);
  assert.equal(empty.quarantined, false);
  assert.equal(empty.p50Ms, null);
  assert.equal(empty.p95Ms, null);
  assert.equal(empty.latencyBucket, 'unknown');
  assert.deepEqual(summarizeRollingReliability(undefined, now), empty);

  const expiredAndFuture = [
    { at: now - 300_001, outcome: 'ok' as const, durationMs: 100 },
    { at: now + 1, outcome: 'ok' as const, durationMs: 100 },
  ];
  assert.equal(summarizeRollingReliability(expiredAndFuture, now).n, 0);
  assert.equal(summarizeRollingReliability(expiredAndFuture, now).status, 'unknown');

  const keptBoundaries = [
    { at: now - 300_000, outcome: 'ok' as const, durationMs: 100 },
    { at: now, outcome: 'timeout' as const, durationMs: 9999 },
  ];
  const boundarySummary = summarizeRollingReliability(keptBoundaries, now);
  assert.equal(boundarySummary.n, 2);
  assert.equal(boundarySummary.ok, 1);
  assert.equal(boundarySummary.timeout, 1);

  const mixedSamples: RollingAttemptSample[] = [
    { at: now - 1_000, outcome: 'ok', durationMs: 100 },
    { at: now - 2_000, outcome: 'ok', durationMs: 200 },
    { at: now - 3_000, outcome: 'ok', durationMs: 300 },
    { at: now - 4_000, outcome: 'ok', durationMs: 400 },
    { at: now - 5_000, outcome: 'timeout', durationMs: 5000 },
    { at: now - 6_000, outcome: 'rate_limited_429', durationMs: 1000 },
    { at: now - 7_000, outcome: 'server_5xx', durationMs: 2000 },
    { at: now - 8_000, outcome: 'other_failure', durationMs: 3000 },
  ];
  const mixed = summarizeRollingReliability(mixedSamples, now);
  assert.equal(mixed.n, 8);
  assert.equal(mixed.ok, 4);
  assert.equal(mixed.timeout, 1);
  assert.equal(mixed.rateLimited429, 1);
  assert.equal(mixed.server5xx, 1);
  assert.equal(mixed.otherFailure, 1);
  const expectedNumerator =
    mixed.ok +
    2 -
    (2 * mixed.timeout + mixed.rateLimited429 + mixed.server5xx + mixed.otherFailure);
  const expectedDenom = mixed.n + 4;
  assert.equal(mixed.score, expectedNumerator / expectedDenom);
  assert.equal(mixed.band, Math.floor((10 * expectedNumerator) / expectedDenom));
  assert.equal(mixed.status, 'known');

  const n4Ok0 = summarizeRollingReliability(
    Array.from({ length: 4 }, (_, index) => ({
      at: now - index,
      outcome: 'timeout' as const,
    })),
    now,
  );
  assert.equal(n4Ok0.n, 4);
  assert.equal(n4Ok0.quarantined, false);

  const n5Ok0 = summarizeRollingReliability(
    Array.from({ length: 5 }, (_, index) => ({
      at: now - index,
      outcome: 'timeout' as const,
    })),
    now,
  );
  assert.equal(n5Ok0.n, 5);
  assert.equal(n5Ok0.ok, 0);
  assert.equal(n5Ok0.quarantined, true);

  const n5Ok1 = summarizeRollingReliability(
    [
      ...Array.from({ length: 4 }, (_, index) => ({
        at: now - index,
        outcome: 'timeout' as const,
      })),
      { at: now - 10, outcome: 'ok' as const, durationMs: 100 },
    ],
    now,
  );
  assert.equal(n5Ok1.n, 5);
  assert.equal(n5Ok1.ok, 1);
  assert.ok(n5Ok1.score < 0.2);
  assert.equal(n5Ok1.quarantined, false);

  const n6Ok1 = summarizeRollingReliability(
    [
      ...Array.from({ length: 5 }, (_, index) => ({
        at: now - index,
        outcome: 'timeout' as const,
      })),
      { at: now - 10, outcome: 'ok' as const, durationMs: 100 },
    ],
    now,
  );
  assert.equal(n6Ok1.quarantined, true);
});

test('rolling reliability percentiles use successful durations only, nearest rank, ceil to 100ms, and latency buckets', () => {
  const now = 1_000_000;
  const withFailures: RollingAttemptSample[] = [
    { at: now - 1_000, outcome: 'ok', durationMs: 100 },
    { at: now - 2_000, outcome: 'ok', durationMs: 250 },
    { at: now - 3_000, outcome: 'ok', durationMs: 333 },
    { at: now - 4_000, outcome: 'timeout', durationMs: 999_999 },
    { at: now - 5_000, outcome: 'server_5xx', durationMs: 888_888 },
    { at: now - 6_000, outcome: 'other_failure', durationMs: 777_777 },
  ];
  const summary = summarizeRollingReliability(withFailures, now);
  assert.equal(summary.ok, 3);
  assert.equal(summary.p50Ms, 300);
  assert.equal(summary.p95Ms, 400);
  assert.equal(summary.latencyBucket, 'le_1s');

  const even = summarizeRollingReliability(
    [
      { at: now - 1, outcome: 'ok', durationMs: 101 },
      { at: now - 2, outcome: 'ok', durationMs: 250 },
      { at: now - 3, outcome: 'ok', durationMs: 351 },
      { at: now - 4, outcome: 'ok', durationMs: 999 },
    ],
    now,
  );
  assert.equal(even.p50Ms, 300);
  assert.equal(even.p95Ms, 1000);

  const belowThree = summarizeRollingReliability(
    [
      { at: now - 1, outcome: 'ok', durationMs: 100 },
      { at: now - 2, outcome: 'ok', durationMs: 200 },
      { at: now - 3, outcome: 'timeout', durationMs: 30_000 },
      { at: now - 4, outcome: 'rate_limited_429', durationMs: 40_000 },
    ],
    now,
  );
  assert.equal(belowThree.p50Ms, null);
  assert.equal(belowThree.p95Ms, null);
  assert.equal(belowThree.latencyBucket, 'unknown');

  const missingDuration = summarizeRollingReliability(
    [
      { at: now - 1, outcome: 'ok', durationMs: 100 },
      { at: now - 2, outcome: 'ok', durationMs: 200 },
      { at: now - 3, outcome: 'ok', durationMs: null },
      { at: now - 4, outcome: 'timeout', durationMs: 5000 },
    ],
    now,
  );
  assert.equal(missingDuration.ok, 3);
  assert.equal(missingDuration.p50Ms, null);
  assert.equal(missingDuration.p95Ms, null);
  assert.equal(missingDuration.latencyBucket, 'unknown');

  assert.equal(bucketRollingLatency(null), 'unknown');
  assert.equal(bucketRollingLatency(Number.NaN), 'unknown');
  assert.equal(bucketRollingLatency(-1), 'unknown');
  assert.equal(bucketRollingLatency(1000), 'le_1s');
  assert.equal(bucketRollingLatency(1001), 'le_2s');
  assert.equal(bucketRollingLatency(2000), 'le_2s');
  assert.equal(bucketRollingLatency(2001), 'le_4s');
  assert.equal(bucketRollingLatency(4000), 'le_4s');
  assert.equal(bucketRollingLatency(4001), 'gt_4s');

  const slowSummary = summarizeRollingReliability(
    Array.from({ length: 3 }, (_, index) => ({
      at: now - index,
      outcome: 'ok' as const,
      durationMs: 5000,
    })),
    now,
  );
  assert.equal(slowSummary.latencyBucket, 'gt_4s');

  const buckets: Array<ReturnType<typeof bucketRollingLatency>> = [
    'gt_4s',
    'le_4s',
    'le_1s',
    'unknown',
    'le_2s',
  ];
  assert.deepEqual([...buckets].sort(compareRollingLatencyBuckets), [
    'le_1s',
    'le_2s',
    'unknown',
    'le_4s',
    'gt_4s',
  ]);
  assert.ok(compareRollingLatencyBuckets('le_2s', 'unknown') < 0);
  assert.ok(compareRollingLatencyBuckets('unknown', 'le_4s') < 0);
});

test('rolling window append is pure, discards expired and future samples, and keeps at most 20 newest attempts', () => {
  const now = 1_000_000;
  let window: readonly RollingAttemptSample[] = [];
  for (let index = 0; index < 25; index++) {
    const sample: RollingAttemptSample = {
      at: now - (25 - index) * 1000,
      outcome: index % 5 === 0 ? 'timeout' : 'ok',
      durationMs: index % 5 === 0 ? 9000 : 100 + index,
    };
    const before = window;
    window = appendRollingAttempt(window, sample, now);
    assert.ok(window.length <= 20);
    assert.equal(before.length, Math.min(index, 20));
    assert.equal(window.at(-1), sample);
  }
  assert.equal(window.length, 20);
  assert.equal(window[0]?.at, now - 20_000);
  assert.equal(window.at(-1)?.at, now - 1_000);
  assert.equal(summarizeRollingReliability(window, now).n, 20);

  const sorted = [...window].sort((left, right) => left.at - right.at);
  assert.deepEqual(window, sorted);

  const expired = { at: now - 300_001, outcome: 'ok' as const, durationMs: 100 };
  const future = { at: now + 1, outcome: 'ok' as const, durationMs: 100 };
  const boundary = { at: now - 300_000, outcome: 'ok' as const, durationMs: 100 };
  const afterExpired = appendRollingAttempt(window, expired, now);
  assert.deepEqual(afterExpired, window);
  const afterFuture = appendRollingAttempt(window, future, now);
  assert.deepEqual(afterFuture, window);
  const afterBoundary = appendRollingAttempt(
    [
      { at: now - 300_001, outcome: 'ok', durationMs: 100 },
      { at: now + 1, outcome: 'ok', durationMs: 100 },
    ],
    boundary,
    now,
  );
  assert.deepEqual(afterBoundary, [boundary]);

  const unsortedExisting: RollingAttemptSample[] = [
    { at: now - 1_000, outcome: 'ok', durationMs: 100 },
    { at: now - 300_001, outcome: 'ok', durationMs: 100 },
    { at: now - 2_000, outcome: 'timeout', durationMs: 2000 },
  ];
  const appended = appendRollingAttempt(unsortedExisting, future, now);
  assert.deepEqual(appended, [unsortedExisting[2], unsortedExisting[0]]);
});

test('unresolved explicit translation source or target fails closed through the gate', () => {
  const now = 1_000_000;
  const midEnglishEvidence: RoutingCandidateEvidence = {
    tier: 'mid',
    supportedLanguages: ['en'],
    verifiedAtMs: now - 10_000,
    expiresAtMs: now + 60_000,
    upstreamModelId: 'org/model',
  };

  const unresolvedSource = classifyRoutingPrompt({
    text: "translate 'hei' from Finnish to English",
  });
  assert.equal(unresolvedSource.language, 'unknown');
  assert.notEqual(unresolvedSource.complexity, 'easy');
  assert.ok(unresolvedSource.easyVetoes.includes('translation_missing_pair'));
  assert.ok(unresolvedSource.easyVetoes.includes('unknown_language'));
  const unresolvedSourceGate = evaluateCandidateTierAndLanguage({
    prompt: unresolvedSource,
    evidence: midEnglishEvidence,
    nowMs: now,
  });
  assert.equal(unresolvedSourceGate.allowed, false);
  assert.equal(unresolvedSourceGate.reason, 'language_unknown');

  const unresolvedSourceComma = classifyRoutingPrompt({
    text: "translate 'hei' from Finnish, to English",
  });
  assert.equal(unresolvedSourceComma.language, 'unknown');
  assert.notEqual(unresolvedSourceComma.complexity, 'easy');
  assert.ok(unresolvedSourceComma.easyVetoes.includes('translation_missing_pair'));

  const prototypeTarget = classifyRoutingPrompt({ text: 'translate hello to constructor' });
  assert.equal(prototypeTarget.language, 'unknown');
  assert.notEqual(prototypeTarget.complexity, 'easy');
  assert.ok(prototypeTarget.easyVetoes.includes('translation_missing_pair'));
  assert.ok(
    prototypeTarget.requiredLanguages.every(
      (code) => typeof code === 'string' && /^[a-z]{2,3}$/u.test(code),
    ),
  );
  const prototypeTargetGate = evaluateCandidateTierAndLanguage({
    prompt: prototypeTarget,
    evidence: midEnglishEvidence,
    nowMs: now,
  });
  assert.equal(prototypeTargetGate.allowed, false);
  assert.equal(prototypeTargetGate.reason, 'language_unknown');

  const resolved = classifyRoutingPrompt({ text: "translate 'hello' to spanish" });
  assert.equal(resolved.task, 'easy');
  const resolvedGate = evaluateCandidateTierAndLanguage({
    prompt: resolved,
    evidence: {
      ...midEnglishEvidence,
      tier: 'high',
      supportedLanguages: ['en', 'es'],
    },
    nowMs: now,
  });
  assert.equal(resolvedGate.allowed, true);
});

const midEnglish: RoutingCandidateEvidence = {
  tier: 'mid',
  supportedLanguages: ['en'],
  verifiedAtMs: 990_000,
  expiresAtMs: 1_060_000,
  upstreamModelId: 'org/model',
};

test('quoted translation names require coverage of both languages', () => {
  for (const [text, languages] of [
    ["Translate 'bonjour' from 'French' to English", ['fr', 'en']],
    ['Translate "bonjour" from "French", into “English”.', ['fr', 'en']],
    ["Translate 'hello' to 'Spanish'", ['en', 'es']],
    ["Translate 'go to school' to 'Spanish'", ['en', 'es']],
    ["Translate hello to 'Spanish' and to 'French'", ['en', 'es', 'fr']],
  ] as const) {
    const prompt = classifyRoutingPrompt({ text });
    assert.deepEqual(prompt.requiredLanguages, languages, text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(gate.allowed, false, text);
    assert.equal(gate.reason, 'language_unsupported', text);
    const covered = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, supportedLanguages: languages },
      nowMs: 1_000_000,
    });
    assert.equal(covered.allowed, true, text);
  }
  assert.equal(classifyRoutingPrompt({ text: "Translate 'hello' to 'Spanish'" }).task, 'easy');
});

test('a shared translation direction requires coverage of every coordinated language', () => {
  for (const [text, languages] of [
    ["Translate 'hello' into 'Spanish' and 'French'", ['en', 'es', 'fr']],
    ['Translate hello to Spanish, "French" & German', ['en', 'es', 'fr', 'de']],
    ['Translate hello into Spanish/“French”', ['en', 'es', 'fr']],
    ['Translate hello to Spanish, French, and German', ['en', 'es', 'fr', 'de']],
    ["Translate this from Spanish and 'French' to English", ['es', 'fr', 'en']],
    ['Translate hello to Spanish and Japanese, please.', ['en', 'es', 'ja']],
    ['Translate hello to Spanish and French and keep it short.', ['en', 'es', 'fr']],
  ] as const) {
    const prompt = classifyRoutingPrompt({ text });
    assert.deepEqual(prompt.requiredLanguages, languages, text);
    const partial = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, supportedLanguages: ['en', 'es'] },
      nowMs: 1_000_000,
    });
    assert.equal(partial.allowed, false, text);
    assert.equal(partial.reason, 'language_unsupported', text);
    const covered = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high', supportedLanguages: languages },
      nowMs: 1_000_000,
    });
    assert.equal(covered.allowed, true, text);
  }
});

test('courtesies and follow-up instructions end a translation list without adding languages', () => {
  for (const text of [
    'Translate hello to Spanish, please.',
    "Translate 'hello' into Spanish and keep it formal.",
    'Translate hello to Spanish, thanks!',
    'Translate hello to Spanish, thank you very much.',
    'Translate hello to Spanish, if possible.',
    'Translate hello to Spanish and make it easy to read.',
    'Translate hello to Spanish, preserve the tone and use plain words.',
    'Translate hello to Spanish and do not add commentary.',
    'Translate hello to Spanish, then format it as a list.',
    'Translate hello to Spanish and explain how to pronounce it.',
    'Translate hello to Spanish, and return only the result.',
    'Translate hello to Spanish and give me an example, please.',
    'Translate hello to Spanish and tell me about the grammar.',
    'Translate hello to Spanish and show both versions.',
    'Translate hello to Spanish. Keep it formal.',
    'Translate how to Spanish, please.',
    'Translate hello to Spanish and make it simple to understand.',
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'en', text);
    assert.deepEqual(prompt.requiredLanguages, ['en', 'es'], text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high', supportedLanguages: ['en', 'es'] },
      nowMs: 1_000_000,
    });
    assert.equal(gate.allowed, true, text);
  }
});

test('translation styles preserve the verified language pair', () => {
  for (const text of [
    'Translate hello to Spanish and include a literal translation.',
    'Translate hello to Spanish and provide a formal translation.',
    'Translate hello to Spanish and include a concise and accurate translation.',
    ...[
      'casual',
      'natural',
      'idiomatic',
      'word-for-word',
      'verbatim',
      'concise',
      'brief',
      'accurate',
      'side-by-side',
      'full-text',
      'machine',
      'original',
      'revised',
      'final',
    ].map((style) => `Translate hello to Spanish and include a ${style} translation.`),
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'en', text);
    assert.deepEqual(prompt.requiredLanguages, ['en', 'es'], text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high', supportedLanguages: ['en', 'es'] },
      nowMs: 1_000_000,
    });
    assert.equal(gate.allowed, true, text);
  }
});

test('explicit translations in follow-up instructions require all additional targets', () => {
  for (const [ending, extra] of [
    ['and include a French translation.', ['fr']],
    ['and include a literal French translation.', ['fr']],
    ['and include a French literal translation.', ['fr']],
    ['and provide a formal translation in French.', ['fr']],
    ['and include a German and a formal French translation.', ['de', 'fr']],
    [', also add a Japanese translation.', ['ja']],
    ['and append German and French translations.', ['de', 'fr']],
    ['and give me a translation in French.', ['fr']],
    ['and include translation in French.', ['fr']],
    [', then provide translation in German.', ['de']],
    ['and provide a translation into German.', ['de']],
    ['and return a translation to French.', ['fr']],
    ['and translate it in Japanese.', ['ja']],
    ['and translate this into French.', ['fr']],
    ['and translate that to German.', ['de']],
    ['and translate in French and German.', ['fr', 'de']],
    ['and output a “French” translation, please.', ['fr']],
    [', plus a French translation.', ['fr']],
    [', with a German translation.', ['de']],
    ['and also a French translation.', ['fr']],
    ['and also French translations.', ['fr']],
    ['and a translation in French.', ['fr']],
    ['and include a German and a French translation.', ['de', 'fr']],
    ['and include a German translation in French.', ['de', 'fr']],
    ['and a German translation.', ['de']],
    ['and include a French translation and translate that in German.', ['fr', 'de']],
    ['and keep it formal, then include a Japanese translation.', ['ja']],
  ] as const) {
    const text = `Translate hello to Spanish${ending.startsWith(',') ? '' : ' '}${ending}`;
    const prompt = classifyRoutingPrompt({ text });
    const languages = ['en', 'es', ...extra];
    assert.deepEqual(prompt.requiredLanguages, languages, text);
    const evidence = { ...midEnglish, tier: 'high', supportedLanguages: ['en', 'es'] } as const;
    const partial = evaluateCandidateTierAndLanguage({ prompt, evidence, nowMs: 1_000_000 });
    assert.equal(partial.allowed, false, text);
    assert.equal(partial.reason, 'language_unsupported', text);
    const complete = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...evidence, supportedLanguages: languages },
      nowMs: 1_000_000,
    });
    assert.equal(complete.allowed, true, text);
  }
});

test('unresolved translation targets in follow-ups deny even fully covered initial requests', () => {
  for (const ending of [
    'include a Finnish translation.',
    'include a finnish translation.',
    'include a Klingon translation.',
    'include a literal Finnish translation.',
    'include a Finnish literal translation.',
    'include a Finnish and a formal French translation.',
    'provide a formal translation in Finnish.',
    'include a German and Finnish translation.',
    'include Finnish and German translations.',
    'also add a "constructor" translation.',
    'provide a translation in Finnish.',
    'translate it in Finnish.',
  ]) {
    const text = `Translate hello to Spanish and ${ending}`;
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'unknown', text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high', supportedLanguages: ['en', 'es', 'de'] },
      nowMs: 1_000_000,
    });
    assert.equal(gate.allowed, false, text);
    assert.equal(gate.reason, 'language_unknown', text);
  }
});

test('an unresolved coordinated source or target denies even with the first language covered', () => {
  for (const text of [
    "Translate 'hello' into 'Spanish' and 'Finnish'",
    'Translate hello to Spanish, Finnish, French',
    "Translate hello into Spanish/'constructor'",
    'Translate this from Spanish & "Finnish" to English',
    'Translate hello to French and Finnish, please.',
    'Translate hello to Spanish, German, and Klingon.',
    'Translate hello to Spanish and "keep".',
    'Translate hello to Spanish and keep it formal, then translate it to Finnish.',
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'unknown', text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, supportedLanguages: ['en', 'es', 'fr'] },
      nowMs: 1_000_000,
    });
    assert.equal(gate.allowed, false, text);
    assert.equal(gate.reason, 'language_unknown', text);
  }
});

test('unresolved quoted language names fail closed through the gate', () => {
  for (const text of [
    "Translate 'hei' from 'Finnish' to English",
    'Translate "hei" from “Finnish”, to English.',
    'Translate hello to "Finnish"',
    "Translate hello to 'constructor'",
    "Translate hello from 'constructor' to English",
    "Translate hello from 'French Canadian' to English",
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.language, 'unknown', text);
    assert.ok(prompt.easyVetoes.includes('translation_missing_pair'), text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(gate.allowed, false, text);
    assert.equal(gate.reason, 'language_unknown', text);
  }
});

test('ambiguous words in ordinary questions keep mid English candidates eligible', () => {
  for (const text of [
    'When does class start?',
    'When is my class supposed to go?',
    'Why do bikes rust?',
    'How much is a ruby?',
    'How fast can a swift go?',
    'What is the function of vitamin C?',
    'Which method is best for this soil type?',
    'What is the main component of air?',
    'Who can answer my query?',
    'What is the interface between air and water?',
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'chat', text);
    assert.equal(prompt.complexity, 'standard', text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(gate.requiredTier, 'mid', text);
    assert.equal(gate.allowed, true, text);
  }
});

test('musical keys and bare C in musical requests stay eligible for mid English', () => {
  for (const text of [
    'Can you write a melody in C major?',
    'Write a short melody in C.',
    'Can you write a melody in C#?',
    'Write a sad piano song in C.',
    'Write a melody in C♯.',
    'Write a gentle tune in C♭.',
    'Write a short ballad in C# minor.',
    'Write a short sad piano melody in C#.',
    'Write a sad piano ballad in C# minor',
    'Please compose me a quiet acoustic duet in C♯.',
    'Can you please generate a lo-fi riff in C#?',
    'Arrange this simple folk tune in Cb.',
    'Create a soft choral anthem in C♭!',
    ...['major', 'minor', 'maj', 'min'].map((key) => `Write eight bars in C# ${key}.`),
    'Write eight bars in C minor.',
    'Write a refrain in C sharp.',
    'Write a refrain in C flat.',
    'Write something in C maj.',
    'Write something in C min.',
    'Write a piece in the key of C.',
    'Write a melody in C# minor.',
    'Write a song in the key of C.',
    'Write a song in the key of C#.',
    'Write a chord progression in C.',
    'Write a musical piece in C major.',
    'Write a score in C minor.',
    'Write a chord in C sharp.',
    'Write a verse in the key of C.',
    ...['major', 'minor', 'sharp', 'flat'].map((key) => `Write a melody in C ${key}.`),
    ...['dorian', 'lydian', 'mixolydian', 'phrygian', 'aeolian', 'locrian', 'ionian'].map(
      (mode) => `Write eight bars in C ${mode}.`,
    ),
    ...[
      'melody',
      'song',
      'symphony',
      'sonata',
      'ballad',
      'tune',
      'waltz',
      'nocturne',
      'etude',
      'aria',
      'duet',
      'canon',
      'fugue',
      'jingle',
      'anthem',
      'lullaby',
      'chorus',
      'riff',
    ].map((noun) => `Write a ${noun} in C.`),
  ]) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'chat', text);
    assert.equal(prompt.complexity, 'standard', text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(gate.requiredTier, 'mid', text);
    assert.equal(gate.allowed, true, text);
  }
});

test('tightened musical C and C# requests are documented high false-positive regressions alongside mid controls', () => {
  const falsePositives = [
    'Write a very short sad piano melody in C#.',
    'Write a musical piece in C.',
    'Write a chord in C.',
    'Write a score in C.',
    'Write a piece in C.',
    'Write a verse in C.',
  ];
  for (const text of falsePositives) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'code', text);
    assert.equal(prompt.complexity, 'complex', text);
    const mid = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(mid.requiredTier, 'high', text);
    assert.equal(mid.allowed, false, text);
    assert.equal(mid.reason, 'tier_below_required', text);
    const high = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high' },
      nowMs: 1_000_000,
    });
    assert.equal(high.allowed, true, text);
  }
  const midControls = [
    'Write a short sad piano melody in C#.',
    'Write a musical piece in C major.',
    'Write a chord progression in C.',
    'Write a score in C minor.',
    'Write a verse in the key of C.',
    'Write a melody in C.',
  ];
  for (const text of midControls) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'chat', text);
    assert.equal(prompt.complexity, 'standard', text);
    const gate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(gate.requiredTier, 'mid', text);
    assert.equal(gate.allowed, true, text);
  }
});

const reviewedSeed = {
  canonicalOrigin: 'https://api.cerebras.ai',
  basePath: '/v1',
  upstreamModelId: 'zai/glm-4.6',
  revision: 'rev-1',
  supportedLanguages: ['en', 'ko'],
  verifiedAtMs: 900,
  expiresAtMs: 5_000,
  sourceRef: 'reviewed-rubric-1',
} as const;

const reviewedBenchmark = {
  sourceId: 'bench-1',
  revision: 'bench-rev-1',
  task: 'chat',
  tier: 'high',
  reviewedAtMs: 950,
  expiresAtMs: 4_000,
  status: 'current',
} as const;

test('reviewed routing quality manifest stays immutable and validates missing, duplicate, conflicting, future, expired, and mismatched records', () => {
  assert.equal(Object.isFrozen(REVIEWED_ROUTING_QUALITY_CATALOG), true);
  assert.deepEqual(REVIEWED_ROUTING_QUALITY_CATALOG, []);

  const nowMs = 1_000;
  const valid = validateReviewedRoutingQualityManifest([reviewedSeed], nowMs);
  assert.equal(valid.ok, true, JSON.stringify(valid.issues));
  assert.equal(valid.issues.length, 0);

  const cases: readonly [string, unknown, string][] = [
    ['missing sourceRef', { ...reviewedSeed, sourceRef: undefined }, 'missing_record'],
    ['empty languages', { ...reviewedSeed, supportedLanguages: [] }, 'invalid_record'],
    ['malformed language', { ...reviewedSeed, supportedLanguages: ['EN'] }, 'invalid_record'],
    ['duplicate language', { ...reviewedSeed, supportedLanguages: ['en', 'en'] }, 'invalid_record'],
    ['future verifiedAt', { ...reviewedSeed, verifiedAtMs: 1_001 }, 'future_record'],
    ['expired expiry', { ...reviewedSeed, expiresAtMs: 1_000 }, 'expired_record'],
    [
      'mismatched origin',
      { ...reviewedSeed, canonicalOrigin: 'https://api.cerebras.ai/' },
      'mismatched_record',
    ],
    ['mismatched basePath', { ...reviewedSeed, basePath: '/v1/' }, 'mismatched_record'],
    ['invalid revision', { ...reviewedSeed, revision: 'bad revision' }, 'invalid_record'],
    ['weak must be boolean', { ...reviewedSeed, explicitWeak: 'yes' }, 'invalid_record'],
  ];
  for (const [label, record, reason] of cases) {
    const validation = validateReviewedRoutingQualityManifest([record as never], nowMs);
    assert.equal(validation.ok, false, label);
    assert.equal(
      validation.issues.some((issue) => issue.reason === reason),
      true,
      label,
    );
    const resolved = resolveReviewedRoutingQualityCandidate(
      compileReviewedRoutingQualityManifest([record as never], nowMs),
      {
        canonicalOrigin: reviewedSeed.canonicalOrigin,
        basePath: reviewedSeed.basePath,
        upstreamModelId: reviewedSeed.upstreamModelId,
        task: 'chat',
        benchmark: reviewedBenchmark,
        nowMs,
      },
    );
    assert.notEqual(resolved.reason, 'ok', label);
    const gate = evaluateCandidateTierAndLanguage({
      prompt: classifyRoutingPrompt({ text: 'Hello' }),
      evidence: resolved.evidence,
      nowMs,
    });
    assert.equal(gate.allowed, false, label);
  }

  const duplicate = validateReviewedRoutingQualityManifest(
    [reviewedSeed, { ...reviewedSeed }],
    nowMs,
  );
  assert.equal(duplicate.ok, false);
  assert.equal(
    duplicate.issues.some((issue) => issue.reason === 'duplicate_record'),
    true,
  );

  const conflicting = validateReviewedRoutingQualityManifest(
    [reviewedSeed, { ...reviewedSeed, revision: 'rev-2' }],
    nowMs,
  );
  assert.equal(conflicting.ok, false);
  assert.equal(
    conflicting.issues.some((issue) => issue.reason === 'conflicting_record'),
    true,
  );
  for (const manifests of [
    [reviewedSeed, { ...reviewedSeed }],
    [reviewedSeed, { ...reviewedSeed, revision: 'rev-2' }],
  ]) {
    const resolved = resolveReviewedRoutingQualityCandidate(
      compileReviewedRoutingQualityManifest(manifests, nowMs),
      {
        canonicalOrigin: reviewedSeed.canonicalOrigin,
        basePath: reviewedSeed.basePath,
        upstreamModelId: reviewedSeed.upstreamModelId,
        task: 'chat',
        benchmark: reviewedBenchmark,
        nowMs,
      },
    );
    assert.equal(resolved.evidence.conflicting, true);
    const gate = evaluateCandidateTierAndLanguage({
      prompt: classifyRoutingPrompt({ text: 'Hello' }),
      evidence: resolved.evidence,
      nowMs,
    });
    assert.equal(gate.allowed, false);
    assert.equal(gate.reason, 'evidence_conflicting');
  }
});

test('reviewed routing quality joins account-bound current benchmark by task and intersects validity', () => {
  const nowMs = 1_000;
  const compiled = compileReviewedRoutingQualityManifest([reviewedSeed], nowMs);
  const resolved = resolveReviewedRoutingQualityCandidate(compiled, {
    canonicalOrigin: reviewedSeed.canonicalOrigin,
    basePath: reviewedSeed.basePath,
    upstreamModelId: reviewedSeed.upstreamModelId,
    task: 'chat',
    benchmark: reviewedBenchmark,
    nowMs,
  });
  assert.equal(resolved.reason, 'ok');
  assert.equal(resolved.entry?.revision, 'rev-1');
  assert.equal(resolved.benchmark?.tier, 'high');
  assert.deepEqual(resolved.evidence, {
    tier: 'high',
    supportedLanguages: ['en', 'ko'],
    verifiedAtMs: 950,
    expiresAtMs: 4_000,
    upstreamModelId: 'zai/glm-4.6',
  });
  const allowed = evaluateCandidateTierAndLanguage({
    prompt: classifyRoutingPrompt({ text: 'Hello' }),
    evidence: resolved.evidence,
    nowMs,
  });
  assert.equal(allowed.allowed, true);

  const emptyResolved = resolveReviewedRoutingQualityCandidate(
    compileReviewedRoutingQualityManifest([], nowMs),
    {
      canonicalOrigin: reviewedSeed.canonicalOrigin,
      basePath: reviewedSeed.basePath,
      upstreamModelId: reviewedSeed.upstreamModelId,
      task: 'chat',
      benchmark: reviewedBenchmark,
      nowMs,
    },
  );
  assert.equal(emptyResolved.reason, 'missing_record');
  assert.equal(
    evaluateCandidateTierAndLanguage({
      prompt: classifyRoutingPrompt({ text: 'Hello' }),
      evidence: emptyResolved.evidence,
      nowMs,
    }).allowed,
    false,
  );

  for (const [label, benchmark, reason] of [
    ['missing benchmark', undefined, 'missing_benchmark'],
    ['wrong task', { ...reviewedBenchmark, task: 'code' }, 'mismatched_benchmark'],
    [
      'expired benchmark',
      { ...reviewedBenchmark, reviewedAtMs: 100, expiresAtMs: 1_000 },
      'expired_benchmark',
    ],
    [
      'future benchmark',
      { ...reviewedBenchmark, reviewedAtMs: 1_001, expiresAtMs: 9_000 },
      'future_benchmark',
    ],
    ['invalid benchmark tier', { ...reviewedBenchmark, tier: 'ultra' }, 'invalid_benchmark'],
  ] as const) {
    const candidate = resolveReviewedRoutingQualityCandidate(compiled, {
      canonicalOrigin: reviewedSeed.canonicalOrigin,
      basePath: reviewedSeed.basePath,
      upstreamModelId: reviewedSeed.upstreamModelId,
      task: 'chat',
      benchmark,
      nowMs,
    });
    assert.equal(candidate.reason, reason, label);
    const gate = evaluateCandidateTierAndLanguage({
      prompt: classifyRoutingPrompt({ text: 'Hello' }),
      evidence: candidate.evidence,
      nowMs,
    });
    assert.equal(gate.allowed, false, label);
  }

  const duplicateBenchmark = resolveReviewedRoutingQualityCandidate(compiled, {
    canonicalOrigin: reviewedSeed.canonicalOrigin,
    basePath: reviewedSeed.basePath,
    upstreamModelId: reviewedSeed.upstreamModelId,
    task: 'chat',
    benchmark: reviewedBenchmark,
    duplicateBenchmark: true,
    nowMs,
  });
  assert.equal(duplicateBenchmark.reason, 'conflicting_benchmark');
  assert.equal(duplicateBenchmark.evidence.conflicting, true);

  const wrongBinding = resolveReviewedRoutingQualityCandidate(compiled, {
    canonicalOrigin: 'https://api.openai.com',
    basePath: '/v1',
    upstreamModelId: reviewedSeed.upstreamModelId,
    task: 'chat',
    benchmark: reviewedBenchmark,
    nowMs,
  });
  assert.equal(wrongBinding.reason, 'missing_record');
});

test('reviewed routing exclusions veto excluded bindings before positive benchmarks for every task and easy prompts', () => {
  const origin = 'https://api.groq.com';
  const basePath = '/openai/v1';
  const upstreamModelId = 'allam-2-7b';
  const nowMs = 1_000;
  const exclusion: ReviewedRoutingExclusionSeed = {
    canonicalOrigin: origin,
    basePath,
    upstreamModelId,
    reason: 'language-mismatch',
    revision: 'rev-1',
    sourceRef: 'reviewed-exclusion-test',
    verifiedAtMs: 900,
    expiresAtMs: 5_000,
  };
  const qualitySeed = {
    canonicalOrigin: origin,
    basePath,
    upstreamModelId,
    revision: 'rev-quality-1',
    supportedLanguages: ['en', 'ko'],
    verifiedAtMs: 900,
    expiresAtMs: 5_000,
    sourceRef: 'reviewed-quality-test',
  } as const;
  const compiled = compileReviewedRoutingQualityManifest([qualitySeed], nowMs);

  for (const [task, promptText] of [
    ['chat', 'Explain how queues work'],
    ['code', 'Implement quicksort in Python'],
    ['vision', 'Describe this image'],
    ['reasoning', 'Reason step by step to prove the result'],
  ] as const) {
    const benchmark = {
      sourceId: 'bench-1',
      revision: 'bench-rev-1',
      task,
      tier: 'high',
      reviewedAtMs: 950,
      expiresAtMs: 4_000,
      status: 'current',
    } as const;
    const resolved = resolveReviewedRoutingQualityCandidate(compiled, {
      canonicalOrigin: origin,
      basePath,
      upstreamModelId,
      task,
      benchmark,
      nowMs,
      exclusions: [exclusion],
    });
    assert.equal(resolved.reason, 'excluded_record', task);
    assert.equal(resolved.exclusion?.reason, 'language-mismatch', task);
    assert.equal(resolved.evidence.tier, 'unknown', task);
    const gate = evaluateCandidateTierAndLanguage({
      prompt: classifyRoutingPrompt({ text: promptText }),
      evidence: resolved.evidence,
      nowMs,
    });
    assert.equal(gate.allowed, false, task);
    assert.equal(gate.reason, 'tier_unknown', task);
  }

  for (const text of ['2+2', 'Hello', '안녕하세요']) {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'easy', text);
    const benchmark = {
      sourceId: 'bench-1',
      revision: 'bench-rev-1',
      task: 'chat',
      tier: 'high',
      reviewedAtMs: 950,
      expiresAtMs: 4_000,
      status: 'current',
    } as const;
    const vetoed = resolveReviewedRoutingQualityCandidate(compiled, {
      canonicalOrigin: origin,
      basePath,
      upstreamModelId,
      task: 'chat',
      benchmark,
      nowMs,
      exclusions: [exclusion],
    });
    assert.equal(vetoed.reason, 'excluded_record', text);
    const denied = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: vetoed.evidence,
      nowMs,
    });
    assert.equal(denied.allowed, false, text);
    assert.equal(denied.reason, 'tier_unknown', text);

    const control = resolveReviewedRoutingQualityCandidate(compiled, {
      canonicalOrigin: origin,
      basePath,
      upstreamModelId,
      task: 'chat',
      benchmark,
      nowMs,
      exclusions: [],
    });
    assert.equal(control.reason, 'ok', text);
    const allowed = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: control.evidence,
      nowMs,
    });
    assert.equal(allowed.allowed, true, text);
  }

  for (const [otherOrigin, otherBasePath, otherModel] of [
    ['https://api.openai.com', '/v1', upstreamModelId],
    [origin, '/v1', upstreamModelId],
    [origin, basePath, 'org/other-model'],
  ] as const) {
    const otherSeed = {
      ...qualitySeed,
      canonicalOrigin: otherOrigin,
      basePath: otherBasePath,
      upstreamModelId: otherModel,
    };
    const otherCompiled = compileReviewedRoutingQualityManifest([otherSeed], nowMs);
    const other = resolveReviewedRoutingQualityCandidate(otherCompiled, {
      canonicalOrigin: otherOrigin,
      basePath: otherBasePath,
      upstreamModelId: otherModel,
      task: 'chat',
      benchmark: {
        sourceId: 'bench-1',
        revision: 'bench-rev-1',
        task: 'chat',
        tier: 'high',
        reviewedAtMs: 950,
        expiresAtMs: 4_000,
        status: 'current',
      },
      nowMs,
      exclusions: [exclusion],
    });
    assert.equal(other.reason, 'ok', `${otherOrigin}:${otherBasePath}:${otherModel}`);
    assert.equal(other.evidence.tier, 'high');
  }

  for (const [label, manifest] of [
    ['future exclusion', [{ ...exclusion, verifiedAtMs: 1_500, expiresAtMs: 5_000 }]],
    ['expired exclusion', [{ ...exclusion, verifiedAtMs: 900, expiresAtMs: 1_000 }]],
  ] as const) {
    const resolved = resolveReviewedRoutingQualityCandidate(compiled, {
      canonicalOrigin: origin,
      basePath,
      upstreamModelId,
      task: 'chat',
      benchmark: {
        sourceId: 'bench-1',
        revision: 'bench-rev-1',
        task: 'chat',
        tier: 'high',
        reviewedAtMs: 950,
        expiresAtMs: 4_000,
        status: 'current',
      },
      nowMs,
      exclusions: manifest,
    });
    assert.equal(resolved.reason, 'ok', label);
    assert.equal(resolved.evidence.tier, 'high', label);
  }

  const defaultActiveNow = 1_798_710_120_000 + 1_000;
  const defaultQualitySeed = {
    ...qualitySeed,
    verifiedAtMs: 1_798_710_120_000,
    expiresAtMs: 1_814_262_120_000,
  };
  const defaultCompiled = compileReviewedRoutingQualityManifest(
    [defaultQualitySeed],
    defaultActiveNow,
  );
  const defaultBenchmark = {
    sourceId: 'bench-1',
    revision: 'bench-rev-1',
    task: 'chat',
    tier: 'high',
    reviewedAtMs: 1_798_710_120_500,
    expiresAtMs: 1_814_262_120_000,
    status: 'current',
  } as const;
  const defaultResolved = resolveReviewedRoutingQualityCandidate(defaultCompiled, {
    canonicalOrigin: origin,
    basePath,
    upstreamModelId,
    task: 'chat',
    benchmark: defaultBenchmark,
    nowMs: defaultActiveNow,
  });
  assert.equal(defaultResolved.reason, 'excluded_record');
  assert.equal(defaultResolved.exclusion?.reason, 'language-mismatch');

  const beforeVerifiedNow = 1_798_710_120_000 - 1;
  const beforeSeed = {
    ...qualitySeed,
    verifiedAtMs: 1_798_710_000_000,
    expiresAtMs: 1_814_262_120_000,
  };
  const beforeCompiled = compileReviewedRoutingQualityManifest([beforeSeed], beforeVerifiedNow);
  const beforeBenchmark = {
    ...defaultBenchmark,
    reviewedAtMs: 1_798_710_000_500,
  };
  const beforeActive = resolveReviewedRoutingQualityCandidate(beforeCompiled, {
    canonicalOrigin: origin,
    basePath,
    upstreamModelId,
    task: 'chat',
    benchmark: beforeBenchmark,
    nowMs: beforeVerifiedNow,
  });
  assert.equal(beforeActive.reason, 'ok');
  assert.equal(beforeActive.evidence.tier, 'high');
});

test('rolling comparator orders by effective benchmark, descending band, headroom, cost, p95 bucket, room, warmth, and ASCII ID', () => {
  const baseRow = emptyJevSelectionRow();
  const rolling = (band: number, latencyBucket: ReturnType<typeof bucketRollingLatency>) => ({
    band,
    latencyBucket,
  });
  const left = {
    id: 'a',
    row: { ...baseRow, bench: 'high' as const },
    rolling: rolling(6, 'le_1s'),
  };
  const right = {
    id: 'z',
    row: { ...baseRow, bench: 'mid' as const },
    rolling: rolling(9, 'le_1s'),
  };
  assert.ok(compareJevSelectionRowsWithRolling(left, right) < 0);

  assert.ok(
    compareJevSelectionRowsWithRolling(
      { id: 'a', row: baseRow, rolling: rolling(7, 'le_1s') },
      { id: 'z', row: baseRow, rolling: rolling(6, 'le_1s') },
    ) < 0,
  );
  assert.ok(
    compareJevSelectionRowsWithRolling(
      { id: 'a', row: { ...baseRow, localLeft: 'high' }, rolling: rolling(6, 'gt_4s') },
      { id: 'z', row: { ...baseRow, localLeft: 'low' }, rolling: rolling(6, 'le_1s') },
    ) < 0,
  );
  assert.ok(
    compareJevSelectionRowsWithRolling(
      { id: 'a', row: { ...baseRow, cost: 'low' }, rolling: rolling(6, 'gt_4s') },
      { id: 'z', row: { ...baseRow, cost: 'high' }, rolling: rolling(6, 'le_1s') },
    ) < 0,
  );
  assert.ok(
    compareJevSelectionRowsWithRolling(
      { id: 'a', row: baseRow, rolling: rolling(6, 'le_2s') },
      { id: 'z', row: baseRow, rolling: rolling(6, 'unknown') },
    ) < 0,
  );
  assert.ok(
    compareJevSelectionRowsWithRolling(
      { id: 'a', row: { ...baseRow, room: 'wide' }, rolling: rolling(6, 'unknown') },
      { id: 'z', row: { ...baseRow, room: 'near' }, rolling: rolling(6, 'unknown') },
    ) < 0,
  );
  assert.ok(
    compareJevSelectionRowsWithRolling(
      { id: 'a', row: { ...baseRow, cacheWarm: 'yes' }, rolling: rolling(6, 'unknown') },
      { id: 'z', row: { ...baseRow, cacheWarm: 'no' }, rolling: rolling(6, 'unknown') },
    ) < 0,
  );
  assert.ok(
    compareJevSelectionRowsWithRolling(
      { id: 'a', row: baseRow, rolling: rolling(6, 'unknown') },
      { id: 'z', row: baseRow, rolling: rolling(6, 'unknown') },
    ) < 0,
  );
  // Stale five-sample reliability/speed buckets no longer break ties before ASCII ID.
  assert.ok(
    compareJevSelectionRowsWithRolling(
      {
        id: 'a',
        row: { ...baseRow, reliability: 'poor', speed: 'slow' },
        rolling: rolling(6, 'unknown'),
      },
      {
        id: 'z',
        row: { ...baseRow, reliability: 'good', speed: 'fast' },
        rolling: rolling(6, 'unknown'),
      },
    ) < 0,
  );
});

for (const text of [
  'Write a loop that updates the score in C#',
  'Write a loop that calculates the score in C',
  'Write a linked list storing a song in C',
  'Write a function that plays a melody in C',
  'Write a script that generates a song in C#',
  'Write a game loop that tracks a high score in C',
  'Write a tool to generate a melody in C#',
]) {
  test(`implementation requests retain the high tier when handling musical data: ${text}`, () => {
    const prompt = classifyRoutingPrompt({ text });
    assert.equal(prompt.task, 'code');
    assert.equal(prompt.complexity, 'complex');
    const mid = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: midEnglish,
      nowMs: 1_000_000,
    });
    assert.equal(mid.requiredTier, 'high');
    assert.equal(mid.allowed, false);
    assert.equal(mid.reason, 'tier_below_required');
    const high = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: { ...midEnglish, tier: 'high' },
      nowMs: 1_000_000,
    });
    assert.equal(high.allowed, true);
  });
}

test('programming targets span the inspected clause without crossing sentence boundaries', {
  timeout: 2000,
}, () => {
  const suffix = ' in Rust';
  const longRequest = 'Write quicksort '.padEnd(4096 - suffix.length, 'x') + suffix;
  assert.equal(classifyRoutingPrompt({ text: longRequest }).task, 'code');
  const repeated = 'write in words '.repeat(274).slice(0, 4096);
  for (let i = 0; i < 100; i++) {
    assert.equal(classifyRoutingPrompt({ text: repeated }).task, 'chat');
  }
  assert.equal(classifyRoutingPrompt({ text: 'Write a poem. What grows in Java?' }).task, 'chat');
});

test('explicit programming and query requests require high tier', () => {
  const now = 1_000_000;
  const prompts = [
    classifyRoutingPrompt({ text: 'Write a Python function to reverse a list' }),
    classifyRoutingPrompt({ text: 'Write a SQL query to select users' }),
    classifyRoutingPrompt({ text: 'Write a Rust struct for a linked list' }),
    classifyRoutingPrompt({ text: 'Explain this Ruby on Rails controller' }),
    classifyRoutingPrompt({ text: 'Write a Go function to sort numbers' }),
    classifyRoutingPrompt({ text: 'Write a Swift class' }),
    classifyRoutingPrompt({ text: 'Write a script in Ruby' }),
    classifyRoutingPrompt({ text: 'Implement a linked list in C' }),
    classifyRoutingPrompt({ text: 'Write quicksort in Rust' }),
    classifyRoutingPrompt({
      text: 'Write quicksort for a list of integers with duplicate values and return the result in ascending order in Rust',
    }),
    classifyRoutingPrompt({
      text: 'Write quicksort for a list of integers with duplicate values, missing entries and negative numbers, preserving every occurrence of each value and returning the result in ascending order using Rust.',
    }),
    classifyRoutingPrompt({ text: 'Write a parser in C' }),
    classifyRoutingPrompt({ text: 'Write quicksort in C.' }),
    classifyRoutingPrompt({ text: 'Write a CLI tool in C using gcc' }),
    classifyRoutingPrompt({ text: 'Implement a hash map in C' }),
    classifyRoutingPrompt({ text: 'Write a parser for chord symbols in C' }),
    classifyRoutingPrompt({ text: 'Write a parser in C#' }),
    classifyRoutingPrompt({ text: 'Write a hash map to store game scores in C' }),
    classifyRoutingPrompt({ text: 'Write a music streaming server in C#' }),
    classifyRoutingPrompt({ text: 'Write a short parser in C' }),
    classifyRoutingPrompt({ text: 'Write a fast audio engine in C#' }),
    classifyRoutingPrompt({ text: 'Write a short CLI tool in C#' }),
    classifyRoutingPrompt({ text: 'Write a short melody in C# and build a player in C' }),
    classifyRoutingPrompt({ text: 'Write a MIDI player in C' }),
    classifyRoutingPrompt({ text: 'Write a music player in C#' }),
    classifyRoutingPrompt({ text: 'Write a song database in C' }),
    classifyRoutingPrompt({ text: 'Write a chord analyzer in C#' }),
    classifyRoutingPrompt({ text: 'Write a parser for a song in C' }),
    classifyRoutingPrompt({ text: 'Write a hash map to store a game score in C' }),
    classifyRoutingPrompt({ text: 'Write a melody in C and build a player in C#' }),
    classifyRoutingPrompt({ text: 'Write a linked list in Java' }),
    classifyRoutingPrompt({ text: 'Write a binary search in Ruby' }),
    classifyRoutingPrompt({ text: 'Build a tokenizer using Go' }),
    classifyRoutingPrompt({ text: 'Create a parser in Swift' }),
    classifyRoutingPrompt({ text: 'Write a file watcher using Bash' }),
    classifyRoutingPrompt({ text: 'Explain this stack trace' }),
  ];
  for (const prompt of prompts) {
    assert.equal(prompt.language, 'en');
    assert.equal(prompt.task, 'code');
    assert.equal(prompt.complexity, 'complex');
    assert.ok(prompt.easyVetoes.includes('code_cue'));
    const midGate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: {
        tier: 'mid',
        supportedLanguages: ['en'],
        verifiedAtMs: now - 10_000,
        expiresAtMs: now + 60_000,
        upstreamModelId: 'org/model',
      },
      nowMs: now,
    });
    assert.equal(midGate.requiredTier, 'high');
    assert.equal(midGate.allowed, false);
    assert.equal(midGate.reason, 'tier_below_required');
    const highGate = evaluateCandidateTierAndLanguage({
      prompt,
      evidence: {
        tier: 'high',
        supportedLanguages: ['en'],
        verifiedAtMs: now - 10_000,
        expiresAtMs: now + 60_000,
        upstreamModelId: 'org/model',
      },
      nowMs: now,
    });
    assert.equal(highGate.allowed, true);
  }
  const question = classifyRoutingPrompt({ text: 'why is the sky blue?' });
  assert.equal(question.complexity, 'standard');
});

test('bounded prompt inspection detects trailing scripts at the cutoff and fails closed above 4096', () => {
  const now = 1_000_000;
  const highEnglishEvidence: RoutingCandidateEvidence = {
    tier: 'high',
    supportedLanguages: ['en'],
    verifiedAtMs: now - 10_000,
    expiresAtMs: now + 60_000,
    upstreamModelId: 'org/model',
  };

  const exactAscii = classifyRoutingPrompt({ text: 'a'.repeat(4096) });
  assert.equal(exactAscii.language, 'en');
  assert.ok(!exactAscii.easyVetoes.includes('truncated'));

  const trailingAtCutoff = classifyRoutingPrompt({ text: `${'a'.repeat(4094)}中文` });
  assert.equal(trailingAtCutoff.language, 'unknown');
  assert.ok(trailingAtCutoff.easyVetoes.includes('unknown_language'));
  assert.ok(!trailingAtCutoff.easyVetoes.includes('truncated'));
  const cutoffGate = evaluateCandidateTierAndLanguage({
    prompt: trailingAtCutoff,
    evidence: highEnglishEvidence,
    nowMs: now,
  });
  assert.equal(cutoffGate.allowed, false);
  assert.equal(cutoffGate.reason, 'language_unknown');

  const trailingOverCutoff = classifyRoutingPrompt({ text: `${'a'.repeat(4096)}中文` });
  assert.equal(trailingOverCutoff.language, 'unknown');
  assert.ok(trailingOverCutoff.easyVetoes.includes('truncated'));
  assert.ok(trailingOverCutoff.easyVetoes.includes('unknown_language'));
  assert.notEqual(trailingOverCutoff.complexity, 'easy');
  const overCutoffGate = evaluateCandidateTierAndLanguage({
    prompt: trailingOverCutoff,
    evidence: highEnglishEvidence,
    nowMs: now,
  });
  assert.equal(overCutoffGate.allowed, false);
  assert.equal(overCutoffGate.reason, 'language_unknown');
});

test('gate rejects missing, empty, malformed, or language-inconsistent requiredLanguages', () => {
  const now = 1_000_000;
  const koreanGreeting = classifyRoutingPrompt({ text: '안녕하세요' });
  const lowEnglishEvidence: RoutingCandidateEvidence = {
    tier: 'low',
    supportedLanguages: ['en'],
    verifiedAtMs: now - 10_000,
    expiresAtMs: now + 60_000,
    upstreamModelId: 'org/model',
  };
  const withRequiredLanguages = (requiredLanguages: unknown): RoutingPromptClassification => ({
    ...koreanGreeting,
    requiredLanguages: requiredLanguages as readonly string[],
  });
  const invalidCases: readonly [string, unknown][] = [
    ['missing/undefined', undefined],
    ['null', null],
    ['empty array', []],
    ['string', 'ko'],
    ['number entry', [123]],
    ['null entry', [null]],
    ['empty entry', ['']],
    ['mixed malformed entry', ['ko', '']],
    ['uppercase entry', ['KO']],
    ['duplicate entry', ['ko', 'ko']],
    ['malformed code', ['ko!']],
  ];
  for (const [label, requiredLanguages] of invalidCases) {
    const gate = evaluateCandidateTierAndLanguage({
      prompt: withRequiredLanguages(requiredLanguages),
      evidence: lowEnglishEvidence,
      nowMs: now,
    });
    assert.equal(gate.allowed, false, label);
    assert.equal(gate.reason, 'required_languages_invalid', label);
    assert.equal(gate.requiredTier, 'high', label);
  }

  const inconsistentEnglishOnly = evaluateCandidateTierAndLanguage({
    prompt: withRequiredLanguages(['en']),
    evidence: lowEnglishEvidence,
    nowMs: now,
  });
  assert.equal(inconsistentEnglishOnly.allowed, false);
  assert.equal(inconsistentEnglishOnly.reason, 'language_coverage_invalid');
  assert.equal(inconsistentEnglishOnly.requiredTier, 'high');

  const inconsistentExtraLanguage = evaluateCandidateTierAndLanguage({
    prompt: withRequiredLanguages(['en', 'fr']),
    evidence: lowEnglishEvidence,
    nowMs: now,
  });
  assert.equal(inconsistentExtraLanguage.allowed, false);
  assert.equal(inconsistentExtraLanguage.reason, 'language_coverage_invalid');
  assert.equal(inconsistentExtraLanguage.requiredTier, 'high');

  const unverifiedKorean = evaluateCandidateTierAndLanguage({
    prompt: withRequiredLanguages(['ko']),
    evidence: lowEnglishEvidence,
    nowMs: now,
  });
  assert.equal(unverifiedKorean.allowed, false);
  assert.equal(unverifiedKorean.reason, 'language_unsupported');

  const verifiedKorean = evaluateCandidateTierAndLanguage({
    prompt: withRequiredLanguages(['ko']),
    evidence: { ...lowEnglishEvidence, supportedLanguages: ['ko'] },
    nowMs: now,
  });
  assert.equal(verifiedKorean.allowed, true);
});

test('rolling reliability uses exact integer numerator for score band and matches BigInt floor through n=20', () => {
  const now = 1_000_000;
  const bandCaseSamples: RollingAttemptSample[] = [
    { at: now - 1_000, outcome: 'ok', durationMs: 100 },
    { at: now - 2_000, outcome: 'ok', durationMs: 100 },
    { at: now - 3_000, outcome: 'ok', durationMs: 100 },
    { at: now - 4_000, outcome: 'ok', durationMs: 100 },
    { at: now - 5_000, outcome: 'other_failure', durationMs: 5000 },
    { at: now - 6_000, outcome: 'other_failure', durationMs: 6000 },
  ];
  const bandCase = summarizeRollingReliability(bandCaseSamples, now);
  assert.equal(bandCase.n, 6);
  assert.equal(bandCase.ok, 4);
  assert.equal(bandCase.otherFailure, 2);
  assert.equal(bandCase.score, 0.4);
  assert.equal(bandCase.band, 4);

  const floorDiv = (dividend: bigint, divisor: bigint): bigint => {
    const quotient = dividend / divisor;
    const remainder = dividend % divisor;
    return remainder < 0n ? quotient - 1n : quotient;
  };
  const otherOutcomes = ['other_failure', 'rate_limited_429', 'server_5xx'] as const;
  for (let n = 0; n <= 20; n++) {
    for (let ok = 0; ok <= n; ok++) {
      for (let timeout = 0; timeout <= n - ok; timeout++) {
        const other = n - ok - timeout;
        const samples: RollingAttemptSample[] = [];
        let stamp = now;
        for (let index = 0; index < ok; index++) {
          samples.push({ at: stamp--, outcome: 'ok', durationMs: 100 });
        }
        for (let index = 0; index < timeout; index++) {
          samples.push({ at: stamp--, outcome: 'timeout', durationMs: 9000 });
        }
        for (let index = 0; index < other; index++) {
          samples.push({
            at: stamp--,
            outcome: otherOutcomes[index % otherOutcomes.length] ?? 'other_failure',
            durationMs: 7000,
          });
        }
        const summary = summarizeRollingReliability(samples, now);
        const numerator = BigInt(ok + 2) - BigInt(2 * timeout + other);
        const denom = BigInt(n + 4);
        const expectedBand = Number(floorDiv(10n * numerator, denom));
        const label = `n=${n} ok=${ok} timeout=${timeout} other=${other}`;
        assert.equal(summary.n, n, label);
        assert.equal(summary.band, expectedBand, label);
        assert.equal(summary.score, Number(numerator) / Number(denom), label);
        assert.equal(summary.status, n === 0 ? 'unknown' : 'known', label);
      }
    }
  }
});
