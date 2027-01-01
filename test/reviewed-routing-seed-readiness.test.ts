import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyRoutingPrompt,
  evaluateCandidateTierAndLanguage,
  type RoutingCandidateGateResult,
  type RoutingPromptClassification,
} from '../src/routing/jev-selection-evidence.ts';
import {
  isReviewedRoutingExcluded,
  normalizeReviewedRoutingExclusions,
  REVIEWED_ROUTING_EXCLUSIONS,
  type ReviewedRoutingExclusionSeed,
  resolveReviewedRoutingExclusion,
} from '../src/routing/reviewed-routing-exclusions.ts';
import {
  compileReviewedRoutingQualityManifest,
  REVIEWED_ROUTING_QUALITY_CATALOG,
  type ReviewedRoutingQualityBenchmark,
  type ReviewedRoutingQualityResolution,
  type ReviewedRoutingQualitySeed,
  type ReviewedRoutingQualityTask,
  resolveReviewedRoutingQualityCandidate,
  validateReviewedRoutingQualityManifest,
} from '../src/routing/reviewed-routing-quality.ts';

const ALPHA_ORIGIN = 'https://alpha.routing.test';
const BETA_ORIGIN = 'https://beta.routing.test';
const TASKS = [
  'chat',
  'code',
  'reasoning',
  'vision',
] as const satisfies readonly ReviewedRoutingQualityTask[];
const LANGUAGES = ['en', 'ko'] as const;
type PromptLanguage = (typeof LANGUAGES)[number];

const CANDIDATE_IDS = [
  'alpha-v1-bilingual',
  'alpha-v2-sibling',
  'deceptive-chat-only-en',
  'duplicate-benchmark',
  'wrong-task-benchmark',
  'narrow-window',
  'unseeded-control',
  'low-tier-high-name',
] as const;
type CandidateId = (typeof CANDIDATE_IDS)[number];

const BINDINGS: Readonly<
  Record<CandidateId, { canonicalOrigin: string; basePath: string; upstreamModelId: string }>
> = {
  'alpha-v1-bilingual': {
    canonicalOrigin: ALPHA_ORIGIN,
    basePath: '/v1',
    upstreamModelId: 'acme/orion-chat',
  },
  'alpha-v2-sibling': {
    canonicalOrigin: ALPHA_ORIGIN,
    basePath: '/v2',
    upstreamModelId: 'acme/orion-chat',
  },
  'deceptive-chat-only-en': {
    canonicalOrigin: ALPHA_ORIGIN,
    basePath: '/v1',
    upstreamModelId: 'acme/korean-ko-code-vision-pro',
  },
  'duplicate-benchmark': {
    canonicalOrigin: BETA_ORIGIN,
    basePath: '/v1',
    upstreamModelId: 'acme/duplicate-bench',
  },
  'wrong-task-benchmark': {
    canonicalOrigin: BETA_ORIGIN,
    basePath: '/v1',
    upstreamModelId: 'acme/wrong-task',
  },
  'narrow-window': {
    canonicalOrigin: BETA_ORIGIN,
    basePath: '/v1',
    upstreamModelId: 'acme/narrow-window',
  },
  'unseeded-control': {
    canonicalOrigin: BETA_ORIGIN,
    basePath: '/v1',
    upstreamModelId: 'acme/orion-chat',
  },
  'low-tier-high-name': {
    canonicalOrigin: BETA_ORIGIN,
    basePath: '/v1',
    upstreamModelId: 'acme/giant-ultra-high-pro',
  },
};

const SEED_START_MS = 10_000;
const SEED_EXPIRES_MS = 20_000;
const LOW_TIER_EXPIRES_MS = 25_000;
const NARROW_BENCH_START_MS = 11_000;
const NARROW_BENCH_EXPIRES_MS = 16_000;
const VETO_VERIFIED_MS = 10_000;
const VETO_EXPIRES_MS = 15_000;

const CLOCKS = {
  beforeValidity: 9_999,
  exactStart: 10_000,
  midValidity: 12_000,
  exactExclusionExpiry: 15_000,
  afterExclusionExpiry: 15_001,
  exactBenchmarkExpiry: 16_000,
  afterBenchmarkExpiry: 16_001,
  exactValidityExpiry: 20_000,
  afterValidityExpiry: 20_001,
} as const;

const SNAPSHOTS = [
  { label: 'beforeValidity', nowMs: CLOCKS.beforeValidity },
  { label: 'exactStart', nowMs: CLOCKS.exactStart },
  { label: 'midValidity', nowMs: CLOCKS.midValidity },
  { label: 'exactExclusionExpiry', nowMs: CLOCKS.exactExclusionExpiry },
  { label: 'afterExclusionExpiry', nowMs: CLOCKS.afterExclusionExpiry },
  { label: 'exactBenchmarkExpiry', nowMs: CLOCKS.exactBenchmarkExpiry },
  { label: 'afterBenchmarkExpiry', nowMs: CLOCKS.afterBenchmarkExpiry },
  { label: 'exactValidityExpiry', nowMs: CLOCKS.exactValidityExpiry },
  { label: 'afterValidityExpiry', nowMs: CLOCKS.afterValidityExpiry },
] as const;
type SnapshotLabel = (typeof SNAPSHOTS)[number]['label'];

