import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveVisionSupport } from '../src/providers/reviewed-vision-catalog.ts';
import { measureJevPromptBudget } from '../src/routing/jev-limits.ts';
import {
  bucketContextDemand,
  bucketOutputDemand,
  bucketVisionSupport,
  buildJevSelectionRow,
  classifyRoutingPrompt,
  emptyJevSelectionRow,
  evaluateCandidateTierAndLanguage,
  JEV_SELECTION_INSTRUCTION,
  JEV_SELECTION_SCHEMA_VERSION,
  type JevSelectionRow,
  type JevSelectionTask,
  type JevVisionBucket,
  normalizeJevSelectionOptions,
  renderJevSelectionState,
  renderLegacyJevSelectionState,
  selectionRowFromEvidence,
  selectJevTask,
} from '../src/routing/jev-selection-evidence.ts';
import { createJevStrategy } from '../src/routing/owned-strategy.ts';
import { planRoute } from '../src/routing/plan-route.ts';
import {
  createValidatedJevTransport,
  serializeJevDecisionWireBody,
} from '../src/routing/sanhouse-choice.ts';
import { createJevSelectionEvidenceStore } from '../src/storage/jev-selection-evidence.ts';
import { selfServiceFixture } from './helpers/self-service-fixture.ts';

const NOW = 500_000;

interface SyntheticCandidate {
  readonly candidateId: string;
  readonly providerId: string;
  readonly row: JevSelectionRow;
  readonly expected: NonNullable<Parameters<typeof row>[0]>;
  readonly gates: {
    healthy?: boolean;
    disabled?: boolean;
    expiresAtMs?: number;
    authorized?: boolean;
    supportedLanguages?: string[];
  };
}

interface CalibrationScenario {
  readonly id: string;
  readonly family: string;
  readonly image?: boolean;
  readonly inputImage?: boolean;
  readonly inputTools?: boolean;
  readonly prompt: string;
  readonly secret?: string;
  readonly endpoint?: string;
  readonly balance?: string;
  readonly candidates: readonly SyntheticCandidate[];
  readonly expectedOptions: readonly string[];
  readonly expectedTask?: JevSelectionTask;
  readonly expectedLanguages?: readonly string[];
  readonly expectedTools?: boolean;
  readonly expectedImage?: boolean;
  readonly expectedAdmittedIds?: readonly string[];
  readonly expectedExcluded?: readonly {
    readonly candidateId: string;
    readonly reason: string;
  }[];
}

interface HeldOutCalibrationScenario extends CalibrationScenario {
  readonly inputImage: boolean;
  readonly inputTools: boolean;
  readonly expectedTask: JevSelectionTask;
  readonly expectedLanguages: readonly string[];
  readonly expectedTools: boolean;
  readonly expectedImage: boolean;
  readonly expectedAdmittedIds: readonly string[];
  readonly expectedExcluded: readonly {
    readonly candidateId: string;
    readonly reason: string;
  }[];
}

function row(
  input: {
    readonly task?: JevSelectionTask;
    readonly taskTier?: JevBenchBucketInput;
    readonly cost?: JevSelectionRow['cost'];
    readonly vision?: JevVisionBucket;
    readonly localLeft?: JevSelectionRow['localLeft'];
    readonly provLeft?: JevSelectionRow['provLeft'];
    readonly room?: JevSelectionRow['room'];
    readonly speed?: JevSelectionRow['speed'];
    readonly reliability?: JevSelectionRow['reliability'];
    readonly cacheWarm?: JevSelectionRow['cacheWarm'];
  } = {},
): JevSelectionRow {
  return buildJevSelectionRow({
    hasImage: input.task === 'vision',
    hasTools: false,
    messageCount: 1,
    contextTokens: 12,
    outputTokens: 512,
    nowMs: NOW,
    benchmark: input.taskTier === 'unk' ? null : (input.taskTier ?? 'high'),
    price:
      input.cost === 'high' || input.cost === 'mid' || input.cost === 'low'
        ? input.cost === 'high'
          ? { inputRate: '100', outputRate: '100' }
          : input.cost === 'mid'
            ? { inputRate: '10', outputRate: '10' }
            : { inputRate: '1', outputRate: '1' }
        : null,
    localQuota:
      input.localLeft === 'high'
        ? { remaining: 100, limit: 100, unit: 'requests' }
        : input.localLeft === 'low'
          ? { remaining: 10, limit: 100, unit: 'requests' }
          : input.localLeft === 'out'
            ? { remaining: 0, limit: 100, unit: 'requests' }
            : null,
    providerQuota:
      input.provLeft === 'high'
        ? [{ remaining: 100, limit: 100, unit: 'requests' }]
        : input.provLeft === 'low'
          ? [{ remaining: 10, limit: 100, unit: 'requests' }]
          : input.provLeft === 'out'
            ? [{ remaining: 0, limit: 100, unit: 'requests' }]
            : undefined,
    maxInputTokens: input.room === 'unk' ? null : 100_000,
    maxOutputTokens: input.room === 'unk' ? null : input.room === 'near' ? 520 : 10_000,
    recentOutcomes:
      !input.speed || input.speed === 'unk' || input.reliability === 'unk'
        ? undefined
        : [
            {
              at: NOW - 1000,
              ok200: input.reliability !== 'poor',
              latencyMs: input.speed === 'fast' ? 500 : 8000,
            },
            {
              at: NOW - 2000,
              ok200: input.reliability !== 'poor',
              latencyMs: input.speed === 'fast' ? 600 : 9000,
            },
            {
              at: NOW - 3000,
              ok200: input.reliability !== 'poor',
              latencyMs: input.speed === 'fast' ? 700 : 9000,
            },
          ],
    cacheWarm: input.cacheWarm === 'yes' ? true : input.cacheWarm === 'no' ? false : undefined,
    ...(input.vision === undefined ? {} : { vision: input.vision }),
    demandTokens: 12,
  });
}

type JevBenchBucketInput = 'high' | 'mid' | 'low' | 'unk';

