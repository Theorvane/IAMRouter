import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  evaluateCandidateDestination,
  evaluateGuardrailPolicy,
  type GuardrailContext,
  type GuardrailDestination,
  type GuardrailPolicyInput,
  GuardrailPolicyValidationError,
  type GuardrailScope,
  parseUsdStringToMicros,
  resolveGuardrailPolicy,
  retainUnsettledHoldsAcrossRollover,
  utcCalendarDayWindow,
  utcCalendarMonthWindow,
  validateGuardrailScopes,
} from '../src/policy/guardrail-policy.ts';
import {
  DEFAULT_RETENTION_POSTURES,
  DEFAULT_UNVERIFIED_PROVIDER_KINDS,
  decodeCredentialRevision,
  defaultRetentionPosture,
  encodeCredentialRevision,
  evaluateRetentionEligibility,
  isJevAllowedUnderZdr,
  isStoredCacheOperationAllowedUnderZdr,
  isStoredContentAllowedUnderZdr,
  type RetentionAttestation,
  type RetentionTarget,
  validateRetentionAttestations,
} from '../src/policy/retention-evidence.ts';

const NOW_MS = Date.parse('2026-12-30T12:00:00.000Z');

function context(overrides: Partial<GuardrailContext> = {}): GuardrailContext {
  return {
    orgId: 'org-1',
    principalId: 'principal-1',
    keyId: 'key-1',
    routerId: 'router/jev',
    ...overrides,
  };
}

function scope(overrides: Partial<GuardrailScope> = {}): GuardrailScope {
  return {
    scopeKind: 'org',
    scopeId: 'org-1',
    version: 1,
    generation: 1,
    ...overrides,
  };
}

function destination(overrides: Partial<GuardrailDestination> = {}): GuardrailDestination {
  return {
    providerKind: 'google',
    accountId: 'account-1',
    modelId: 'm1',
    region: 'us',
    ...overrides,
  };
}

function policyInput(overrides: Partial<GuardrailPolicyInput> = {}): GuardrailPolicyInput {
  return {
    scopes: [],
    context: context(),
    destination: destination(),
    nowMs: NOW_MS,
    ...overrides,
  };
}

function target(overrides: Partial<RetentionTarget> = {}): RetentionTarget {
  return {
    providerKind: 'groq',
    origin: 'https://api.groq.com',
    path: '/openai/v1/chat/completions',
    operation: 'chat_completions',
    accountId: 'account-groq',
    credentialRevision: 'rev-1',
    upstreamModelId: 'llama-3.1-8b-instant',
    modelVersion: '1.0',
    region: 'us-east-1',
    tierOrPlan: 'standard',
    ...overrides,
  };
}

function attestation(overrides: Partial<RetentionAttestation> = {}): RetentionAttestation {
  return {
    attestationId: 'att-1',
    ...target(),
    posture: 'verified_zdr',
    trainingPolicy: 'no_training',
    collectionPolicy: 'no_collection',
    cachePolicy: 'no_persistent_cache',
    evidenceUrl: 'https://vendor.example.com/legal/zdr-2026',
    contractRevision: 'contract-2026-12',
    reviewer: 'security-reviewer',
    verifiedAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2027-06-01T00:00:00.000Z',
    revokedAt: null,
    generation: 1,
    ...overrides,
  };
}

test('allowlists intersect and denylists union across org, principal, key, router and provider account scopes', () => {
  const scopes: GuardrailScope[] = [
    scope({
      scopeKind: 'org',
      scopeId: 'org-1',
      version: 3,
      generation: 7,
      allowedProviders: ['google', 'groq', 'mistral'],
      allowedModels: null,
      deniedModels: ['bad'],
      allowedRegions: null,
      deniedRegions: [],
    }),
    scope({
      scopeKind: 'principal',
      scopeId: 'principal-1',
      version: 2,
      generation: 4,
      allowedProviders: ['google', 'groq', 'mistral'],
      allowedModels: ['m1', 'm2', 'bad'],
      deniedRegions: ['eu'],
    }),
    scope({
      scopeKind: 'key',
      scopeId: 'key-1',
      version: 1,
      generation: 2,
      allowedProviders: ['google', 'groq', 'mistral'],
      allowedModels: ['m1', 'm2'],
      allowedRegions: ['us', 'eu', 'ap'],
    }),
    scope({
      scopeKind: 'router',
      scopeId: 'router/jev',
      version: 5,
      generation: 9,
      allowedProviders: ['google', 'groq', 'mistral'],
      allowedModels: ['m1', 'm2'],
      allowedRegions: ['us', 'eu', 'ap'],
      sessionAffinityEnabled: true,
    }),
    scope({
      scopeKind: 'provider_account',
      scopeId: 'account-1',
      version: 4,
      generation: 8,
      allowedProviders: ['google', 'mistral'],
      allowedModels: ['m1', 'm2'],
      deniedProviders: ['mistral'],
      deniedRegions: ['ap'],
    }),
    scope({
      scopeKind: 'principal',
      scopeId: 'other-principal',
      allowedProviders: [],
      deniedModels: ['m1'],
      deniedRegions: ['us'],
    }),
  ];

  const resolved = resolveGuardrailPolicy(policyInput({ scopes }));
  assert.deepEqual(resolved.allowedProviders, ['google', 'mistral']);
  assert.deepEqual(resolved.deniedProviders, ['mistral']);
  assert.deepEqual(resolved.allowedModels, ['m1', 'm2']);
  assert.deepEqual(resolved.deniedModels, ['bad']);
  assert.deepEqual(resolved.allowedRegions, ['us', 'eu', 'ap']);
  assert.deepEqual(resolved.deniedRegions, ['ap', 'eu']);
  assert.equal(resolved.sessionAffinityEnabled, true);
  assert.deepEqual(
    resolved.matchedScopes.map((entry) => [
      entry.scopeKind,
      entry.scopeId,
      entry.version,
      entry.generation,
    ]),
    [
      ['org', 'org-1', 3, 7],
      ['principal', 'principal-1', 2, 4],
      ['key', 'key-1', 1, 2],
      ['router', 'router/jev', 5, 9],
      ['provider_account', 'account-1', 4, 8],
    ],
  );

  const allowed = evaluateGuardrailPolicy(policyInput({ scopes }));
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.reasonCode, 'allowed');
  assert.deepEqual(allowed.exclusions, []);

  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({ scopes, destination: destination({ providerKind: 'mistral' }) }),
    ).reasonCode,
    'denied_provider',
  );
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({ scopes, destination: destination({ providerKind: 'groq' }) }),
    ).reasonCode,
    'provider_not_allowed',
  );
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes, destination: destination({ modelId: 'bad' }) }))
      .reasonCode,
    'denied_model',
  );
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes, destination: destination({ modelId: 'm3' }) }))
      .reasonCode,
    'model_not_allowed',
  );
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes, destination: destination({ region: 'eu' }) }))
      .reasonCode,
    'denied_region',
  );
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes, destination: destination({ region: 'ca' }) }))
      .reasonCode,
    'region_not_allowed',
  );

  const otherAccount = evaluateGuardrailPolicy(
    policyInput({
      scopes,
      destination: destination({ providerKind: 'mistral', accountId: 'other' }),
    }),
  );
  assert.equal(otherAccount.decision, 'allow');
  assert.deepEqual(otherAccount.allowedProviders, ['google', 'groq', 'mistral']);
  assert.deepEqual(otherAccount.exclusions, []);

  const denied = evaluateGuardrailPolicy(
    policyInput({
      scopes,
      destination: destination({ providerKind: 'openai', accountId: 'other' }),
    }),
  );
  assert.equal(denied.decision, 'deny');
  assert.equal(denied.reasonCode, 'provider_not_allowed');
  assert.deepEqual(denied.exclusions, [
    {
      providerKind: 'openai',
      accountId: 'other',
      modelId: 'm1',
      region: 'us',
      reasonCode: 'provider_not_allowed',
    },
  ]);
});

test('deny always beats allow, including contradictions inside one scope and empty allowlists', () => {
  const contradictory = scope({
    allowedProviders: ['google'],
    deniedProviders: ['google'],
    allowedModels: ['m1'],
    deniedModels: ['m1'],
    allowedRegions: ['us'],
    deniedRegions: ['us'],
  });
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes: [contradictory] })).reasonCode,
    'denied_provider',
  );
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({
        scopes: [{ ...contradictory, deniedProviders: [] }],
        destination: destination({ providerKind: 'google' }),
      }),
    ).reasonCode,
    'denied_model',
  );
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({
        scopes: [{ ...contradictory, deniedProviders: [], deniedModels: [] }],
        destination: destination({ providerKind: 'google' }),
      }),
    ).reasonCode,
    'denied_region',
  );
  const empty = evaluateGuardrailPolicy(
    policyInput({ scopes: [scope({ allowedProviders: [], allowedModels: [] })] }),
  );
  assert.equal(empty.decision, 'deny');
  assert.equal(empty.reasonCode, 'provider_not_allowed');
});

