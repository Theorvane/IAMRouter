import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compileReviewedRoutingExclusionManifest,
  isReviewedRoutingExcluded,
  normalizeReviewedRoutingExclusions,
  REVIEWED_ROUTING_EXCLUSION_REASONS,
  REVIEWED_ROUTING_EXCLUSIONS,
  type ReviewedRoutingExclusionSeed,
  resolveReviewedRoutingExclusion,
  validateReviewedRoutingExclusionManifest,
} from '../src/routing/reviewed-routing-exclusions.ts';

const GROQ_ORIGIN = 'https://api.groq.com';
const GROQ_BASE_PATH = '/openai/v1';
const ALLAM_MODEL = 'allam-2-7b';
const ALLAM_VERIFIED_AT_MS = 1_798_710_120_000; // 2026-12-31T09:42:00Z
const ALLAM_EXPIRES_AT_MS = 1_814_262_120_000; // 2027-06-29T09:42:00Z
const ALLAM_ACTIVE_NOW_MS = ALLAM_VERIFIED_AT_MS + 1_000;

const seed: ReviewedRoutingExclusionSeed = {
  canonicalOrigin: GROQ_ORIGIN,
  basePath: GROQ_BASE_PATH,
  upstreamModelId: ALLAM_MODEL,
  reason: 'language-mismatch',
  revision: 'rev-1',
  sourceRef: 'reviewed-exclusion-test',
  verifiedAtMs: 900,
  expiresAtMs: 5_000,
};

const query = {
  canonicalOrigin: GROQ_ORIGIN,
  basePath: GROQ_BASE_PATH,
  upstreamModelId: ALLAM_MODEL,
} as const;

test('default catalog is frozen with the confirmed live allam-2-7b binding, reason, revision, source, and expiry', () => {
  assert.equal(Object.isFrozen(REVIEWED_ROUTING_EXCLUSIONS), true);
  assert.equal(REVIEWED_ROUTING_EXCLUSIONS.length, 1);
  const entry = REVIEWED_ROUTING_EXCLUSIONS[0];
  assert.ok(entry);
  assert.equal(Object.isFrozen(entry), true);
  assert.deepEqual(entry, {
    canonicalOrigin: GROQ_ORIGIN,
    basePath: GROQ_BASE_PATH,
    upstreamModelId: ALLAM_MODEL,
    reason: 'language-mismatch',
    revision: '2026-12-31.1',
    sourceRef:
      'owner:55ef43ac;requests:cae72d4d-a644-4b94-8f1a-0b74757bdc53,41f8ac1b-02e2-47b6-9dbf-43e4b5c4fcb5;issue:1320',
    verifiedAtMs: ALLAM_VERIFIED_AT_MS,
    expiresAtMs: ALLAM_EXPIRES_AT_MS,
  });
  assert.equal(ALLAM_EXPIRES_AT_MS - ALLAM_VERIFIED_AT_MS, 180 * 24 * 60 * 60 * 1000);
  assert.deepEqual(REVIEWED_ROUTING_EXCLUSION_REASONS, [
    'language-mismatch',
    'low-quality',
    'owner-excluded',
    'broken-upstream',
  ]);

  const validation = validateReviewedRoutingExclusionManifest(
    REVIEWED_ROUTING_EXCLUSIONS,
    ALLAM_ACTIVE_NOW_MS,
  );
  assert.equal(validation.ok, true, JSON.stringify(validation.issues));
  assert.equal(validation.issues.length, 0);
  assert.equal(validation.compiled.byBinding.size, 1);

  assert.equal(
    isReviewedRoutingExcluded({
      canonicalOrigin: 'https://API.GROQ.COM/',
      basePath: '/openai/v1/',
      upstreamModelId: ALLAM_MODEL,
      nowMs: ALLAM_ACTIVE_NOW_MS,
    }),
    true,
  );
  assert.equal(
    isReviewedRoutingExcluded({
      ...query,
      nowMs: ALLAM_VERIFIED_AT_MS,
    }),
    true,
  );
  assert.equal(
    isReviewedRoutingExcluded({
      ...query,
      nowMs: ALLAM_VERIFIED_AT_MS - 1,
    }),
    false,
  );
  assert.equal(
    isReviewedRoutingExcluded({
      ...query,
      nowMs: ALLAM_EXPIRES_AT_MS,
    }),
    false,
  );
  assert.equal(
    isReviewedRoutingExcluded({
      ...query,
      nowMs: ALLAM_ACTIVE_NOW_MS,
      exclusions: [],
    }),
    false,
  );

  for (const other of [
    { canonicalOrigin: 'https://api.openai.com', basePath: '/v1', upstreamModelId: ALLAM_MODEL },
    { canonicalOrigin: GROQ_ORIGIN, basePath: '/v1', upstreamModelId: ALLAM_MODEL },
    { canonicalOrigin: GROQ_ORIGIN, basePath: GROQ_BASE_PATH, upstreamModelId: 'org/other-model' },
  ]) {
    assert.equal(
      isReviewedRoutingExcluded({ ...other, nowMs: ALLAM_ACTIVE_NOW_MS }),
      false,
      JSON.stringify(other),
    );
  }
});