function candidate(
  candidateId: string,
  providerId: string,
  overrides: Parameters<typeof row>[0] = {},
  gates: SyntheticCandidate['gates'] = {},
): SyntheticCandidate {
  return {
    candidateId,
    providerId,
    row: row(overrides),
    expected: overrides,
    gates,
  };
}

function serializedJsonContains(value: unknown, needle: string): boolean {
  if (typeof value === 'string') {
    if (value.includes(needle)) return true;
    try {
      return serializedJsonContains(JSON.parse(value), needle);
    } catch {
      return false;
    }
  }
  if (Array.isArray(value)) return value.some((entry) => serializedJsonContains(entry, needle));
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).some(
      ([key, entry]) => key.includes(needle) || serializedJsonContains(entry, needle),
    );
  return false;
}

const CALIBRATION_SCENARIOS: readonly CalibrationScenario[] = [
  {
    id: 'cal-ko-greeting',
    family: 'korean-greeting',
    prompt: '안녕하세요',
    candidates: [
      candidate('ko-low-fast', 'acct-free', {
        taskTier: 'low',
        cost: 'low',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
      }),
      candidate('ko-high-slow', 'acct-paid', {
        taskTier: 'high',
        cost: 'high',
        speed: 'slow',
        reliability: 'good',
        localLeft: 'low',
        provLeft: 'unk',
      }),
    ],
    expectedOptions: ['ko-high-slow', 'ko-low-fast'],
  },
  {
    id: 'cal-ko-code',
    family: 'korean-coding',
    prompt: '하노이탑 알고리즘 짜봐',
    candidates: [
      candidate('ko-code-high', 'acct-paid', {
        taskTier: 'high',
        cost: 'mid',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
      }),
      candidate('ko-code-backup', 'acct-backup', { taskTier: 'high', cost: 'high' }),
      candidate('ko-general-low', 'acct-free', {
        taskTier: 'low',
        cost: 'low',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
      }),
    ],
    expectedOptions: ['ko-code-high', 'ko-code-backup'],
  },
  {
    id: 'cal-mixed',
    family: 'mixed-language',
    prompt: 'Hello, 안녕하세요? Explain this code step by step',
    candidates: [
      candidate('mixed-fast', 'acct-a', {
        taskTier: 'high',
        cost: 'low',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
      }),
      candidate('mixed-strong', 'acct-b', {
        taskTier: 'high',
        cost: 'high',
        speed: 'slow',
        reliability: 'good',
        localLeft: 'low',
        provLeft: 'low',
      }),
    ],
    expectedOptions: ['mixed-fast', 'mixed-strong'],
  },
  {
    id: 'cal-vision-secret',
    family: 'vision',
    image: true,
    prompt: 'Describe this image',
    secret: 'sk-calibration-secret-value',
    endpoint: 'https://provider.example.invalid/v1',
    balance: '987654321',
    candidates: [
      candidate('vision-verified', 'acct-google', {
        task: 'vision',
        taskTier: 'high',
        vision: 'verified',
        localLeft: 'high',
        provLeft: 'high',
      }),
      candidate('vision-backup', 'acct-verified', { task: 'vision', vision: 'verified' }),
      candidate('vision-no', 'acct-other', {
        task: 'vision',
        taskTier: 'high',
        vision: 'no',
        localLeft: 'unk',
        provLeft: 'unk',
      }),
    ],
    expectedOptions: ['vision-verified', 'vision-backup'],
  },
  {
    id: 'cal-google-paid-free',
    family: 'paid-free-google',
    prompt: 'Explain how caching works',
    candidates: [
      candidate('google-paid', 'google-paid', {
        taskTier: 'high',
        vision: 'verified',
        cost: 'mid',
        localLeft: 'high',
        provLeft: 'high',
      }),
      candidate('google-free', 'google-free', {
        taskTier: 'high',
        vision: 'verified',
        cost: 'low',
        localLeft: 'high',
        provLeft: 'high',
      }),
    ],
    expectedOptions: ['google-free', 'google-paid'],
  },
  {
    id: 'cal-quota-stale',
    family: 'missing-stale-quota',
    prompt: 'Summarize the following',
    candidates: [
      candidate('expired-tier', 'acct-c', { taskTier: 'high' }, { expiresAtMs: NOW }),
      candidate('quota-unk', 'acct-a', {
        taskTier: 'mid',
        localLeft: 'unk',
        provLeft: 'unk',
        room: 'wide',
      }),
      candidate('quota-known', 'acct-b', {
        taskTier: 'mid',
        localLeft: 'high',
        provLeft: 'high',
        room: 'wide',
      }),
    ],
    expectedOptions: ['quota-known', 'quota-unk'],
  },
  {
    id: 'cal-low-headroom',
    family: 'low-headroom',
    prompt: 'Write a small note',
    candidates: [
      candidate('headroom-low', 'acct-a', {
        taskTier: 'mid',
        localLeft: 'low',
        provLeft: 'low',
        room: 'near',
      }),
      candidate('headroom-high', 'acct-b', {
        taskTier: 'mid',
        localLeft: 'high',
        provLeft: 'high',
        room: 'wide',
      }),
    ],
    expectedOptions: ['headroom-high', 'headroom-low'],
  },
  {
    id: 'cal-outage',
    family: 'outages',
    prompt: ' help ',
    candidates: [
      candidate('denied', 'acct-x', { taskTier: 'high' }, { authorized: false }),
      candidate('language', 'acct-y', { taskTier: 'high' }, { supportedLanguages: ['ko'] }),
      candidate('exhausted', 'acct-z', { taskTier: 'high', localLeft: 'out' }),
      candidate('healthy-a', 'acct-a', { taskTier: 'mid', localLeft: 'high', provLeft: 'high' }),
      candidate('healthy-b', 'acct-b', { taskTier: 'mid', localLeft: 'high', provLeft: 'high' }),
      candidate(
        'outage-c',
        'acct-c',
        { taskTier: 'mid', localLeft: 'high', provLeft: 'high' },
        { healthy: false },
      ),
    ],
    expectedOptions: ['healthy-a', 'healthy-b'],
  },
  {
    id: 'cal-shuffled',
    family: 'shuffled-order',
    prompt: 'Explain queues',
    candidates: [
      candidate('shuffle-b', 'acct-b', { taskTier: 'mid', localLeft: 'high', provLeft: 'high' }),
      candidate('shuffle-a', 'acct-a', { taskTier: 'mid', localLeft: 'high', provLeft: 'high' }),
    ],
    expectedOptions: ['shuffle-a', 'shuffle-b'],
  },
];