test('list entries are normalized trimmed exact strings and case-safe, without widening across scopes', () => {
  const scopes = [
    scope({
      allowedProviders: [' google ', ' google '],
      allowedModels: [' m1 ', 'm1'],
      allowedRegions: null,
    }),
  ];
  const normalized = validateGuardrailScopes(scopes);
  assert.deepEqual(normalized[0]?.allowedProviders, ['google']);
  assert.deepEqual(normalized[0]?.allowedModels, ['m1']);
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({ scopes, destination: destination({ providerKind: 'google', modelId: 'm1' }) }),
    ).decision,
    'allow',
  );
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({ scopes, destination: destination({ providerKind: 'Google' }) }),
    ).reasonCode,
    'provider_not_allowed',
  );
  assert.throws(() => validateGuardrailScopes([scope({ allowedProviders: [' '] })]));
  assert.throws(() => validateGuardrailScopes([scope({ deniedModels: [7 as unknown as string] })]));
});

test('validation fails closed for unknown keys, malformed numbers, invalid IDs, duplicates and bad thresholds', () => {
  const rejects = (candidate: unknown) =>
    assert.throws(
      () => validateGuardrailScopes([candidate]),
      GuardrailPolicyValidationError,
      `expected rejection for ${JSON.stringify(candidate)}`,
    );

  rejects({ ...scope(), extra: true });
  rejects({ ...scope(), scopeKind: 'account' });
  rejects({ ...scope(), scopeKind: '*' });
  rejects({ ...scope(), scopeId: '' });
  rejects({ ...scope(), scopeId: ' org-1' });
  rejects({ ...scope(), scopeId: '*' });
  rejects({ ...scope(), version: 0 });
  rejects({ ...scope(), version: -1 });
  rejects({ ...scope(), version: 1.5 });
  rejects({ ...scope(), version: Number.NaN });
  rejects({ ...scope(), generation: 0 });
  rejects({ ...scope(), generation: Number.POSITIVE_INFINITY });
  rejects({ ...scope(), requireZdr: 'true' });
  rejects({ ...scope(), sessionAffinityEnabled: 'yes' });
  rejects({ ...scope({ scopeKind: 'principal' }), sessionAffinityEnabled: true });
  rejects({ ...scope(), dailyUsdMicros: -1 });
  rejects({ ...scope(), dailyUsdMicros: 1.5 });
  rejects({ ...scope(), dailyUsdMicros: Number.NaN });
  rejects({ ...scope(), dailyUsdMicros: Number.POSITIVE_INFINITY });
  rejects({ ...scope(), monthlyUsdMicros: '1000000' });
  rejects({ ...scope(), dailyTokens: -1 });
  rejects({ ...scope(), monthlyTokens: 2.5 });
  rejects({ ...scope(), requestsPerMinute: 0 });
  rejects({ ...scope(), requestsPerDay: 1.2 });
  rejects({ ...scope(), alertThresholdPercent: 0 });
  rejects({ ...scope(), alertThresholdPercent: 100 });
  rejects({ ...scope(), alertThresholdPercent: 80.5 });
  rejects({ ...scope(), alertThresholdPercent: null });
  rejects({ ...scope(), allowedProviders: 'google' });
  rejects({ ...scope(), deniedProviders: [1] });
  const missingVersion = { ...scope() } as Record<string, unknown>;
  delete missingVersion.version;
  rejects(missingVersion);
  const missingGeneration = { ...scope() } as Record<string, unknown>;
  delete missingGeneration.generation;
  rejects(missingGeneration);

  assert.throws(() => validateGuardrailScopes([scope(), scope()]), GuardrailPolicyValidationError);

  const invalidPolicy = evaluateGuardrailPolicy(policyInput({ scopes: [scope(), scope()] }));
  assert.equal(invalidPolicy.decision, 'deny');
  assert.equal(invalidPolicy.reasonCode, 'invalid_policy');
  assert.equal(invalidPolicy.effectiveZdrRequired, true);
  assert.equal(invalidPolicy.effectiveCaps, null);
  assert.ok((invalidPolicy.validationErrors ?? []).length > 0);

  const unknownInput = evaluateGuardrailPolicy({
    ...policyInput(),
    prompt: 'do not echo me',
  } as GuardrailPolicyInput);
  assert.equal(unknownInput.decision, 'deny');
  assert.equal(unknownInput.reasonCode, 'invalid_policy');

  const invalidContext = evaluateGuardrailPolicy({
    ...policyInput(),
    context: { ...context(), orgId: '' },
  });
  assert.equal(invalidContext.decision, 'deny');
  assert.equal(invalidContext.reasonCode, 'invalid_context');

  const invalidDestination = evaluateGuardrailPolicy({
    ...policyInput(),
    destination: { ...destination(), prompt: 'secret prompt text' } as GuardrailDestination,
  });
  assert.equal(invalidDestination.decision, 'deny');
  assert.equal(invalidDestination.reasonCode, 'invalid_destination');
  assert.equal(JSON.stringify(invalidDestination).includes('secret prompt text'), false);

  const unmatchedContextAccount = evaluateGuardrailPolicy(
    policyInput({ context: context({ accountId: 'other-account' }) }),
  );
  assert.equal(unmatchedContextAccount.reasonCode, 'invalid_context');

  const wrongNow = evaluateGuardrailPolicy({
    ...policyInput(),
    nowMs: Number.NaN,
  });
  assert.equal(wrongNow.decision, 'deny');
  assert.equal(wrongNow.reasonCode, 'invalid_input');
});

test('exact decimal USD strings parse to integer micro-USD without floating-point drift', () => {
  assert.equal(parseUsdStringToMicros('0'), 0);
  assert.equal(parseUsdStringToMicros('1'), 1_000_000);
  assert.equal(parseUsdStringToMicros('0.5'), 500_000);
  assert.equal(parseUsdStringToMicros('0.1'), 100_000);
  assert.equal(parseUsdStringToMicros('19.99'), 19_990_000);
  assert.equal(parseUsdStringToMicros('1.15'), 1_150_000);
  assert.equal(parseUsdStringToMicros('0.000001'), 1);
  assert.equal(parseUsdStringToMicros('123456789.123456'), 123_456_789_123_456);
  for (const invalid of [
    '',
    ' 1',
    '1 ',
    '-1',
    '+1',
    '01',
    '1.',
    '.5',
    '1.0000001',
    '1e3',
    '1,000',
    'NaN',
    'Infinity',
    '0x10',
    '9007199255',
  ]) {
    assert.throws(() => parseUsdStringToMicros(invalid), `expected rejection for ${invalid}`);
  }
});

test('caps stay explicitly nullable with no invented monetary defaults and default alerts only when capped', () => {
  const uncapped = evaluateGuardrailPolicy(policyInput({ scopes: [scope()] }));
  assert.equal(uncapped.decision, 'allow');
  assert.deepEqual(uncapped.effectiveCaps, {
    dailyUsdMicros: null,
    monthlyUsdMicros: null,
    dailyTokens: null,
    monthlyTokens: null,
    requestsPerMinute: null,
    requestsPerDay: null,
    alertThresholdPercent: null,
    anyCapConfigured: false,
  });

  const explicitNulls = evaluateGuardrailPolicy(
    policyInput({
      scopes: [
        scope({
          dailyUsdMicros: null,
          monthlyUsdMicros: null,
          dailyTokens: null,
          monthlyTokens: null,
          requestsPerMinute: null,
          requestsPerDay: null,
        }),
      ],
    }),
  );
  assert.deepEqual(explicitNulls.effectiveCaps, uncapped.effectiveCaps);

  const tokenCap = evaluateGuardrailPolicy(policyInput({ scopes: [scope({ dailyTokens: 1000 })] }));
  assert.deepEqual(tokenCap.effectiveCaps, {
    dailyUsdMicros: null,
    monthlyUsdMicros: null,
    dailyTokens: 1000,
    monthlyTokens: null,
    requestsPerMinute: null,
    requestsPerDay: null,
    alertThresholdPercent: 80,
    anyCapConfigured: true,
  });

  const intersected = evaluateGuardrailPolicy(
    policyInput({
      scopes: [
        scope({
          dailyUsdMicros: 5_000_000,
          monthlyUsdMicros: 50_000_000,
          dailyTokens: 1000,
          monthlyTokens: 10_000,
          requestsPerMinute: 60,
          requestsPerDay: 10_000,
          alertThresholdPercent: 90,
        }),
        scope({
          scopeKind: 'key',
          scopeId: 'key-1',
          dailyUsdMicros: 2_500_000,
          monthlyUsdMicros: null,
          dailyTokens: 500,
          monthlyTokens: null,
          requestsPerMinute: 30,
          requestsPerDay: null,
          alertThresholdPercent: 70,
        }),
        scope({
          scopeKind: 'router',
          scopeId: 'router/jev',
          dailyTokens: 0,
          alertThresholdPercent: 95,
        }),
      ],
    }),
  );
  assert.deepEqual(intersected.effectiveCaps, {
    dailyUsdMicros: 2_500_000,
    monthlyUsdMicros: 50_000_000,
    dailyTokens: 0,
    monthlyTokens: 10_000,
    requestsPerMinute: 30,
    requestsPerDay: 10_000,
    alertThresholdPercent: 70,
    anyCapConfigured: true,
  });
});