test('canonical binding validation normalizes queries, accepts only closed reasons, and keeps scope cross-account', () => {
  const normalized = normalizeReviewedRoutingExclusions([seed], 1_000);
  assert.equal(normalized.issues.length, 0);
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(normalized.issues.length, 0);
  assert.equal(normalized.byBinding.size, 1);
  const resolved = resolveReviewedRoutingExclusion(normalized, {
    canonicalOrigin: 'https://API.GROQ.COM/',
    basePath: '/openai/v1/',
    upstreamModelId: ALLAM_MODEL,
  });
  assert.equal(resolved.excluded, true);
  assert.equal(resolved.reason, 'language-mismatch');
  assert.equal(resolved.entry?.revision, 'rev-1');
  assert.equal(resolved.issue, undefined);
  assert.equal(
    isReviewedRoutingExcluded({ ...query, nowMs: 1_000, manifest: [seed] }, normalized),
    true,
  );
  // The binding key has no account/credential dimension: same binding matches regardless of account.
  assert.equal(resolveReviewedRoutingExclusion(normalized, query).excluded, true);

  for (const reason of REVIEWED_ROUTING_EXCLUSION_REASONS) {
    const validation = validateReviewedRoutingExclusionManifest([{ ...seed, reason }], 1_000);
    assert.equal(validation.ok, true, reason);
    assert.equal(
      resolveReviewedRoutingExclusion(validation.compiled, query).reason,
      reason,
      reason,
    );
  }

  const invalidCases: readonly [string, unknown, string][] = [
    ['missing reason', { ...seed, reason: undefined }, 'missing_record'],
    ['unknown reason', { ...seed, reason: 'generic-vibe' }, 'invalid_record'],
    ['missing revision', { ...seed, revision: undefined }, 'missing_record'],
    ['invalid revision', { ...seed, revision: 'bad revision' }, 'invalid_record'],
    ['missing sourceRef', { ...seed, sourceRef: undefined }, 'missing_record'],
    ['control char sourceRef', { ...seed, sourceRef: 'bad\u0000source' }, 'invalid_record'],
    [
      'mismatched origin',
      { ...seed, canonicalOrigin: 'https://api.groq.com/' },
      'mismatched_record',
    ],
    ['mismatched basePath', { ...seed, basePath: '/openai/v1/' }, 'mismatched_record'],
    ['unsafe verifiedAt', { ...seed, verifiedAtMs: -1 }, 'invalid_record'],
    ['unsafe expiresAt', { ...seed, expiresAtMs: Number.MAX_SAFE_INTEGER + 1 }, 'invalid_record'],
    [
      'non-increasing window',
      { ...seed, verifiedAtMs: 1_000, expiresAtMs: 1_000 },
      'invalid_record',
    ],
    ['future verifiedAt', { ...seed, verifiedAtMs: 1_001 }, 'future_record'],
    ['expired expiresAt', { ...seed, expiresAtMs: 1_000 }, 'expired_record'],
  ];
  for (const [label, record, expectedIssue] of invalidCases) {
    const validation = validateReviewedRoutingExclusionManifest([record as never], 1_000);
    assert.equal(validation.ok, false, label);
    assert.equal(
      validation.issues.some((issue) => issue.reason === expectedIssue),
      true,
      label,
    );
    const result = resolveReviewedRoutingExclusion(validation.compiled, query);
    assert.equal(result.issue, expectedIssue, label);
    // Future and expired entries are inactive; malformed/mismatched records fail closed conservatively.
    assert.equal(
      result.excluded,
      expectedIssue !== 'future_record' && expectedIssue !== 'expired_record',
      label,
    );
  }

  // Missing binding fields cannot attach to a binding and cannot match a valid query.
  const invalidBinding = normalizeReviewedRoutingExclusions(
    [{ ...seed, basePath: 'not a path' }],
    1_000,
  );
  assert.equal(invalidBinding.issues.length, 1);
  assert.equal(invalidBinding.issues[0]?.reason, 'invalid_record');
  assert.equal(resolveReviewedRoutingExclusion(invalidBinding, query).excluded, false);

  // Non-array manifests fail closed with an empty compiled lookup.
  const invalidManifest = normalizeReviewedRoutingExclusions(null, 1_000);
  assert.equal(invalidManifest.issues.length, 1);
  assert.equal(invalidManifest.issues[0]?.reason, 'invalid_record');
  assert.equal(resolveReviewedRoutingExclusion(invalidManifest, query).excluded, false);
});