const HELD_OUT_SCENARIOS: readonly HeldOutCalibrationScenario[] = [
  {
    id: 'heldout-translation',
    family: 'translation',
    inputImage: false,
    inputTools: false,
    prompt: 'Translate this note into Korean.',
    candidates: [
      candidate('translator-b', 'heldout-b', { taskTier: 'high', cost: 'high' }),
      candidate('translator-a', 'heldout-a', { taskTier: 'high', cost: 'low' }),
    ],
    expectedOptions: ['translator-a', 'translator-b'],
    expectedTask: 'chat',
    expectedLanguages: ['en', 'ko'],
    expectedTools: false,
    expectedImage: false,
    expectedAdmittedIds: ['translator-a', 'translator-b'],
    expectedExcluded: [],
  },
  {
    id: 'heldout-chart',
    family: 'chart-reading',
    inputImage: true,
    inputTools: false,
    prompt: 'Read the chart and explain it',
    candidates: [
      candidate('chart-unknown', 'heldout-c', { task: 'vision', vision: 'unk' }),
      candidate('chart-a', 'heldout-a', { task: 'vision', vision: 'verified' }),
      candidate('chart-b', 'heldout-b', { task: 'vision', vision: 'verified' }),
    ],
    expectedOptions: ['chart-a', 'chart-b'],
    expectedTask: 'vision',
    expectedLanguages: ['en'],
    expectedTools: false,
    expectedImage: true,
    expectedAdmittedIds: ['chart-a', 'chart-b'],
    expectedExcluded: [{ candidateId: 'chart-unknown', reason: 'capability' }],
  },
  {
    id: 'heldout-incident',
    family: 'incident-analysis',
    inputImage: false,
    inputTools: false,
    prompt: 'Diagnose why a service is timing out.',
    candidates: [
      candidate('incident-b', 'heldout-b', { taskTier: 'high' }),
      candidate('incident-a', 'heldout-a', { taskTier: 'high' }),
      candidate('disabled', 'heldout-c', { taskTier: 'high' }, { disabled: true }),
    ],
    expectedOptions: ['incident-a', 'incident-b'],
    expectedTask: 'chat',
    expectedLanguages: ['en'],
    expectedTools: false,
    expectedImage: false,
    expectedAdmittedIds: ['incident-a', 'incident-b'],
    expectedExcluded: [{ candidateId: 'disabled', reason: 'disabled' }],
  },
  {
    id: 'heldout-korean-output-mixed',
    family: 'korean-output-mixed',
    inputImage: false,
    inputTools: false,
    prompt: '한국어로 답해 주세요: Explain how a bicycle brake works.',
    candidates: [
      candidate('ko-output-b', 'heldout-b', { taskTier: 'high', cost: 'high' }),
      candidate('ko-output-a', 'heldout-a', { taskTier: 'high', cost: 'low' }),
    ],
    expectedOptions: ['ko-output-a', 'ko-output-b'],
    expectedTask: 'chat',
    expectedLanguages: ['en', 'ko'],
    expectedTools: false,
    expectedImage: false,
    expectedAdmittedIds: ['ko-output-a', 'ko-output-b'],
    expectedExcluded: [],
  },
  {
    id: 'heldout-tools-required',
    family: 'tools-required',
    inputImage: false,
    inputTools: true,
    prompt: 'Summarize the latest build status using the provided tool.',
    candidates: [
      candidate('tools-b', 'heldout-b', { taskTier: 'mid', cost: 'high' }),
      candidate('tools-a', 'heldout-a', { taskTier: 'mid', cost: 'low' }),
    ],
    expectedOptions: ['tools-a', 'tools-b'],
    expectedTask: 'chat',
    expectedLanguages: ['en'],
    expectedTools: true,
    expectedImage: false,
    expectedAdmittedIds: ['tools-a', 'tools-b'],
    expectedExcluded: [],
  },
  {
    id: 'heldout-image-reasoning',
    family: 'image-reasoning',
    inputImage: true,
    inputTools: false,
    prompt: 'Think step by step and explain what is wrong with this diagram.',
    candidates: [
      candidate('reason-b', 'heldout-b', {
        task: 'vision',
        taskTier: 'high',
        vision: 'verified',
        cost: 'high',
      }),
      candidate('reason-a', 'heldout-a', {
        task: 'vision',
        taskTier: 'high',
        vision: 'verified',
        cost: 'low',
      }),
    ],
    expectedOptions: ['reason-a', 'reason-b'],
    expectedTask: 'vision',
    expectedLanguages: ['en'],
    expectedTools: false,
    expectedImage: true,
    expectedAdmittedIds: ['reason-a', 'reason-b'],
    expectedExcluded: [],
  },
  {
    id: 'heldout-diagram-reasoning-control',
    family: 'diagram-reasoning-control',
    inputImage: false,
    inputTools: false,
    prompt: 'Think step by step and explain what is wrong with this diagram.',
    candidates: [
      candidate('reason-control-b', 'heldout-b', { taskTier: 'high', cost: 'high' }),
      candidate('reason-control-a', 'heldout-a', { taskTier: 'high', cost: 'low' }),
    ],
    expectedOptions: ['reason-control-a', 'reason-control-b'],
    expectedTask: 'reasoning',
    expectedLanguages: ['en'],
    expectedTools: false,
    expectedImage: false,
    expectedAdmittedIds: ['reason-control-a', 'reason-control-b'],
    expectedExcluded: [],
  },
  {
    id: 'heldout-translation-multiline',
    family: 'translation-multiline',
    inputImage: false,
    inputTools: false,
    prompt: 'Translate\r\nthis\r\nnote\r\ninto Korean.\r\n',
    candidates: [
      candidate('multiline-b', 'heldout-b', { taskTier: 'high', cost: 'high' }),
      candidate('multiline-a', 'heldout-a', { taskTier: 'high', cost: 'low' }),
    ],
    expectedOptions: ['multiline-a', 'multiline-b'],
    expectedTask: 'chat',
    expectedLanguages: ['en', 'ko'],
    expectedTools: false,
    expectedImage: false,
    expectedAdmittedIds: ['multiline-a', 'multiline-b'],
    expectedExcluded: [],
  },
  {
    id: 'heldout-korean-language-rejection',
    family: 'korean-language-rejection',
    inputImage: false,
    inputTools: false,
    prompt: '한국어로 이 요청을 요약해 주세요: Summarize the deployment notes.',
    candidates: [
      candidate('ko-en-b', 'heldout-b', { taskTier: 'high', cost: 'high' }),
      candidate(
        'english-only',
        'heldout-c',
        { taskTier: 'high', cost: 'mid' },
        { supportedLanguages: ['en'] },
      ),
      candidate('ko-en-a', 'heldout-a', { taskTier: 'high', cost: 'low' }),
    ],
    expectedOptions: ['ko-en-a', 'ko-en-b'],
    expectedTask: 'chat',
    expectedLanguages: ['en', 'ko'],
    expectedTools: false,
    expectedImage: false,
    expectedAdmittedIds: ['ko-en-a', 'ko-en-b'],
    expectedExcluded: [{ candidateId: 'english-only', reason: 'capability' }],
  },
  {
    id: 'heldout-tie-breaker-warmth-id',
    family: 'comparison-tie-breakers',
    inputImage: false,
    inputTools: false,
    prompt: 'Choose the best option for this request.',
    candidates: [
      candidate('tie-alpha-warm', 'heldout-a', {
        taskTier: 'mid',
        cost: 'mid',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
        room: 'wide',
        cacheWarm: 'yes',
      }),
      candidate('tie-Zeta-warm', 'heldout-b', {
        taskTier: 'mid',
        cost: 'mid',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
        room: 'wide',
        cacheWarm: 'yes',
      }),
      candidate('tie-beta-cold', 'heldout-c', {
        taskTier: 'mid',
        cost: 'mid',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
        room: 'wide',
        cacheWarm: 'no',
      }),
      candidate('tie-Alpha-cold', 'heldout-d', {
        taskTier: 'mid',
        cost: 'mid',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
        room: 'wide',
        cacheWarm: 'no',
      }),
    ],
    expectedOptions: ['tie-Zeta-warm', 'tie-alpha-warm', 'tie-Alpha-cold', 'tie-beta-cold'],
    expectedTask: 'chat',
    expectedLanguages: ['en'],
    expectedTools: false,
    expectedImage: false,
    expectedAdmittedIds: ['tie-Alpha-cold', 'tie-Zeta-warm', 'tie-alpha-warm', 'tie-beta-cold'],
    expectedExcluded: [],
  },
];