test('UTC calendar day and month windows use half-open boundaries across rollover and leap years', () => {
  const endOfYear = Date.parse('2026-12-31T23:59:59.999Z');
  const day = utcCalendarDayWindow(endOfYear);
  assert.deepEqual(day, {
    key: 'utc-day:2026-12-31',
    startMs: Date.parse('2026-12-31T00:00:00.000Z'),
    endMs: Date.parse('2027-01-01T00:00:00.000Z'),
    startIso: '2026-12-31T00:00:00.000Z',
    endIso: '2027-01-01T00:00:00.000Z',
  });
  const month = utcCalendarMonthWindow(endOfYear);
  assert.deepEqual(month, {
    key: 'utc-month:2026-12',
    startMs: Date.parse('2026-12-01T00:00:00.000Z'),
    endMs: Date.parse('2027-01-01T00:00:00.000Z'),
    startIso: '2026-12-01T00:00:00.000Z',
    endIso: '2027-01-01T00:00:00.000Z',
  });

  const leapDay = utcCalendarDayWindow(Date.parse('2028-02-29T12:00:00.000Z'));
  assert.equal(leapDay.startIso, '2028-02-29T00:00:00.000Z');
  assert.equal(leapDay.endIso, '2028-03-01T00:00:00.000Z');
  assert.equal(
    utcCalendarMonthWindow(Date.parse('2028-02-15T00:00:00.000Z')).endIso,
    '2028-03-01T00:00:00.000Z',
  );
  assert.equal(
    utcCalendarMonthWindow(Date.parse('2026-02-15T00:00:00.000Z')).endIso,
    '2026-03-01T00:00:00.000Z',
  );
  assert.equal(
    utcCalendarMonthWindow(Date.parse('2026-01-01T00:00:00.000Z')).startIso,
    '2026-01-01T00:00:00.000Z',
  );

  for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, -1]) {
    assert.throws(() => utcCalendarDayWindow(invalid));
    assert.throws(() => utcCalendarMonthWindow(invalid));
  }
});

test('unsettled holds are retained across rollover with stable window metadata', () => {
  const previousWindow = utcCalendarDayWindow(Date.parse('2026-12-31T12:00:00.000Z'));
  const nextWindow = utcCalendarDayWindow(Date.parse('2027-01-01T00:00:00.000Z'));
  const holds = [
    { holdId: 'hold-old', windowKey: previousWindow.key },
    { holdId: 'hold-old-2', windowKey: previousWindow.key },
    { holdId: 'hold-new', windowKey: nextWindow.key },
  ];
  const rolled = retainUnsettledHoldsAcrossRollover(holds, nextWindow);
  assert.equal(rolled.windowKey, 'utc-day:2027-01-01');
  assert.deepEqual(
    rolled.retained.map((hold) => [hold.holdId, hold.windowKey, hold.carriedAcrossRollover]),
    [
      ['hold-old', 'utc-day:2026-12-31', true],
      ['hold-old-2', 'utc-day:2026-12-31', true],
      ['hold-new', 'utc-day:2027-01-01', false],
    ],
  );
  assert.throws(() => retainUnsettledHoldsAcrossRollover(holds, { key: '' }));
  assert.throws(() =>
    retainUnsettledHoldsAcrossRollover(
      [{ windowKey: 1 } as unknown as { windowKey: string }],
      nextWindow,
    ),
  );
});

test('requireZdr is a strict OR across scopes and the request, with account locks scoped to that account', () => {
  const falseScopes = [
    scope(),
    scope({ scopeKind: 'principal', scopeId: 'principal-1' }),
    scope({ scopeKind: 'key', scopeId: 'key-1' }),
    scope({ scopeKind: 'router', scopeId: 'router/jev' }),
    scope({ scopeKind: 'provider_account', scopeId: 'account-1' }),
  ];
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes: falseScopes })).effectiveZdrRequired,
    false,
  );

  for (const trueScope of [
    scope({ requireZdr: true }),
    scope({ scopeKind: 'principal', scopeId: 'principal-1', requireZdr: true }),
    scope({ scopeKind: 'key', scopeId: 'key-1', requireZdr: true }),
    scope({ scopeKind: 'router', scopeId: 'router/jev', requireZdr: true }),
    scope({ scopeKind: 'provider_account', scopeId: 'account-1', requireZdr: true }),
  ]) {
    const withFalsePeers = [
      ...falseScopes.filter(
        (entry) =>
          !(entry.scopeKind === trueScope.scopeKind && entry.scopeId === trueScope.scopeId),
      ),
      trueScope,
    ];
    assert.equal(
      evaluateGuardrailPolicy(policyInput({ scopes: withFalsePeers })).effectiveZdrRequired,
      true,
    );
  }
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes: falseScopes, requestRequireZdr: true }))
      .effectiveZdrRequired,
    true,
  );
  assert.equal(
    evaluateGuardrailPolicy({
      ...policyInput({ scopes: falseScopes }),
      requestRequireZdr: 'yes' as unknown as boolean,
    }).reasonCode,
    'invalid_policy',
  );

  const accountLock = [
    scope({ scopeKind: 'provider_account', scopeId: 'account-1', requireZdr: true }),
  ];
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({ scopes: accountLock, destination: destination({ accountId: 'account-1' }) }),
    ).effectiveZdrRequired,
    true,
  );
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({ scopes: accountLock, destination: destination({ accountId: 'account-2' }) }),
    ).effectiveZdrRequired,
    false,
  );
  const resolvedForAccount = resolveGuardrailPolicy({
    scopes: accountLock,
    context: context({ accountId: 'account-1' }),
    nowMs: NOW_MS,
  });
  assert.equal(resolvedForAccount.effectiveZdrRequired, true);
  assert.equal(resolvedForAccount.matchedScopes.length, 1);
});

test('session affinity defaults to false and requires explicit router-scope opt-in', () => {
  assert.equal(resolveGuardrailPolicy(policyInput({ scopes: [] })).sessionAffinityEnabled, false);
  assert.equal(
    resolveGuardrailPolicy(
      policyInput({
        scopes: [
          scope({ scopeKind: 'router', scopeId: 'router/jev', sessionAffinityEnabled: false }),
        ],
      }),
    ).sessionAffinityEnabled,
    false,
  );
  assert.equal(
    resolveGuardrailPolicy(
      policyInput({
        scopes: [
          scope({ scopeKind: 'router', scopeId: 'router/jev', sessionAffinityEnabled: true }),
        ],
      }),
    ).sessionAffinityEnabled,
    true,
  );
  assert.equal(
    evaluateCandidateDestination(resolveGuardrailPolicy(policyInput({ scopes: [] })), destination())
      .allowed,
    true,
  );
});

test('all six currently allowed providers have explicit unknown default retention posture', () => {
  assert.deepEqual(DEFAULT_UNVERIFIED_PROVIDER_KINDS, [
    'nvidia',
    'ollama',
    'zhipu',
    'groq',
    'google',
    'mistral',
  ]);
  for (const providerKind of DEFAULT_UNVERIFIED_PROVIDER_KINDS) {
    assert.equal(DEFAULT_RETENTION_POSTURES[providerKind], 'unknown');
    assert.equal(defaultRetentionPosture(providerKind), 'unknown');
    const result = evaluateRetentionEligibility(target({ providerKind }), [], {
      nowMs: NOW_MS,
      requireZdr: true,
    });
    assert.equal(result.allowed, false);
    assert.equal(result.reasonCode, 'zdr_evidence_missing');
    assert.equal(result.posture, 'unknown');
  }
  assert.equal(defaultRetentionPosture('unlisted'), 'unknown');
});

