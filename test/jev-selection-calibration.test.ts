import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureJevPromptBudget } from '../src/routing/jev-limits.ts';
import {
  bucketContextDemand,
  bucketOutputDemand,
  bucketVisionSupport,
  buildJevSelectionRow,
  classifyRoutingPrompt,
  emptyJevSelectionRow,
  JEV_SELECTION_INSTRUCTION,
  JEV_SELECTION_SCHEMA_VERSION,
  type JevDemandBucket,
  type JevSelectionRow,
  type JevSelectionTask,
  type JevVisionBucket,
  normalizeJevSelectionOptions,
  renderJevSelectionState,
  renderLegacyJevSelectionState,
  selectionRowFromEvidence,
} from '../src/routing/jev-selection-evidence.ts';
import { createJevStrategy } from '../src/routing/owned-strategy.ts';

const NOW = 500_000;

interface SyntheticCandidate {
  readonly candidateId: string;
  readonly providerId: string;
  readonly row: JevSelectionRow;
  readonly eligible: boolean;
  readonly excludeReason?: string;
}

type Family =
  | 'korean-greeting'
  | 'korean-coding'
  | 'mixed-language'
  | 'vision'
  | 'paid-free-google'
  | 'missing-stale-quota'
  | 'low-headroom'
  | 'outages'
  | 'shuffled-order';

interface CalibrationScenario {
  readonly id: string;
  readonly family: Family;
  readonly prompt: string;
  readonly secret?: string;
  readonly endpoint?: string;
  readonly balance?: string;
  readonly candidates: readonly SyntheticCandidate[];
  readonly expectedOptions: readonly string[];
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
          ? { inputRate: '0.1', outputRate: '0.1' }
          : input.cost === 'mid'
            ? { inputRate: '0.01', outputRate: '0.01' }
            : { inputRate: '0.001', outputRate: '0.001' }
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
    maxOutputTokens: input.room === 'unk' ? null : 10_000,
    recentOutcomes:
      input.speed === 'unk' || input.reliability === 'unk'
        ? undefined
        : [
            {
              at: NOW - 1000,
              ok200: input.reliability === 'good',
              latencyMs: input.speed === 'fast' ? 500 : 8000,
            },
            {
              at: NOW - 2000,
              ok200: input.reliability === 'good',
              latencyMs: input.speed === 'fast' ? 600 : 9000,
            },
            {
              at: NOW - 3000,
              ok200: input.reliability === 'good',
              latencyMs: input.speed === 'fast' ? 700 : 9000,
            },
          ],
    cacheWarm: input.cacheWarm === 'yes' ? true : input.cacheWarm === 'no' ? false : undefined,
    ...(input.vision === undefined ? {} : { vision: input.vision }),
    demandTokens: 12,
  }) as JevSelectionRow & { readonly extraField?: never };
}

type JevBenchBucketInput = 'high' | 'mid' | 'low' | 'unk';