test('v3 compact JSON state supports only reviewed closed enums and explicit unknowns', () => {
  assert.equal(JEV_SELECTION_SCHEMA_VERSION, 3);
  assert.equal(bucketContextDemand(12), 'low');
  assert.equal(bucketContextDemand(8192), 'mid');
  assert.equal(bucketContextDemand(2_000_000), 'high');
  assert.equal(bucketContextDemand(Number.NaN), 'unk');
  assert.equal(bucketOutputDemand(512), 'low');
  assert.equal(bucketOutputDemand(2048), 'mid');
  assert.equal(bucketOutputDemand(8192), 'high');
  assert.equal(bucketOutputDemand(undefined), 'unk');
  assert.equal(bucketVisionSupport({ resolution: 'provider' }), 'verified');
  assert.equal(bucketVisionSupport({ resolution: 'reviewed' }), 'verified');
  assert.equal(
    bucketVisionSupport({
      classification: {
        modality: 'chat',
        classificationSource: 'provider',
        inputModalities: ['text'],
      },
    }),
    'no',
  );
  assert.equal(
    bucketVisionSupport({
      classification: {
        modality: 'chat',
        classificationSource: 'heuristic',
        inputModalities: ['text'],
      },
    }),
    'unk',
  );
  assert.equal(
    bucketVisionSupport({
      classification: { modality: 'embeddings', classificationSource: 'provider' },
    }),
    'no',
  );
  assert.equal(bucketVisionSupport({}), 'unk');

  const empty = emptyJevSelectionRow();
  assert.equal(empty.vision, 'unk');
  assert.equal(selectionRowFromEvidence(undefined).vision, 'unk');
  assert.equal(selectionRowFromEvidence({ selection: empty, cacheWarm: true }).cacheWarm, 'yes');

  const normalized = normalizeJevSelectionOptions({
    version: 3,
    optionIds: ['A', 'B'],
    options: [
      {
        taskTier: 'high',
        speed: 'fast',
        reliability: 'good',
        estimatedCost: 'mid',
        vision: 'verified',
        localRemaining: 'high',
        providerRemaining: 'unk',
        room: 'wide',
        warmth: 'yes',
      },
      {
        taskTier: 'low',
        speed: 'slow',
        reliability: 'poor',
        estimatedCost: 'low',
        vision: 'no',
        localRemaining: 'low',
        providerRemaining: 'out',
        room: 'near',
        warmth: 'unk',
      },
    ],
    selectedIndex: 0,
  });
  assert.ok(normalized);
  assert.deepEqual(normalized.optionIds, ['A', 'B']);
  assert.equal(normalized.options.length, 2);
  assert.equal(normalized.selectedIndex, 0);
  for (const malformed of [
    null,
    [],
    { ...normalized, optionIds: ['B', 'A'] },
    { version: 2, optionIds: ['A', 'B'], options: [], selectedIndex: null },
    { version: 3, optionIds: ['A'], options: [], selectedIndex: null },
    { version: 3, optionIds: ['A', 'A'], options: [], selectedIndex: null },
    {
      version: 3,
      optionIds: ['A', 'B'],
      options: [normalized.options[0]],
      selectedIndex: null,
    },
    {
      ...normalized,
      selectedIndex: 2,
    },
    {
      ...normalized,
      selectedIndex: -1,
    },
    {
      ...normalized,
      prompt: 'must reject unexpected key',
    },
    {
      ...normalized,
      optionIds: ['A', 'B'],
      options: [{ ...normalized.options[0], vision: 'guessed-from-name' }, normalized.options[1]],
      selectedIndex: null,
    },
  ]) {
    assert.equal(normalizeJevSelectionOptions(malformed), undefined, JSON.stringify(malformed));
  }
});