test('valid verified ZDR evidence matching every binding field passes strict evaluation', () => {
  const evidence = attestation();
  const result = evaluateRetentionEligibility(target(), [evidence], {
    nowMs: NOW_MS,
    requireZdr: true,
  });
  assert.deepEqual(result, {
    allowed: true,
    reasonCode: 'zdr_verified',
    posture: 'verified_zdr',
    zdrVerified: true,
    requireZdr: true,
    attestationId: 'att-1',
    generation: 1,
  });
  // Boundary: verifiedAt == now is valid, expiresAt == now is expired.
  assert.equal(
    evaluateRetentionEligibility(
      target(),
      [attestation({ verifiedAt: new Date(NOW_MS).toISOString() })],
      {
        nowMs: NOW_MS,
        requireZdr: true,
      },
    ).allowed,
    true,
  );
  assert.equal(
    evaluateRetentionEligibility(
      target(),
      [attestation({ expiresAt: new Date(NOW_MS).toISOString() })],
      {
        nowMs: NOW_MS,
        requireZdr: true,
      },
    ).reasonCode,
    'zdr_evidence_expired',
  );
});

test('missing, malformed, mismatched, revoked, expired, not-yet-valid and conflicting evidence denies closed', () => {
  const requireZdr = { nowMs: NOW_MS, requireZdr: true };
  assert.equal(
    evaluateRetentionEligibility(target(), null, requireZdr).reasonCode,
    'zdr_evidence_missing',
  );
  assert.equal(
    evaluateRetentionEligibility(target(), [], requireZdr).reasonCode,
    'zdr_evidence_missing',
  );
  assert.equal(
    evaluateRetentionEligibility(
      target(),
      'not-array' as unknown as RetentionAttestation[],
      requireZdr,
    ).reasonCode,
    'zdr_evidence_invalid',
  );
  assert.equal(
    evaluateRetentionEligibility(
      target(),
      [{ ...attestation(), unknownKey: 'x' } as unknown as RetentionAttestation],
      requireZdr,
    ).reasonCode,
    'zdr_evidence_invalid',
  );
  for (const invalid of [
    attestation({ posture: 'allowed' as unknown as RetentionAttestation['posture'] }),
    attestation({ trainingPolicy: 'never' as unknown as RetentionAttestation['trainingPolicy'] }),
    attestation({ evidenceUrl: 'http://vendor.example.com/zdr' }),
    attestation({ verifiedAt: 'not-a-date' }),
    attestation({ expiresAt: '2026-12-01T00:00:00.000Z' }),
    attestation({ expiry: '2027-01-01T00:00:00.000Z' } as Partial<RetentionAttestation>),
    attestation({ generation: 0 }),
    { ...attestation(), generation: 1.5 },
  ]) {
    const result = evaluateRetentionEligibility(target(), [invalid], requireZdr);
    assert.equal(result.allowed, false);
    assert.equal(result.reasonCode, 'zdr_evidence_invalid');
  }

  const mismatches: Partial<RetentionTarget>[] = [
    { providerKind: 'google' },
    { origin: 'https://api.other.example' },
    { path: '/v1/chat/completions' },
    { operation: 'embeddings' },
    { accountId: 'account-other' },
    { credentialRevision: 'rev-2' },
    { credentialRevision: 1 },
    { upstreamModelId: 'other-model' },
    { modelVersion: '2.0' },
    { modelVersion: null },
    { region: 'eu-west-1' },
    { tierOrPlan: 'priority' },
  ];
  for (const override of mismatches) {
    const result = evaluateRetentionEligibility(target(override), [attestation()], requireZdr);
    assert.equal(result.allowed, false, JSON.stringify(override));
    assert.equal(result.reasonCode, 'zdr_evidence_mismatch', JSON.stringify(override));
  }
  assert.equal(
    evaluateRetentionEligibility(target(), [attestation()], {
      nowMs: NOW_MS,
      requireZdr: true,
      auxiliaryKind: 'jev_choice',
    }).reasonCode,
    'zdr_evidence_mismatch',
  );

  assert.equal(
    evaluateRetentionEligibility(
      target(),
      [attestation({ revokedAt: '2026-12-15T00:00:00.000Z' })],
      requireZdr,
    ).reasonCode,
    'zdr_evidence_revoked',
  );
  assert.equal(
    evaluateRetentionEligibility(
      target(),
      [attestation({ revokedAt: new Date(NOW_MS).toISOString() })],
      requireZdr,
    ).reasonCode,
    'zdr_evidence_revoked',
  );
  assert.equal(
    evaluateRetentionEligibility(
      target(),
      [
        attestation({
          verifiedAt: '2027-01-01T00:00:00.000Z',
          expiresAt: '2027-06-01T00:00:00.000Z',
        }),
      ],
      requireZdr,
    ).reasonCode,
    'zdr_evidence_not_yet_valid',
  );
  assert.equal(
    evaluateRetentionEligibility(
      target(),
      [
        attestation({
          expiresAt: '2026-12-01T00:00:00.000Z',
          verifiedAt: '2026-11-01T00:00:00.000Z',
        }),
      ],
      requireZdr,
    ).reasonCode,
    'zdr_evidence_expired',
  );

  const conflictingSameGeneration = evaluateRetentionEligibility(
    target(),
    [
      attestation({ attestationId: 'att-1' }),
      attestation({ attestationId: 'att-2', posture: 'retains' }),
    ],
    requireZdr,
  );
  assert.equal(conflictingSameGeneration.allowed, false);
  assert.equal(conflictingSameGeneration.reasonCode, 'zdr_evidence_conflict');

  const conflictingTerms = evaluateRetentionEligibility(
    target(),
    [
      attestation({ attestationId: 'att-1' }),
      attestation({
        attestationId: 'att-2',
        trainingPolicy: 'may_train',
      }),
    ],
    requireZdr,
  );
  assert.equal(conflictingTerms.reasonCode, 'zdr_evidence_conflict');

  const lowerActiveConflict = evaluateRetentionEligibility(
    target(),
    [
      attestation({ attestationId: 'att-1', generation: 1 }),
      attestation({ attestationId: 'att-2', generation: 2, posture: 'unknown' }),
    ],
    requireZdr,
  );
  assert.equal(lowerActiveConflict.allowed, false);
  assert.equal(lowerActiveConflict.reasonCode, 'zdr_evidence_conflict');

  const supersededHistorical = evaluateRetentionEligibility(
    target(),
    [
      attestation({
        attestationId: 'att-old',
        generation: 1,
        expiresAt: '2026-12-15T00:00:00.000Z',
        verifiedAt: '2026-11-01T00:00:00.000Z',
      }),
      attestation({ attestationId: 'att-new', generation: 2 }),
    ],
    requireZdr,
  );
  assert.equal(supersededHistorical.allowed, true);
  assert.equal(supersededHistorical.attestationId, 'att-new');
  assert.equal(supersededHistorical.generation, 2);
});

test('strict ZDR requires verified posture and all three strict policy terms with explicit reasons', () => {
  const requireZdr = { nowMs: NOW_MS, requireZdr: true };
  const cases: [Partial<RetentionAttestation>, string][] = [
    [{ posture: 'retains' }, 'zdr_posture_not_verified'],
    [{ posture: 'unknown' }, 'zdr_posture_not_verified'],
    [{ trainingPolicy: 'may_train' }, 'zdr_training_not_prohibited'],
    [{ trainingPolicy: 'unknown' }, 'zdr_training_not_prohibited'],
    [{ collectionPolicy: 'may_collect' }, 'zdr_collection_not_prohibited'],
    [{ collectionPolicy: 'unknown' }, 'zdr_collection_not_prohibited'],
    [{ cachePolicy: 'persistent_allowed' }, 'zdr_cache_not_prohibited'],
    [{ cachePolicy: 'unknown' }, 'zdr_cache_not_prohibited'],
  ];
  for (const [override, reasonCode] of cases) {
    const result = evaluateRetentionEligibility(target(), [attestation(override)], requireZdr);
    assert.equal(result.allowed, false, reasonCode);
    assert.equal(result.reasonCode, reasonCode);
    assert.equal(result.zdrVerified, false);
  }
});

test('requireZdr false allows with actual posture metadata and never claims verified without matching valid evidence', () => {
  const optional = { nowMs: NOW_MS, requireZdr: false };
  const none = evaluateRetentionEligibility(target(), [], optional);
  assert.equal(none.allowed, true);
  assert.equal(none.reasonCode, 'retention_not_required');
  assert.equal(none.posture, 'unknown');
  assert.equal(none.zdrVerified, false);

  const malformed = evaluateRetentionEligibility(
    target(),
    [{ ...attestation(), posture: 'bogus' } as unknown as RetentionAttestation],
    optional,
  );
  assert.equal(malformed.allowed, true);
  assert.equal(malformed.posture, 'unknown');
  assert.equal(malformed.zdrVerified, false);

  const mismatched = evaluateRetentionEligibility(
    target({ providerKind: 'google' }),
    [attestation()],
    optional,
  );
  assert.equal(mismatched.allowed, true);
  assert.equal(mismatched.posture, 'unknown');
  assert.equal(mismatched.zdrVerified, false);

  const retains = evaluateRetentionEligibility(
    target(),
    [attestation({ posture: 'retains' })],
    optional,
  );
  assert.equal(retains.allowed, true);
  assert.equal(retains.posture, 'retains');
  assert.equal(retains.zdrVerified, false);

  const verified = evaluateRetentionEligibility(target(), [attestation()], optional);
  assert.equal(verified.allowed, true);
  assert.equal(verified.posture, 'verified_zdr');
  assert.equal(verified.zdrVerified, true);

  const nonStrict = evaluateRetentionEligibility(
    target(),
    [attestation({ trainingPolicy: 'may_train' })],
    optional,
  );
  assert.equal(nonStrict.allowed, true);
  assert.equal(nonStrict.posture, 'verified_zdr');
  assert.equal(nonStrict.zdrVerified, false);
});