const PROMPTS: Readonly<
  Record<ReviewedRoutingQualityTask, Readonly<Record<PromptLanguage, RoutingPromptClassification>>>
> = {
  chat: {
    en: classifyRoutingPrompt({ text: 'Explain how queues work' }),
    ko: classifyRoutingPrompt({ text: '큐가 어떻게 동작하는지 설명해줘' }),
  },
  code: {
    en: classifyRoutingPrompt({ text: 'Implement quicksort in Python' }),
    ko: classifyRoutingPrompt({ text: '파이썬으로 퀵소트 코드를 작성해줘' }),
  },
  reasoning: {
    en: classifyRoutingPrompt({ text: 'Prove that two plus two equals four step by step' }),
    ko: classifyRoutingPrompt({ text: '단계별로 추론해서 이 정리를 증명해줘' }),
  },
  vision: {
    en: classifyRoutingPrompt({ text: 'Describe this chart', hasImages: true }),
    ko: classifyRoutingPrompt({ text: '이 차트를 설명해줘', hasImages: true }),
  },
};

const SEED_BASE = {
  revision: 'seed-readiness-1',
  sourceRef: 'synthetic:o2-readiness-matrix',
  verifiedAtMs: SEED_START_MS,
  expiresAtMs: SEED_EXPIRES_MS,
} as const;

const SYNTHETIC_SEEDS: readonly ReviewedRoutingQualitySeed[] = [
  {
    ...BINDINGS['alpha-v1-bilingual'],
    ...SEED_BASE,
    supportedLanguages: ['en', 'ko'],
  },
  {
    ...BINDINGS['alpha-v2-sibling'],
    ...SEED_BASE,
    supportedLanguages: ['ko'],
  },
  {
    ...BINDINGS['deceptive-chat-only-en'],
    ...SEED_BASE,
    supportedLanguages: ['en'],
  },
  {
    ...BINDINGS['duplicate-benchmark'],
    ...SEED_BASE,
    supportedLanguages: ['en', 'ko'],
  },
  {
    ...BINDINGS['wrong-task-benchmark'],
    ...SEED_BASE,
    supportedLanguages: ['en', 'ko'],
  },
  {
    ...BINDINGS['narrow-window'],
    ...SEED_BASE,
    supportedLanguages: ['en', 'ko'],
  },
  {
    ...BINDINGS['low-tier-high-name'],
    revision: 'seed-readiness-1',
    sourceRef: 'synthetic:o2-readiness-matrix',
    supportedLanguages: ['en', 'ko'],
    verifiedAtMs: SEED_START_MS,
    expiresAtMs: LOW_TIER_EXPIRES_MS,
  },
];

const SYNTHETIC_EXCLUSIONS: readonly ReviewedRoutingExclusionSeed[] = [
  {
    canonicalOrigin: ALPHA_ORIGIN,
    basePath: '/v2',
    upstreamModelId: 'acme/orion-chat',
    reason: 'owner-excluded',
    revision: 'veto-readiness-1',
    sourceRef: 'synthetic:o2-readiness-matrix:veto',
    verifiedAtMs: VETO_VERIFIED_MS,
    expiresAtMs: VETO_EXPIRES_MS,
  },
];

function benchmarkRow(
  task: string,
  reviewedAtMs: number,
  expiresAtMs: number,
  tier: 'low' | 'mid' | 'high',
): ReviewedRoutingQualityBenchmark {
  return {
    sourceId: 'synthetic-bench',
    revision: 'bench-readiness-1',
    task,
    tier,
    reviewedAtMs,
    expiresAtMs,
    status: 'current',
  };
}

function allTaskBenchmarks(
  reviewedAtMs: number,
  expiresAtMs: number,
  tier: 'low' | 'mid' | 'high',
): Record<ReviewedRoutingQualityTask, readonly ReviewedRoutingQualityBenchmark[]> {
  return {
    chat: [benchmarkRow('chat', reviewedAtMs, expiresAtMs, tier)],
    code: [benchmarkRow('code', reviewedAtMs, expiresAtMs, tier)],
    reasoning: [benchmarkRow('reasoning', reviewedAtMs, expiresAtMs, tier)],
    vision: [benchmarkRow('vision', reviewedAtMs, expiresAtMs, tier)],
  };
}

const CURRENT_HIGH_BENCHMARKS = allTaskBenchmarks(SEED_START_MS, SEED_EXPIRES_MS, 'high');
const NARROW_BENCHMARKS = allTaskBenchmarks(NARROW_BENCH_START_MS, NARROW_BENCH_EXPIRES_MS, 'high');
const LOW_BENCHMARKS = allTaskBenchmarks(SEED_START_MS, LOW_TIER_EXPIRES_MS, 'low');
const WRONG_TASK = {
  chat: 'code',
  code: 'vision',
  reasoning: 'chat',
  vision: 'reasoning',
} as const satisfies Record<ReviewedRoutingQualityTask, ReviewedRoutingQualityTask>;

type BenchmarkRowsByTask = Partial<
  Record<ReviewedRoutingQualityTask, readonly ReviewedRoutingQualityBenchmark[]>
>;