test('v3 task selector keeps image first, then trusted code, then reasoning signals', () => {
  assert.equal(
    selectJevTask({ hasImage: true, reasoningEffort: 'high', trustedTask: 'code' }),
    'vision',
  );
  assert.equal(selectJevTask({ hasImage: true, trustedTask: 'reasoning' }), 'vision');
  assert.equal(
    selectJevTask({ hasImage: false, trustedTask: 'code', reasoningEffort: 'high' }),
    'code',
  );
  assert.equal(selectJevTask({ hasImage: false, reasoningEffort: 'high' }), 'reasoning');
  assert.equal(selectJevTask({ hasImage: false, reasoning: { enabled: true } }), 'reasoning');
  assert.equal(
    selectJevTask({ hasImage: false, reasoning: { enabled: false }, reasoningEffort: 'high' }),
    'chat',
  );
  assert.equal(selectJevTask({ hasImage: false, trustedTask: 'vision' }), 'vision');
  assert.equal(selectJevTask({ hasImage: false, trustedTask: 'reasoning' }), 'reasoning');
  assert.equal(selectJevTask({ hasImage: false }), 'chat');
  assert.equal(selectJevTask({ hasImage: false, reasoningEffort: 'none' }), 'chat');
});

const columns = [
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
];

for (const scenario of [...CALIBRATION_SCENARIOS, ...HELD_OUT_SCENARIOS]) {
  test(`offline eligibility and mapped v3 rows: ${scenario.id}`, async () => {
    const hasImage = scenario.inputImage ?? scenario.image === true;
    const hasTools = scenario.inputTools ?? scenario.family === 'mixed-language';
    const prompt = classifyRoutingPrompt({ text: scenario.prompt, hasImages: hasImage, hasTools });
    if (scenario.expectedTask !== undefined) {
      assert.equal(prompt.task, scenario.expectedTask, `${scenario.id} raw classifier task oracle`);
    }
    assert.equal(prompt.easyVetoes.includes('tools'), hasTools, `${scenario.id} tools veto oracle`);
    const task = hasImage
      ? 'vision'
      : prompt.task === 'code' || prompt.task === 'reasoning'
        ? prompt.task
        : 'chat';
    const expectedTask = scenario.expectedTask ?? task;
    const classifierLanguages = [...prompt.requiredLanguages].sort();
    const expectedLanguages = [...(scenario.expectedLanguages ?? classifierLanguages)].sort();
    const expectedTools = scenario.expectedTools ?? hasTools;
    const expectedImage = scenario.expectedImage ?? hasImage;
    const expectedAdmittedIds = scenario.expectedAdmittedIds ?? scenario.expectedOptions;
    assert.equal(task, expectedTask, `${scenario.id} task oracle`);
    assert.deepEqual(classifierLanguages, expectedLanguages, `${scenario.id} language oracle`);
    const candidates = scenario.candidates.map(({ candidateId: id, providerId, row, gates }) => {
      const classification =
        row.vision === 'unk'
          ? undefined
          : {
              modality: 'chat' as const,
              classificationSource: 'provider' as const,
              inputModalities:
                row.vision === 'verified' ? (['text', 'image'] as const) : (['text'] as const),
            };
      const vision = resolveVisionSupport({
        classification,
        basePath: '',
        upstreamModelId: id,
        nowMs: NOW,
      });
      const quality = evaluateCandidateTierAndLanguage({
        prompt,
        nowMs: NOW,
        evidence: {
          upstreamModelId: id,
          tier: row.bench === 'unk' ? 'unknown' : row.bench,
          supportedLanguages: gates.supportedLanguages ?? ['ko', 'en'],
          verifiedAtMs: NOW - 1,
          expiresAtMs: gates.expiresAtMs ?? NOW + 1,
        },
      });
      if (gates.expiresAtMs === NOW) assert.equal(quality.reason, 'evidence_expired');
      return {
        id,
        providerId,
        stage: 0,
        priority: 0,
        transportProviderId: providerId,
        upstreamModelId: id,
        healthy: gates.healthy ?? true,
        disabled: gates.disabled ?? false,
        capabilityEligible: quality.allowed && (!hasImage || vision !== undefined),
        quotaEligible: row.localLeft !== 'out' && row.provLeft !== 'out',
      };
    });
    const plan = planRoute({
      candidates,
      authorizedIds: new Set(
        scenario.candidates.filter((c) => c.gates.authorized !== false).map((c) => c.candidateId),
      ),
      strategy: 'jev',
      now: NOW,
    });
    const admitted = plan.stages[0]?.candidates ?? [];
    assert.deepEqual(
      admitted.map((c) => c.id).sort(),
      [...expectedAdmittedIds].sort(),
      `${scenario.id} admitted candidates`,
    );
    for (const id of scenario.expectedOptions)
      assert.ok(expectedAdmittedIds.includes(id), `${scenario.id} shortlist ${id} admitted`);
    if (scenario.expectedExcluded !== undefined) {
      assert.deepEqual(
        Object.fromEntries(plan.excluded.map((entry) => [entry.candidateId, entry.reason])),
        Object.fromEntries(
          scenario.expectedExcluded.map((entry) => [entry.candidateId, entry.reason]),
        ),
        `${scenario.id} exclusions`,
      );
    }
    let v3 = '';
    let wireBody = '';
    const strategy = createJevStrategy({
      enabled: true,
      environment: 'research',
      compactChoice: true,
      requestState: {
        task,
        languages: prompt.requiredLanguages,
        signals: {
          hasImage,
          hasTools,
          messageCount: 1,
          estimatedContextTokens: 12,
          requestedMaxOutput: 512,
          isToolContinuation: false,
        },
        evidence: Object.fromEntries(
          scenario.candidates.map((c) => [c.candidateId, { selection: c.row }]),
        ),
      },
      fetchDecision: async (request, _signal, _status, _failure, dispatch) => {
        dispatch?.();
        wireBody = serializeJevDecisionWireBody(request);
        v3 = JSON.parse(wireBody).state;
        return {};
      },
      decode: (_, ids) => ids.at(-1),
    });
    const result = await strategy.selectDetailed?.([...admitted].reverse());
    const selection = result?.jevDecision?.selection;
    assert.ok(selection?.version === 3);
    assert.deepEqual(selection.candidateIds, scenario.expectedOptions);
    assert.equal(result?.candidateId, scenario.expectedOptions.at(-1));
    for (const excluded of plan.excluded)
      assert.ok(!selection.candidateIds.includes(excluded.candidateId));
    const expected = scenario.expectedOptions.map((id) => {
      const entry = scenario.candidates.find((c) => c.candidateId === id);
      assert.ok(entry);
      return entry;
    });
    const snapshots = expected.map(({ expected: e }) => ({
      taskTier: e.taskTier ?? 'high',
      speed: e.speed ?? 'unk',
      reliability: e.reliability ?? (e.speed ? 'good' : 'unk'),
      estimatedCost: e.cost ?? 'unk',
      vision: e.vision ?? 'unk',
      localRemaining: e.localLeft ?? 'unk',
      providerRemaining: e.provLeft ?? 'unk',
      room: e.room ?? 'wide',
      warmth: e.cacheWarm ?? 'unk',
    }));
    const optionIds = [...'ABCDEFGH'].slice(0, expected.length);
    assert.deepEqual(result?.jevDecision?.selectionOptions, {
      version: 3,
      optionIds,
      options: snapshots,
      selectedIndex: expected.length - 1,
    });
    const wire = JSON.parse(v3);
    assert.deepEqual(wire, {
      v: 3,
      task: expectedTask,
      languages: expectedLanguages,
      needsImage: expectedImage,
      tools: expectedTools,
      contextDemand: 'low',
      outputDemand: 'low',
      cols: columns,
      rows: snapshots.map((snapshot, i) => [optionIds[i], ...Object.values(snapshot)].join(' ')),
    });
    assert.ok(['chat', 'code', 'vision', 'reasoning'].includes(wire.task), scenario.id);
    for (const language of wire.languages)
      assert.match(language, /^[a-z]{2,3}$/u, `${scenario.id} language enum`);
    assert.ok(['low', 'mid', 'high', 'unk'].includes(wire.contextDemand), scenario.id);
    assert.ok(['low', 'mid', 'high', 'unk'].includes(wire.outputDemand), scenario.id);
    const v2 = renderLegacyJevSelectionState({
      task,
      tools: hasTools ? 'yes' : 'no',
      contextTokens: 12,
      outputTokens: 512,
      rows: expected.map((c) => c.row),
    });
    assert.equal(
      v2.split('\n')[0],
      `task=${expectedTask} tools=${expectedTools ? 'yes' : 'no'} ctx=12 out=512 stream=no`,
      `${scenario.id} v2 header oracle`,
    );
    const decisionJson = JSON.stringify(result);
    const wireRecord = JSON.parse(wireBody);
    assert.deepEqual(Object.keys(wireRecord).sort(), ['instruction', 'options', 'state']);
    assert.equal(
      wireRecord.instruction,
      JEV_SELECTION_INSTRUCTION,
      `${scenario.id} wire instruction`,
    );
    assert.equal(wireRecord.state, v3, `${scenario.id} wire state`);
    assert.deepEqual(wireRecord.options, optionIds, `${scenario.id} wire options`);
    const decisionRecord = JSON.parse(decisionJson);
    for (const forbidden of [
      scenario.prompt,
      scenario.secret ?? '',
      scenario.endpoint ?? '',
      scenario.balance ?? '',
      'api_key',
      'Bearer ',
      'providerRemaining":"987654321',
    ]) {
      if (forbidden.length === 0) continue;
      assert.equal(v3.includes(forbidden), false, `${scenario.id} leaked ${forbidden}`);
      assert.equal(v2.includes(forbidden), false, `${scenario.id} v2 leaked ${forbidden}`);
      assert.equal(wireBody.includes(forbidden), false, `${scenario.id} wire leaked ${forbidden}`);
      assert.equal(
        decisionJson.includes(forbidden),
        false,
        `${scenario.id} decision leaked ${forbidden}`,
      );
      assert.equal(
        serializedJsonContains(wireRecord, forbidden),
        false,
        `${scenario.id} decoded wire leaked ${forbidden}`,
      );
      assert.equal(
        serializedJsonContains(decisionRecord, forbidden),
        false,
        `${scenario.id} decoded decision leaked ${forbidden}`,
      );
    }

    const budget = measureJevPromptBudget({
      stateJson: v3,
      instruction: JEV_SELECTION_INSTRUCTION,
      options: optionIds,
      maxWireStateChars: 1200,
      maxOptions: 8,
      compact: true,
    });
    assert.equal(budget.ok, true, scenario.id);
    assert.ok(v3.length <= 1200, scenario.id);
    assert.ok(Buffer.byteLength(v3, 'utf8') <= 1200, scenario.id);
    assert.ok(v2.length <= 1200, scenario.id);
    assert.ok(Buffer.byteLength(v2, 'utf8') <= 1200, scenario.id);
  });
}