test('validateRetentionAttestations rejects unknown fields and malformed targets', () => {
  assert.throws(() => validateRetentionAttestations([{ ...attestation(), extra: 1 }]));
  assert.throws(() => validateRetentionAttestations('bad'));
  const badTarget = evaluateRetentionEligibility({ ...target(), extra: 1 } as RetentionTarget, [], {
    nowMs: NOW_MS,
    requireZdr: true,
  });
  assert.equal(badTarget.allowed, false);
  assert.equal(badTarget.reasonCode, 'invalid_target');
  assert.equal(
    evaluateRetentionEligibility(
      { ...target(), extra: 'secret' } as RetentionTarget,
      [attestation()],
      { nowMs: NOW_MS, requireZdr: true },
    ).allowed,
    false,
  );
  assert.equal(
    evaluateRetentionEligibility(target(), [attestation()], {
      nowMs: Number.NaN,
      requireZdr: true,
    }).allowed,
    false,
  );
  assert.equal(
    evaluateRetentionEligibility(target(), [attestation()], {
      nowMs: NOW_MS,
      requireZdr: 'yes' as unknown as boolean,
    }).allowed,
    false,
  );
});

test('Jev Choice, judge and live preview are denied without exact verified ZDR evidence even when sharePrompt is false', () => {
  const jevTarget = target({
    providerKind: 'sanhouse',
    origin: 'https://jev.example.com',
    path: '/v1/choice',
    operation: 'jev_choice',
    accountId: 'account-jev',
    credentialRevision: 'jev-rev-1',
    upstreamModelId: 'jev-model',
    modelVersion: null,
    region: 'global',
    tierOrPlan: 'standard',
  });
  const jevEvidence = attestation({
    ...jevTarget,
    attestationId: 'jev-att',
  });

  assert.equal(
    isJevAllowedUnderZdr(jevTarget, [], {
      nowMs: NOW_MS,
      sharePrompt: false,
      auxiliaryKind: 'jev_choice',
    }),
    false,
  );
  assert.equal(
    isJevAllowedUnderZdr(jevTarget, [], {
      nowMs: NOW_MS,
      sharePrompt: true,
      auxiliaryKind: 'jev_choice',
    }),
    false,
  );
  assert.equal(
    isJevAllowedUnderZdr(jevTarget, [attestation()], {
      nowMs: NOW_MS,
      sharePrompt: false,
      auxiliaryKind: 'jev_choice',
    }),
    false,
  );
  assert.equal(
    isJevAllowedUnderZdr(jevTarget, [jevEvidence], {
      nowMs: NOW_MS,
      sharePrompt: false,
      auxiliaryKind: 'jev_choice',
    }),
    true,
  );
  assert.equal(
    isJevAllowedUnderZdr(jevTarget, [jevEvidence], {
      nowMs: NOW_MS,
      sharePrompt: true,
      auxiliaryKind: 'jev_choice',
    }),
    true,
  );
  assert.equal(
    isJevAllowedUnderZdr(jevTarget, [jevEvidence], {
      nowMs: NOW_MS,
      sharePrompt: 'false' as unknown as boolean,
      auxiliaryKind: 'jev_choice',
    }),
    false,
  );
  for (const auxiliaryKind of ['jev_judge', 'jev_live_preview'] as const) {
    const kindTarget = target({ ...jevTarget, operation: auxiliaryKind });
    assert.equal(
      isJevAllowedUnderZdr(kindTarget, [], {
        nowMs: NOW_MS,
        sharePrompt: false,
        auxiliaryKind,
      }),
      false,
    );
    assert.equal(
      isJevAllowedUnderZdr(kindTarget, [jevEvidence], {
        nowMs: NOW_MS,
        sharePrompt: false,
        auxiliaryKind,
      }),
      false,
    );
    assert.equal(
      isJevAllowedUnderZdr(
        kindTarget,
        [attestation({ ...kindTarget, attestationId: 'jev-kind' })],
        {
          nowMs: NOW_MS,
          sharePrompt: false,
          auxiliaryKind,
        },
      ),
      true,
    );
  }
});

test('stored cache create/reference and cached_content alias are forbidden under ZDR while cleanup delete is flagged', () => {
  for (const cacheKind of ['google_cache', 'cached_content']) {
    for (const operation of ['create', 'reference']) {
      const denied = isStoredCacheOperationAllowedUnderZdr({ cacheKind, operation });
      assert.equal(denied.allowed, false, `${cacheKind}:${operation}`);
      assert.equal(denied.reasonCode, 'zdr_stored_cache_forbidden');
      assert.equal(denied.cleanupDeleteOnly, false);
    }
    const deleted = isStoredCacheOperationAllowedUnderZdr({ cacheKind, operation: 'delete' });
    assert.equal(deleted.allowed, true);
    assert.equal(deleted.reasonCode, 'cleanup_delete_only');
    assert.equal(deleted.cleanupDeleteOnly, true);
  }
  assert.equal(
    isStoredCacheOperationAllowedUnderZdr({ cacheKind: 'other', operation: 'create' }).allowed,
    false,
  );
  assert.equal(
    isStoredCacheOperationAllowedUnderZdr({ cacheKind: 'google_cache', operation: 'other' })
      .reasonCode,
    'invalid_cache_operation',
  );
  assert.equal(isStoredContentAllowedUnderZdr(true), false);
  assert.equal(isStoredContentAllowedUnderZdr(false), true);
});

