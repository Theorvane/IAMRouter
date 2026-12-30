import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UPSTREAM_MODEL_ID } from '../src/providers/model-catalog-response.ts';
import {
  findReviewedVisionModel,
  normalizeBasePath,
  normalizeCanonicalOrigin,
  REVIEWED_VISION_CATALOG,
  type ReviewedVisionModelEntry,
  resolveVisionSupport,
} from '../src/providers/reviewed-vision-catalog.ts';

const GOOGLE_ORIGIN = 'https://generativelanguage.googleapis.com';
const GOOGLE_BASE = '/v1';
const reviewTime = Date.parse('2027-01-01T00:00:00Z');

function entry(overrides: Partial<ReviewedVisionModelEntry> = {}): ReviewedVisionModelEntry {
  return {
    canonicalOrigin: 'https://api.example.test',
    basePath: '/v1',
    upstreamModelId: 'vendor/model-vision',
    source: 'reviewed',
    citationUrl: 'https://docs.example.test/models/model-vision',
    reviewedAt: '2026-12-30',
    expiresAt: '2027-06-28',
    ...overrides,
  };
}

test('reviewed vision catalog is immutable, schema-valid, cited, dated, and uniquely keyed', () => {
  assert.equal(Object.isFrozen(REVIEWED_VISION_CATALOG), true);
  assert.ok(REVIEWED_VISION_CATALOG.length > 0);
  const keys = new Set<string>();
  for (const item of REVIEWED_VISION_CATALOG) {
    assert.equal(Object.isFrozen(item), true);
    assert.equal(item.source, 'reviewed');
    assert.equal(item.canonicalOrigin, normalizeCanonicalOrigin(item.canonicalOrigin));
    assert.equal(item.basePath, normalizeBasePath(item.basePath));
    assert.ok(UPSTREAM_MODEL_ID.test(item.upstreamModelId), item.upstreamModelId);
    assert.match(item.citationUrl, /^https:\/\//u);
    assert.doesNotThrow(() => new URL(item.citationUrl));
    assert.match(item.reviewedAt, /^\d{4}-\d{2}-\d{2}$/u);
    assert.match(item.expiresAt, /^\d{4}-\d{2}-\d{2}$/u);
    assert.ok(Date.parse(item.expiresAt) > Date.parse(item.reviewedAt));
    assert.ok(
      Date.parse(item.expiresAt) - Date.parse(item.reviewedAt) <= 181 * 86_400_000,
      `${item.upstreamModelId} expiry must stay bounded`,
    );
    const key = `${item.canonicalOrigin}\0${item.basePath}\0${item.upstreamModelId}`;
    assert.equal(keys.has(key), false, key);
    keys.add(key);
  }
});

test('reviewed vision catalog includes the verified Google, NVIDIA, and Zhipu chat vision examples', () => {
  const has = (origin: string, basePath: string, id: string) =>
    REVIEWED_VISION_CATALOG.some(
      (item) =>
        item.canonicalOrigin === origin &&
        item.basePath === basePath &&
        item.upstreamModelId === id,
    );
  for (const id of [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3-flash-preview',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite',
    'gemini-3.1-flash-lite-preview',
    'gemma-4-31b-it',
    'gemma-4-26b-a4b-it',
  ])
    assert.equal(has(GOOGLE_ORIGIN, GOOGLE_BASE, id), true, id);
  assert.equal(
    has('https://integrate.api.nvidia.com', '/v1', 'nvidia/nemotron-3.5-super-vl-120b-a12b'),
    true,
  );
  assert.equal(has('https://api.z.ai', '/api/paas/v4', 'glm-4.6v-flash'), true);

  const ids = new Set(REVIEWED_VISION_CATALOG.map((item) => item.upstreamModelId));
  for (const skipped of [
    'lyria-4',
    'gemini-3.8-flash-tts',
    'gemini-3.8-live',
    'gemini-3.1-flash-live-preview',
    'gemini-3.5-transcribe',
    'gemini-robotics-er-2-preview',
    'gemini-nano-banana-3',
    'gemini-4-carbon',
    'glm-5.3-flashx-legal',
  ])
    assert.equal(ids.has(skipped), false, skipped);
});

test('exact binding normalizes origin and base path but rejects other origins, paths, and model prefixes', () => {
  const entryItem = entry();
  const match = {
    canonicalOrigin: 'https://API.EXAMPLE.TEST:443/',
    basePath: '/v1/',
    upstreamModelId: 'vendor/model-vision',
    nowMs: reviewTime,
    classification: {
      modality: 'chat' as const,
      classificationSource: 'heuristic' as const,
      inputModalities: Object.freeze(['text'] as const),
      outputModalities: Object.freeze(['text'] as const),
    },
  };
  const found = findReviewedVisionModel(match, [entryItem]);
  assert.equal(found?.upstreamModelId, 'vendor/model-vision');
  assert.equal(
    findReviewedVisionModel({ ...match, canonicalOrigin: 'https://evil.example.test' }, [
      entryItem,
    ]),
    undefined,
  );
  assert.equal(
    findReviewedVisionModel({ ...match, canonicalOrigin: 'https://api.example.test:8443' }, [
      entryItem,
    ]),
    undefined,
  );
  assert.equal(findReviewedVisionModel({ ...match, basePath: '/api/v1' }, [entryItem]), undefined);
  assert.equal(
    findReviewedVisionModel({ ...match, upstreamModelId: 'vendor/model-vision-pro' }, [entryItem]),
    undefined,
  );
  assert.equal(
    findReviewedVisionModel({ ...match, upstreamModelId: 'vendor' }, [entryItem]),
    undefined,
  );
});

test('expiry and malformed entries fail closed at now >= expiresAt', () => {
  const good = entry();
  const expired = Date.parse(good.expiresAt);
  const query = {
    canonicalOrigin: good.canonicalOrigin,
    basePath: good.basePath,
    upstreamModelId: good.upstreamModelId,
    nowMs: expired,
    classification: { modality: 'chat' as const, classificationSource: 'provider' as const },
  };
  assert.ok(findReviewedVisionModel({ ...query, nowMs: expired - 1 }, [good]));
  assert.equal(findReviewedVisionModel(query, [good]), undefined);
  const malformed: ReviewedVisionModelEntry[] = [
    { ...good, expiresAt: 'not-a-date' },
    { ...good, reviewedAt: 'not-a-date' },
    { ...good, expiresAt: '2026-01-01' },
    { ...good, citationUrl: 'http://docs.example.test/model' },
    { ...good, source: 'provider' as 'reviewed' },
  ];
  for (const bad of malformed) {
    assert.equal(
      findReviewedVisionModel({ ...query, nowMs: reviewTime }, [bad]),
      undefined,
      JSON.stringify(bad),
    );
  }
});

test('Google synthesized text-only default can resolve as reviewed, never as provider, only at exact live origin/basePath', () => {
  const googleModel = REVIEWED_VISION_CATALOG.find(
    (item) =>
      item.canonicalOrigin === GOOGLE_ORIGIN &&
      item.basePath === GOOGLE_BASE &&
      item.upstreamModelId === 'gemini-2.5-flash',
  );
  assert.ok(googleModel);
  const googleTextOnly = {
    modality: 'chat' as const,
    classificationSource: 'provider' as const,
    inputModalities: Object.freeze(['text'] as const),
    outputModalities: Object.freeze(['text'] as const),
  };
  const query = {
    canonicalOrigin: GOOGLE_ORIGIN,
    basePath: GOOGLE_BASE,
    upstreamModelId: 'gemini-2.5-flash',
    nowMs: reviewTime,
    providerKind: 'google',
    dialect: 'google',
    classification: googleTextOnly,
  };
  const resolved = resolveVisionSupport(query);
  assert.equal(resolved?.source, 'reviewed');
  assert.equal(resolved?.entry?.citationUrl, googleModel.citationUrl);
  assert.equal(resolved?.source === 'reviewed' ? resolved.entry?.source : undefined, 'reviewed');

  // Exact origin/basePath are required; another origin/path cannot borrow the synthesis exception.
  assert.equal(
    resolveVisionSupport({
      ...query,
      canonicalOrigin: 'https://generativelanguage.googleapis.com.evil.test',
    }),
    undefined,
  );
  assert.equal(resolveVisionSupport({ ...query, basePath: '/v1beta' }), undefined);
  assert.equal(
    resolveVisionSupport({ ...query, providerKind: 'openai', dialect: 'openai' }),
    undefined,
  );

  // A provider-declared non-chat model never becomes vision through reviewed data.
  assert.equal(
    resolveVisionSupport({
      ...query,
      upstreamModelId: 'gemini-2.5-flash-image',
      classification: {
        modality: 'image',
        classificationSource: 'provider',
        inputModalities: ['text', 'image'],
        outputModalities: ['image', 'text'],
      },
    }),
    undefined,
  );
  // Unknown / non-allowlisted Google IDs stay excluded.
  assert.equal(
    resolveVisionSupport({ ...query, upstreamModelId: 'gemini-unknown-model' }),
    undefined,
  );
});

test('provider positive image evidence stays provider and reviewed entries never relabel provider denial', () => {
  const positive = resolveVisionSupport({
    canonicalOrigin: GOOGLE_ORIGIN,
    basePath: GOOGLE_BASE,
    upstreamModelId: 'gemini-2.5-flash',
    nowMs: reviewTime,
    providerKind: 'google',
    dialect: 'google',
    classification: {
      modality: 'chat',
      classificationSource: 'provider',
      inputModalities: Object.freeze(['text', 'image']),
      outputModalities: Object.freeze(['text']),
    },
  });
  assert.equal(positive?.source, 'provider');

  const customVision = entry({
    upstreamModelId: 'qwen/qwen4-35b-a3b',
    canonicalOrigin: 'https://integrate.api.nvidia.com',
  });
  const denialQuery = {
    canonicalOrigin: customVision.canonicalOrigin,
    basePath: customVision.basePath,
    upstreamModelId: customVision.upstreamModelId,
    nowMs: reviewTime,
  };
  // Provider metadata explicitly says text-only / non-image / non-chat: reviewed cannot override.
  for (const classification of [
    {
      modality: 'chat',
      classificationSource: 'provider',
      inputModalities: ['text'],
      outputModalities: ['text'],
    },
    {
      modality: 'chat',
      classificationSource: 'provider',
      inputModalities: ['text', 'audio'],
      outputModalities: ['text'],
    },
    {
      modality: 'audio',
      classificationSource: 'provider',
      inputModalities: ['audio'],
      outputModalities: ['text'],
    },
    {
      modality: 'moderation',
      classificationSource: 'provider',
      inputModalities: ['text'],
      outputModalities: ['moderation'],
    },
    {
      modality: 'chat',
      classificationSource: 'provider',
      inputModalities: ['text'],
      outputModalities: ['text', 'image'],
    },
    {
      modality: 'image',
      classificationSource: 'provider',
      inputModalities: ['text', 'image'],
      outputModalities: ['image'],
    },
  ] as const) {
    assert.equal(
      resolveVisionSupport({ ...denialQuery, classification: classification as never }, [
        customVision,
      ]),
      undefined,
      JSON.stringify(classification),
    );
  }
  // Heuristic chat with no provider denial may use the exact reviewed entry.
  const heuristic = resolveVisionSupport(
    {
      ...denialQuery,
      classification: {
        modality: 'chat',
        classificationSource: 'heuristic',
        inputModalities: ['text'],
        outputModalities: ['text'],
      },
    },
    [customVision],
  );
  assert.equal(heuristic?.source, 'reviewed');
  // Missing classification fails closed.
  assert.equal(resolveVisionSupport(denialQuery, [customVision]), undefined);
  // Heuristic non-chat remains denied.
  assert.equal(
    resolveVisionSupport(
      {
        ...denialQuery,
        classification: {
          modality: 'audio',
          classificationSource: 'heuristic',
          inputModalities: ['text', 'audio'],
          outputModalities: ['text'],
        },
      },
      [customVision],
    ),
    undefined,
  );
});