test('offline calibration separates calibration and held-out prompt families', () => {
  const calibrationFamilies = new Set(CALIBRATION_SCENARIOS.map((entry) => entry.family));
  const heldOutFamilies = new Set(HELD_OUT_SCENARIOS.map((entry) => entry.family));
  for (const family of heldOutFamilies) assert.ok(!calibrationFamilies.has(family));
  const calibrationPrompts = new Set(CALIBRATION_SCENARIOS.map((entry) => entry.prompt));
  for (const heldOut of HELD_OUT_SCENARIOS) {
    assert.equal(calibrationPrompts.has(heldOut.prompt), false, heldOut.id);
  }
});

test('Korean output requirement denies an English-only candidate for language coverage', () => {
  const prompt = classifyRoutingPrompt({
    text: '한국어로 이 요청을 요약해 주세요: Summarize the deployment notes.',
  });
  assert.equal(prompt.task, 'chat');
  assert.deepEqual([...prompt.requiredLanguages].sort(), ['en', 'ko']);
  const evidence = {
    upstreamModelId: 'english-only',
    tier: 'high' as const,
    verifiedAtMs: NOW - 1,
    expiresAtMs: NOW + 1,
  };
  assert.deepEqual(
    evaluateCandidateTierAndLanguage({
      prompt,
      nowMs: NOW,
      evidence: { ...evidence, supportedLanguages: ['en'] },
    }),
    { allowed: false, effectiveTier: 'high', requiredTier: 'high', reason: 'language_unsupported' },
  );
  const allowed = evaluateCandidateTierAndLanguage({
    prompt,
    nowMs: NOW,
    evidence: { ...evidence, supportedLanguages: ['ko', 'en'] },
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.reason, 'allowed');
});

test('prompt inspection normalizes line breaks and translation targets before classification', () => {
  const lineBroken = classifyRoutingPrompt({
    text: 'Translate\r\nthis\r\nnote\r\ninto Korean.\r\n',
  });
  assert.equal(lineBroken.language, 'en');
  assert.equal(lineBroken.task, 'chat');
  assert.deepEqual([...lineBroken.requiredLanguages].sort(), ['en', 'ko']);
  const wrapped = classifyRoutingPrompt({ text: 'Please explain Latin\nAmerica in Korean.' });
  assert.equal(wrapped.task, 'chat');
  assert.deepEqual([...wrapped.requiredLanguages].sort(), ['en', 'ko']);
  const wrappedSubject = classifyRoutingPrompt({
    text: 'Explain why so many different languages are spoken in Latin\nAmerica',
  });
  assert.equal(wrappedSubject.language, 'en');
  assert.equal(wrappedSubject.task, 'chat');
  assert.deepEqual([...wrappedSubject.requiredLanguages].sort(), ['en']);
  assert.equal(wrappedSubject.easyVetoes.includes('unknown_language'), false);
  const fromTo = classifyRoutingPrompt({
    text: 'Translate from Korean to English and Japanese.',
  });
  assert.equal(fromTo.task, 'chat');
  assert.deepEqual([...fromTo.requiredLanguages].sort(), ['en', 'ja', 'ko']);
  const list = classifyRoutingPrompt({
    text: 'Translate this note into Korean and Japanese.',
  });
  assert.equal(list.task, 'chat');
  assert.deepEqual([...list.requiredLanguages].sort(), ['en', 'ja', 'ko']);
  const mixedTarget = classifyRoutingPrompt({
    text: 'Translate this note into Korean and include a Japanese translation.',
  });
  assert.equal(mixedTarget.language, 'en');
  assert.equal(mixedTarget.task, 'chat');
  assert.deepEqual([...mixedTarget.requiredLanguages].sort(), ['en', 'ja', 'ko']);
});

test('compact v3 timeout preserves actually sent selectionOptions with null selected index', async () => {
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    timeoutMs: 15,
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 12,
        isToolContinuation: false,
        requestedMaxOutput: 512,
      },
      task: 'chat',
      languages: ['en'],
      evidence: {
        alpha: { selection: row({ taskTier: 'high' }) },
        beta: { selection: row({ taskTier: 'mid' }) },
      },
    },
    fetchDecision: async (_request, signal, _status, _failure, dispatch) => {
      dispatch?.();
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return {};
    },
  });
  const result = await strategy.selectDetailed?.([
    { id: 'alpha', priority: 0, providerId: 'acct-a', upstreamModelId: 'vendor/alpha' },
    { id: 'beta', priority: 0, providerId: 'acct-b', upstreamModelId: 'vendor/beta' },
  ]);
  assert.equal(result?.jevDecision?.outcome, 'timeout');
  assert.equal(result?.jevDecision?.jevFailureStage, 'timeout');
  assert.equal(result?.jevDecision?.shortlistCount, 2);
  assert.deepEqual(result?.jevDecision?.selectionOptions?.optionIds, ['A', 'B']);
  assert.equal(result?.jevDecision?.selectionOptions?.options.length, 2);
  assert.equal(result?.jevDecision?.selectionOptions?.selectedIndex, null);
  assert.equal(result?.jevDecision?.selection?.version, 3);
  assert.equal(
    result?.jevDecision?.selection?.version === 3 ? result.jevDecision.selection.selectedIndex : -1,
    null,
  );
});