test('SQL contract declares non-deferrable keys, fail-closed constraints, nullable caps and HTTPS evidence', async () => {
  const sql = await readFile(
    new URL('../contracts/sql/guardrail-policy.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /CREATE TABLE IF NOT EXISTS guardrail_policy_scope/);
  assert.match(sql, /PRIMARY KEY \(scope_kind, scope_id\) NOT DEFERRABLE/);
  assert.match(sql, /version bigint NOT NULL CHECK \(version >= 1\)/);
  assert.match(sql, /generation bigint NOT NULL CHECK \(generation >= 1\)/);
  assert.match(sql, /require_zdr boolean NOT NULL DEFAULT false/);
  assert.match(sql, /session_affinity_enabled boolean NOT NULL DEFAULT false/);
  assert.match(
    sql,
    /daily_usd_micros bigint CHECK \(daily_usd_micros IS NULL OR daily_usd_micros >= 0\)/,
  );
  assert.doesNotMatch(sql, /daily_usd_micros[^,\n]*DEFAULT/i);
  assert.doesNotMatch(sql, /monthly_usd_micros[^,\n]*DEFAULT/i);
  assert.doesNotMatch(sql, /daily_tokens[^,\n]*DEFAULT/i);
  assert.doesNotMatch(sql, /monthly_tokens[^,\n]*DEFAULT/i);
  assert.match(
    sql,
    /requests_per_minute integer CHECK \(requests_per_minute IS NULL OR requests_per_minute >= 1\)/,
  );
  assert.match(
    sql,
    /requests_per_day integer CHECK \(requests_per_day IS NULL OR requests_per_day >= 1\)/,
  );
  assert.match(
    sql,
    /alert_threshold_percent smallint NOT NULL DEFAULT 80 CHECK \(alert_threshold_percent BETWEEN 1 AND 99\)/,
  );
  assert.match(sql, /CREATE TABLE IF NOT EXISTS provider_retention_attestation/);
  assert.match(sql, /attestation_id text PRIMARY KEY NOT DEFERRABLE/);
  assert.match(
    sql,
    /evidence_url text NOT NULL CHECK \(\s*length\(evidence_url\) <= 512\s*AND evidence_url ~ '\^https:\/\//,
  );
  assert.match(sql, /CHECK \(expires_at > verified_at\)/);
  assert.match(sql, /WHERE revoked_at IS NULL/);
  assert.match(
    sql,
    /REVOKE ALL ON guardrail_policy_scope, provider_retention_attestation FROM PUBLIC/,
  );
  assert.match(sql, /posture IN \('verified_zdr','retains','unknown'\)/);

  const db = new PGlite();
  try {
    await db.exec(sql);
    await db.exec(`
      INSERT INTO guardrail_policy_scope (
        scope_kind, scope_id, version, generation, updated_by, updated_at
      ) VALUES ('org', 'org-1', 1, 1, 'operator', '2026-12-30T00:00:00Z');
    `);
    const defaults = await db.query<{ require_zdr: boolean; alert_threshold_percent: number }>(
      'SELECT require_zdr, alert_threshold_percent FROM guardrail_policy_scope',
    );
    assert.deepEqual(defaults.rows, [{ require_zdr: false, alert_threshold_percent: 80 }]);

    await db.exec(`
      INSERT INTO guardrail_policy_scope (
        scope_kind, scope_id, version, generation, daily_usd_micros, requests_per_minute,
        updated_by, updated_at
      ) VALUES ('key', 'key-1', 2, 2, 0, 1, 'operator', '2026-12-30T00:00:00Z');
    `);
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_policy_scope (scope_kind, scope_id, version, generation, daily_usd_micros, updated_by, updated_at)
        VALUES ('router', 'router-1', 1, 1, -1, 'operator', '2026-12-30T00:00:00Z')`),
    );
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_policy_scope (scope_kind, scope_id, version, generation, requests_per_minute, updated_by, updated_at)
        VALUES ('router', 'router-2', 1, 1, 0, 'operator', '2026-12-30T00:00:00Z')`),
    );
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_policy_scope (scope_kind, scope_id, version, generation, alert_threshold_percent, updated_by, updated_at)
        VALUES ('router', 'router-3', 1, 1, 100, 'operator', '2026-12-30T00:00:00Z')`),
    );
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_policy_scope (scope_kind, scope_id, version, generation, updated_by, updated_at)
        VALUES ('org', 'org-1', 2, 3, 'operator', '2026-12-30T00:00:00Z')`),
    );

    const insertAttestation = (overrides: {
      id?: string;
      posture?: string;
      evidenceUrl?: string;
      verifiedAt?: string;
      expiresAt?: string;
      generation?: number;
    }) =>
      db.exec(`
      INSERT INTO provider_retention_attestation (
        attestation_id, provider_kind, origin, path, operation, account_id,
        credential_revision_kind, credential_revision,
        upstream_model_id, model_version, region, tier_or_plan, posture, training_policy,
        collection_policy, cache_policy, evidence_url, contract_revision, reviewer,
        verified_at, expires_at, revoked_at, generation
      ) VALUES (
        '${overrides.id ?? 'att-1'}', 'groq', 'https://api.groq.com', '/openai/v1/chat/completions',
        'chat_completions', 'account-groq', 'string', 'rev-1', 'llama-3.1-8b-instant', NULL, 'us-east-1',
        'standard', '${overrides.posture ?? 'verified_zdr'}', 'no_training', 'no_collection',
        'no_persistent_cache', '${overrides.evidenceUrl ?? 'https://vendor.example.com/zdr'}',
        'contract-2026-12', 'reviewer', '${overrides.verifiedAt ?? '2026-12-01T00:00:00Z'}',
        '${overrides.expiresAt ?? '2027-06-01T00:00:00Z'}', NULL, ${overrides.generation ?? 1}
      )
    `);
    await insertAttestation({});
    await assert.rejects(insertAttestation({ id: 'att-2', posture: 'allowed' }));
    await assert.rejects(
      insertAttestation({ id: 'att-3', evidenceUrl: 'http://vendor.example.com/zdr' }),
    );
    await assert.rejects(
      insertAttestation({
        id: 'att-4',
        verifiedAt: '2026-12-01T00:00:00Z',
        expiresAt: '2026-12-01T00:00:00Z',
      }),
    );
    await assert.rejects(insertAttestation({ id: 'att-5', generation: 0 }));
    const index = await db.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'provider_retention_attestation'",
    );
    assert.ok(index.rows.some((row) => row.indexname.includes('active_lookup')));
  } finally {
    await db.close();
  }
});

test('candidate evaluation is bound to the resolved account and fails closed on unbound or cross-account reuse', () => {
  const accountScopes = [
    scope({
      scopeKind: 'provider_account',
      scopeId: 'account-a',
      requireZdr: true,
      deniedProviders: ['google'],
    }),
  ];
  const resolvedUnbound = resolveGuardrailPolicy({
    scopes: accountScopes,
    context: context(),
    nowMs: NOW_MS,
  });
  assert.equal(resolvedUnbound.resolvedAccountId, null);
  const unbound = evaluateCandidateDestination(
    resolvedUnbound,
    destination({ accountId: 'account-b' }),
  );
  assert.equal(unbound.allowed, false);
  assert.equal(unbound.reasonCode, 'account_scope_unbound');

  const resolvedA = resolveGuardrailPolicy(
    policyInput({
      scopes: accountScopes,
      destination: destination({ accountId: 'account-a' }),
    }),
  );
  assert.equal(resolvedA.resolvedAccountId, 'account-a');
  assert.equal(resolvedA.effectiveZdrRequired, true);
  const crossAccount = evaluateCandidateDestination(
    resolvedA,
    destination({ accountId: 'account-b' }),
  );
  assert.equal(crossAccount.allowed, false);
  assert.equal(crossAccount.reasonCode, 'account_scope_mismatch');

  const resolvedB = resolveGuardrailPolicy(
    policyInput({
      scopes: accountScopes,
      destination: destination({ accountId: 'account-b' }),
    }),
  );
  assert.equal(resolvedB.resolvedAccountId, 'account-b');
  assert.equal(resolvedB.effectiveZdrRequired, false);
  assert.equal(
    evaluateCandidateDestination(resolvedB, destination({ accountId: 'account-b' })).allowed,
    true,
  );
  const deniedSameAccount = evaluateCandidateDestination(
    resolvedA,
    destination({ accountId: 'account-a', providerKind: 'google' }),
  );
  assert.equal(deniedSameAccount.allowed, false);
  assert.equal(deniedSameAccount.reasonCode, 'denied_provider');
  assert.equal(
    evaluateCandidateDestination(
      resolveGuardrailPolicy({
        scopes: accountScopes,
        context: context({ accountId: 'account-a' }),
        nowMs: NOW_MS,
      }),
      destination({ accountId: 'account-a', providerKind: 'openai' }),
    ).allowed,
    true,
  );
});

test('single-org validation rejects conflicting org scope IDs and context mismatch while allowing zero org rows', () => {
  assert.throws(
    () => validateGuardrailScopes([scope({ scopeId: 'org-1' }), scope({ scopeId: 'org-2' })]),
    GuardrailPolicyValidationError,
  );
  assert.throws(() =>
    resolveGuardrailPolicy({
      scopes: [scope({ scopeId: 'org-2' })],
      context: context({ orgId: 'org-1' }),
      nowMs: NOW_MS,
    }),
  );
  const mismatch = evaluateGuardrailPolicy({
    scopes: [scope({ scopeId: 'org-2' })],
    context: context({ orgId: 'org-1' }),
    nowMs: NOW_MS,
  });
  assert.equal(mismatch.decision, 'deny');
  assert.equal(mismatch.reasonCode, 'invalid_context');
  assert.equal(
    evaluateGuardrailPolicy(policyInput({ scopes: [scope({ scopeId: 'org-1' })] })).decision,
    'allow',
  );
  assert.equal(
    evaluateGuardrailPolicy(
      policyInput({
        scopes: [scope({ scopeKind: 'principal', scopeId: 'principal-1' })],
      }),
    ).decision,
    'allow',
  );
});

test('allowlists distinguish unrestricted null from configured empty deny-all arrays', () => {
  const unrestricted = resolveGuardrailPolicy(policyInput({ scopes: [] }));
  assert.equal(unrestricted.allowedProviders, null);
  assert.equal(unrestricted.allowedModels, null);
  assert.equal(unrestricted.allowedRegions, null);
  const denyAll = resolveGuardrailPolicy(
    policyInput({
      scopes: [scope({ allowedProviders: [], allowedModels: [], allowedRegions: [] })],
    }),
  );
  assert.deepEqual(denyAll.allowedProviders, []);
  assert.deepEqual(denyAll.allowedModels, []);
  assert.deepEqual(denyAll.allowedRegions, []);
});