const SYNTHETIC_BENCHMARKS: Readonly<Record<CandidateId, BenchmarkRowsByTask>> = {
  'alpha-v1-bilingual': CURRENT_HIGH_BENCHMARKS,
  'alpha-v2-sibling': CURRENT_HIGH_BENCHMARKS,
  'deceptive-chat-only-en': {
    chat: [benchmarkRow('chat', SEED_START_MS, SEED_EXPIRES_MS, 'high')],
  },
  'duplicate-benchmark': {
    chat: [...CURRENT_HIGH_BENCHMARKS.chat, ...CURRENT_HIGH_BENCHMARKS.chat],
    code: [...CURRENT_HIGH_BENCHMARKS.code, ...CURRENT_HIGH_BENCHMARKS.code],
    reasoning: [...CURRENT_HIGH_BENCHMARKS.reasoning, ...CURRENT_HIGH_BENCHMARKS.reasoning],
    vision: [...CURRENT_HIGH_BENCHMARKS.vision, ...CURRENT_HIGH_BENCHMARKS.vision],
  },
  'wrong-task-benchmark': {
    chat: [benchmarkRow(WRONG_TASK.chat, SEED_START_MS, SEED_EXPIRES_MS, 'high')],
    code: [benchmarkRow(WRONG_TASK.code, SEED_START_MS, SEED_EXPIRES_MS, 'high')],
    reasoning: [benchmarkRow(WRONG_TASK.reasoning, SEED_START_MS, SEED_EXPIRES_MS, 'high')],
    vision: [benchmarkRow(WRONG_TASK.vision, SEED_START_MS, SEED_EXPIRES_MS, 'high')],
  },
  'narrow-window': NARROW_BENCHMARKS,
  'unseeded-control': {},
  'low-tier-high-name': LOW_BENCHMARKS,
};

interface SyntheticFixture {
  readonly seeds: readonly ReviewedRoutingQualitySeed[];
  readonly benchmarks: Readonly<Partial<Record<CandidateId, BenchmarkRowsByTask>>>;
  readonly exclusions: readonly ReviewedRoutingExclusionSeed[];
}

const GREEN_FIXTURE: SyntheticFixture = {
  seeds: SYNTHETIC_SEEDS,
  benchmarks: SYNTHETIC_BENCHMARKS,
  exclusions: SYNTHETIC_EXCLUSIONS,
};

interface CandidateOutcome {
  readonly id: CandidateId;
  readonly resolution: ReviewedRoutingQualityResolution;
  readonly gate: RoutingCandidateGateResult;
}

interface PoolEvaluation {
  readonly eligibleIds: readonly CandidateId[];
  readonly gateReasonCounts: Readonly<Record<string, number>>;
  readonly resolutionReasonCounts: Readonly<Record<string, number>>;
  readonly byId: ReadonlyMap<CandidateId, CandidateOutcome>;
}

function evaluatePool(
  fixture: SyntheticFixture,
  nowMs: number,
  task: ReviewedRoutingQualityTask,
  language: PromptLanguage,
): PoolEvaluation {
  const compiledQuality = compileReviewedRoutingQualityManifest(fixture.seeds, nowMs);
  const compiledExclusions = normalizeReviewedRoutingExclusions(fixture.exclusions, nowMs);
  const outcomes: CandidateOutcome[] = [];
  const gateReasonCounts: Record<string, number> = {};
  const resolutionReasonCounts: Record<string, number> = {};
  for (const id of CANDIDATE_IDS) {
    const binding = BINDINGS[id];
    const rows = fixture.benchmarks[id]?.[task] ?? [];
    const benchmark = rows[0];
    const resolution = resolveReviewedRoutingQualityCandidate(compiledQuality, {
      ...binding,
      task,
      nowMs,
      exclusions: fixture.exclusions,
      ...(benchmark === undefined ? {} : { benchmark }),
      ...(rows.length > 1 ? { duplicateBenchmark: true } : {}),
    });
    const gate = evaluateCandidateTierAndLanguage({
      prompt: PROMPTS[task][language],
      evidence: resolution.evidence,
      nowMs,
    });
    outcomes.push({ id, resolution, gate });
    gateReasonCounts[gate.reason] = (gateReasonCounts[gate.reason] ?? 0) + 1;
    resolutionReasonCounts[resolution.reason] =
      (resolutionReasonCounts[resolution.reason] ?? 0) + 1;
    if (resolveReviewedRoutingExclusion(compiledExclusions, binding).excluded) {
      assert.equal(resolution.reason, 'excluded_record', id);
      assert.equal(resolution.evidence.tier, 'unknown', id);
    }
  }
  return {
    eligibleIds: outcomes.filter((outcome) => outcome.gate.allowed).map((outcome) => outcome.id),
    gateReasonCounts,
    resolutionReasonCounts,
    byId: new Map<CandidateId, CandidateOutcome>(
      outcomes.map((outcome): [CandidateId, CandidateOutcome] => [outcome.id, outcome]),
    ),
  };
}

interface TaskExpectation {
  readonly resolution: Readonly<Record<string, number>>;
  readonly en: {
    readonly eligible: readonly CandidateId[];
    readonly gate: Readonly<Record<string, number>>;
  };
  readonly ko: {
    readonly eligible: readonly CandidateId[];
    readonly gate: Readonly<Record<string, number>>;
  };
}

interface SnapshotExpectation {
  readonly chat: TaskExpectation;
  readonly nonchat: TaskExpectation;
}