test('duplicate identical and conflicting exclusion records fail closed conservatively', () => {
  const cases: readonly [string, readonly ReviewedRoutingExclusionSeed[], string][] = [
    ['duplicate identical', [seed, { ...seed }], 'duplicate_record'],
    ['conflicting revision', [seed, { ...seed, revision: 'rev-2' }], 'conflicting_record'],
    ['conflicting reason', [seed, { ...seed, reason: 'owner-excluded' }], 'conflicting_record'],
    [
      'conflicting source and expiry',
      [seed, { ...seed, sourceRef: 'other-source', expiresAtMs: 6_000 }],
      'conflicting_record',
    ],
  ];
  for (const [label, manifest, expectedIssue] of cases) {
    const validation = validateReviewedRoutingExclusionManifest(manifest, 1_000);
    assert.equal(validation.ok, false, label);
    assert.equal(validation.issues.length, manifest.length, label);
    assert.equal(
      validation.issues.every((issue) => issue.reason === expectedIssue),
      true,
      label,
    );
    const compiled = compileReviewedRoutingExclusionManifest(manifest, 1_000);
    assert.equal(compiled.byBinding.size, 1);
    const resolved = resolveReviewedRoutingExclusion(compiled, query);
    assert.equal(resolved.excluded, true, label);
    assert.equal(resolved.issue, expectedIssue, label);
    assert.equal(resolved.entry, undefined, label);
    assert.equal(
      isReviewedRoutingExcluded({ ...query, nowMs: 1_000, exclusions: manifest }),
      true,
      label,
    );
  }

  const distinct = [
    seed,
    { ...seed, upstreamModelId: 'org/other-model' },
    { ...seed, canonicalOrigin: 'https://api.openai.com', basePath: '/v1' },
  ];
  const valid = validateReviewedRoutingExclusionManifest(distinct, 1_000);
  assert.equal(valid.ok, true, JSON.stringify(valid.issues));
  assert.equal(valid.compiled.byBinding.size, 3);
  for (const candidate of distinct) {
    assert.equal(
      isReviewedRoutingExcluded({
        canonicalOrigin: candidate.canonicalOrigin,
        basePath: candidate.basePath,
        upstreamModelId: candidate.upstreamModelId,
        nowMs: 1_000,
        exclusions: distinct,
      }),
      true,
    );
  }
});