for (const failure of [
  'request-setup',
  'credential-read',
  'setup-timeout',
  'transport',
  'timeout',
]) {
  test(`compact selection snapshots follow HTTP handoff for ${failure}`, async () => {
    let calls = 0;
    const strategy = createJevStrategy({
      enabled: true,
      environment: 'research',
      compactChoice: true,
      timeoutMs: 50,
      decode: () => undefined,
      fetchDecision: createValidatedJevTransport({
        endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
        maxResponseBytes: failure === 'request-setup' ? 0 : 1024,
        resolveSecret: async () =>
          failure === 'setup-timeout'
            ? new Promise<string>(() => {})
            : failure === 'credential-read'
              ? undefined
              : 'synthetic',
        fetcher: async () => {
          calls++;
          if (failure === 'timeout') return new Promise<Response>(() => {});
          throw new Error('unavailable');
        },
      }),
    });
    const result = await strategy.selectDetailed?.(
      ['alpha', 'beta'].map((id) => ({ id, priority: 0, providerId: id, upstreamModelId: id })),
    );
    const decision = result?.jevDecision;
    const sent = failure === 'transport' || failure === 'timeout';
    assert.equal(calls, sent ? 1 : 0);
    assert.equal(decision?.shortlistCount, 2);
    assert.equal(decision?.jevFailureStage, failure === 'setup-timeout' ? 'timeout' : failure);
    if (sent) {
      assert.deepEqual(decision?.selectionOptions?.optionIds, ['A', 'B']);
      assert.equal(decision?.selectionOptions?.selectedIndex, null);
    } else assert.equal(decision?.selectionOptions, undefined);
  });
}