const EXPECTED_BEFORE_VALIDITY = {
  chat: {
    resolution: { future_record: 7, missing_record: 1 },
    en: { eligible: [], gate: { tier_unknown: 8 } },
    ko: { eligible: [], gate: { tier_unknown: 8 } },
  },
  nonchat: {
    resolution: { future_record: 7, missing_record: 1 },
    en: { eligible: [], gate: { tier_unknown: 8 } },
    ko: { eligible: [], gate: { tier_unknown: 8 } },
  },
} as const satisfies SnapshotExpectation;

const EXPECTED_EXACT_START = {
  chat: {
    resolution: {
      ok: 3,
      excluded_record: 1,
      conflicting_benchmark: 1,
      mismatched_benchmark: 1,
      future_benchmark: 1,
      missing_record: 1,
    },
    en: {
      eligible: ['alpha-v1-bilingual', 'deceptive-chat-only-en'],
      gate: {
        allowed: 2,
        tier_unknown: 2,
        evidence_conflicting: 2,
        verified_at_future: 1,
        tier_below_required: 1,
      },
    },
    ko: {
      eligible: ['alpha-v1-bilingual'],
      gate: {
        allowed: 1,
        tier_unknown: 2,
        language_unsupported: 1,
        evidence_conflicting: 2,
        verified_at_future: 1,
        tier_below_required: 1,
      },
    },
  },
  nonchat: {
    resolution: {
      ok: 2,
      excluded_record: 1,
      missing_benchmark: 1,
      conflicting_benchmark: 1,
      mismatched_benchmark: 1,
      future_benchmark: 1,
      missing_record: 1,
    },
    en: {
      eligible: ['alpha-v1-bilingual'],
      gate: {
        allowed: 1,
        tier_unknown: 3,
        evidence_conflicting: 2,
        verified_at_future: 1,
        tier_below_required: 1,
      },
    },
    ko: {
      eligible: ['alpha-v1-bilingual'],
      gate: {
        allowed: 1,
        tier_unknown: 3,
        evidence_conflicting: 2,
        verified_at_future: 1,
        tier_below_required: 1,
      },
    },
  },
} as const satisfies SnapshotExpectation;

const EXPECTED_MID_VALIDITY = {
  chat: {
    resolution: {
      ok: 4,
      excluded_record: 1,
      conflicting_benchmark: 1,
      mismatched_benchmark: 1,
      missing_record: 1,
    },
    en: {
      eligible: ['alpha-v1-bilingual', 'deceptive-chat-only-en', 'narrow-window'],
      gate: { allowed: 3, tier_unknown: 2, evidence_conflicting: 2, tier_below_required: 1 },
    },
    ko: {
      eligible: ['alpha-v1-bilingual', 'narrow-window'],
      gate: {
        allowed: 2,
        tier_unknown: 2,
        language_unsupported: 1,
        evidence_conflicting: 2,
        tier_below_required: 1,
      },
    },
  },
  nonchat: {
    resolution: {
      ok: 3,
      excluded_record: 1,
      missing_benchmark: 1,
      conflicting_benchmark: 1,
      mismatched_benchmark: 1,
      missing_record: 1,
    },
    en: {
      eligible: ['alpha-v1-bilingual', 'narrow-window'],
      gate: { allowed: 2, tier_unknown: 3, evidence_conflicting: 2, tier_below_required: 1 },
    },
    ko: {
      eligible: ['alpha-v1-bilingual', 'narrow-window'],
      gate: { allowed: 2, tier_unknown: 3, evidence_conflicting: 2, tier_below_required: 1 },
    },
  },
} as const satisfies SnapshotExpectation;

const EXPECTED_EXCLUSION_EXPIRY = {
  chat: {
    resolution: { ok: 5, conflicting_benchmark: 1, mismatched_benchmark: 1, missing_record: 1 },
    en: {
      eligible: ['alpha-v1-bilingual', 'deceptive-chat-only-en', 'narrow-window'],
      gate: {
        allowed: 3,
        language_unsupported: 1,
        evidence_conflicting: 2,
        tier_unknown: 1,
        tier_below_required: 1,
      },
    },
    ko: {
      eligible: ['alpha-v1-bilingual', 'alpha-v2-sibling', 'narrow-window'],
      gate: {
        allowed: 3,
        language_unsupported: 1,
        evidence_conflicting: 2,
        tier_unknown: 1,
        tier_below_required: 1,
      },
    },
  },
  nonchat: {
    resolution: {
      ok: 4,
      missing_benchmark: 1,
      conflicting_benchmark: 1,
      mismatched_benchmark: 1,
      missing_record: 1,
    },
    en: {
      eligible: ['alpha-v1-bilingual', 'narrow-window'],
      gate: {
        allowed: 2,
        language_unsupported: 1,
        tier_unknown: 2,
        evidence_conflicting: 2,
        tier_below_required: 1,
      },
    },
    ko: {
      eligible: ['alpha-v1-bilingual', 'alpha-v2-sibling', 'narrow-window'],
      gate: {
        allowed: 3,
        tier_unknown: 2,
        evidence_conflicting: 2,
        tier_below_required: 1,
      },
    },
  },
} as const satisfies SnapshotExpectation;