test('expired exclusion entries stop blocking and future entries are not active yet', () => {
  const manifest = [seed];
  assert.equal(
    resolveReviewedRoutingExclusion(compileReviewedRoutingExclusionManifest(manifest, 899), query)
      .excluded,
    false,
  );
  assert.equal(
    resolveReviewedRoutingExclusion(compileReviewedRoutingExclusionManifest(manifest, 899), query)
      .issue,
    'future_record',
  );
  assert.equal(
    resolveReviewedRoutingExclusion(compileReviewedRoutingExclusionManifest(manifest, 900), query)
      .excluded,
    true,
  );
  assert.equal(
    resolveReviewedRoutingExclusion(compileReviewedRoutingExclusionManifest(manifest, 4_999), query)
      .excluded,
    true,
  );
  const expired = resolveReviewedRoutingExclusion(
    compileReviewedRoutingExclusionManifest(manifest, 5_000),
    query,
  );
  assert.equal(expired.excluded, false);
  assert.equal(expired.issue, 'expired_record');
  const after = resolveReviewedRoutingExclusion(
    compileReviewedRoutingExclusionManifest(manifest, 5_001),
    query,
  );
  assert.equal(after.excluded, false);
  assert.equal(after.issue, 'expired_record');

  // Reversed compiled-first overload matches the input-first convenience helper.
  const compiledAtActive = compileReviewedRoutingExclusionManifest(manifest, 1_000);
  assert.equal(isReviewedRoutingExcluded(compiledAtActive, query), true);
  assert.equal(
    isReviewedRoutingExcluded(compiledAtActive, { ...query, upstreamModelId: 'org/other' }),
    false,
  );
});

test('isReviewedRoutingExcluded keeps one clock when input timestamp disagrees with a compiled snapshot', () => {
  const compiledActive = compileReviewedRoutingExclusionManifest(
    REVIEWED_ROUTING_EXCLUSIONS,
    ALLAM_ACTIVE_NOW_MS,
  );
  const compiledFuture = compileReviewedRoutingExclusionManifest(
    REVIEWED_ROUTING_EXCLUSIONS,
    ALLAM_VERIFIED_AT_MS - 1,
  );
  const compiledExpired = compileReviewedRoutingExclusionManifest(
    REVIEWED_ROUTING_EXCLUSIONS,
    ALLAM_EXPIRES_AT_MS,
  );

  // Exact 1 ms-before-verifiedAtMs boundary: input.nowMs is authoritative even when the
  // precompiled snapshot was built at a later active timestamp.
  assert.equal(
    isReviewedRoutingExcluded({ ...query, nowMs: ALLAM_VERIFIED_AT_MS - 1 }, compiledActive),
    false,
  );
  assert.equal(
    isReviewedRoutingExcluded(
      {
        ...query,
        nowMs: ALLAM_VERIFIED_AT_MS - 1,
        exclusions: REVIEWED_ROUTING_EXCLUSIONS,
      },
      compiledActive,
    ),
    false,
  );
  assert.equal(
    isReviewedRoutingExcluded({ ...query, nowMs: ALLAM_VERIFIED_AT_MS }, compiledActive),
    true,
  );
  assert.equal(
    isReviewedRoutingExcluded({ ...query, nowMs: ALLAM_VERIFIED_AT_MS }, compiledFuture),
    true,
  );
  assert.equal(
    isReviewedRoutingExcluded({ ...query, nowMs: ALLAM_EXPIRES_AT_MS - 1 }, compiledExpired),
    true,
  );
  assert.equal(
    isReviewedRoutingExcluded({ ...query, nowMs: ALLAM_EXPIRES_AT_MS }, compiledExpired),
    false,
  );
});

test('duplicate and conflicting records fail closed even when expired or future', () => {
  const expired = { ...seed, verifiedAtMs: 100, expiresAtMs: 500 };
  const future = { ...seed, verifiedAtMs: 2_000, expiresAtMs: 3_000 };
  for (const [label, manifest] of [
    ['identical expired', [expired, { ...expired }]],
    ['conflicting expired', [expired, { ...expired, revision: 'rev-2' }]],
    ['identical future', [future, { ...future }]],
    ['conflicting future', [future, { ...future, reason: 'low-quality' as const }]],
  ] as const) {
    const validation = validateReviewedRoutingExclusionManifest(manifest, 1_000);
    assert.equal(validation.ok, false, label);
    const resolved = resolveReviewedRoutingExclusion(validation.compiled, query);
    assert.equal(resolved.excluded, true, label);
  }
  const singleExpired = validateReviewedRoutingExclusionManifest([expired], 1_000);
  assert.equal(resolveReviewedRoutingExclusion(singleExpired.compiled, query).excluded, false);
  const singleFuture = validateReviewedRoutingExclusionManifest([future], 1_000);
  assert.equal(resolveReviewedRoutingExclusion(singleFuture.compiled, query).excluded, false);
});