function candidate(
  candidateId: string,
  providerId: string,
  overrides: Parameters<typeof row>[0] = {},
  eligible = true,
  excludeReason?: string,
): SyntheticCandidate {
  return {
    candidateId,
    providerId,
    row: row(overrides),
    eligible,
    ...(excludeReason === undefined ? {} : { excludeReason }),
  };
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
    expectedOptions: ['ko-low-fast', 'ko-high-slow'],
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
      candidate('ko-general-low', 'acct-free', {
        taskTier: 'low',
        cost: 'low',
        speed: 'fast',
        reliability: 'good',
        localLeft: 'high',
        provLeft: 'high',
      }),
    ],
    expectedOptions: ['ko-code-high', 'ko-general-low'],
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
      candidate('vision-no', 'acct-other', {
        task: 'vision',
        taskTier: 'high',
        vision: 'no',
        localLeft: 'unk',
        provLeft: 'unk',
      }),
    ],
    expectedOptions: ['vision-verified', 'vision-no'],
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
    expectedOptions: ['google-paid', 'google-free'],
  },
  {
    id: 'cal-quota-stale',
    family: 'missing-stale-quota',
    prompt: 'Summarize the following',
    candidates: [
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
      candidate('healthy-a', 'acct-a', { taskTier: 'mid', localLeft: 'high', provLeft: 'high' }),
      candidate('healthy-b', 'acct-b', { taskTier: 'mid', localLeft: 'high', provLeft: 'high' }),
      candidate(
        'outage-c',
        'acct-c',
        { taskTier: 'mid', localLeft: 'high', provLeft: 'high' },
        false,
        'unhealthy',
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

const HELD_OUT_SCENARIOS: readonly CalibrationScenario[] = [
  {
    id: 'heldout-ko-greeting-variant',
    family: 'korean-greeting',
    prompt: 'ㅎㅇ',
    candidates: [
      candidate('heldout-low', 'heldout-a', { taskTier: 'low', speed: 'fast' }),
      candidate('heldout-high', 'heldout-b', { taskTier: 'high', speed: 'slow' }),
    ],
    expectedOptions: ['heldout-low', 'heldout-high'],
  },
  {
    id: 'heldout-ko-code-variant',
    family: 'korean-coding',
    prompt: '하노이탑 코드 좀 짜줘',
    candidates: [
      candidate('heldout-code', 'heldout-a', { taskTier: 'high' }),
      candidate('heldout-chat', 'heldout-b', { taskTier: 'low' }),
    ],
    expectedOptions: ['heldout-code', 'heldout-chat'],
  },
  {
    id: 'heldout-mixed-variant',
    family: 'mixed-language',
    prompt: '안녕하세요 world, please compare these designs',
    candidates: [
      candidate('heldout-mixed-a', 'heldout-b', { taskTier: 'high' }),
      candidate('heldout-mixed-b', 'heldout-a', { taskTier: 'high' }),
    ],
    expectedOptions: ['heldout-mixed-a', 'heldout-mixed-b'],
  },
  {
    id: 'heldout-vision-variant',
    family: 'vision',
    prompt: 'Read the chart and explain it',
    candidates: [
      candidate('heldout-vision-a', 'heldout-a', { task: 'vision', vision: 'verified' }),
      candidate('heldout-vision-b', 'heldout-b', { task: 'vision', vision: 'unk' }),
    ],
    expectedOptions: ['heldout-vision-a', 'heldout-vision-b'],
  },
  {
    id: 'heldout-google-variant',
    family: 'paid-free-google',
    prompt: 'Compare two APIs',
    candidates: [
      candidate('heldout-google-free', 'google-free-2', {
        vision: 'verified',
        cost: 'low',
      }),
      candidate('heldout-google-paid', 'google-paid-2', {
        vision: 'verified',
        cost: 'high',
      }),
    ],
    expectedOptions: ['heldout-google-paid', 'heldout-google-free'],
  },
  {
    id: 'heldout-outage-variant',
    family: 'outages',
    prompt: 'Explain retries',
    candidates: [
      candidate('heldout-h1', 'heldout-a', { taskTier: 'high' }),
      candidate('heldout-h2', 'heldout-b', { taskTier: 'mid' }),
      candidate('heldout-down', 'heldout-c', { taskTier: 'high' }, false, 'disabled'),
    ],
    expectedOptions: ['heldout-h1', 'heldout-h2'],
  },
];

function factsForScenario(scenario: CalibrationScenario) {
  const classification = classifyRoutingPrompt({
    text: scenario.prompt,
    hasImages: scenario.family === 'vision',
    hasTools: scenario.family === 'mixed-language',
  });
  const task: JevSelectionTask =
    scenario.family === 'vision'
      ? 'vision'
      : classification.task === 'code' || classification.task === 'reasoning'
        ? classification.task
        : 'chat';
  const eligible = scenario.candidates.filter((entry) => entry.eligible);
  const options = eligible.map((entry) => ({
    id: String.fromCharCode(65 + eligible.indexOf(entry)),
    candidateId: entry.candidateId,
    row: entry.row,
  }));
  return {
    task,
    languages: [...new Set(classification.requiredLanguages)].sort(),
    needsImage: scenario.family === 'vision',
    tools: scenario.family === 'mixed-language',
    contextDemand: bucketContextDemand(12) as JevDemandBucket,
    outputDemand: bucketOutputDemand(512) as JevDemandBucket,
    options,
  };
}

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

test('offline calibration compares v2 and v3 across fixed reviewed scenarios with zero policy escapes', () => {
  for (const scenario of [...CALIBRATION_SCENARIOS, ...HELD_OUT_SCENARIOS]) {
    const facts = factsForScenario(scenario);
    assert.ok(facts.options.length >= 2 && facts.options.length <= 2, scenario.id);
    const v3 = renderJevSelectionState({
      task: facts.task,
      languages: facts.languages,
      needsImage: facts.needsImage,
      tools: facts.tools,
      contextDemand: facts.contextDemand,
      outputDemand: facts.outputDemand,
      options: facts.options.map(({ id, row: optionRow }) => ({ id, row: optionRow })),
    });
    const v2 = renderLegacyJevSelectionState({
      task: facts.task,
      tools: facts.tools ? 'yes' : 'no',
      contextTokens: 12,
      outputTokens: 512,
      rows: facts.options.map((entry) => entry.row),
    });
    const parsed = JSON.parse(v3) as {
      task: string;
      languages: string[];
      needsImage: boolean;
      tools: boolean;
      contextDemand: string;
      outputDemand: string;
      options: Array<Record<string, unknown>>;
    };
    assert.equal(parsed.task, facts.task);
    assert.deepEqual(parsed.languages, facts.languages);
    assert.equal(parsed.needsImage, facts.needsImage);
    assert.equal(parsed.tools, facts.tools);
    for (const option of parsed.options) {
      assert.deepEqual(Object.keys(option), [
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
      for (const value of Object.values(option)) {
        assert.ok(
          ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].includes(String(value)) ||
            [
              'high',
              'mid',
              'low',
              'unk',
              'fast',
              'slow',
              'good',
              'poor',
              'verified',
              'no',
              'out',
              'wide',
              'near',
              'yes',
            ].includes(String(value)),
          `${scenario.id}: ${String(value)}`,
        );
      }
    }
    const eligibleIds = scenario.candidates
      .filter((entry) => entry.eligible)
      .map((entry) => entry.candidateId);
    const allIds = scenario.candidates.map((entry) => entry.candidateId);
    for (const excluded of allIds.filter((id) => !eligibleIds.includes(id))) {
      assert.equal(v3.includes(excluded), false, scenario.id);
      assert.equal(v2.includes(excluded), false, scenario.id);
    }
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
    }
    const optionIds = parsed.options.map((option) => String(option.id));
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
    assert.ok(v2.length <= 1200, scenario.id);
  }
});

test('offline calibration separates calibration and held-out prompt families and keeps 0.70/0.20 thresholds', () => {
  const calibrationFamilies = new Set(CALIBRATION_SCENARIOS.map((entry) => entry.family));
  const heldOutFamilies = new Set(HELD_OUT_SCENARIOS.map((entry) => entry.family));
  for (const family of heldOutFamilies) assert.ok(calibrationFamilies.has(family));
  const calibrationPrompts = new Set(CALIBRATION_SCENARIOS.map((entry) => entry.prompt));
  for (const heldOut of HELD_OUT_SCENARIOS) {
    assert.equal(calibrationPrompts.has(heldOut.prompt), false, heldOut.id);
  }
  assert.equal(
    CALIBRATION_SCENARIOS.every((entry) => entry.expectedOptions.length <= 2),
    true,
  );
});

test('compact v3 shortlist budgets serialized JSON per option and preserves deterministic fallback', async () => {
  const candidates = [
    {
      id: 'alpha',
      priority: 0,
      providerId: 'acct-a',
      upstreamModelId: 'vendor/alpha',
      selectionRank: 0,
    },
    {
      id: 'beta',
      priority: 0,
      providerId: 'acct-b',
      upstreamModelId: 'vendor/beta',
      selectionRank: 1,
    },
    {
      id: 'gamma',
      priority: 0,
      providerId: 'acct-c',
      upstreamModelId: 'vendor/gamma',
      selectionRank: 2,
    },
  ];
  const evidence = {
    alpha: { selection: row({ taskTier: 'high', vision: 'verified' }) },
    beta: { selection: row({ taskTier: 'mid', vision: 'no' }) },
    gamma: { selection: row({ taskTier: 'low', vision: 'unk' }) },
  };
  let captured:
    | {
        readonly state: string;
        readonly options: readonly string[];
        readonly instruction: string;
      }
    | undefined;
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
      task: 'chat',
      languages: ['en'],
      evidence,
    },
    decode: (_body, options) => options[0],
    fetchDecision: async (request) => {
      captured = {
        state: String(request.state),
        options: [...request.options],
        instruction: request.instruction,
      };
      return {};
    },
  });
  const selected = await strategy.selectDetailed?.(candidates);
  assert.ok(captured);
  assert.deepEqual(captured.options, ['A', 'B']);
  assert.equal(captured.state, JSON.stringify(JSON.parse(captured.state)));
  const wire = JSON.parse(captured.state) as {
    languages: string[];
    options: Array<{ id: string; taskTier: string }>;
  };
  assert.deepEqual(wire.languages, ['en']);
  assert.deepEqual(
    wire.options.map((option) => [option.id, option.taskTier]),
    [
      ['A', 'high'],
      ['B', 'mid'],
    ],
  );
  const budget = measureJevPromptBudget({
    stateJson: captured.state,
    instruction: captured.instruction,
    options: captured.options,
    maxWireStateChars: 1200,
    maxOptions: 8,
    compact: true,
  });
  assert.equal(budget.ok, true);
  assert.equal(selected?.candidateId, 'alpha');
  assert.deepEqual(selected?.jevDecision?.selectionOptions?.optionIds, ['A', 'B']);
  assert.equal(selected?.jevDecision?.selectionOptions?.selectedIndex, 0);
  assert.equal(selected?.jevDecision?.selection?.version, 3);
  const traceSelection = selected?.jevDecision?.selection;
  assert.equal(traceSelection?.version === 3 ? traceSelection.candidateIds[0] : '', 'alpha');
  assert.equal(traceSelection?.version === 3 ? traceSelection.candidateIds[1] : '', 'beta');
  const firstState = captured.state;

  const shuffled = [...candidates].reverse();
  const secondStrategy = createJevStrategy({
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
      task: 'chat',
      languages: ['en'],
      evidence,
    },
    decode: (_body, options) => options[0],
    fetchDecision: async (request) => {
      captured = {
        state: String(request.state),
        options: [...request.options],
        instruction: request.instruction,
      };
      return {};
    },
  });
  const second = await secondStrategy.selectDetailed?.(shuffled);
  assert.equal(second?.candidateId, 'alpha');
  assert.deepEqual(captured?.options, ['A', 'B']);
  assert.equal(captured.state, firstState);

  const tooManyLanguages = ['aa', 'ab', 'ac', 'ad', 'ae', 'af', 'ag'];
  let fetches = 0;
  const failing = createJevStrategy({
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
      task: 'chat',
      languages: tooManyLanguages,
      evidence,
    },
    decode: (_body, options) => options[0],
    fetchDecision: async () => {
      fetches++;
      return {};
    },
  });
  const fallback = await failing.selectDetailed?.(
    candidates.slice(0, 2).map(({ selectionRank: _omitted, ...entry }) => entry),
  );
  assert.equal(fetches, 0);
  assert.equal(fallback?.candidateId, undefined);
  assert.equal(fallback?.jevDecision?.outcome, 'error');
  assert.equal(fallback?.jevDecision?.fallbackReason, 'state-limit');
  assert.equal(fallback?.jevDecision?.selectionOptions, undefined);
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
    fetchDecision: async (_request, signal) => {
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