const EXPECTED_BENCHMARK_EXPIRY = {
  chat: {
    resolution: {
      ok: 4,
      expired_benchmark: 1,
      conflicting_benchmark: 1,
      mismatched_benchmark: 1,
      missing_record: 1,
    },
    en: {
      eligible: ['alpha-v1-bilingual', 'deceptive-chat-only-en'],
      gate: {
        allowed: 2,
        language_unsupported: 1,
        evidence_conflicting: 2,
        evidence_expired: 1,
        tier_unknown: 1,
        tier_below_required: 1,
      },
    },
    ko: {
      eligible: ['alpha-v1-bilingual', 'alpha-v2-sibling'],
      gate: {
        allowed: 2,
        language_unsupported: 1,
        evidence_conflicting: 2,
        evidence_expired: 1,
        tier_unknown: 1,
        tier_below_required: 1,
      },
    },
  },
  nonchat: {
    resolution: {
      ok: 3,
      missing_benchmark: 1,
      expired_benchmark: 1,
      conflicting_benchmark: 1,
      mismatched_benchmark: 1,
      missing_record: 1,
    },
    en: {
      eligible: ['alpha-v1-bilingual'],
      gate: {
        allowed: 1,
        language_unsupported: 1,
        tier_unknown: 2,
        evidence_conflicting: 2,
        evidence_expired: 1,
        tier_below_required: 1,
      },
    },
    ko: {
      eligible: ['alpha-v1-bilingual', 'alpha-v2-sibling'],
      gate: {
        allowed: 2,
        tier_unknown: 2,
        evidence_conflicting: 2,
        evidence_expired: 1,
        tier_below_required: 1,
      },
    },
  },
} as const satisfies SnapshotExpectation;

const EXPECTED_VALIDITY_EXPIRY = {
  chat: {
    resolution: { expired_record: 6, ok: 1, missing_record: 1 },
    en: { eligible: [], gate: { tier_unknown: 7, tier_below_required: 1 } },
    ko: { eligible: [], gate: { tier_unknown: 7, tier_below_required: 1 } },
  },
  nonchat: {
    resolution: { expired_record: 6, ok: 1, missing_record: 1 },
    en: { eligible: [], gate: { tier_unknown: 7, tier_below_required: 1 } },
    ko: { eligible: [], gate: { tier_unknown: 7, tier_below_required: 1 } },
  },
} as const satisfies SnapshotExpectation;

const EXPECTED: Readonly<Record<SnapshotLabel, SnapshotExpectation>> = {
  beforeValidity: EXPECTED_BEFORE_VALIDITY,
  exactStart: EXPECTED_EXACT_START,
  midValidity: EXPECTED_MID_VALIDITY,
  exactExclusionExpiry: EXPECTED_EXCLUSION_EXPIRY,
  afterExclusionExpiry: EXPECTED_EXCLUSION_EXPIRY,
  exactBenchmarkExpiry: EXPECTED_BENCHMARK_EXPIRY,
  afterBenchmarkExpiry: EXPECTED_BENCHMARK_EXPIRY,
  exactValidityExpiry: EXPECTED_VALIDITY_EXPIRY,
  afterValidityExpiry: EXPECTED_VALIDITY_EXPIRY,
};

test('synthetic matrix stays offline .test-only while shipped catalogs remain empty and exact', () => {
  assert.match(ALPHA_ORIGIN, /^https:\/\/[a-z]+\.routing\.test$/u);
  assert.match(BETA_ORIGIN, /^https:\/\/[a-z]+\.routing\.test$/u);
  for (const binding of Object.values(BINDINGS)) {
    assert.equal(
      binding.canonicalOrigin === ALPHA_ORIGIN || binding.canonicalOrigin === BETA_ORIGIN,
      true,
    );
  }
  for (const task of TASKS) {
    for (const language of LANGUAGES) {
      assert.equal(PROMPTS[task][language].task, task);
      assert.equal(PROMPTS[task][language].language, language);
    }
  }
  assert.equal(
    SYNTHETIC_SEEDS.some((seed) => seed.supportedLanguages.includes('en')),
    true,
  );
  assert.equal(
    SYNTHETIC_SEEDS.some((seed) => seed.supportedLanguages.includes('ko')),
    true,
  );

  assert.equal(Object.isFrozen(REVIEWED_ROUTING_QUALITY_CATALOG), true);
  assert.deepEqual(REVIEWED_ROUTING_QUALITY_CATALOG, []);
  const shippedQuality = validateReviewedRoutingQualityManifest(
    REVIEWED_ROUTING_QUALITY_CATALOG,
    CLOCKS.midValidity,
  );
  assert.equal(shippedQuality.ok, true, JSON.stringify(shippedQuality.issues));
  assert.equal(shippedQuality.compiled.byBinding.size, 0);

  assert.equal(Object.isFrozen(REVIEWED_ROUTING_EXCLUSIONS), true);
  assert.equal(REVIEWED_ROUTING_EXCLUSIONS.length, 1);
  assert.deepEqual(REVIEWED_ROUTING_EXCLUSIONS[0], {
    canonicalOrigin: 'https://api.groq.com',
    basePath: '/openai/v1',
    upstreamModelId: 'allam-2-7b',
    reason: 'language-mismatch',
    revision: '2026-12-31.1',
    sourceRef:
      'owner:55ef43ac;requests:cae72d4d-a644-4b94-8f1a-0b74757bdc53,41f8ac1b-02e2-47b6-9dbf-43e4b5c4fcb5;issue:1320',
    verifiedAtMs: 1_798_710_120_000,
    expiresAtMs: 1_814_262_120_000,
  });
  const productionActiveNow = 1_798_710_120_001;
  assert.equal(
    isReviewedRoutingExcluded({
      canonicalOrigin: 'https://api.groq.com',
      basePath: '/openai/v1',
      upstreamModelId: 'allam-2-7b',
      nowMs: productionActiveNow,
    }),
    true,
  );
  for (const id of CANDIDATE_IDS) {
    assert.equal(
      isReviewedRoutingExcluded({ ...BINDINGS[id], nowMs: productionActiveNow }),
      false,
      id,
    );
  }
});