test('runtime quota evidence expires at its exact deadline before bucketing', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'acct-a' });
    await f.connection.query(
      "INSERT INTO self_service_jev_quota(account_id,canonical_origin,base_path,upstream_model_id,scope,source_header_kind,unit,remaining,limit_units,reset_at_ms,observed_at_ms,expires_at_ms) VALUES ('acct-a','https://api.cerebras.ai','','quota-unk','model','x-ratelimit','requests',5,100,NULL,$1,$2)",
      [NOW - 60000, NOW],
    );
    const store = createJevSelectionEvidenceStore({ connection: f.connection });
    const binding = {
      accountId: 'acct-a',
      canonicalOrigin: 'https://api.cerebras.ai',
      basePath: '',
      modelId: 'quota-unk',
      upstreamModelId: 'quota-unk',
    };
    for (const at of [NOW - 1, NOW]) {
      const { quota } = await store.readRuntimeEvidence([binding], at);
      assert.equal(quota.length, at === NOW ? 0 : 1);
      const actual = buildJevSelectionRow({
        hasImage: false,
        hasTools: false,
        messageCount: 1,
        contextTokens: 12,
        outputTokens: 512,
        nowMs: at,
        providerQuota: quota.map((q) => ({
          remaining: q.remaining,
          limit: q.limitUnits,
          unit: q.unit,
        })),
      });
      assert.equal(actual.provLeft, at === NOW ? 'unk' : 'low');
    }
  } finally {
    await f.close();
  }
});

test('v3 trial bytes and compact estimates include the header and version', () => {
  for (const rich of [false, true]) {
    const measurements = [1, 2, 3, 4, 6, 8].map((n) => {
      const options = [...'ABCDEFGH'].slice(0, n);
      const state = renderJevSelectionState({
        task: rich ? 'reasoning' : 'chat',
        languages: rich ? ['en', 'ko'] : ['en'],
        needsImage: false,
        tools: rich,
        contextDemand: rich ? 'high' : 'low',
        outputDemand: rich ? 'high' : 'low',
        options: options.map((id) => ({
          id,
          row: rich
            ? row({
                taskTier: 'high',
                speed: 'fast',
                reliability: 'good',
                cost: 'high',
                vision: 'verified',
                localLeft: 'high',
                provLeft: 'high',
                room: 'wide',
                cacheWarm: 'yes',
              })
            : emptyJevSelectionRow(),
        })),
      });
      assert.equal(JSON.parse(state).v, 3);
      const instruction = JEV_SELECTION_INSTRUCTION;
      const body = serializeJevDecisionWireBody({ state, instruction, options });
      const budget = measureJevPromptBudget({
        stateJson: state,
        instruction,
        options,
        compact: true,
      });
      assert.equal(budget.ok, n <= 6);
      return [
        Buffer.byteLength(state),
        Buffer.byteLength(body),
        budget.headTokens,
        budget.renderedTokens,
      ];
    });
    assert.deepEqual(
      measurements,
      rich
        ? [
            [313, 467, 227, 232],
            [365, 525, 250, 259],
            [417, 583, 273, 286],
            [469, 641, 296, 313],
            [573, 757, 342, 367],
            [677, 873, 388, 421],
          ]
        : [
            [290, 442, 221, 226],
            [330, 488, 243, 252],
            [370, 534, 265, 278],
            [410, 580, 287, 304],
            [490, 672, 331, 356],
            [570, 764, 375, 408],
          ],
    );
  }
});

test('two higher-ranked accounts leave both Google options in the bounded EN/KO reasoning shortlist', async () => {
  const ids = [
    'other-a',
    'other-b',
    'google-paid',
    'google-free',
    'fifth',
    'sixth',
    'seventh',
    'eighth',
  ];
  const candidates = ids.map((id, selectionRank) => ({
    id,
    priority: 0,
    selectionRank,
    providerId: id,
    upstreamModelId: id,
  }));
  const evidence = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        selection: row({
          taskTier: 'high',
          cost: id === 'google-free' ? 'low' : 'high',
          vision: 'verified',
          speed: 'fast',
          reliability: 'good',
          localLeft: 'high',
          provLeft: 'high',
          cacheWarm: 'yes',
        }),
      },
    ]),
  );
  for (const pool of [candidates, [...candidates].reverse()]) {
    let wire = '';
    const strategy = createJevStrategy({
      enabled: true,
      environment: 'research',
      compactChoice: true,
      requestState: {
        task: 'reasoning',
        languages: ['en', 'ko'],
        signals: {
          hasImage: false,
          hasTools: true,
          isToolContinuation: false,
          messageCount: 1,
          estimatedContextTokens: 100000,
          requestedMaxOutput: 8192,
        },
        contextDemand: 'high',
        outputDemand: 'high',
        evidence,
      },
      fetchDecision: async (request, _signal, _status, _failure, dispatch) => {
        dispatch?.();
        wire = serializeJevDecisionWireBody(request);
        return {};
      },
      decode: () => 'D',
    });
    const result = await strategy.selectDetailed?.(pool);
    const selection = result?.jevDecision?.selection;
    assert.ok(selection?.version === 3);
    assert.deepEqual(selection.candidateIds, ids.slice(0, 6));
    assert.deepEqual(selection.optionIds, [...'ABCDEF']);
    assert.equal(result?.candidateId, 'google-free');
    assert.equal(result?.jevDecision?.selectionOptions?.selectedIndex, 3);
    assert.equal(result?.jevDecision?.firstRejectedCount, 7);
    const { state, options, instruction } = JSON.parse(wire);
    const budget = measureJevPromptBudget({
      stateJson: state,
      options,
      instruction,
      compact: true,
    });
    assert.deepEqual(
      [Buffer.byteLength(state), Buffer.byteLength(wire), budget.headTokens, budget.renderedTokens],
      [572, 756, 342, 367],
    );
    for (const id of ids) assert.ok(!wire.includes(id));
  }
});