test('retention validation requires a strict HTTPS origin and a valid HTTPS evidence document URL', () => {
  const requireZdr = { nowMs: NOW_MS, requireZdr: true };
  for (const origin of [
    'https://api.groq.com/path?x=1',
    'https://api.groq.com#frag',
    'https://',
    'https://api.groq.com/',
    'https://user:pass@api.groq.com',
    'http://api.groq.com',
    'https://api.groq.com:abc',
  ]) {
    const result = evaluateRetentionEligibility(target(), [attestation({ origin })], requireZdr);
    assert.equal(result.allowed, false, origin);
    assert.equal(result.reasonCode, 'zdr_evidence_invalid', origin);
    const badTarget = evaluateRetentionEligibility(
      target({ origin }),
      [attestation({ origin })],
      requireZdr,
    );
    assert.equal(badTarget.allowed, false, origin);
    assert.equal(badTarget.reasonCode, 'invalid_target', origin);
  }
  for (const evidenceUrl of [
    'https://',
    'https:///path',
    'http://vendor.example.com/zdr',
    'https://user:pass@vendor.example.com/zdr',
    'not a url',
  ]) {
    const result = evaluateRetentionEligibility(
      target(),
      [attestation({ evidenceUrl })],
      requireZdr,
    );
    assert.equal(result.allowed, false, evidenceUrl);
    assert.equal(result.reasonCode, 'zdr_evidence_invalid', evidenceUrl);
  }
  const ok = evaluateRetentionEligibility(
    target({ origin: 'https://api.groq.com:8443' }),
    [
      attestation({
        origin: 'https://api.groq.com:8443',
        evidenceUrl: 'https://vendor.example.com/legal/zdr?rev=2',
      }),
    ],
    requireZdr,
  );
  assert.equal(ok.allowed, true);
});

test('Round 2: strict host and port policy rejects bare hosts, invalid ports and IP literals identically in TS and SQL', async () => {
  const requireZdr = { nowMs: NOW_MS, requireZdr: true };
  const invalidOrigins = [
    'https://vendor',
    'https://vendor/legal',
    'https://vendor.example:0',
    'https://vendor.example:65536',
    'https://vendor.example:99999',
    'https://vendor.example:0443',
    'https://127.0.0.1',
    'https://127.0.0.1:443',
    'https://[::1]',
    'https://[::1]:8443',
    'https://vendor.123',
    'https://vendor.example.',
  ];
  for (const origin of invalidOrigins) {
    const result = evaluateRetentionEligibility(target(), [attestation({ origin })], requireZdr);
    assert.equal(result.allowed, false, origin);
    assert.equal(result.reasonCode, 'zdr_evidence_invalid', origin);
  }
  const invalidEvidenceUrls = [
    'https://vendor/legal',
    'https://vendor.example:0/zdr',
    'https://vendor.example:65536/zdr',
    'https://vendor.example:99999/zdr',
    'https://vendor.example:0443/zdr',
    'https://127.0.0.1/legal',
    'https://[::1]/legal',
    'https://vendor.123/legal',
  ];
  for (const evidenceUrl of invalidEvidenceUrls) {
    const result = evaluateRetentionEligibility(
      target(),
      [attestation({ evidenceUrl })],
      requireZdr,
    );
    assert.equal(result.allowed, false, evidenceUrl);
    assert.equal(result.reasonCode, 'zdr_evidence_invalid', evidenceUrl);
  }
  const validPairs: [string, string][] = [
    ['https://vendor.example', 'https://vendor.example/legal'],
    ['https://vendor.example:443', 'https://vendor.example/legal?rev=2'],
    ['https://api.groq.com:8443', 'https://vendor.example:8443/legal/zdr?rev=2&lang=en'],
  ];
  for (const [origin, evidenceUrl] of validPairs) {
    const result = evaluateRetentionEligibility(
      target({ origin }),
      [attestation({ origin, evidenceUrl })],
      requireZdr,
    );
    assert.equal(result.allowed, true, `${origin} ${evidenceUrl}`);
  }

  const sql = await readFile(
    new URL('../contracts/sql/guardrail-policy.sql', import.meta.url),
    'utf8',
  );
  const db = new PGlite();
  try {
    await db.exec(sql);
    let counter = 0;
    const insert = (origin: string, evidenceUrl: string) => {
      counter++;
      return db.exec(`INSERT INTO provider_retention_attestation (
        attestation_id, provider_kind, origin, path, operation, account_id,
        credential_revision_kind, credential_revision, upstream_model_id, model_version, region,
        tier_or_plan, posture, training_policy, collection_policy, cache_policy, evidence_url,
        contract_revision, reviewer, verified_at, expires_at, revoked_at, generation
      ) VALUES ('r2-${counter}', 'groq', '${origin}', '/openai/v1/chat/completions',
        'chat_completions', 'account-groq', 'string', 'rev-1', 'llama-3.1-8b-instant', NULL,
        'us-east-1', 'standard', 'verified_zdr', 'no_training', 'no_collection',
        'no_persistent_cache', '${evidenceUrl}', 'contract-2026-12', 'reviewer',
        '2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z', NULL, 1)`);
    };
    for (const [origin, evidenceUrl] of validPairs) {
      await insert(origin, evidenceUrl);
    }
    for (const origin of invalidOrigins) {
      await assert.rejects(insert(origin, 'https://vendor.example/legal'), origin);
    }
    for (const evidenceUrl of invalidEvidenceUrls) {
      await assert.rejects(insert('https://vendor.example', evidenceUrl), evidenceUrl);
    }
  } finally {
    await db.close();
  }
});

test('credential revisions encode losslessly with an explicit kind discriminator and exact TS matching', () => {
  assert.deepEqual(encodeCredentialRevision('7'), { kind: 'string', value: '7' });
  assert.deepEqual(encodeCredentialRevision(7), { kind: 'number', value: '7' });
  assert.deepEqual(encodeCredentialRevision(0), { kind: 'number', value: '0' });
  assert.equal(decodeCredentialRevision('string', '7'), '7');
  assert.equal(decodeCredentialRevision('number', '7'), 7);
  assert.equal(decodeCredentialRevision('number', '0'), 0);
  for (const invalid of ['', '-1', '+7', '07', '7.0', 'abc', ' 7', '9007199254740992']) {
    assert.throws(() => decodeCredentialRevision('number', invalid), invalid);
  }
  assert.throws(() => decodeCredentialRevision('other', '7'));
  assert.throws(() => encodeCredentialRevision(-1));
  assert.throws(() => encodeCredentialRevision(1.5));
  assert.throws(() => encodeCredentialRevision(' padded '));
  assert.throws(() => encodeCredentialRevision(''));

  const requireZdr = { nowMs: NOW_MS, requireZdr: true };
  const numericAttestation = attestation({ credentialRevision: 7 });
  assert.equal(
    evaluateRetentionEligibility(
      target({ credentialRevision: 7 }),
      [numericAttestation],
      requireZdr,
    ).allowed,
    true,
  );
  assert.equal(
    evaluateRetentionEligibility(
      target({ credentialRevision: '7' }),
      [numericAttestation],
      requireZdr,
    ).reasonCode,
    'zdr_evidence_mismatch',
  );
  const stringAttestation = attestation({ credentialRevision: '7' });
  assert.equal(
    evaluateRetentionEligibility(
      target({ credentialRevision: '7' }),
      [stringAttestation],
      requireZdr,
    ).allowed,
    true,
  );
  assert.equal(
    evaluateRetentionEligibility(target({ credentialRevision: 7 }), [stringAttestation], requireZdr)
      .reasonCode,
    'zdr_evidence_mismatch',
  );
});