test('red-first empty positive fixture fails expected sibling, then synthetic injection turns green', () => {
  const expectedMidChatEn = EXPECTED.midValidity.chat.en.eligible;
  const red = evaluatePool(
    { seeds: [], benchmarks: {}, exclusions: SYNTHETIC_EXCLUSIONS },
    CLOCKS.midValidity,
    'chat',
    'en',
  );
  assert.notDeepEqual(red.eligibleIds, expectedMidChatEn);
  assert.deepEqual(red.eligibleIds, []);
  const requiredSibling = red.byId.get('alpha-v1-bilingual');
  assert.equal(requiredSibling?.resolution.reason, 'missing_record');
  assert.equal(requiredSibling?.gate.allowed, false);
  assert.equal(requiredSibling?.gate.reason, 'tier_unknown');

  const green = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'chat', 'en');
  assert.deepEqual(green.eligibleIds, expectedMidChatEn);
  assert.equal(green.byId.get('alpha-v1-bilingual')?.gate.allowed, true);
  assert.deepEqual(REVIEWED_ROUTING_QUALITY_CATALOG, []);
});

test('pool-level synthetic readiness matrix matches exact eligible IDs and reason counts at every clock boundary and task', () => {
  for (const snapshot of SNAPSHOTS) {
    const expectation = EXPECTED[snapshot.label];
    for (const task of TASKS) {
      const category = task === 'chat' ? expectation.chat : expectation.nonchat;
      for (const language of LANGUAGES) {
        const expected = category[language];
        const actual = evaluatePool(GREEN_FIXTURE, snapshot.nowMs, task, language);
        const label = `${snapshot.label}:${task}:${language}`;
        assert.deepEqual(actual.eligibleIds, expected.eligible, label);
        assert.deepEqual(actual.gateReasonCounts, expected.gate, label);
        assert.deepEqual(actual.resolutionReasonCounts, category.resolution, label);
      }
    }
  }
});

test('binding identity stays exact for similar siblings and the unseeded control', () => {
  const siblingA = BINDINGS['alpha-v1-bilingual'];
  const siblingB = BINDINGS['alpha-v2-sibling'];
  const unseeded = BINDINGS['unseeded-control'];
  assert.equal(siblingA.canonicalOrigin, siblingB.canonicalOrigin);
  assert.equal(siblingA.upstreamModelId, siblingB.upstreamModelId);
  assert.notEqual(siblingA.basePath, siblingB.basePath);
  assert.equal(unseeded.upstreamModelId, siblingA.upstreamModelId);
  assert.notEqual(unseeded.canonicalOrigin, siblingA.canonicalOrigin);

  const midKo = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'code', 'ko');
  assert.equal(midKo.byId.get('alpha-v1-bilingual')?.gate.allowed, true);
  assert.equal(midKo.byId.get('alpha-v2-sibling')?.resolution.reason, 'excluded_record');
  assert.equal(midKo.byId.get('alpha-v2-sibling')?.gate.reason, 'tier_unknown');
  assert.equal(midKo.byId.get('unseeded-control')?.resolution.reason, 'missing_record');
  assert.equal(midKo.byId.get('unseeded-control')?.gate.reason, 'tier_unknown');

  const exactStartEn = evaluatePool(GREEN_FIXTURE, CLOCKS.exactStart, 'chat', 'en');
  assert.equal(exactStartEn.byId.get('unseeded-control')?.resolution.reason, 'missing_record');
  assert.equal(exactStartEn.byId.get('unseeded-control')?.gate.reason, 'tier_unknown');
  assert.equal(exactStartEn.byId.get('alpha-v1-bilingual')?.gate.allowed, true);
});

test('veto precedes overlapping positive evidence and the sibling recovers at exact exclusion expiry', () => {
  const midKo = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'reasoning', 'ko');
  const vetoed = midKo.byId.get('alpha-v2-sibling');
  assert.equal(vetoed?.resolution.reason, 'excluded_record');
  assert.equal(vetoed?.resolution.exclusion?.reason, 'owner-excluded');
  assert.equal(vetoed?.resolution.entry, undefined);
  assert.equal(vetoed?.resolution.evidence.tier, 'unknown');
  assert.equal(vetoed?.gate.reason, 'tier_unknown');
  assert.deepEqual(midKo.eligibleIds, ['alpha-v1-bilingual', 'narrow-window']);
  assert.equal(midKo.byId.get('alpha-v1-bilingual')?.gate.allowed, true);

  const atExpiryKo = evaluatePool(GREEN_FIXTURE, CLOCKS.exactExclusionExpiry, 'reasoning', 'ko');
  const recovered = atExpiryKo.byId.get('alpha-v2-sibling');
  assert.equal(recovered?.resolution.reason, 'ok');
  assert.equal(recovered?.gate.allowed, true);
  assert.deepEqual(atExpiryKo.eligibleIds, [
    'alpha-v1-bilingual',
    'alpha-v2-sibling',
    'narrow-window',
  ]);

  const compiledBefore = normalizeReviewedRoutingExclusions(
    SYNTHETIC_EXCLUSIONS,
    CLOCKS.beforeValidity,
  );
  const beforeLookup = resolveReviewedRoutingExclusion(
    compiledBefore,
    BINDINGS['alpha-v2-sibling'],
  );
  assert.equal(beforeLookup.excluded, false);
  assert.equal(beforeLookup.issue, 'future_record');

  const compiledActive = normalizeReviewedRoutingExclusions(
    SYNTHETIC_EXCLUSIONS,
    CLOCKS.midValidity,
  );
  assert.equal(
    resolveReviewedRoutingExclusion(compiledActive, BINDINGS['alpha-v2-sibling']).excluded,
    true,
  );
  assert.equal(
    resolveReviewedRoutingExclusion(compiledActive, BINDINGS['alpha-v1-bilingual']).excluded,
    false,
  );

  const compiledAtExpiry = normalizeReviewedRoutingExclusions(
    SYNTHETIC_EXCLUSIONS,
    CLOCKS.exactExclusionExpiry,
  );
  const expiryLookup = resolveReviewedRoutingExclusion(
    compiledAtExpiry,
    BINDINGS['alpha-v2-sibling'],
  );
  assert.equal(expiryLookup.excluded, false);
  assert.equal(expiryLookup.issue, 'expired_record');
});

test('zero survivors fail closed without relaxing to low tier or the unseeded control', () => {
  for (const nowMs of [CLOCKS.exactValidityExpiry, CLOCKS.afterValidityExpiry]) {
    const chatEn = evaluatePool(GREEN_FIXTURE, nowMs, 'chat', 'en');
    assert.deepEqual(chatEn.eligibleIds, []);
    assert.equal(chatEn.gateReasonCounts.allowed, undefined);
    assert.deepEqual(chatEn.gateReasonCounts, {
      tier_unknown: 7,
      tier_below_required: 1,
    });
    const lowTier = chatEn.byId.get('low-tier-high-name');
    assert.equal(lowTier?.resolution.reason, 'ok');
    assert.equal(lowTier?.resolution.evidence.tier, 'low');
    assert.equal(lowTier?.gate.reason, 'tier_below_required');
    const unseeded = chatEn.byId.get('unseeded-control');
    assert.equal(unseeded?.resolution.reason, 'missing_record');
    assert.equal(unseeded?.gate.reason, 'tier_unknown');

    const codeKo = evaluatePool(GREEN_FIXTURE, nowMs, 'code', 'ko');
    assert.deepEqual(codeKo.eligibleIds, []);
    assert.equal(codeKo.gateReasonCounts.allowed, undefined);
    assert.deepEqual(codeKo.gateReasonCounts, {
      tier_unknown: 7,
      tier_below_required: 1,
    });
  }

  const before = evaluatePool(GREEN_FIXTURE, CLOCKS.beforeValidity, 'vision', 'en');
  assert.deepEqual(before.eligibleIds, []);
  assert.equal(before.gateReasonCounts.allowed, undefined);
  assert.deepEqual(before.gateReasonCounts, { tier_unknown: 8 });
});

test('language and tier are never inferred from model names', () => {
  const midChatEn = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'chat', 'en');
  const midChatKo = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'chat', 'ko');
  const midCodeEn = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'code', 'en');
  const midCodeKo = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'code', 'ko');

  const deceptiveKo = midChatKo.byId.get('deceptive-chat-only-en');
  assert.match(BINDINGS['deceptive-chat-only-en'].upstreamModelId, /korean-ko-code-vision-pro/u);
  assert.deepEqual(deceptiveKo?.resolution.entry?.supportedLanguages, ['en']);
  assert.equal(deceptiveKo?.resolution.reason, 'ok');
  assert.equal(deceptiveKo?.gate.allowed, false);
  assert.equal(deceptiveKo?.gate.reason, 'language_unsupported');

  const deceptiveCode = midCodeEn.byId.get('deceptive-chat-only-en');
  assert.equal(deceptiveCode?.resolution.reason, 'missing_benchmark');
  assert.equal(deceptiveCode?.gate.reason, 'tier_unknown');
  assert.equal(midCodeKo.byId.get('deceptive-chat-only-en')?.gate.reason, 'tier_unknown');
  assert.equal(midChatEn.byId.get('deceptive-chat-only-en')?.gate.allowed, true);

  const lowTier = midChatEn.byId.get('low-tier-high-name');
  assert.match(BINDINGS['low-tier-high-name'].upstreamModelId, /giant-ultra-high-pro/u);
  assert.equal(lowTier?.resolution.reason, 'ok');
  assert.equal(lowTier?.resolution.evidence.tier, 'low');
  assert.equal(lowTier?.gate.effectiveTier, 'low');
  assert.equal(lowTier?.gate.allowed, false);
  assert.equal(lowTier?.gate.reason, 'tier_below_required');
});