test('SQL contract rejects multiple org rows, enforces lossless revisions, strict URLs and monotonic updates', async () => {
  const sql = await readFile(
    new URL('../contracts/sql/guardrail-policy.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS guardrail_policy_scope_single_org_idx/);
  assert.match(sql, /WHERE scope_kind = 'org'/);
  assert.match(
    sql,
    /credential_revision_kind text NOT NULL CHECK \(credential_revision_kind IN \('string','number'\)\)/,
  );
  assert.match(sql, /CREATE OR REPLACE FUNCTION guardrail_policy_scope_monotonic_update/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION provider_retention_attestation_monotonic_update/);
  assert.match(sql, /BEFORE UPDATE ON guardrail_policy_scope/);
  assert.match(sql, /BEFORE UPDATE ON provider_retention_attestation/);

  const db = new PGlite();
  try {
    await db.exec(sql);
    await db.exec(`
      INSERT INTO guardrail_policy_scope (
        scope_kind, scope_id, version, generation, updated_by, updated_at
      ) VALUES ('org', 'org-1', 2, 2, 'operator', '2026-12-30T00:00:00Z');
    `);
    await assert.rejects(
      db.exec(`INSERT INTO guardrail_policy_scope (
        scope_kind, scope_id, version, generation, updated_by, updated_at
      ) VALUES ('org', 'org-2', 1, 1, 'operator', '2026-12-30T00:00:00Z')`),
    );
    for (const [kind, id] of [
      ['principal', 'principal-1'],
      ['key', 'key-1'],
      ['router', 'router-1'],
      ['provider_account', 'account-1'],
      ['principal', 'principal-2'],
    ] as const) {
      await db.exec(`INSERT INTO guardrail_policy_scope (
        scope_kind, scope_id, version, generation, updated_by, updated_at
      ) VALUES ('${kind}', '${id}', 2, 2, 'operator', '2026-12-30T00:00:00Z')`);
    }

    await assert.rejects(
      db.exec(
        `UPDATE guardrail_policy_scope SET version = 1, generation = 3 WHERE scope_kind = 'org'`,
      ),
    );
    await assert.rejects(
      db.exec(
        `UPDATE guardrail_policy_scope SET version = 2, generation = 3 WHERE scope_kind = 'org'`,
      ),
    );
    await assert.rejects(
      db.exec(
        `UPDATE guardrail_policy_scope SET version = 3, generation = 2 WHERE scope_kind = 'org'`,
      ),
    );
    await db.exec(
      `UPDATE guardrail_policy_scope SET version = 3, generation = 3 WHERE scope_kind = 'org'`,
    );

    const insertAttestation = (options: {
      id: string;
      revisionKind: string;
      revision: string;
      origin?: string;
      evidenceUrl?: string;
      generation?: number;
    }) =>
      db.exec(`INSERT INTO provider_retention_attestation (
        attestation_id, provider_kind, origin, path, operation, account_id,
        credential_revision_kind, credential_revision, upstream_model_id, model_version, region,
        tier_or_plan, posture, training_policy, collection_policy, cache_policy, evidence_url,
        contract_revision, reviewer, verified_at, expires_at, revoked_at, generation
      ) VALUES (
        '${options.id}', 'groq', '${options.origin ?? 'https://api.groq.com'}',
        '/openai/v1/chat/completions', 'chat_completions', 'account-groq',
        '${options.revisionKind}', '${options.revision}', 'llama-3.1-8b-instant', NULL, 'us-east-1',
        'standard', 'verified_zdr', 'no_training', 'no_collection', 'no_persistent_cache',
        '${options.evidenceUrl ?? 'https://vendor.example.com/zdr'}', 'contract-2026-12', 'reviewer',
        '2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z', NULL, ${options.generation ?? 1}
      )`);

    await insertAttestation({
      id: 'att-number',
      revisionKind: 'number',
      revision: '7',
      generation: 2,
    });
    await insertAttestation({
      id: 'att-string',
      revisionKind: 'string',
      revision: '7',
      generation: 2,
    });
    await insertAttestation({
      id: 'att-url-ok',
      revisionKind: 'string',
      revision: 'rev-ok',
      origin: 'https://api.groq.com:8443',
      evidenceUrl: 'https://vendor.example.com/legal/zdr?rev=2',
      generation: 2,
    });
    for (const [id, kind, value] of [
      ['att-bad-origin-path', 'string', 'rev-1'],
      ['att-bad-origin-frag', 'string', 'rev-1'],
      ['att-bad-url', 'string', 'rev-1'],
      ['att-bad-kind-number', 'number', '07'],
      ['att-bad-kind-number-text', 'number', 'rev'],
      ['att-bad-kind-value', 'other', '7'],
    ] as const) {
      const origin =
        id === 'att-bad-origin-path'
          ? 'https://api.groq.com/path?x=1'
          : id === 'att-bad-origin-frag'
            ? 'https://api.groq.com#frag'
            : 'https://api.groq.com';
      const evidenceUrl = id === 'att-bad-url' ? 'https://' : 'https://vendor.example.com/zdr';
      await assert.rejects(
        insertAttestation({
          id,
          revisionKind: kind,
          revision: value,
          origin,
          evidenceUrl,
        }),
        id,
      );
    }
    await assert.rejects(
      insertAttestation({
        id: 'att-bad-origin-bare',
        revisionKind: 'string',
        revision: 'r',
        origin: 'https://',
      }),
    );
    await assert.rejects(
      insertAttestation({
        id: 'att-bad-url-path',
        revisionKind: 'string',
        revision: 'r',
        evidenceUrl: 'https:///path',
      }),
    );

    const read = await db.query<{
      credential_revision_kind: string;
      credential_revision: string;
    }>(
      `SELECT credential_revision_kind, credential_revision
       FROM provider_retention_attestation
       WHERE attestation_id IN ('att-number', 'att-string') ORDER BY attestation_id`,
    );
    assert.deepEqual(read.rows, [
      { credential_revision_kind: 'number', credential_revision: '7' },
      { credential_revision_kind: 'string', credential_revision: '7' },
    ]);

    await assert.rejects(
      db.exec(
        `UPDATE provider_retention_attestation SET generation = 1 WHERE attestation_id = 'att-url-ok'`,
      ),
    );
    await assert.rejects(
      db.exec(
        `UPDATE provider_retention_attestation SET generation = 2 WHERE attestation_id = 'att-url-ok'`,
      ),
    );
    await db.exec(
      `UPDATE provider_retention_attestation SET generation = 3 WHERE attestation_id = 'att-url-ok'`,
    );
  } finally {
    await db.close();
  }
});

test('Round 3 P3: 253-character hostnames pass and 254-character or non-letter final labels fail identically in TS and SQL', async () => {
  const requireZdr = { nowMs: NOW_MS, requireZdr: true };
  const host253 = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(60)}z`;
  const host254 = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}z`;
  assert.equal(host253.length, 253);
  assert.equal(host254.length, 254);
  const origin253 = `https://${host253}`;
  const evidence253 = `https://${host253}/legal/zdr`;
  const origin254 = `https://${host254}`;
  const evidence254 = `https://${host254}/legal/zdr`;
  const originNumericLabel = 'https://vendor.1-2';
  const evidenceNumericLabel = 'https://vendor.1-2/legal';

  const valid = evaluateRetentionEligibility(
    target({ origin: origin253 }),
    [attestation({ origin: origin253, evidenceUrl: evidence253 })],
    requireZdr,
  );
  assert.equal(valid.allowed, true);

  for (const [origin, evidenceUrl, expectedReason] of [
    [origin254, evidence253, 'invalid_target'],
    [origin253, evidence254, 'zdr_evidence_invalid'],
    [originNumericLabel, evidence253, 'invalid_target'],
    [origin253, evidenceNumericLabel, 'zdr_evidence_invalid'],
  ] as const) {
    const result = evaluateRetentionEligibility(
      target({ origin }),
      [attestation({ origin, evidenceUrl })],
      requireZdr,
    );
    assert.equal(result.allowed, false, `${origin} ${evidenceUrl}`);
    assert.equal(result.reasonCode, expectedReason, `${origin} ${evidenceUrl}`);
  }

  const sql = await readFile(
    new URL('../contracts/sql/guardrail-policy.sql', import.meta.url),
    'utf8',
  );
  const db = new PGlite();
  try {
    await db.exec(sql);
    let counter = 0;
    const insert = (origin: string, evidenceUrl: string) => {
      counter++;
      return db.exec(`INSERT INTO provider_retention_attestation (
        attestation_id, provider_kind, origin, path, operation, account_id,
        credential_revision_kind, credential_revision, upstream_model_id, model_version, region,
        tier_or_plan, posture, training_policy, collection_policy, cache_policy, evidence_url,
        contract_revision, reviewer, verified_at, expires_at, revoked_at, generation
      ) VALUES ('p3-${counter}', 'groq', '${origin}', '/openai/v1/chat/completions',
        'chat_completions', 'account-groq', 'string', 'rev-1', 'llama-3.1-8b-instant', NULL,
        'us-east-1', 'standard', 'verified_zdr', 'no_training', 'no_collection',
        'no_persistent_cache', '${evidenceUrl}', 'contract-2026-12', 'reviewer',
        '2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z', NULL, 1)`);
    };
    await insert(origin253, evidence253);
    const invalidPairs: [string, string][] = [
      [origin254, evidence253],
      [origin253, evidence254],
      [originNumericLabel, evidence253],
      [origin253, evidenceNumericLabel],
    ];
    for (const [origin, evidenceUrl] of invalidPairs) {
      await assert.rejects(insert(origin, evidenceUrl), `${origin} ${evidenceUrl}`);
    }
  } finally {
    await db.close();
  }
});

test('guardrail module is pure, deterministic and excludes prompt or credential data from outputs', () => {
  const input = policyInput({ scopes: [scope({ deniedProviders: ['alpha'] })] });
  const first = evaluateGuardrailPolicy(input);
  const second = evaluateGuardrailPolicy(input);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first).includes('sk-'), false);
  assert.equal(Object.isFrozen(first), false);
  const denied = evaluateGuardrailPolicy({
    ...input,
    destination: destination({ providerKind: 'alpha' }),
  });
  assert.equal(denied.reasonCode, 'denied_provider');
  assert.equal(JSON.stringify(denied.exclusions).includes('prompt'), false);
  assert.equal(JSON.stringify(denied.exclusions).includes('key'), false);
  assert.equal(resolveGuardrailPolicy(input).matchedScopes.length, 1);
});