test('narrow benchmark windows intersect seed validity across clock boundaries', () => {
  const mid = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'chat', 'en');
  const narrow = mid.byId.get('narrow-window');
  assert.equal(narrow?.resolution.reason, 'ok');
  assert.deepEqual(narrow?.resolution.evidence, {
    tier: 'high',
    supportedLanguages: ['en', 'ko'],
    verifiedAtMs: NARROW_BENCH_START_MS,
    expiresAtMs: NARROW_BENCH_EXPIRES_MS,
    upstreamModelId: 'acme/narrow-window',
  });
  assert.equal(narrow?.gate.allowed, true);

  const exactStart = evaluatePool(GREEN_FIXTURE, CLOCKS.exactStart, 'chat', 'en');
  assert.equal(exactStart.byId.get('narrow-window')?.resolution.reason, 'future_benchmark');
  assert.equal(exactStart.byId.get('narrow-window')?.gate.reason, 'verified_at_future');

  const exactBenchmarkExpiry = evaluatePool(
    GREEN_FIXTURE,
    CLOCKS.exactBenchmarkExpiry,
    'chat',
    'en',
  );
  assert.equal(
    exactBenchmarkExpiry.byId.get('narrow-window')?.resolution.reason,
    'expired_benchmark',
  );
  assert.equal(exactBenchmarkExpiry.byId.get('narrow-window')?.gate.reason, 'evidence_expired');
  const afterBenchmarkExpiry = evaluatePool(
    GREEN_FIXTURE,
    CLOCKS.afterBenchmarkExpiry,
    'chat',
    'en',
  );
  assert.equal(afterBenchmarkExpiry.byId.get('narrow-window')?.gate.reason, 'evidence_expired');

  const afterValidity = evaluatePool(GREEN_FIXTURE, CLOCKS.afterValidityExpiry, 'chat', 'en');
  assert.equal(afterValidity.byId.get('narrow-window')?.resolution.reason, 'expired_record');
  assert.equal(afterValidity.byId.get('narrow-window')?.gate.reason, 'tier_unknown');
});

test('oracle sensitivity: removing the veto or reverting fixture evidence changes the expected pool', () => {
  const expectedMidChatKo = EXPECTED.midValidity.chat.ko.eligible;
  const baseline = evaluatePool(GREEN_FIXTURE, CLOCKS.midValidity, 'chat', 'ko');
  assert.deepEqual(baseline.eligibleIds, expectedMidChatKo);
  assert.deepEqual(baseline.eligibleIds, ['alpha-v1-bilingual', 'narrow-window']);

  const withoutVeto = evaluatePool(
    { ...GREEN_FIXTURE, exclusions: [] },
    CLOCKS.midValidity,
    'chat',
    'ko',
  );
  assert.notDeepEqual(withoutVeto.eligibleIds, expectedMidChatKo);
  assert.deepEqual(withoutVeto.eligibleIds, [
    'alpha-v1-bilingual',
    'alpha-v2-sibling',
    'narrow-window',
  ]);
  assert.equal(withoutVeto.byId.get('alpha-v2-sibling')?.resolution.reason, 'ok');
  assert.equal(withoutVeto.byId.get('alpha-v2-sibling')?.gate.reason, 'allowed');

  const siblingBinding = BINDINGS['alpha-v1-bilingual'];
  const seedsWithoutSibling = SYNTHETIC_SEEDS.filter(
    (seed) =>
      seed.canonicalOrigin !== siblingBinding.canonicalOrigin ||
      seed.basePath !== siblingBinding.basePath ||
      seed.upstreamModelId !== siblingBinding.upstreamModelId,
  );
  const withoutSibling = evaluatePool(
    { ...GREEN_FIXTURE, seeds: seedsWithoutSibling },
    CLOCKS.midValidity,
    'chat',
    'en',
  );
  assert.notDeepEqual(withoutSibling.eligibleIds, EXPECTED.midValidity.chat.en.eligible);
  assert.deepEqual(withoutSibling.eligibleIds, ['deceptive-chat-only-en', 'narrow-window']);
  assert.equal(withoutSibling.byId.get('alpha-v1-bilingual')?.resolution.reason, 'missing_record');
  assert.equal(withoutSibling.byId.get('alpha-v1-bilingual')?.gate.reason, 'tier_unknown');

  const withoutNarrowBenchmark = evaluatePool(
    {
      ...GREEN_FIXTURE,
      benchmarks: { ...SYNTHETIC_BENCHMARKS, 'narrow-window': {} },
    },
    CLOCKS.midValidity,
    'chat',
    'en',
  );
  assert.notDeepEqual(withoutNarrowBenchmark.eligibleIds, EXPECTED.midValidity.chat.en.eligible);
  assert.deepEqual(withoutNarrowBenchmark.eligibleIds, [
    'alpha-v1-bilingual',
    'deceptive-chat-only-en',
  ]);
  assert.equal(
    withoutNarrowBenchmark.byId.get('narrow-window')?.resolution.reason,
    'missing_benchmark',
  );
  assert.equal(withoutNarrowBenchmark.byId.get('narrow-window')?.gate.reason, 'tier_unknown');
});
