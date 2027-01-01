import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createEmbeddingConfiguration } from '../src/gateway/embedding-configuration.ts';
import { createEmbeddingRuntime } from '../src/gateway/embedding-runtime.ts';
import {
  admitGuardrailEgress,
  type GuardrailEgressAdmissionInput,
  type GuardrailEgressAlertHandoff,
  type GuardrailEgressJevCandidate,
  type GuardrailEgressPolicyStore,
  type GuardrailEgressProviderCandidate,
  type GuardrailEgressRetentionEvidenceStore,
} from '../src/gateway/guardrail-egress.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import {
  type GuardrailContext,
  type GuardrailScope,
  utcCalendarDayWindow,
  utcCalendarMonthWindow,
} from '../src/policy/guardrail-policy.ts';
import {
  DEFAULT_UNVERIFIED_PROVIDER_KINDS,
  type RetentionAttestation,
  type RetentionTarget,
  type StoredCacheOperationRequest,
} from '../src/policy/retention-evidence.ts';
import {
  compareBudgetKeys,
  createGuardrailBudgetLedger,
  createGuardrailBudgetStore,
  expandBudgetRequirements,
  type GuardrailBudgetLedger,
  type GuardrailBudgetQueryable,
  type ReserveBudgetsInput,
  type ReserveBudgetsResult,
} from '../src/usage/guardrail-budgets.ts';
import { setupOwnedJevFixture } from './helpers/owned-jev-fixture.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

const NOW_MS = Date.parse('2026-12-30T12:00:00.000Z');
const NEXT_DAY_MS = Date.parse('2026-12-31T12:00:00.000Z');

function context(overrides: Partial<GuardrailContext> = {}): GuardrailContext {
  return {
    orgId: 'org-1',
    principalId: 'principal-1',
    keyId: 'key-1',
    routerId: 'router-1',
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

interface CandidateSpec {
  readonly providerKind?: string;
  readonly accountId?: string;
  readonly modelId?: string;
  readonly region?: string;
  readonly origin?: string;
  readonly path?: string;
  readonly operation?: string;
  readonly credentialRevision?: string | number;
  readonly modelVersion?: string | null;
  readonly tierOrPlan?: string;
}

function targetFixture(
  overrides: Partial<RetentionTarget> = {},
  spec: CandidateSpec = {},
): RetentionTarget {
  const providerKind = spec.providerKind ?? 'groq';
  return {
    providerKind,
    origin:
      spec.origin ??
      (providerKind === 'groq' ? 'https://api.groq.com' : 'https://api.vendor.example.com'),
    path: spec.path ?? '/openai/v1/chat/completions',
    operation: spec.operation ?? 'chat_completions',
    accountId: spec.accountId ?? 'account-1',
    credentialRevision: spec.credentialRevision ?? 'rev-1',
    upstreamModelId: spec.modelId ?? 'llama-3.1-8b-instant',
    modelVersion: spec.modelVersion === undefined ? '1.0' : spec.modelVersion,
    region: spec.region ?? 'us',
    tierOrPlan: spec.tierOrPlan ?? 'standard',
    ...overrides,
  };
}

function providerCandidate(spec: CandidateSpec = {}): GuardrailEgressProviderCandidate {
  const target = targetFixture({}, spec);
  return {
    kind: 'provider',
    destination: {
      providerKind: target.providerKind,
      accountId: target.accountId,
      modelId: target.upstreamModelId,
      region: target.region,
    },
    retentionTarget: target,
  };
}

function jevCandidate(sharePrompt = false): GuardrailEgressJevCandidate {
  const target = targetFixture(
    {},
    {
      providerKind: 'jev',
      origin: 'https://judge.example.com',
      path: '/choice',
      operation: 'jev_choice',
      accountId: 'account-jev',
      credentialRevision: 'rev-jev',
      modelId: 'jev-choice-1',
      modelVersion: null,
      tierOrPlan: 'standard',
    },
  );
  return {
    kind: 'jev',
    auxiliaryKind: 'jev_choice',
    sharePrompt,
    destination: {
      providerKind: 'jev',
      accountId: 'account-jev',
      modelId: 'jev-choice-1',
      region: 'us',
    },
    retentionTarget: target,
  };
}

function attestationFor(
  target: RetentionTarget,
  overrides: Partial<RetentionAttestation> = {},
): RetentionAttestation {
  return {
    attestationId: 'att-1',
    ...target,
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

function policyStore(scopes: readonly GuardrailScope[]): GuardrailEgressPolicyStore {
  return { loadScopes: async () => scopes };
}

function evidenceStoreFrom(
  load: (target: RetentionTarget) => readonly RetentionAttestation[] | null,
): GuardrailEgressRetentionEvidenceStore {
  return { loadAttestations: async (target) => load(target) };
}

const EMPTY_WINDOW_KEYS = {
  day: utcCalendarDayWindow(NOW_MS).key,
  month: utcCalendarMonthWindow(NOW_MS).key,
};

function stubLedger(
  options: {
    readonly reserve?: (input: ReserveBudgetsInput) => Promise<ReserveBudgetsResult>;
  } = {},
): {
  readonly ledger: GuardrailBudgetLedger;
  readonly reserveInputs: ReserveBudgetsInput[];
  readonly transitionCalls: string[];
} {
  const reserveInputs: ReserveBudgetsInput[] = [];
  const transitionCalls: string[] = [];
  const ledger: GuardrailBudgetLedger = {
    async reserveBudgets(input) {
      reserveInputs.push(input);
      if (options.reserve) return options.reserve(input);
      return {
        outcome: 'reserved',
        reservationId: input.reservationId,
        requestId: input.requestId,
        replayed: false,
        status: 'held',
        revision: 1,
        windowDayKey: utcCalendarDayWindow(input.nowMs).key,
        windowMonthKey: utcCalendarMonthWindow(input.nowMs).key,
        allocations: [],
        alerts: [],
        insertedAlertKeys: [],
      };
    },
    async settleReservation(input) {
      transitionCalls.push(`settle:${input.reservationId}`);
      return {
        ok: true,
        reservationId: input.reservationId,
        status: 'settled',
        revision: (input.expectedRevision ?? 1) + 1,
        replayed: false,
        settledUsdMicros: input.actualUsdMicros,
        settledTokens: input.actualTokens,
        windowDayKey: EMPTY_WINDOW_KEYS.day,
        windowMonthKey: EMPTY_WINDOW_KEYS.month,
      };
    },
    async markReservationUnknown(input) {
      transitionCalls.push(`unknown:${input.reservationId}`);
      return {
        ok: true,
        reservationId: input.reservationId,
        status: 'unknown_retained',
        revision: (input.expectedRevision ?? 1) + 1,
        replayed: false,
        settledUsdMicros: null,
        settledTokens: null,
        windowDayKey: EMPTY_WINDOW_KEYS.day,
        windowMonthKey: EMPTY_WINDOW_KEYS.month,
      };
    },
    async releaseReservation(input) {
      transitionCalls.push(`release:${input.reservationId}`);
      return {
        ok: true,
        reservationId: input.reservationId,
        status: 'released',
        revision: (input.expectedRevision ?? 1) + 1,
        replayed: false,
        settledUsdMicros: null,
        settledTokens: null,
        windowDayKey: EMPTY_WINDOW_KEYS.day,
        windowMonthKey: EMPTY_WINDOW_KEYS.month,
      };
    },
    async reconcileUnknownReservation(input) {
      transitionCalls.push(`reconcile:${input.reservationId}`);
      return { ok: false, reservationId: input.reservationId, reasonCode: 'invalid_state' };
    },
    async getReservation() {
      return null;
    },
    async getWindowState() {
      return null;
    },
    async summarizeOutstanding() {
      return {
        windows: [],
        reservations: [],
        totals: { settled: 0, held: 0, unknownRetained: 0, outstanding: 0 },
        carriedAcrossRollover: { held: 0, unknownRetained: 0 },
      };
    },
    async recordBudgetAlertIfNew() {
      return { inserted: false };
    },
  };
  return { ledger, reserveInputs, transitionCalls };
}

function baseInput(
  ledger: GuardrailBudgetLedger,
  overrides: Partial<GuardrailEgressAdmissionInput> = {},
): GuardrailEgressAdmissionInput {
  return {
    context: context(),
    policyStore: policyStore([]),
    evidenceStore: evidenceStoreFrom(() => []),
    candidates: [providerCandidate()],
    nowMs: NOW_MS,
    reservationId: 'res-1',
    requestId: 'req-1',
    policyVersion: 1,
    requested: { usdMicros: 0, tokens: 100, requests: 1 },
    transaction: { ledger },
    ...overrides,
  };
}

function withoutEvidenceStore(input: GuardrailEgressAdmissionInput): GuardrailEgressAdmissionInput {
  const { evidenceStore: _evidenceStore, ...rest } = input;
  return rest;
}

async function setupBudgetDatabase() {
  const sql = await readFile(
    new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url),
    'utf8',
  );
  const db = new PGlite();
  await db.exec(sql);
  const store = createGuardrailBudgetStore(
    db as unknown as {
      query: (sql: string, params?: readonly unknown[]) => Promise<{ rows: readonly unknown[] }>;
      transaction: <T>(work: (tx: GuardrailBudgetQueryable) => Promise<T>) => Promise<T>;
    },
  );
  return { db, store };
}

async function withRawBudgetTransaction<T>(
  db: PGlite,
  work: (ledger: GuardrailBudgetLedger, query: (sql: string) => Promise<unknown>) => Promise<T>,
  savepointQueries?: string[],
): Promise<T> {
  return db.transaction(async (tx) => {
    const ledger = createGuardrailBudgetLedger({
      query: async (sql, params) => tx.query(sql, params as unknown[]),
    });
    const query = async (sql: string) => {
      savepointQueries?.push(sql);
      return tx.query(sql);
    };
    return work(ledger, query);
  });
}

test('policy intersection and deny union cover all five scopes with deny precedence', async () => {
  const scopes: GuardrailScope[] = [
    scope({
      scopeKind: 'org',
      scopeId: 'org-1',
      version: 3,
      generation: 7,
      allowedProviders: ['groq', 'google'],
      allowedModels: ['model-a', 'model-b', 'model-z'],
      deniedRegions: ['eu'],
    }),
    scope({
      scopeKind: 'principal',
      scopeId: 'principal-1',
      version: 2,
      generation: 4,
      allowedProviders: ['groq', 'google'],
      deniedModels: ['model-z'],
    }),
    scope({
      scopeKind: 'key',
      scopeId: 'key-1',
      version: 1,
      generation: 2,
      allowedProviders: ['groq', 'google'],
      allowedModels: ['model-a', 'model-b', 'model-z'],
    }),
    scope({
      scopeKind: 'router',
      scopeId: 'router-1',
      version: 5,
      generation: 9,
      allowedProviders: ['groq', 'google'],
      deniedProviders: ['google'],
    }),
    scope({
      scopeKind: 'provider_account',
      scopeId: 'account-1',
      version: 4,
      generation: 8,
      allowedProviders: ['groq', 'google'],
      allowedModels: ['model-a'],
    }),
  ];
  const { ledger, reserveInputs } = stubLedger();
  const result = await admitGuardrailEgress(
    baseInput(ledger, {
      policyStore: policyStore(scopes),
      candidates: [
        providerCandidate({ providerKind: 'google', modelId: 'model-a' }),
        providerCandidate({ providerKind: 'mistral', modelId: 'model-a' }),
        providerCandidate({ providerKind: 'groq', modelId: 'model-a', region: 'eu' }),
        providerCandidate({ providerKind: 'groq', modelId: 'model-z' }),
        providerCandidate({ providerKind: 'groq', modelId: 'model-b' }),
        providerCandidate({ providerKind: 'groq', modelId: 'model-a' }),
      ],
    }),
  );
  assert.equal(result.outcome, 'admitted');
  if (result.outcome !== 'admitted') return;
  assert.equal(result.httpStatus, 200);
  assert.equal(result.selected.destination.providerKind, 'groq');
  assert.equal(result.selected.destination.modelId, 'model-a');
  assert.deepEqual(
    result.exclusions.map((entry) => entry.reasonCode),
    [
      'denied_provider',
      'provider_not_allowed',
      'denied_region',
      'denied_model',
      'model_not_allowed',
    ],
  );
  assert.deepEqual(
    result.policy.matchedScopes.map((entry) => [entry.scopeKind, entry.version, entry.generation]),
    [
      ['org', 3, 7],
      ['principal', 2, 4],
      ['key', 1, 2],
      ['router', 5, 9],
      ['provider_account', 4, 8],
    ],
  );
  assert.equal(reserveInputs.length, 1);
});

test('strict ZDR locks OR across scopes and request, while account lock is destination-scoped', async () => {
  const scopesFor = (kind: GuardrailScope['scopeKind']): GuardrailScope[] => [
    scope({
      scopeKind: kind,
      scopeId:
        kind === 'provider_account'
          ? 'account-1'
          : `${kind === 'org' ? 'org' : kind === 'principal' ? 'principal' : kind === 'key' ? 'key' : 'router'}-1`,
      requireZdr: true,
    }),
  ];
  const account1 = providerCandidate({
    providerKind: 'groq',
    accountId: 'account-1',
    modelId: 'model-a',
  });
  const account2 = providerCandidate({
    providerKind: 'nvidia',
    accountId: 'account-2',
    modelId: 'model-b',
  });

  for (const kind of ['org', 'principal', 'key', 'router'] as const) {
    const { ledger, reserveInputs } = stubLedger();
    const result = await admitGuardrailEgress(
      baseInput(ledger, {
        policyStore: policyStore(scopesFor(kind)),
        candidates: [account1, account2],
      }),
    );
    assert.equal(result.outcome, 'denied', kind);
    if (result.outcome !== 'denied') continue;
    assert.equal(result.httpStatus, 403);
    assert.equal(result.reasonCode, 'zdr_evidence_missing');
    assert.equal(result.exclusions.length, 2);
    assert.equal(reserveInputs.length, 0);
  }

  const requestStub = stubLedger();
  const requestResult = await admitGuardrailEgress(
    baseInput(requestStub.ledger, {
      requestRequireZdr: true,
      candidates: [account1, account2],
    }),
  );
  assert.equal(requestResult.outcome, 'denied');
  if (requestResult.outcome === 'denied') {
    assert.equal(requestResult.httpStatus, 403);
    assert.equal(requestResult.exclusions.length, 2);
  }
  assert.equal(requestStub.reserveInputs.length, 0);

  const accountStub = stubLedger();
  const accountResult = await admitGuardrailEgress(
    baseInput(accountStub.ledger, {
      policyStore: policyStore(scopesFor('provider_account')),
      candidates: [account1, account2],
    }),
  );
  assert.equal(accountResult.outcome, 'admitted');
  if (accountResult.outcome !== 'admitted') return;
  assert.equal(accountResult.selected.destination.accountId, 'account-2');
  assert.equal(accountResult.exclusions.length, 1);
  assert.equal(accountResult.exclusions[0]?.reasonCode, 'zdr_evidence_missing');
  assert.equal(accountResult.retention.reasonCode, 'retention_not_required');
  assert.equal(accountStub.reserveInputs.length, 1);
});

test('strict ZDR denies missing, expired, revoked, conflicting, not-yet-valid and unreadable evidence with 403', async () => {
  const candidate = providerCandidate();
  const target = candidate.retentionTarget;
  const base = attestationFor(target);
  const cases: readonly {
    readonly name: string;
    readonly store: GuardrailEgressRetentionEvidenceStore;
    readonly reasonCode: string;
  }[] = [
    {
      name: 'missing-empty',
      store: evidenceStoreFrom(() => []),
      reasonCode: 'zdr_evidence_missing',
    },
    {
      name: 'missing-null',
      store: evidenceStoreFrom(() => null),
      reasonCode: 'zdr_evidence_missing',
    },
    {
      name: 'expired',
      store: evidenceStoreFrom(() => [
        attestationFor(target, { expiresAt: '2026-12-29T00:00:00.000Z' }),
      ]),
      reasonCode: 'zdr_evidence_expired',
    },
    {
      name: 'revoked',
      store: evidenceStoreFrom(() => [
        attestationFor(target, { revokedAt: '2026-12-29T00:00:00.000Z' }),
      ]),
      reasonCode: 'zdr_evidence_revoked',
    },
    {
      name: 'not-yet-valid',
      store: evidenceStoreFrom(() => [
        attestationFor(target, {
          verifiedAt: '2027-01-01T00:00:00.000Z',
          expiresAt: '2027-06-01T00:00:00.000Z',
        }),
      ]),
      reasonCode: 'zdr_evidence_not_yet_valid',
    },
    {
      name: 'conflict',
      store: evidenceStoreFrom(() => [
        attestationFor(target, { attestationId: 'att-1' }),
        attestationFor(target, {
          attestationId: 'att-2',
          posture: 'retains',
          trainingPolicy: 'may_train',
        }),
      ]),
      reasonCode: 'zdr_evidence_conflict',
    },
    {
      name: 'unreadable',
      store: evidenceStoreFrom(() => [
        attestationFor(target, { origin: 'https://api.groq.com/path?q=1' }),
      ]),
      reasonCode: 'zdr_evidence_invalid',
    },
    {
      name: 'mismatch',
      store: evidenceStoreFrom(() => [attestationFor(target, { accountId: 'different-account' })]),
      reasonCode: 'zdr_evidence_mismatch',
    },
  ];

  for (const entry of cases) {
    const { ledger, reserveInputs } = stubLedger();
    const result = await admitGuardrailEgress(
      baseInput(ledger, {
        requestRequireZdr: true,
        evidenceStore: entry.store,
        candidates: [candidate],
      }),
    );
    assert.equal(result.outcome, 'denied', entry.name);
    if (result.outcome !== 'denied') continue;
    assert.equal(result.httpStatus, 403, entry.name);
    assert.equal(result.reasonCode, entry.reasonCode, entry.name);
    assert.equal(result.exclusions[0]?.reasonCode, entry.reasonCode, entry.name);
    assert.equal(reserveInputs.length, 0, entry.name);
  }
  assert.equal(base.posture, 'verified_zdr');
});

test('unavailable policy or evidence stores fail closed with 503 without reserving budgets', async () => {
  const { ledger, reserveInputs } = stubLedger();
  const policyUnavailable = await admitGuardrailEgress(
    baseInput(ledger, {
      policyStore: {
        loadScopes: async () => {
          throw new Error('policy database unavailable');
        },
      },
    }),
  );
  assert.equal(policyUnavailable.outcome, 'unavailable');
  if (policyUnavailable.outcome === 'unavailable') {
    assert.equal(policyUnavailable.httpStatus, 503);
    assert.equal(policyUnavailable.reasonCode, 'policy_store_unavailable');
  }

  const nonArrayPolicy = await admitGuardrailEgress(
    baseInput(ledger, {
      policyStore: {
        loadScopes: async () => ({}) as unknown as readonly GuardrailScope[],
      },
    }),
  );
  assert.equal(nonArrayPolicy.outcome, 'unavailable');
  if (nonArrayPolicy.outcome === 'unavailable') {
    assert.equal(nonArrayPolicy.httpStatus, 503);
    assert.equal(nonArrayPolicy.reasonCode, 'policy_store_unavailable');
  }

  const evidenceUnavailable = await admitGuardrailEgress(
    baseInput(ledger, {
      requestRequireZdr: true,
      evidenceStore: {
        loadAttestations: async () => {
          throw new Error('retention database unavailable');
        },
      },
    }),
  );
  assert.equal(evidenceUnavailable.outcome, 'unavailable');
  if (evidenceUnavailable.outcome === 'unavailable') {
    assert.equal(evidenceUnavailable.httpStatus, 503);
    assert.equal(evidenceUnavailable.reasonCode, 'evidence_store_unavailable');
  }

  const missingEvidenceStore = await admitGuardrailEgress(
    withoutEvidenceStore(baseInput(ledger, { requestRequireZdr: true })),
  );
  assert.equal(missingEvidenceStore.outcome, 'unavailable');
  if (missingEvidenceStore.outcome === 'unavailable') {
    assert.equal(missingEvidenceStore.httpStatus, 503);
    assert.equal(missingEvidenceStore.reasonCode, 'evidence_store_unavailable');
  }
  assert.equal(reserveInputs.length, 0);
});

test('all six live provider kinds default to unverified under strict ZDR', async () => {
  const candidates = DEFAULT_UNVERIFIED_PROVIDER_KINDS.map((providerKind) =>
    providerCandidate({
      providerKind,
      accountId: `account-${providerKind}`,
      modelId: `model-${providerKind}`,
    }),
  );
  const { ledger, reserveInputs } = stubLedger();
  const result = await admitGuardrailEgress(
    baseInput(ledger, {
      requestRequireZdr: true,
      evidenceStore: evidenceStoreFrom(() => []),
      candidates,
    }),
  );
  assert.equal(result.outcome, 'denied');
  if (result.outcome !== 'denied') return;
  assert.equal(result.httpStatus, 403);
  assert.equal(result.reasonCode, 'zdr_evidence_missing');
  assert.deepEqual(
    result.exclusions.map((entry) => entry.providerKind),
    [...DEFAULT_UNVERIFIED_PROVIDER_KINDS],
  );
  assert.ok(result.exclusions.every((entry) => entry.reasonCode === 'zdr_evidence_missing'));
  assert.equal(reserveInputs.length, 0);
});

test('unverified Jev is skipped to deterministic compliant fallback even with sharePrompt false', async () => {
  const jev = jevCandidate(false);
  const groq = providerCandidate({ providerKind: 'groq', modelId: 'model-a' });
  const validAttestation = attestationFor(groq.retentionTarget);
  const store = evidenceStoreFrom((target) =>
    target.providerKind === 'groq' ? [validAttestation] : [],
  );

  const { ledger } = stubLedger();
  const fallback = await admitGuardrailEgress(
    baseInput(ledger, {
      requestRequireZdr: true,
      evidenceStore: store,
      candidates: [jev, groq],
    }),
  );
  assert.equal(fallback.outcome, 'admitted');
  if (fallback.outcome !== 'admitted') return;
  assert.equal(fallback.selected.kind, 'provider');
  assert.equal(fallback.selected.destination.modelId, 'model-a');
  assert.equal(fallback.exclusions.length, 1);
  assert.equal(fallback.exclusions[0]?.candidateKind, 'jev');
  assert.equal(fallback.exclusions[0]?.reasonCode, 'zdr_evidence_missing');
  assert.equal(fallback.retention.reasonCode, 'zdr_verified');

  const jevValid = attestationFor(jev.retentionTarget);
  const { ledger: ledger2 } = stubLedger();
  const verified = await admitGuardrailEgress(
    baseInput(ledger2, {
      requestRequireZdr: true,
      evidenceStore: evidenceStoreFrom((target) =>
        target.providerKind === 'jev' ? [jevValid] : [validAttestation],
      ),
      candidates: [jev, groq],
    }),
  );
  assert.equal(verified.outcome, 'admitted');
  if (verified.outcome !== 'admitted') return;
  assert.equal(verified.selected.kind, 'jev');
  assert.equal(verified.selected.auxiliaryKind, 'jev_choice');
  assert.equal(verified.retention.reasonCode, 'zdr_verified');
});

test('strict ZDR selection returns the exact candidate index for same-destination credential revisions', async () => {
  const first = providerCandidate({
    providerKind: 'groq',
    accountId: 'account-1',
    modelId: 'same-model',
    credentialRevision: 'rev-unverified-canary',
  });
  const second = providerCandidate({
    providerKind: 'groq',
    accountId: 'account-1',
    modelId: 'same-model',
    credentialRevision: 'rev-verified-canary',
  });
  assert.deepEqual(first.destination, second.destination);
  const valid = attestationFor(second.retentionTarget);
  const { ledger } = stubLedger();
  const result = await admitGuardrailEgress(
    baseInput(ledger, {
      requestRequireZdr: true,
      evidenceStore: evidenceStoreFrom((target) =>
        target.credentialRevision === 'rev-verified-canary' ? [valid] : [],
      ),
      candidates: [first, second],
    }),
  );
  assert.equal(result.outcome, 'admitted');
  if (result.outcome !== 'admitted') return;
  assert.equal(result.selectedCandidateIndex, 1);
  assert.deepEqual(result.selected.destination, first.destination);
  assert.equal(result.exclusions.length, 1);
  assert.equal(result.exclusions[0]?.reasonCode, 'zdr_evidence_missing');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('rev-unverified-canary'), false);
  assert.equal(serialized.includes('rev-verified-canary'), false);
});

test('stored cache directives are rejected under strict ZDR and remain allowed when not required', async () => {
  const cases: readonly {
    readonly directive: StoredCacheOperationRequest;
    readonly reasonCode: string;
    readonly cleanupDeleteOnly: boolean;
  }[] = [
    {
      directive: { cacheKind: 'google_cache', operation: 'create' },
      reasonCode: 'zdr_stored_cache_forbidden',
      cleanupDeleteOnly: false,
    },
    {
      directive: { cacheKind: 'google_cache', operation: 'reference' },
      reasonCode: 'zdr_stored_cache_forbidden',
      cleanupDeleteOnly: false,
    },
    {
      directive: { cacheKind: 'cached_content', operation: 'create' },
      reasonCode: 'zdr_stored_cache_forbidden',
      cleanupDeleteOnly: false,
    },
    {
      directive: { cacheKind: 'cached_content', operation: 'reference' },
      reasonCode: 'zdr_stored_cache_forbidden',
      cleanupDeleteOnly: false,
    },
    {
      directive: { cacheKind: 'google_cache', operation: 'delete' },
      reasonCode: 'cleanup_delete_only',
      cleanupDeleteOnly: true,
    },
    {
      directive: { cacheKind: 'cached_content', operation: 'delete' },
      reasonCode: 'cleanup_delete_only',
      cleanupDeleteOnly: true,
    },
    {
      directive: { cacheKind: 'other_cache', operation: 'create' },
      reasonCode: 'invalid_cache_operation',
      cleanupDeleteOnly: false,
    },
  ];

  for (const entry of cases) {
    const { ledger, reserveInputs } = stubLedger();
    const result = await admitGuardrailEgress(
      withoutEvidenceStore(
        baseInput(ledger, {
          requestRequireZdr: true,
          storedCache: entry.directive,
        }),
      ),
    );
    assert.equal(result.outcome, 'denied', entry.directive.cacheKind);
    if (result.outcome !== 'denied') continue;
    assert.equal(result.httpStatus, 403);
    assert.equal(result.reasonCode, entry.reasonCode);
    assert.equal(result.storedCache?.reasonCode, entry.reasonCode);
    assert.equal(result.storedCache?.cleanupDeleteOnly, entry.cleanupDeleteOnly);
    assert.equal(reserveInputs.length, 0);
  }

  const { ledger, reserveInputs } = stubLedger();
  const nonStrict = await admitGuardrailEgress(
    withoutEvidenceStore(
      baseInput(ledger, {
        storedCache: { cacheKind: 'google_cache', operation: 'create' },
      }),
    ),
  );
  assert.equal(nonStrict.outcome, 'admitted');
  assert.equal(reserveInputs.length, 1);
});

test('budget hold returns 80% alert handoff only on commit and deduplicates replay', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const scopes = [scope({ dailyTokens: 1000, alertThresholdPercent: 80 })];
    const base = baseInput(
      // replaced by transaction ledger below
      stubLedger().ledger,
      {
        policyStore: policyStore(scopes),
        requested: { usdMicros: 0, tokens: 800, requests: 1 },
        reservationId: 'res-alert',
      },
    );
    const { evidenceStore: _omitEvidence, ...inputWithoutEvidence } = base;

    let sinkCalls = 0;
    let received: GuardrailEgressAlertHandoff | undefined;
    let afterCommitWork: (() => void | Promise<void>) | undefined;

    const result = await store.transaction(async (ledger) => {
      const admitted = await admitGuardrailEgress({
        ...inputWithoutEvidence,
        transaction: {
          ledger,
          afterCommit: (work) => {
            afterCommitWork = work;
          },
        },
        onAlertHandoff: (handoff) => {
          sinkCalls++;
          received = handoff;
        },
      });
      assert.equal(admitted.outcome, 'admitted');
      if (admitted.outcome !== 'admitted') return admitted;
      assert.equal(sinkCalls, 0);
      assert.equal(admitted.alertHandoff.state, 'pending');
      assert.equal(admitted.alertHandoff.events.length, 1);
      assert.equal(admitted.alertHandoff.events[0]?.kind, 'threshold_alert');
      assert.equal(admitted.alertHandoff.events[0]?.thresholdPercent, 80);
      assert.equal(admitted.hold.status, 'held');
      return admitted;
    });

    assert.equal(result.outcome, 'admitted');
    if (result.outcome !== 'admitted') return;
    assert.equal(sinkCalls, 0);
    assert.ok(afterCommitWork);
    await afterCommitWork();
    assert.equal(sinkCalls, 1);
    assert.equal(received?.events.length, 1);
    assert.equal(received?.events[0]?.dedupKey, result.alertHandoff.events[0]?.dedupKey);
    assert.deepEqual(received?.dedupKeys, [result.alertHandoff.events[0]?.dedupKey]);

    const replayCommit = await result.hold.commit();
    assert.equal(replayCommit, received);
    assert.equal(sinkCalls, 1);
    assert.equal(result.alertHandoff.state, 'committed');

    const summary = await store.summarizeOutstanding({ nowMs: NOW_MS });
    assert.equal(summary.totals.held, 800);

    const replay = await store.transaction(async (ledger) =>
      admitGuardrailEgress({
        ...inputWithoutEvidence,
        transaction: { ledger },
        onAlertHandoff: () => {
          sinkCalls++;
        },
      }),
    );
    assert.equal(replay.outcome, 'admitted');
    if (replay.outcome !== 'admitted') return;
    assert.equal(replay.alertHandoff.events.length, 0);
    await replay.hold.commit();
    assert.equal(sinkCalls, 1);
    assert.equal((await store.summarizeOutstanding({ nowMs: NOW_MS })).totals.held, 800);
  } finally {
    await db.close();
  }
});

test('100% budget equality admits the last unit and emits the hard_stop threshold crossing event', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const scopes = [scope({ dailyTokens: 100, alertThresholdPercent: 80 })];
    const base = baseInput(stubLedger().ledger, {
      policyStore: policyStore(scopes),
      requested: { usdMicros: 0, tokens: 100, requests: 1 },
      reservationId: 'res-exact-100',
    });
    const { evidenceStore: _omitEvidence, ...inputWithoutEvidence } = base;
    let sinkCalls = 0;
    let received: GuardrailEgressAlertHandoff | undefined;
    let afterCommitWork: (() => void | Promise<void>) | undefined;
    const result = await store.transaction(async (ledger) => {
      const admitted = await admitGuardrailEgress({
        ...inputWithoutEvidence,
        transaction: {
          ledger,
          afterCommit: (work) => {
            afterCommitWork = work;
          },
        },
        onAlertHandoff: (handoff) => {
          sinkCalls++;
          received = handoff;
        },
      });
      assert.equal(admitted.outcome, 'admitted');
      if (admitted.outcome !== 'admitted') return admitted;
      assert.equal(admitted.httpStatus, 200);
      assert.equal(admitted.hold.status, 'held');
      const hardStop = admitted.alertHandoff.events.find((event) => event.kind === 'hard_stop');
      assert.ok(hardStop);
      assert.equal(hardStop?.thresholdPercent, 100);
      assert.equal(hardStop?.projected, 100);
      assert.equal(sinkCalls, 0);
      return admitted;
    });
    assert.equal(result.outcome, 'admitted');
    if (result.outcome !== 'admitted') return;
    assert.ok(afterCommitWork);
    await afterCommitWork();
    assert.equal(sinkCalls, 1);
    assert.ok(received?.events.some((event) => event.kind === 'hard_stop'));
    const summary = await store.summarizeOutstanding({ nowMs: NOW_MS });
    assert.equal(summary.totals.held, 100);
    const reservation = await store.getReservation('res-exact-100');
    assert.equal(reservation?.status, 'held');
  } finally {
    await db.close();
  }
});

test('101/100 budget request denies with 429, no hold, zero window write and committed-only alerts', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const scopes = [
      scope({ dailyTokens: 100 }),
      scope({ scopeKind: 'key', scopeId: 'key-1', dailyTokens: 1000 }),
    ];
    const stub = stubLedger();
    const base = baseInput(stub.ledger, {
      policyStore: policyStore(scopes),
      requested: { usdMicros: 0, tokens: 101, requests: 1 },
      reservationId: 'res-hard',
    });
    const { evidenceStore: _omitEvidence, ...inputWithoutEvidence } = base;
    let sinkCalls = 0;
    let afterCommitWork: (() => void | Promise<void>) | undefined;

    const result = await store.transaction(async (ledger) => {
      const denied = await admitGuardrailEgress({
        ...inputWithoutEvidence,
        transaction: {
          ledger,
          afterCommit: (work) => {
            afterCommitWork = work;
          },
        },
        onAlertHandoff: () => {
          sinkCalls++;
        },
      });
      assert.equal(denied.outcome, 'denied');
      if (denied.outcome !== 'denied') return denied;
      assert.equal(denied.httpStatus, 429);
      assert.equal(denied.reasonCode, 'budget_exceeded');
      assert.equal('hold' in denied, false);
      assert.equal(denied.blocking?.scopeKind, 'org');
      assert.equal(denied.blocking?.cap, 100);
      assert.equal(denied.blocking?.projected, 101);
      assert.ok((denied.alertHandoff?.events.length ?? 0) >= 1);
      assert.ok(denied.alertHandoff?.events.some((event) => event.kind === 'hard_stop'));
      assert.equal(sinkCalls, 0);
      return denied;
    });
    assert.equal(result.outcome, 'denied');
    if (result.outcome !== 'denied') return;
    assert.equal(sinkCalls, 0);
    assert.ok(afterCommitWork);
    await afterCommitWork();
    assert.equal(sinkCalls, 1);
    assert.equal(result.alertHandoff?.state, 'committed');

    const summary = await store.summarizeOutstanding({ nowMs: NOW_MS });
    assert.deepEqual(summary.windows, []);
    assert.deepEqual(summary.reservations, []);
    assert.equal(summary.totals.held, 0);
    const reservation = await store.getReservation('res-hard');
    assert.equal(reservation?.status, 'denied');
  } finally {
    await db.close();
  }
});

test('malformed reservations fail closed and project only allowed allocation and blocking fields', async () => {
  const allocationCanary = 'CANARY_ALLOCATION_PROMPT';
  const blockingCanary = 'CANARY_BLOCKING_SECRET';
  const dayKey = utcCalendarDayWindow(NOW_MS).key;
  const monthKey = utcCalendarMonthWindow(NOW_MS).key;
  const scopes = [scope({ dailyTokens: 1000 })];
  const reserved = (input: ReserveBudgetsInput, overrides: Record<string, unknown> = {}) => ({
    outcome: 'reserved',
    reservationId: input.reservationId,
    requestId: input.requestId,
    replayed: false,
    status: 'held',
    revision: 1,
    windowDayKey: dayKey,
    windowMonthKey: monthKey,
    allocations: [],
    alerts: [],
    insertedAlertKeys: [],
    ...overrides,
  });
  const allocation = {
    scopeKind: 'org',
    scopeId: 'org-1',
    metric: 'tokens',
    windowKind: 'day',
    windowKey: dayKey,
    amount: 100,
    cap: 1000,
    prompt: allocationCanary,
    secret: allocationCanary,
  };

  const positiveAllocStub = stubLedger({
    reserve: async (input) =>
      ({
        ...reserved(input, { allocations: [allocation], prompt: allocationCanary }),
      }) as unknown as ReserveBudgetsResult,
  });
  const positiveAlloc = await admitGuardrailEgress(
    baseInput(positiveAllocStub.ledger, { policyStore: policyStore(scopes) }),
  );
  assert.equal(positiveAlloc.outcome, 'admitted');
  if (positiveAlloc.outcome !== 'admitted') return;
  assert.deepEqual(positiveAlloc.hold.allocations, [
    {
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: dayKey,
      amount: 100,
      cap: 1000,
    },
  ]);
  assert.deepEqual(Object.keys(positiveAlloc.hold.allocations[0] ?? {}).sort(), [
    'amount',
    'cap',
    'metric',
    'scopeId',
    'scopeKind',
    'windowKey',
    'windowKind',
  ]);
  assert.equal(JSON.stringify(positiveAlloc).includes(allocationCanary), false);

  const blocking = {
    scopeKind: 'org',
    scopeId: 'org-1',
    metric: 'tokens',
    windowKind: 'day',
    windowKey: dayKey,
    cap: 100,
    settled: 0,
    held: 0,
    unknownRetained: 0,
    used: 0,
    requested: 101,
    projected: 101,
    remaining: 0,
    prompt: blockingCanary,
    secret: blockingCanary,
  };
  const positiveDeniedStub = stubLedger({
    reserve: async (input) =>
      ({
        outcome: 'denied',
        reasonCode: 'budget_exceeded',
        reservationId: input.reservationId,
        replayed: false,
        blocking,
        alerts: [],
        insertedAlertKeys: [],
        prompt: blockingCanary,
      }) as unknown as ReserveBudgetsResult,
  });
  const positiveDenied = await admitGuardrailEgress(baseInput(positiveDeniedStub.ledger));
  assert.equal(positiveDenied.outcome, 'denied');
  if (positiveDenied.outcome === 'denied') {
    assert.equal(positiveDenied.httpStatus, 429);
    assert.deepEqual(positiveDenied.blocking, {
      scopeKind: 'org',
      scopeId: 'org-1',
      metric: 'tokens',
      windowKind: 'day',
      windowKey: dayKey,
      cap: 100,
      settled: 0,
      held: 0,
      unknownRetained: 0,
      used: 0,
      requested: 101,
      projected: 101,
      remaining: 0,
    });
    assert.deepEqual(Object.keys(positiveDenied.blocking ?? {}).sort(), [
      'cap',
      'held',
      'metric',
      'projected',
      'remaining',
      'requested',
      'scopeId',
      'scopeKind',
      'settled',
      'unknownRetained',
      'used',
      'windowKey',
      'windowKind',
    ]);
  }
  assert.equal(JSON.stringify(positiveDenied).includes(blockingCanary), false);

  const nonHeldFreshStub = stubLedger({
    reserve: async (input) =>
      ({
        ...reserved(input, { replayed: false, status: 'released', prompt: blockingCanary }),
      }) as unknown as ReserveBudgetsResult,
  });
  const nonHeldFresh = await admitGuardrailEgress(baseInput(nonHeldFreshStub.ledger));
  assert.equal(nonHeldFresh.outcome, 'unavailable');
  if (nonHeldFresh.outcome === 'unavailable') {
    assert.equal(nonHeldFresh.httpStatus, 503);
    assert.equal(nonHeldFresh.reasonCode, 'budget_ledger_unavailable');
  }
  assert.equal(JSON.stringify(nonHeldFresh).includes(blockingCanary), false);

  const nonHeldReplayStub = stubLedger({
    reserve: async (input) =>
      ({
        ...reserved(input, { replayed: true, status: 'released' }),
      }) as unknown as ReserveBudgetsResult,
  });
  const nonHeldReplay = await admitGuardrailEgress(baseInput(nonHeldReplayStub.ledger));
  assert.equal(nonHeldReplay.outcome, 'denied');
  if (nonHeldReplay.outcome === 'denied') {
    assert.equal(nonHeldReplay.httpStatus, 409);
    assert.equal(nonHeldReplay.reasonCode, 'reservation_conflict');
    assert.equal('hold' in nonHeldReplay, false);
  }

  const booleanReplayStub = stubLedger({
    reserve: async (input) =>
      ({
        ...reserved(input, { replayed: 'false', status: 'held' }),
      }) as unknown as ReserveBudgetsResult,
  });
  const booleanReplay = await admitGuardrailEgress(baseInput(booleanReplayStub.ledger));
  assert.equal(booleanReplay.outcome, 'unavailable');

  const malformedAllocStub = stubLedger({
    reserve: async (input) =>
      ({
        ...reserved(input, { allocations: [{ ...allocation, amount: -1 }] }),
      }) as unknown as ReserveBudgetsResult,
  });
  const malformedAlloc = await admitGuardrailEgress(baseInput(malformedAllocStub.ledger));
  assert.equal(malformedAlloc.outcome, 'unavailable');

  const malformedBlockingStub = stubLedger({
    reserve: async (input) =>
      ({
        outcome: 'denied',
        reasonCode: 'budget_exceeded',
        reservationId: input.reservationId,
        replayed: false,
        blocking: { ...blocking, cap: '100' },
        alerts: [],
        insertedAlertKeys: [],
        prompt: blockingCanary,
      }) as unknown as ReserveBudgetsResult,
  });
  const malformedBlocking = await admitGuardrailEgress(baseInput(malformedBlockingStub.ledger));
  assert.equal(malformedBlocking.outcome, 'unavailable');
  assert.equal(JSON.stringify(malformedBlocking).includes(blockingCanary), false);
});

test('transaction rollback removes holds, suppresses alert handoff and exhausts no partial budget', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const scopes = [scope({ dailyTokens: 1000 })];
    const base = baseInput(stubLedger().ledger, {
      policyStore: policyStore(scopes),
      requested: { usdMicros: 0, tokens: 800, requests: 1 },
      reservationId: 'res-rollback',
    });
    const { evidenceStore: _omitEvidence, ...inputWithoutEvidence } = base;
    let sinkCalls = 0;
    let captured: Awaited<ReturnType<typeof admitGuardrailEgress>> | undefined;
    let afterRollbackWork: (() => void | Promise<void>) | undefined;

    await assert.rejects(
      store.transaction(async (ledger) => {
        const result = await admitGuardrailEgress({
          ...inputWithoutEvidence,
          transaction: {
            ledger,
            afterCommit: () => undefined,
            afterRollback: (work) => {
              afterRollbackWork = work;
            },
          },
          onAlertHandoff: () => {
            sinkCalls++;
          },
        });
        captured = result;
        assert.equal(result.outcome, 'admitted');
        if (result.outcome === 'admitted') {
          assert.equal(result.alertHandoff.events.length, 1);
        }
        throw new Error('rollback_after_reservation');
      }),
      /rollback_after_reservation/,
    );

    assert.equal(sinkCalls, 0);
    assert.ok(afterRollbackWork);
    await afterRollbackWork();
    if (captured?.outcome === 'admitted') {
      assert.equal(captured.alertHandoff.state, 'rolled-back');
      assert.equal(await captured.hold.commit(), null);
    }
    assert.equal(sinkCalls, 0);
    const summary = await store.summarizeOutstanding({ nowMs: NOW_MS });
    assert.deepEqual(summary.windows, []);
    assert.deepEqual(summary.reservations, []);
    assert.equal(await store.getReservation('res-rollback'), null);
    const alerts = await db.query('SELECT count(*)::int AS count FROM guardrail_budget_alert');
    assert.equal((alerts.rows[0] as { count: number }).count, 0);
  } finally {
    await db.close();
  }
});

test('explicit hold rollback rolls back reservation and alert insert through the reserve savepoint', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const scopes = [scope({ dailyTokens: 1000 })];
    const base = baseInput(stubLedger().ledger, {
      policyStore: policyStore(scopes),
      requested: { usdMicros: 0, tokens: 800, requests: 1 },
      reservationId: 'res-explicit-rollback',
    });
    const { evidenceStore: _omitEvidence, ...inputWithoutEvidence } = base;
    let sinkCalls = 0;
    const savepointQueries: string[] = [];

    const result = await withRawBudgetTransaction(
      db,
      async (ledger, query) => {
        const admitted = await admitGuardrailEgress({
          ...inputWithoutEvidence,
          transaction: { ledger, query },
          onAlertHandoff: () => {
            sinkCalls++;
          },
        });
        assert.equal(admitted.outcome, 'admitted');
        if (admitted.outcome !== 'admitted') return admitted;
        const rollback = await admitted.hold.rollback({
          reason: 'client_abort',
          releasedAtMs: NOW_MS + 1,
        });
        assert.equal(rollback.ok, true);
        if (rollback.ok) {
          assert.equal(rollback.status, 'released');
          assert.equal(rollback.revision, 1);
        }
        assert.equal(admitted.hold.status, 'released');
        assert.equal(admitted.hold.revision, 1);
        assert.equal(admitted.alertHandoff.state, 'rolled-back');
        assert.equal(await admitted.hold.commit(), null);
        return admitted;
      },
      savepointQueries,
    );

    assert.equal(result.outcome, 'admitted');
    assert.equal(sinkCalls, 0);
    assert.ok(savepointQueries.includes('SAVEPOINT guardrail_egress_reserve'));
    assert.ok(savepointQueries.includes('ROLLBACK TO SAVEPOINT guardrail_egress_reserve'));
    assert.ok(savepointQueries.includes('RELEASE SAVEPOINT guardrail_egress_reserve'));
    const summary = await store.summarizeOutstanding({ nowMs: NOW_MS });
    assert.deepEqual(summary.windows, []);
    assert.deepEqual(summary.reservations, []);
    assert.equal(summary.totals.held, 0);
    assert.equal(summary.totals.outstanding, 0);
    assert.equal(await store.getReservation('res-explicit-rollback'), null);
    const alerts = await db.query('SELECT count(*)::int AS count FROM guardrail_budget_alert');
    assert.equal((alerts.rows[0] as { count: number }).count, 0);
  } finally {
    await db.close();
  }
});

test('pre-commit hold rollback keeps the next 80% alert available while preserving committed dedup keys', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const scopes = [scope({ dailyTokens: 100, alertThresholdPercent: 80 })];
    let sinkCalls = 0;
    const makeInput = (reservationId: string, policyVersion: number) => {
      const { evidenceStore: _omitEvidence, ...input } = baseInput(stubLedger().ledger, {
        policyStore: policyStore(scopes),
        requested: { usdMicros: 0, tokens: 80, requests: 1 },
        reservationId,
        policyVersion,
      });
      return input;
    };
    const alertRows = async () => {
      const rows = await db.query(
        'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
      );
      return rows.rows.map((row) => (row as { dedup_key: string }).dedup_key);
    };

    const prior = await withRawBudgetTransaction(db, async (ledger, query) =>
      admitGuardrailEgress({
        ...makeInput('res-prior', 1),
        transaction: { ledger, query },
        onAlertHandoff: () => {
          sinkCalls++;
        },
      }),
    );
    assert.equal(prior.outcome, 'admitted');
    if (prior.outcome !== 'admitted') return;
    assert.equal(prior.alertHandoff.events.length, 1);
    const priorKey = prior.alertHandoff.dedupKeys[0];
    assert.ok(priorKey);
    await prior.hold.commit();
    assert.equal(sinkCalls, 1);
    assert.deepEqual(await alertRows(), [priorKey]);
    assert.equal(
      (
        await store.releaseReservation({
          reservationId: 'res-prior',
          reason: 'free_window',
          releasedAtMs: NOW_MS + 1,
        })
      ).ok,
      true,
    );

    const savepointQueries: string[] = [];
    const rolled = await withRawBudgetTransaction(
      db,
      async (ledger, query) => {
        const admitted = await admitGuardrailEgress({
          ...makeInput('res-rolled', 2),
          transaction: { ledger, query },
        });
        assert.equal(admitted.outcome, 'admitted');
        if (admitted.outcome !== 'admitted') return admitted;
        assert.equal(admitted.alertHandoff.events.length, 1);
        const rolledKey = admitted.alertHandoff.dedupKeys[0];
        assert.ok(rolledKey);
        assert.notEqual(rolledKey, priorKey);
        const rollback = await admitted.hold.rollback({
          reason: 'client_abort',
          releasedAtMs: NOW_MS + 2,
        });
        assert.equal(rollback.ok, true);
        assert.equal(admitted.alertHandoff.state, 'rolled-back');
        return { admitted, rolledKey };
      },
      savepointQueries,
    );
    assert.equal(rolled.admitted.outcome, 'admitted');
    assert.ok(savepointQueries.includes('SAVEPOINT guardrail_egress_reserve'));
    assert.ok(savepointQueries.includes('ROLLBACK TO SAVEPOINT guardrail_egress_reserve'));
    assert.ok(savepointQueries.includes('RELEASE SAVEPOINT guardrail_egress_reserve'));
    assert.equal(sinkCalls, 1);
    assert.deepEqual(await alertRows(), [priorKey]);
    assert.equal(await store.getReservation('res-rolled'), null);
    assert.equal((await store.summarizeOutstanding({ nowMs: NOW_MS })).totals.held, 0);

    const second = await withRawBudgetTransaction(db, async (ledger, query) =>
      admitGuardrailEgress({
        ...makeInput('res-next', 2),
        transaction: { ledger, query },
        onAlertHandoff: () => {
          sinkCalls++;
        },
      }),
    );
    assert.equal(second.outcome, 'admitted');
    if (second.outcome !== 'admitted') return;
    assert.equal(second.alertHandoff.events.length, 1);
    assert.equal(second.alertHandoff.dedupKeys[0], rolled.rolledKey);
    await second.hold.commit();
    assert.equal(sinkCalls, 2);
    assert.deepEqual((await alertRows()).sort(), [priorKey, rolled.rolledKey].sort());
    assert.equal(
      (
        await store.releaseReservation({
          reservationId: 'res-next',
          reason: 'free_window',
          releasedAtMs: NOW_MS + 3,
        })
      ).ok,
      true,
    );

    const deduplicated = await withRawBudgetTransaction(db, async (ledger, query) =>
      admitGuardrailEgress({
        ...makeInput('res-prior-again', 1),
        transaction: { ledger, query },
        onAlertHandoff: () => {
          sinkCalls++;
        },
      }),
    );
    assert.equal(deduplicated.outcome, 'admitted');
    if (deduplicated.outcome !== 'admitted') return;
    assert.equal(deduplicated.alertHandoff.events.length, 0);
    await deduplicated.hold.commit();
    assert.equal(sinkCalls, 2);
    assert.deepEqual((await alertRows()).sort(), [priorKey, rolled.rolledKey].sort());
  } finally {
    await db.close();
  }
});

test('budget reservation follows deterministic Lane B lock order across multi-scope caps', async () => {
  // Lock keys are recorded from the real unregistered Lane B SQL contract.
  const sql = await readFile(
    new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url),
    'utf8',
  );
  const db = new PGlite();
  try {
    await db.exec(sql);
    const lockKeys: string[] = [];
    const recordingStore = createGuardrailBudgetStore({
      query: async (querySql, params) => {
        if (querySql.includes('pg_advisory_xact_lock')) lockKeys.push(String(params?.[0]));
        return db.query(querySql, params as unknown[]);
      },
      transaction: async (work) =>
        db.transaction(async (tx) => {
          const queryable: GuardrailBudgetQueryable = {
            query: async (querySql, params) => {
              if (querySql.includes('pg_advisory_xact_lock')) lockKeys.push(String(params?.[0]));
              return tx.query(querySql, params as unknown[]);
            },
          };
          return work(queryable);
        }),
    });
    const scopes: GuardrailScope[] = [
      scope({ dailyTokens: 1000 }),
      scope({ scopeKind: 'principal', scopeId: 'principal-1', monthlyUsdMicros: 100_000 }),
      scope({ scopeKind: 'key', scopeId: 'key-1', requestsPerDay: 10 }),
      scope({ scopeKind: 'router', scopeId: 'router-1', dailyTokens: 500, requestsPerMinute: 5 }),
      scope({ scopeKind: 'provider_account', scopeId: 'account-1', dailyTokens: 300 }),
    ];
    const base = baseInput(stubLedger().ledger, {
      policyStore: policyStore(scopes),
      reservationId: 'res-lock-order',
      requested: { usdMicros: 1000, tokens: 100, requests: 1 },
    });
    const { evidenceStore: _omitEvidence, ...inputWithoutEvidence } = base;

    const result = await recordingStore.transaction(async (ledger) => {
      const admitted = await admitGuardrailEgress({
        ...inputWithoutEvidence,
        transaction: { ledger },
      });
      assert.equal(admitted.outcome, 'admitted');
      if (admitted.outcome !== 'admitted') return admitted;
      const sortedAllocations = [...admitted.hold.allocations].sort(compareBudgetKeys);
      assert.deepEqual(admitted.hold.allocations, sortedAllocations);
      return admitted;
    });
    assert.equal(result.outcome, 'admitted');
    assert.equal(lockKeys[0], 'reservation:res-lock-order');
    const requirements = [
      ...expandBudgetRequirements(
        scopes
          .filter(
            (entry) =>
              entry.dailyUsdMicros != null ||
              entry.monthlyUsdMicros != null ||
              entry.dailyTokens != null ||
              entry.monthlyTokens != null ||
              entry.requestsPerMinute != null ||
              entry.requestsPerDay != null,
          )
          .map((entry) => ({
            scopeKind: entry.scopeKind,
            scopeId: entry.scopeId,
            ...(entry.dailyUsdMicros == null ? {} : { dailyUsdMicros: entry.dailyUsdMicros }),
            ...(entry.monthlyUsdMicros == null ? {} : { monthlyUsdMicros: entry.monthlyUsdMicros }),
            ...(entry.dailyTokens == null ? {} : { dailyTokens: entry.dailyTokens }),
            ...(entry.monthlyTokens == null ? {} : { monthlyTokens: entry.monthlyTokens }),
            ...(entry.requestsPerMinute == null
              ? {}
              : { requestsPerMinute: entry.requestsPerMinute }),
            ...(entry.requestsPerDay == null ? {} : { requestsPerDay: entry.requestsPerDay }),
          })),
        NOW_MS,
      ),
    ].sort(compareBudgetKeys);
    const expectedWindowLocks = requirements.map(
      (requirement) =>
        `window:${JSON.stringify([
          requirement.scopeKind,
          requirement.scopeId,
          requirement.metric,
          requirement.windowKind,
          requirement.windowKey,
        ])}`,
    );
    assert.deepEqual(lockKeys.slice(1), expectedWindowLocks);
    assert.equal(new Set(lockKeys).size, lockKeys.length);
    assert.ok(expectedWindowLocks.some((key) => key.includes('utc-minute:')));
    assert.ok(expectedWindowLocks.some((key) => key.includes('utc-month:')));
  } finally {
    await db.close();
  }
});

test('authoritative settlement and unsettled unknown holds remain retained across rollover', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const scopes = [scope({ dailyTokens: 1000 })];
    const base = baseInput(stubLedger().ledger, {
      policyStore: policyStore(scopes),
      requested: { usdMicros: 0, tokens: 600, requests: 1 },
      reservationId: 'res-unknown',
    });
    const { evidenceStore: _omitEvidence, ...inputWithoutEvidence } = base;
    const admitted = await store.transaction(async (ledger) =>
      admitGuardrailEgress({ ...inputWithoutEvidence, transaction: { ledger } }),
    );
    assert.equal(admitted.outcome, 'admitted');
    if (admitted.outcome !== 'admitted') return;
    await admitted.hold.commit();
    const unknown = await admitted.hold.settle(
      { actualUsdMicros: null, actualTokens: null, settledAtMs: NOW_MS + 1000 },
      store,
    );
    assert.equal(unknown.ok, true);
    if (unknown.ok) {
      assert.equal(unknown.status, 'unknown_retained');
      assert.equal(unknown.revision, 2);
    }
    assert.equal(admitted.hold.status, 'unknown_retained');
    assert.equal(admitted.hold.revision, 2);

    const second = await store.transaction(async (ledger) =>
      admitGuardrailEgress({
        ...inputWithoutEvidence,
        reservationId: 'res-settled',
        requested: { usdMicros: 0, tokens: 100, requests: 1 },
        transaction: { ledger },
      }),
    );
    assert.equal(second.outcome, 'admitted');
    if (second.outcome !== 'admitted') return;
    const settled = await second.hold.settle(
      { actualUsdMicros: 0, actualTokens: 90, settledAtMs: NOW_MS + 2000 },
      store,
    );
    assert.equal(settled.ok, true);
    if (settled.ok) {
      assert.equal(settled.status, 'settled');
      assert.equal(settled.settledTokens, 90);
    }
    assert.equal(second.hold.status, 'settled');

    const nextDaySummary = await store.summarizeOutstanding({ nowMs: NEXT_DAY_MS });
    const window = nextDaySummary.windows.find(
      (entry) =>
        entry.scopeKind === 'org' &&
        entry.scopeId === 'org-1' &&
        entry.metric === 'tokens' &&
        entry.windowKind === 'day' &&
        entry.windowKey === utcCalendarDayWindow(NOW_MS).key,
    );
    assert.ok(window);
    assert.equal(window.settled, 90);
    assert.equal(window.held, 0);
    assert.equal(window.unknownRetained, 600);
    assert.equal(window.carriedAcrossRollover, true);
    assert.equal(nextDaySummary.totals.unknownRetained, 600);
    assert.equal(nextDaySummary.totals.outstanding, 600);
    assert.equal(nextDaySummary.carriedAcrossRollover.unknownRetained, 600);
    const reservation = await store.getReservation('res-unknown');
    assert.equal(reservation?.status, 'unknown_retained');
  } finally {
    await db.close();
  }
});

test('input validation and outputs reject or omit prompt, content and secret payloads', async () => {
  const canary = 'CANARY_SECRET_CONTENT';
  const lexicalCanary = 'SYNTHETIC_CONTENT';
  const { ledger, reserveInputs } = stubLedger();

  const unknownKeyCanary = await admitGuardrailEgress({
    ...baseInput(ledger),
    [lexicalCanary]: lexicalCanary,
  } as unknown as GuardrailEgressAdmissionInput);
  assert.equal(unknownKeyCanary.outcome, 'denied');
  if (unknownKeyCanary.outcome === 'denied') {
    assert.equal(unknownKeyCanary.httpStatus, 400);
    assert.equal(unknownKeyCanary.reasonCode, 'invalid_input');
    const serializedLexical = JSON.stringify(unknownKeyCanary);
    assert.equal(serializedLexical.includes(lexicalCanary), false);
    assert.equal(
      unknownKeyCanary.validationErrors?.some((issue) => issue.includes(lexicalCanary)),
      false,
    );
    assert.ok(unknownKeyCanary.validationErrors?.includes('input has an unexpected field'));
  }

  const unknownTop = await admitGuardrailEgress({
    ...baseInput(ledger),
    prompt: canary,
  } as unknown as GuardrailEgressAdmissionInput);
  assert.equal(unknownTop.outcome, 'denied');
  if (unknownTop.outcome === 'denied') {
    assert.equal(unknownTop.httpStatus, 400);
    assert.equal(unknownTop.reasonCode, 'invalid_input');
    assert.equal(JSON.stringify(unknownTop).includes(canary), false);
  }

  const unknownCandidate = await admitGuardrailEgress(
    baseInput(ledger, {
      candidates: [
        {
          ...providerCandidate(),
          content: canary,
        } as unknown as GuardrailEgressProviderCandidate,
      ],
    }),
  );
  assert.equal(unknownCandidate.outcome, 'denied');
  if (unknownCandidate.outcome === 'denied') {
    assert.equal(unknownCandidate.httpStatus, 400);
    assert.equal(JSON.stringify(unknownCandidate).includes(canary), false);
  }

  const unknownCache = await admitGuardrailEgress(
    withoutEvidenceStore(
      baseInput(ledger, {
        requestRequireZdr: true,
        storedCache: {
          cacheKind: 'google_cache',
          operation: 'create',
          prompt: canary,
        } as unknown as StoredCacheOperationRequest,
      }),
    ) as GuardrailEgressAdmissionInput,
  );
  assert.equal(unknownCache.outcome, 'denied');
  if (unknownCache.outcome === 'denied') {
    assert.equal(unknownCache.httpStatus, 400);
    assert.equal(JSON.stringify(unknownCache).includes(canary), false);
  }

  const candidate = providerCandidate({ credentialRevision: 'rev-CANARY-credential' });
  const expired = attestationFor(candidate.retentionTarget, {
    expiresAt: '2026-12-29T00:00:00.000Z',
    reviewer: `reviewer-${canary}`,
    evidenceUrl: `https://vendor.example.com/${canary}`,
  });
  const denied = await admitGuardrailEgress(
    baseInput(ledger, {
      requestRequireZdr: true,
      evidenceStore: evidenceStoreFrom(() => [expired]),
      candidates: [candidate],
    }),
  );
  assert.equal(denied.outcome, 'denied');
  const serialized = JSON.stringify(denied);
  assert.equal(serialized.includes(canary), false);
  assert.equal(serialized.includes('rev-CANARY-credential'), false);
  assert.equal(serialized.includes('vendor.example.com'), false);
  assert.equal(reserveInputs.length, 0);
});

test('an outstanding savepoint blocks a second admission before it can insert a hold or alert', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    let calls = 0;
    const [first, second] = await withRawBudgetTransaction(db, async (ledger, query) => {
      const admit = (id: string, tokens: number) =>
        admitGuardrailEgress(
          baseInput(ledger, {
            transaction: { ledger, query },
            reservationId: id,
            requestId: id,
            requested: { usdMicros: 0, tokens, requests: 1 },
            policyStore: policyStore([scope({ dailyTokens: 100, alertThresholdPercent: 80 })]),
            onAlertHandoff: () => {
              calls++;
            },
          }),
        );
      const a = await admit('res-a', 20);
      assert.equal(a.outcome, 'admitted');
      const b = await admit('res-b', 60);
      assert.equal((await a.hold.rollback()).ok, true);
      return [a, b] as const;
    });
    await first.hold.commit();
    if (second.outcome === 'admitted') await second.hold.commit();
    assert.equal(await store.getReservation('res-a'), null);
    assert.equal(await store.getReservation('res-b'), null);
    assert.equal((await store.summarizeOutstanding({ nowMs: NOW_MS })).totals.held, 0);
    assert.deepEqual((await db.query('SELECT * FROM guardrail_budget_alert')).rows, []);
    assert.equal(calls, 0);
    assert.equal(second.httpStatus, 503);
  } finally {
    await db.close();
  }
});

test('a replay across midnight cannot cancel the original held reservation', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    let calls = 0;
    const input = baseInput(stubLedger().ledger, {
      policyStore: policyStore([scope({ dailyTokens: 100 })]),
      requested: { usdMicros: 0, tokens: 80, requests: 1 },
      onAlertHandoff: () => {
        calls++;
      },
    });
    const first = await store.transaction((ledger) =>
      admitGuardrailEgress({ ...input, transaction: { ledger } }),
    );
    assert.equal(first.outcome, 'admitted');
    await first.hold.commit();
    const replay = await withRawBudgetTransaction(db, async (ledger, query) => {
      const result = await admitGuardrailEgress({
        ...input,
        nowMs: NEXT_DAY_MS,
        transaction: { ledger, query },
      });
      assert.equal(result.outcome, 'admitted');
      assert.equal(result.hold.windowDayKey, first.hold.windowDayKey);
      assert.deepEqual(result.hold.allocations, first.hold.allocations);
      assert.deepEqual(await result.hold.rollback(), {
        ok: false,
        reservationId: input.reservationId,
        reasonCode: 'invalid_state',
      });
      return result;
    });
    await replay.hold.commit();
    assert.equal(replay.hold.status, 'held');
    assert.equal((await store.getReservation(input.reservationId))?.status, 'held');
    assert.equal((await store.summarizeOutstanding({ nowMs: NOW_MS })).totals.held, 80);
    assert.equal(calls, 1);
  } finally {
    await db.close();
  }
});

test('failed cancellation without query preserves the committed 80% alert', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    let calls = 0;
    const admitted = await store.transaction(async (ledger) => {
      const result = await admitGuardrailEgress(
        baseInput(ledger, {
          policyStore: policyStore([scope({ dailyTokens: 100 })]),
          requested: { usdMicros: 0, tokens: 80, requests: 1 },
          onAlertHandoff: () => {
            calls++;
          },
        }),
      );
      assert.equal(result.outcome, 'admitted');
      assert.deepEqual(await result.hold.rollback(), {
        ok: false,
        reservationId: 'res-1',
        reasonCode: 'invalid_state',
      });
      assert.equal(result.alertHandoff.state, 'pending');
      return result;
    });
    assert.equal(calls, 0);
    await admitted.hold.commit();
    assert.equal(calls, 1);
    assert.equal((await store.getReservation('res-1'))?.status, 'held');
    assert.equal((await db.query('SELECT * FROM guardrail_budget_alert')).rows.length, 1);
  } finally {
    await db.close();
  }
});

test('mixed-cost holds retain the zero micro-USD allocation alongside 80 tokens', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const result = await withRawBudgetTransaction(db, (ledger, query) =>
      admitGuardrailEgress(
        baseInput(ledger, {
          transaction: { ledger, query },
          policyStore: policyStore([scope({ dailyTokens: 100, dailyUsdMicros: 100 })]),
          requested: { usdMicros: 0, tokens: 80, requests: 1 },
        }),
      ),
    );
    assert.equal(result.httpStatus, 200);
    assert.equal(result.outcome, 'admitted');
    assert.deepEqual(
      result.hold.allocations.map(({ metric, amount }) => [metric, amount]),
      [
        ['tokens', 80],
        ['usd_micros', 0],
      ],
    );
    const persisted = await store.getReservation(result.hold.reservationId);
    assert.equal(persisted?.status, 'held');
    assert.deepEqual(persisted.allocations, result.hold.allocations);
    assert.deepEqual(
      result.alertHandoff.events.map((event) => event.metric),
      ['tokens'],
    );
  } finally {
    await db.close();
  }
});

test('replay retains the original minute, day and month after year rollover', async () => {
  const { db, store } = await setupBudgetDatabase();
  try {
    const admit = (nowMs: number) =>
      store.transaction((ledger) =>
        admitGuardrailEgress(
          baseInput(ledger, {
            nowMs,
            policyStore: policyStore([
              scope({
                dailyTokens: 100,
                monthlyTokens: 200,
                requestsPerMinute: 10,
                monthlyUsdMicros: 100,
              }),
            ]),
          }),
        ),
      );
    const first = await admit(NOW_MS);
    assert.equal(first.outcome, 'admitted');
    const replay = await admit(Date.parse('2027-01-01T00:00:00Z'));
    assert.equal(replay.outcome, 'admitted');
    assert.deepEqual(replay.hold.allocations, first.hold.allocations);
    assert.equal(replay.hold.windowMonthKey, first.hold.windowMonthKey);
    assert.equal(replay.hold.windowDayKey, first.hold.windowDayKey);
    assert.deepEqual(replay.alertHandoff.events, []);
  } finally {
    await db.close();
  }
});

const dailyAllocation = {
  scopeKind: 'org',
  scopeId: 'org-1',
  metric: 'tokens',
  windowKind: 'day',
  windowKey: utcCalendarDayWindow(NOW_MS).key,
  amount: 100,
  cap: 100,
};
for (const [name, fields] of Object.entries({
  'missing allocations': { allocations: [] },
  'zero instead of a positive token request': { allocations: [{ ...dailyAllocation, amount: 0 }] },
  'missing held replay allocations': { replayed: true, allocations: [] },
  'held replay for another org with zero amount': {
    replayed: true,
    allocations: [{ ...dailyAllocation, scopeId: 'org-2', amount: 0 }],
  },
  'incorrect replay cap': { replayed: true, allocations: [{ ...dailyAllocation, cap: 101 }] },
  'incorrect replay amount': { replayed: true, allocations: [{ ...dailyAllocation, amount: 0 }] },
  'replay allocation outside its original day': {
    replayed: true,
    allocations: [{ ...dailyAllocation, windowKey: 'utc-day:2026-12-29' }],
  },
  'malformed released replay alerts': { replayed: true, status: 'released', alerts: [null] },
  'another org with zero amount': {
    allocations: [{ ...dailyAllocation, scopeId: 'org-2', amount: 0 }],
  },
  'another org': { allocations: [{ ...dailyAllocation, scopeId: 'org-2' }] },
  'incorrect amount': { allocations: [{ ...dailyAllocation, amount: 99 }] },
  'incorrect cap': { allocations: [{ ...dailyAllocation, cap: 101 }] },
  'impossible day': { windowDayKey: 'utc-day:2026-19-99' },
  'wrong allocation window': {
    allocations: [{ ...dailyAllocation, windowKey: 'utc-day:2026-12-29' }],
  },
  'impossible replay date': { replayed: true, windowDayKey: 'utc-day:2026-02-29' },
  'impossible replay month': { replayed: true, windowMonthKey: 'utc-month:2026-13' },
  'wrong released replay ID': { replayed: true, status: 'released', reservationId: 'res-other' },
})) {
  test(`ledger returns 503 for ${name}`, async () => {
    const { ledger } = stubLedger({
      reserve: async (input) =>
        ({
          outcome: 'reserved',
          reservationId: input.reservationId,
          requestId: input.requestId,
          status: 'held',
          replayed: false,
          revision: 1,
          windowDayKey: dailyAllocation.windowKey,
          windowMonthKey: utcCalendarMonthWindow(NOW_MS).key,
          allocations: [dailyAllocation],
          alerts: [],
          insertedAlertKeys: [],
          ...fields,
        }) as unknown as ReserveBudgetsResult,
    });
    const result = await admitGuardrailEgress(
      baseInput(ledger, { policyStore: policyStore([scope({ dailyTokens: 100 })]) }),
    );
    assert.equal(result.httpStatus, 503);
  });
}

test('an incomplete released replay is unavailable instead of a conflict', async () => {
  const { ledger } = stubLedger({
    reserve: async () =>
      ({ outcome: 'reserved', replayed: true, status: 'released' }) as ReserveBudgetsResult,
  });
  assert.equal((await admitGuardrailEgress(baseInput(ledger))).httpStatus, 503);
});

test('invalid stored policy omits untrusted key names', async () => {
  const { ledger, reserveInputs } = stubLedger();
  const invalid = { ...scope(), SYNTHETIC_CONTENT: 'SYNTHETIC_CONTENT' };
  const result = await admitGuardrailEgress(
    baseInput(ledger, { policyStore: policyStore([invalid]) }),
  );
  assert.equal(result.httpStatus, 403);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_CONTENT/);
  assert.equal(reserveInputs.length, 0);
});

test('guarded chat passes only a scoped local digest and strict lock for both API bases and stream modes', async () => {
  const { createChatHandler } = await import('../src/gateway/chat-handler.ts');
  const observed: string[] = [];
  const handler = createChatHandler({
    guardrailEgress: { orgId: 'org', policyStore: policyStore([]) },
    newRequestId: () => 'req',
    authenticate: async () => ({
      id: 'user',
      active: true,
      credentialId: 'key',
      statements: [],
      policyVersions: [],
    }),
    resolveRoute: async () => ({ kind: 'owned', version: 'v1', reference: {} }),
    checkLimit: async () => true,
    resolveSecret: async () => undefined,
    writeAudit: async () => {},
    writeUsage: async () => {},
    invokeDirect: async () => ({}),
    invokeOwned: async (input) => {
      assert.equal(input.requireZdr, true);
      observed.push(input.sessionDigest ?? '');
      assert.doesNotMatch(JSON.stringify(input.request), /session|canary|zdr/i);
      return { status: 'denied', reason: 'no-candidates' };
    },
    invokeOwnedTextStream: async (input) => {
      assert.equal(input.requireZdr, true);
      observed.push(input.sessionDigest ?? '');
      assert.doesNotMatch(JSON.stringify(input.request), /session|canary|zdr/i);
      return new Response(null, { status: 403 });
    },
  });
  for (const base of ['/v1', '/api/v1'])
    for (const stream of [false, true]) {
      const run = (session: string) =>
        handler(
          new Request(`https://gateway.test${base}/chat/completions`, {
            method: 'POST',
            headers: {
              authorization: 'Bearer synthetic',
              'content-type': 'application/json',
              'X-Session-Id': session,
            },
            body: JSON.stringify({
              model: 'auto',
              messages: [{ role: 'user', content: 'hello' }],
              stream,
              provider: { zdr: true },
            }),
          }),
        );
      assert.equal((await run('canary')).status, 403);
      assert.equal((await run(' ')).status, 400);
    }
  assert.equal(observed.length, 4);
  assert.equal(new Set(observed).size, 1);
  assert.match(observed[0] ?? '', /^[0-9a-f]{64}$/u);
});

test('preflight selects only the attested revision without any reservation', async () => {
  const { screenGuardrailEgress } = await import('../src/gateway/guardrail-egress.ts');
  const first = providerCandidate({ credentialRevision: 7 }),
    second = providerCandidate({ credentialRevision: '7' });
  const screened = await screenGuardrailEgress({
    context: context(),
    policyStore: policyStore([]),
    evidenceStore: { loadAttestations: async () => [attestationFor(second.retentionTarget)] },
    requestRequireZdr: true,
    candidates: [first, second],
    nowMs: NOW_MS,
  });
  assert.equal(screened.outcome, 'eligible');
  if (screened.outcome === 'eligible')
    assert.deepEqual(
      screened.candidates.map((c) => c.selectedCandidateIndex),
      [1],
    );
});

test('runtime transaction emits only after commit and refuses replay ownership or stale evidence', async () => {
  const { createGuardrailRequest, GuardrailRejected } = await import(
    '../src/gateway/guardrail-runtime.ts'
  );
  const { db, store } = await setupBudgetDatabase();
  const connection: import('../src/storage/postgres-migrations.ts').MigrationConnection = {
    transaction: (work) =>
      db.transaction((tx) =>
        work({ exec: (sql) => tx.exec(sql), query: (sql, args) => tx.query(sql, [...args]) }),
      ),
  };
  const { region, tierOrPlan, modelVersion, ...fields } = targetFixture();
  const binding = { ...fields, operation: 'chat_completions' as const };
  const alerts: string[] = [];
  let verified = true;
  const make = () =>
    createGuardrailRequest(
      {
        orgId: 'org-1',
        policyStore: policyStore([scope({ dailyTokens: 100, requireZdr: true })]),
        bindingDetails: () => ({ region, tierOrPlan, modelVersion }),
        evidenceStore: {
          loadAttestations: async (target) => (verified ? [attestationFor(target)] : []),
        },
        onAlertHandoff: (handoff) => {
          alerts.push(...handoff.events.map((event) => event.kind));
        },
      },
      { id: 'principal-1', credentialId: 'key-1' },
      'router-1',
      'request',
      () => NOW_MS,
    );
  try {
    const aborted = make();
    assert.ok(aborted);
    await assert.rejects(
      aborted.transaction(connection, async (_tx, reserve) => {
        await reserve('attempt', binding, '0.00000001', 80);
        assert.deepEqual(alerts, []);
        throw new Error('abort outer transaction');
      }),
      /abort outer transaction/,
    );
    assert.equal(await store.getReservation('attempt'), null);
    assert.deepEqual(alerts, []);
    const guard = make();
    assert.ok(guard);
    await guard.transaction(connection, async (_tx, reserve) => {
      await reserve('attempt', binding, '0.00000001', 80);
      assert.deepEqual(alerts, []);
    });
    assert.deepEqual(alerts, ['threshold_alert']);
    const replay = make();
    assert.ok(replay);
    await assert.rejects(
      replay.transaction(connection, (_tx, reserve) =>
        reserve('attempt', binding, '0.00000001', 80),
      ),
      (error) => error instanceof GuardrailRejected && error.status === 409,
    );
    assert.equal((await store.getReservation('attempt'))?.status, 'held');
    assert.deepEqual(alerts, ['threshold_alert']);
    verified = false;
    await assert.rejects(
      guard.recheck('attempt', binding),
      (error) => error instanceof GuardrailRejected && error.status === 403,
    );
  } finally {
    await db.close();
  }
});

test('management guardrail reads and CAS writes enforce IAM and verify same-transaction readback', async () => {
  const { createBuiltinManagementOperations } = await import(
    '../src/gateway/builtin-management-operations.ts'
  );
  const actor = {
    id: 'admin',
    statements: [{ effect: 'Allow' as const, actions: ['routing:*'], resources: ['*'] }],
    policyVersions: [],
  };
  let saved: readonly GuardrailScope[] = [scope()];
  const audits: string[] = [];
  const operations = createBuiltinManagementOperations({
    client: { query: async () => ({ rows: [] }) },
    now: () => NOW_MS,
    guardrailEgress: { orgId: 'org-1', policyStore: policyStore([]) },
    guardrailManagement: {
      connection: {
        transaction: (work) => work({ exec: async () => {}, query: async () => ({ rows: [] }) }),
      },
      read: async () => saved,
      compareAndSet: async (_tx, next, expected) => {
        if (
          saved[0]?.generation !== expected?.generation ||
          saved[0]?.version !== expected?.version
        )
          return false;
        saved = [next];
        return true;
      },
      audit: async (_tx, event) => {
        audits.push(event.outcome);
      },
    },
  });
  assert.equal(
    (await operations.guardrailPolicy({ ...actor, statements: [] }, 'deny')).status,
    403,
  );
  assert.equal((await operations.guardrailPolicy(actor, 'read')).status, 200);
  const change = {
    scope: scope({ generation: 2, version: 2, requireZdr: true }),
    expected: { version: 1, generation: 1 },
  };
  assert.equal((await operations.guardrailPolicy(actor, 'write', change)).status, 200);
  assert.equal((await operations.guardrailPolicy(actor, 'stale', change)).status, 409);
  assert.equal(
    (
      await operations.guardrailPolicy(actor, 'invalid', {
        ...change,
        scope: { ...change.scope, prompt: 'private' },
      })
    ).status,
    400,
  );
  assert.equal(saved[0]?.requireZdr, true);
  assert.deepEqual(audits, ['denied', 'allowed', 'allowed', 'conflict', 'invalid']);
});

test('an account-only lock stays local across fallback, and session digest reaches only enabled routers', async () => {
  const { createGuardrailRequest } = await import('../src/gateway/guardrail-runtime.ts');
  const { db } = await setupBudgetDatabase();
  const connection: import('../src/storage/postgres-migrations.ts').MigrationConnection = {
    transaction: (work) =>
      db.transaction((tx) =>
        work({ exec: (sql) => tx.exec(sql), query: (sql, args) => tx.query(sql, [...args]) }),
      ),
  };
  const { region, tierOrPlan, modelVersion, ...fields } = targetFixture();
  const a = { ...fields, operation: 'chat_completions' as const };
  const b = { ...a, accountId: 'second' };
  const sessionDigest = 'a'.repeat(64);
  try {
    for (const enabled of [false, true]) {
      const guard = createGuardrailRequest(
        {
          orgId: 'org-1',
          policyStore: policyStore([
            scope({ scopeKind: 'provider_account', scopeId: a.accountId, requireZdr: true }),
            scope({ scopeKind: 'router', scopeId: 'router-1', sessionAffinityEnabled: enabled }),
          ]),
          bindingDetails: () => ({ region, tierOrPlan, modelVersion }),
          evidenceStore: {
            loadAttestations: async (target) =>
              target.accountId === a.accountId ? [attestationFor(target)] : [],
          },
        },
        { id: 'principal-1', credentialId: '_base64url' },
        'router-1',
        'request',
        () => NOW_MS,
        { sessionDigest },
      );
      assert.ok(guard);
      assert.deepEqual(await guard.screen([a, b], (candidate) => candidate), [a, b]);
      assert.equal(guard.sessionDigest, enabled ? sessionDigest : undefined);
      if (!enabled) continue;
      await guard.transaction(connection, (_tx, reserve) => reserve('one', a, '1', 1));
      await guard.recheck('one', a);
      await guard.transaction(connection, (_tx, reserve) => reserve('two', b, '1', 1));
      await guard.recheck('two', b);
    }
  } finally {
    await db.close();
  }
});

test('empty authorized candidate sets deny without binding or reserving', async () => {
  const { createGuardrailRequest, GuardrailRejected } = await import(
    '../src/gateway/guardrail-runtime.ts'
  );
  const guard = createGuardrailRequest(
    { orgId: 'org-1', policyStore: policyStore([]) },
    { id: 'principal-1', credentialId: 'key-1' },
    'router-1',
    'request',
    () => NOW_MS,
  );
  assert.ok(guard);
  await assert.rejects(
    guard.screen([], () => assert.fail('no binding')),
    (error: unknown) => error instanceof GuardrailRejected && error.status === 403,
  );
});

test('failed post-commit alert delivery releases the fresh hold and preserves alert deduplication', async () => {
  let sinkCalls = 0;
  let sinkThrows = true;
  const observedKeys: string[] = [];
  const f = await setupOwnedJevFixture({
    guardrailEgress: {
      orgId: 'org',
      policyStore: {
        loadScopes: async () => [
          {
            scopeKind: 'router',
            scopeId: 'owned-auto',
            version: 1,
            generation: 1,
            requireZdr: true,
            requestsPerDay: 1,
            alertThresholdPercent: 80,
          },
        ],
      },
      bindingDetails: () => ({
        credentialRevision: 7,
        region: 'us',
        tierOrPlan: 'standard',
        modelVersion: null,
      }),
      evidenceStore: {
        loadAttestations: async (target) => [
          {
            ...target,
            attestationId: 'verified',
            posture: 'verified_zdr',
            trainingPolicy: 'no_training',
            collectionPolicy: 'no_collection',
            cachePolicy: 'no_persistent_cache',
            evidenceUrl: 'https://vendor.example.com/legal',
            contractRevision: 'v1',
            reviewer: 'admin',
            verifiedAt: '1970-01-01T00:00:00.000Z',
            expiresAt: '2027-06-01T00:00:00.000Z',
            revokedAt: null,
            generation: 1,
          },
        ],
      },
      onAlertHandoff: (handoff) => {
        sinkCalls++;
        observedKeys.push(...handoff.dedupKeys);
        if (sinkThrows) throw new Error('synthetic alert sink failure');
      },
    },
  });
  try {
    await f.db.exec(
      await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
    );
    const body = {
      model: 'auto',
      provider: { zdr: false },
      messages: [{ role: 'user', content: 'hello' }],
    };
    const first = await f.postChat(body);
    assert.equal(first.status, 503);
    assert.equal(sinkCalls, 1);
    assert.ok(observedKeys.length > 0);
    assert.deepEqual(f.resolvedSecrets, []);
    assert.deepEqual(f.upstreamCalls, []);
    const reservation = await f.db.query(
      "SELECT status FROM guardrail_budget_reservation WHERE reservation_id = 'req-1/managed/1'",
    );
    assert.equal((reservation.rows[0] as { status: string } | undefined)?.status, 'released');
    const windows = await f.db.query('SELECT held FROM guardrail_budget_window');
    assert.ok(windows.rows.length > 0);
    assert.ok(windows.rows.every((row) => Number((row as { held: unknown }).held) === 0));
    const attempts = await f.db.query(
      "SELECT attempt_id, handed_off FROM routing_reservation_attempts WHERE request_id = 'req-1' AND attempt_id IS NOT NULL",
    );
    assert.equal(attempts.rows.length, 1);
    assert.equal((attempts.rows[0] as { handed_off: boolean }).handed_off, true);
    const usage = await f.db.query(
      "SELECT attempt_id, record FROM usage_records WHERE request_id = 'req-1'",
    );
    assert.equal(usage.rows.length, 1);
    assert.equal((usage.rows[0] as { attempt_id: string }).attempt_id, 'req-1/managed/1');
    const usageRecord = (usage.rows[0] as { record: unknown }).record;
    const parsedUsage = (
      typeof usageRecord === 'string' ? JSON.parse(usageRecord) : usageRecord
    ) as { outcome?: string; possiblyBilled?: boolean };
    assert.equal(parsedUsage.outcome, 'failed');
    assert.equal(parsedUsage.possiblyBilled, false);
    const handoffErrors = await f.db.query(
      "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind = 'usage-handoff-failed'",
    );
    assert.equal((handoffErrors.rows[0] as { count: number }).count, 0);
    const alerts = await f.db.query(
      'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
    );
    assert.deepEqual(
      alerts.rows.map((row) => (row as { dedup_key: string }).dedup_key),
      [...observedKeys].sort(),
    );
    sinkThrows = false;
    const second = await f.postChat(body);
    assert.equal(second.status, 200, await second.clone().text());
    assert.equal(sinkCalls, 1);
    assert.deepEqual(f.resolvedSecrets, ['secret:direct']);
    assert.equal(f.upstreamCalls.length, 1);
  } finally {
    await f.db.close();
  }
});

test('failed post-commit alert delivery hands off one failed embedding usage and releases the hold', async () => {
  const f = await selfServiceFixture();
  try {
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    await f.exec(
      await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
    );
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    const configuration = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await configuration.writeModel(actor, { accountId: 'openai', enabled: true });
    await configuration.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['openai'],
      maxAttempts: 1,
      totalTimeoutMs: 2000,
      liabilityCeilingUsd: '0.10',
    });
    const principal = await f.principal('user:embedding-alert', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
      [principal.id],
    );
    let sinkCalls = 0;
    let sinkThrows = true;
    const observedKeys: string[] = [];
    let secretReads = 0;
    let sends = 0;
    const connection: typeof f.connection = {
      query: (sql, params) => {
        if (sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes'))
          secretReads++;
        return f.connection.query(sql, params);
      },
      transaction: (work) =>
        f.connection.transaction((tx) =>
          work({
            exec: tx.exec,
            query: (sql, params) => {
              if (
                sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes')
              )
                secretReads++;
              return tx.query(sql, params);
            },
          }),
        ),
    };
    const runtime = createEmbeddingRuntime({
      configuration,
      connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      guardrailEgress: {
        orgId: 'org',
        policyStore: {
          loadScopes: async () => [
            {
              scopeKind: 'org',
              scopeId: 'org',
              version: 1,
              generation: 1,
              requireZdr: true,
              requestsPerDay: 1,
              alertThresholdPercent: 80,
            },
          ],
        },
        bindingDetails: () => ({
          credentialRevision: 7,
          region: 'us',
          tierOrPlan: 'standard',
          modelVersion: null,
        }),
        evidenceStore: {
          loadAttestations: async (target) => [
            {
              ...target,
              attestationId: 'verified-embedding',
              posture: 'verified_zdr',
              trainingPolicy: 'no_training',
              collectionPolicy: 'no_collection',
              cachePolicy: 'no_persistent_cache',
              evidenceUrl: 'https://vendor.example.com/legal',
              contractRevision: 'v1',
              reviewer: 'admin',
              verifiedAt: '1970-01-01T00:00:00.000Z',
              expiresAt: '2027-06-01T00:00:00.000Z',
              revokedAt: null,
              generation: 1,
            },
          ],
        },
        onAlertHandoff: (handoff) => {
          sinkCalls++;
          observedKeys.push(...handoff.dedupKeys);
          if (sinkThrows) throw new Error('synthetic alert sink failure');
        },
      },
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(() => {
        sends++;
        return {
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: Array(1536).fill(0.5) }],
            usage: { prompt_tokens: 2, total_tokens: 2 },
          }),
        };
      }),
    });
    const invoke = (requestId: string) =>
      runtime.invoke({
        principal,
        requestId,
        body: { model: 'embedding/default', input: 'private input' },
        signal: new AbortController().signal,
      });
    const first = await invoke('embedding-alert-1');
    assert.equal(first.status, 503);
    assert.equal(sinkCalls, 1);
    assert.ok(observedKeys.length > 0);
    assert.equal(secretReads, 0);
    assert.equal(sends, 0);
    const attempts = await f.connection.query(
      "SELECT attempt_id, handed_off FROM routing_reservation_attempts WHERE request_id = 'embedding-alert-1'",
      [],
    );
    assert.equal(attempts.rows.length, 1);
    assert.equal((attempts.rows[0] as { handed_off: boolean }).handed_off, true);
    const usage = await f.connection.query(
      "SELECT attempt_id, record FROM usage_records WHERE request_id = 'embedding-alert-1'",
      [],
    );
    assert.equal(usage.rows.length, 1);
    assert.equal(
      (usage.rows[0] as { attempt_id: string }).attempt_id,
      'embedding-alert-1/managed/1',
    );
    const usageRecord = (usage.rows[0] as { record: unknown }).record;
    const parsedUsage = (
      typeof usageRecord === 'string' ? JSON.parse(usageRecord) : usageRecord
    ) as { outcome?: string; possiblyBilled?: boolean };
    assert.equal(parsedUsage.outcome, 'failed');
    assert.equal(parsedUsage.possiblyBilled, false);
    const handoffErrors = await f.connection.query(
      "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind = 'usage-handoff-failed'",
      [],
    );
    assert.equal((handoffErrors.rows[0] as { count: number }).count, 0);
    const reservation = await f.connection.query(
      "SELECT status FROM guardrail_budget_reservation WHERE reservation_id = 'embedding-alert-1/managed/1'",
      [],
    );
    assert.equal((reservation.rows[0] as { status: string } | undefined)?.status, 'released');
    const windows = await f.connection.query('SELECT held FROM guardrail_budget_window', []);
    assert.ok(windows.rows.length > 0);
    assert.ok(windows.rows.every((row) => Number((row as { held: unknown }).held) === 0));
    const alerts = await f.connection.query(
      'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
      [],
    );
    assert.deepEqual(
      alerts.rows.map((row) => (row as { dedup_key: string }).dedup_key),
      [...observedKeys].sort(),
    );
    sinkThrows = false;
    const second = await invoke('embedding-alert-2');
    assert.equal(second.status, 200, await second.clone().text());
    assert.equal(sends, 1);
    assert.equal(sinkCalls, 1);
    assert.deepEqual(
      (
        await f.connection.query(
          'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
          [],
        )
      ).rows.map((row) => (row as { dedup_key: string }).dedup_key),
      [...observedKeys].sort(),
    );
  } finally {
    await f.close();
  }
});

test('slow rejected alert delivery is bounded by the execution signal and leaves no unhandled rejection', async () => {
  const f = await selfServiceFixture();
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    await f.exec(
      await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
    );
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    const configuration = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await configuration.writeModel(actor, { accountId: 'openai', enabled: true });
    await configuration.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['openai'],
      maxAttempts: 1,
      totalTimeoutMs: 500,
      liabilityCeilingUsd: '0.10',
    });
    const principal = await f.principal('user:embedding-slow-alert', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
      [principal.id],
    );
    let sinkCalls = 0;
    const observedKeys: string[] = [];
    let secretReads = 0;
    let sends = 0;
    const connection: typeof f.connection = {
      query: (sql, params) => {
        if (sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes'))
          secretReads++;
        return f.connection.query(sql, params);
      },
      transaction: (work) =>
        f.connection.transaction((tx) =>
          work({
            exec: tx.exec,
            query: (sql, params) => {
              if (
                sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes')
              )
                secretReads++;
              return tx.query(sql, params);
            },
          }),
        ),
    };
    const runtime = createEmbeddingRuntime({
      configuration,
      connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      guardrailEgress: {
        orgId: 'org',
        policyStore: {
          loadScopes: async () => [
            {
              scopeKind: 'org',
              scopeId: 'org',
              version: 1,
              generation: 1,
              requireZdr: true,
              requestsPerDay: 1,
              alertThresholdPercent: 80,
            },
          ],
        },
        bindingDetails: () => ({
          credentialRevision: 7,
          region: 'us',
          tierOrPlan: 'standard',
          modelVersion: null,
        }),
        evidenceStore: {
          loadAttestations: async (target) => [
            attestationFor(target, {
              verifiedAt: '1970-01-01T00:00:00.000Z',
              expiresAt: '2027-06-01T00:00:00.000Z',
            }),
          ],
        },
        onAlertHandoff: (handoff) => {
          sinkCalls++;
          observedKeys.push(...handoff.dedupKeys);
          return new Promise<void>((_resolve, reject) => {
            setTimeout(() => reject(new Error('synthetic delayed alert sink failure')), 1800);
          });
        },
      },
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(() => {
        sends++;
        return {
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: Array(1536).fill(0.5) }],
            usage: { prompt_tokens: 2, total_tokens: 2 },
          }),
        };
      }),
    });
    const invoke = (requestId: string) =>
      runtime.invoke({
        principal,
        requestId,
        body: { model: 'embedding/default', input: 'private input' },
        signal: new AbortController().signal,
      });
    const started = Date.now();
    const first = await invoke('embedding-slow-1');
    assert.equal(first.status, 503);
    assert.ok(Date.now() - started < 1500, 'execution deadline bounds the alert sink wait');
    await new Promise((resolve) => setTimeout(resolve, 1600));
    assert.equal(sinkCalls, 1);
    assert.ok(observedKeys.length > 0);
    assert.equal(secretReads, 0);
    assert.equal(sends, 0);
    const attempts = await f.connection.query(
      "SELECT attempt_id, handed_off FROM routing_reservation_attempts WHERE request_id = 'embedding-slow-1'",
      [],
    );
    assert.equal(attempts.rows.length, 1);
    assert.equal((attempts.rows[0] as { handed_off: boolean }).handed_off, true);
    const usage = await f.connection.query(
      "SELECT attempt_id, record FROM usage_records WHERE request_id = 'embedding-slow-1'",
      [],
    );
    assert.equal(usage.rows.length, 1);
    assert.equal(
      (usage.rows[0] as { attempt_id: string }).attempt_id,
      'embedding-slow-1/managed/1',
    );
    const usageRecord = (usage.rows[0] as { record: unknown }).record;
    const parsedUsage = (
      typeof usageRecord === 'string' ? JSON.parse(usageRecord) : usageRecord
    ) as { outcome?: string; possiblyBilled?: boolean };
    assert.equal(parsedUsage.outcome, 'failed');
    assert.equal(parsedUsage.possiblyBilled, false);
    const handoffErrors = await f.connection.query(
      "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind = 'usage-handoff-failed'",
      [],
    );
    assert.equal((handoffErrors.rows[0] as { count: number }).count, 0);
    const reservation = await f.connection.query(
      "SELECT status FROM guardrail_budget_reservation WHERE reservation_id = 'embedding-slow-1/managed/1'",
      [],
    );
    assert.equal((reservation.rows[0] as { status: string } | undefined)?.status, 'released');
    const windows = await f.connection.query('SELECT held FROM guardrail_budget_window', []);
    assert.ok(windows.rows.length > 0);
    assert.ok(windows.rows.every((row) => Number((row as { held: unknown }).held) === 0));
    const alerts = await f.connection.query(
      'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
      [],
    );
    assert.deepEqual(
      alerts.rows.map((row) => (row as { dedup_key: string }).dedup_key),
      [...observedKeys].sort(),
    );
    const second = await invoke('embedding-slow-2');
    assert.equal(second.status, 200, await second.clone().text());
    assert.equal(sends, 1);
    assert.equal(sinkCalls, 1);
    assert.equal(unhandled.length, 0);
    assert.deepEqual(
      (
        await f.connection.query(
          'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
          [],
        )
      ).rows.map((row) => (row as { dedup_key: string }).dedup_key),
      [...observedKeys].sort(),
    );
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await f.close();
  }
});

const SINK_ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];

function guardrailVerifiedEvidence(target: RetentionTarget) {
  return [
    attestationFor(target, {
      verifiedAt: '1970-01-01T00:00:00.000Z',
      expiresAt: '2027-06-01T00:00:00.000Z',
    }),
  ];
}

async function setupSelfServiceSinkFixture(options: {
  readonly routeTimeoutMs: number;
  readonly sinkDelayMs: number;
}) {
  const f = await selfServiceFixture();
  await f.exec(
    await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
  );
  await f.addAccount({ accountId: 'one' });
  await f.service.writeModel(actor, {
    action: 'activate',
    allowUnclassified: true,
    models: [{ id: 'a', accountId: 'one', upstreamModelId: 'claude/a' }],
  });
  await f.service.saveRouters(actor, {
    expectedGeneration: 0,
    routers: [
      {
        id: 'router/sink',
        strategy: 'priority',
        maxAttempts: 1,
        totalTimeoutMs: options.routeTimeoutMs,
        candidates: [{ modelId: 'a', priority: 0, weight: 1 }],
      },
    ],
  });
  const principal = await f.principal('user:sink', SINK_ALLOW_ALL);
  await f.connection.query(
    "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
    [principal.id],
  );
  const sink = { calls: 0, rejected: false, keys: [] as string[] };
  let secretReads = 0;
  let sends = 0;
  const connection: typeof f.connection = {
    query: (sql, params) => {
      if (sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes'))
        secretReads++;
      return f.connection.query(sql, params);
    },
    transaction: (work) =>
      f.connection.transaction((tx) =>
        work({
          exec: tx.exec,
          query: (sql, params) => {
            if (
              sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes')
            )
              secretReads++;
            return tx.query(sql, params);
          },
        }),
      ),
  };
  const runtime = createSelfServiceRuntime({
    connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
    guardrailEgress: {
      orgId: 'org',
      bindingDetails: () => ({ region: 'us', tierOrPlan: 'standard', modelVersion: null }),
      policyStore: {
        loadScopes: async () => [
          {
            scopeKind: 'org',
            scopeId: 'org',
            generation: 1,
            version: 1,
            requireZdr: true,
            requestsPerDay: 1,
            alertThresholdPercent: 80,
          },
        ],
      },
      evidenceStore: { loadAttestations: async (target) => guardrailVerifiedEvidence(target) },
      onAlertHandoff: (handoff) => {
        sink.calls++;
        sink.keys.push(...handoff.dedupKeys);
        return new Promise<void>((_resolve, reject) => {
          setTimeout(() => {
            sink.rejected = true;
            reject(new Error('synthetic delayed alert sink failure'));
          }, options.sinkDelayMs);
        });
      },
    },
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticUpstream(({ body }) => {
      sends++;
      const model = (JSON.parse(body) as { model?: unknown }).model;
      return {
        body: JSON.stringify({
          id: 'response',
          object: 'chat.completion',
          created: 1,
          model: typeof model === 'string' ? model : 'claude/a',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        }),
      };
    }),
  });
  return {
    f,
    runtime,
    principal,
    sink,
    counts: { secretReads: () => secretReads, sends: () => sends },
  };
}

async function assertKnownPreContactHandoff(
  f: Pick<Awaited<ReturnType<typeof selfServiceFixture>>, 'connection'>,
  requestId: string,
  sink: { calls: number; keys: string[] },
) {
  const attempts = await f.connection.query(
    'SELECT attempt_id, handed_off FROM routing_reservation_attempts WHERE request_id = $1 AND attempt_id IS NOT NULL',
    [requestId],
  );
  assert.equal(attempts.rows.length, 1);
  assert.equal((attempts.rows[0] as { handed_off: boolean }).handed_off, true);
  const usage = await f.connection.query(
    'SELECT attempt_id, record FROM usage_records WHERE request_id = $1',
    [requestId],
  );
  assert.equal(usage.rows.length, 1);
  assert.equal((usage.rows[0] as { attempt_id: string }).attempt_id, `${requestId}/managed/1`);
  const usageRecord = (usage.rows[0] as { record: unknown }).record;
  const parsedUsage = (typeof usageRecord === 'string' ? JSON.parse(usageRecord) : usageRecord) as {
    outcome?: string;
    possiblyBilled?: boolean;
  };
  assert.equal(parsedUsage.outcome, 'failed');
  assert.equal(parsedUsage.possiblyBilled, false);
  const handoffErrors = await f.connection.query(
    "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind = 'usage-handoff-failed'",
    [],
  );
  assert.equal((handoffErrors.rows[0] as { count: number }).count, 0);
  const reservation = await f.connection.query(
    'SELECT status FROM guardrail_budget_reservation WHERE reservation_id = $1',
    [`${requestId}/managed/1`],
  );
  assert.equal((reservation.rows[0] as { status: string } | undefined)?.status, 'released');
  const windows = await f.connection.query('SELECT held FROM guardrail_budget_window', []);
  assert.ok(windows.rows.length > 0);
  assert.ok(windows.rows.every((row) => Number((row as { held: unknown }).held) === 0));
  const alerts = await f.connection.query(
    'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
    [],
  );
  assert.deepEqual(
    alerts.rows.map((row) => (row as { dedup_key: string }).dedup_key),
    [...sink.keys].sort(),
  );
}

async function waitForSinkRejection(sink: { rejected: boolean }) {
  const deadline = Date.now() + 3000;
  while (!sink.rejected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(sink.rejected, true);
}

test('self-service chat bounds the post-commit alert wait by the route deadline', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  const { GuardrailRejected } = await import('../src/gateway/guardrail-runtime.ts');
  const fixture = await setupSelfServiceSinkFixture({ routeTimeoutMs: 500, sinkDelayMs: 1800 });
  try {
    const route = await fixture.runtime.resolveRoute('router/sink', fixture.principal);
    assert.ok(route);
    const started = Date.now();
    let error: unknown;
    try {
      await fixture.runtime.invokeOwned({
        route,
        principal: fixture.principal,
        requestId: 'ss-chat-sink-1',
        request: { model: 'router/sink', messages: [{ role: 'user', content: 'hello' }] },
        signal: new AbortController().signal,
      });
    } catch (caught) {
      error = caught;
    }
    assert.ok(error instanceof GuardrailRejected);
    assert.equal(error.status, 503);
    assert.ok(Date.now() - started < 1400, 'route deadline bounds the alert sink wait');
    assert.equal(fixture.sink.rejected, false);
    assert.equal(fixture.sink.calls, 1);
    assert.equal(fixture.sink.keys.length, 2);
    assert.equal(fixture.counts.secretReads(), 0);
    assert.equal(fixture.counts.sends(), 0);
    await assertKnownPreContactHandoff(fixture.f, 'ss-chat-sink-1', fixture.sink);
    await waitForSinkRejection(fixture.sink);
    const retryRoute = await fixture.runtime.resolveRoute('router/sink', fixture.principal);
    assert.ok(retryRoute);
    const retry = await fixture.runtime.invokeOwned({
      route: retryRoute,
      principal: fixture.principal,
      requestId: 'ss-chat-sink-2',
      request: { model: 'router/sink', messages: [{ role: 'user', content: 'hello' }] },
      signal: new AbortController().signal,
    });
    assert.equal(retry.status, 'invoked');
    assert.equal(fixture.counts.sends(), 1);
    assert.ok(fixture.counts.secretReads() > 0);
    assert.equal(fixture.sink.calls, 1);
    assert.equal(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await fixture.f.close();
  }
});

test('Playground bounds the post-commit alert wait by the ingress deadline', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  const fixture = await setupSelfServiceSinkFixture({ routeTimeoutMs: 5000, sinkDelayMs: 1800 });
  try {
    const started = Date.now();
    const first = await fixture.runtime.playground(
      fixture.principal,
      { model: 'router/sink', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'playground-sink-1',
      1500,
    );
    assert.ok(Date.now() - started < 1400, 'ingress deadline bounds the alert sink wait');
    assert.equal(fixture.sink.rejected, false);
    assert.equal(fixture.sink.calls, 1);
    assert.equal(fixture.sink.keys.length, 2);
    assert.ok(first.status === 504 || first.status === 503, JSON.stringify(first.body));
    assert.equal(fixture.counts.secretReads(), 0);
    assert.equal(fixture.counts.sends(), 0);
    await assertKnownPreContactHandoff(fixture.f, 'playground-sink-1', fixture.sink);
    await waitForSinkRejection(fixture.sink);
    const retry = await fixture.runtime.playground(
      fixture.principal,
      { model: 'router/sink', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'playground-sink-2',
      6000,
    );
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(fixture.counts.sends(), 1);
    assert.equal(fixture.sink.calls, 1);
    assert.equal(unhandled.length, 0);
    await assertKnownPreContactHandoff(fixture.f, 'playground-sink-1', fixture.sink);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await fixture.f.close();
  }
});

test('Postgres-owned chat bounds the post-commit alert wait by the lease for non-streaming and streaming', async () => {
  for (const streaming of [false, true] as const) {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    let sinkCalls = 0;
    let sinkRejected = false;
    const observedKeys: string[] = [];
    const f = await setupOwnedJevFixture({
      streaming,
      executionLeaseMs: 400,
      providerTimeoutMs: 400,
      guardrailEgress: {
        orgId: 'org',
        bindingDetails: () => ({
          credentialRevision: 7,
          region: 'us',
          tierOrPlan: 'standard',
          modelVersion: null,
        }),
        policyStore: {
          loadScopes: async () => [
            {
              scopeKind: 'router',
              scopeId: 'owned-auto',
              version: 1,
              generation: 1,
              requireZdr: true,
              requestsPerDay: 1,
              alertThresholdPercent: 80,
            },
          ],
        },
        evidenceStore: {
          loadAttestations: async (target) => guardrailVerifiedEvidence(target),
        },
        onAlertHandoff: (handoff) => {
          sinkCalls++;
          observedKeys.push(...handoff.dedupKeys);
          return new Promise<void>((_resolve, reject) => {
            setTimeout(() => {
              sinkRejected = true;
              reject(new Error('synthetic delayed alert sink failure'));
            }, 1200);
          });
        },
      },
    });
    try {
      await f.db.exec(
        await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
      );
      const body = {
        model: 'auto',
        provider: { zdr: false },
        messages: [{ role: 'user', content: 'hello' }],
        ...(streaming ? { stream: true } : {}),
      };
      const requestId = 'req-1';
      const started = Date.now();
      const first = await f.postChat(body);
      assert.equal(first.status, 503);
      assert.ok(Date.now() - started < 1000, 'lease timeout bounds the alert sink wait');
      assert.equal(sinkRejected, false);
      assert.equal(sinkCalls, 1);
      assert.equal(observedKeys.length, 2);
      assert.deepEqual(f.resolvedSecrets, []);
      assert.deepEqual(f.upstreamCalls, []);
      const attempts = await f.db.query(
        `SELECT attempt_id, handed_off FROM routing_reservation_attempts WHERE request_id = '${requestId}' AND attempt_id IS NOT NULL`,
      );
      assert.equal(attempts.rows.length, 1);
      assert.equal((attempts.rows[0] as { handed_off: boolean }).handed_off, true);
      const usage = await f.db.query(
        `SELECT attempt_id, record FROM usage_records WHERE request_id = '${requestId}'`,
      );
      assert.equal(usage.rows.length, 1);
      const usageRecord = (usage.rows[0] as { record: unknown }).record;
      const parsedUsage = (
        typeof usageRecord === 'string' ? JSON.parse(usageRecord) : usageRecord
      ) as { outcome?: string; possiblyBilled?: boolean };
      assert.equal(parsedUsage.outcome, 'failed');
      assert.equal(parsedUsage.possiblyBilled, false);
      const handoffErrors = await f.db.query(
        "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind = 'usage-handoff-failed'",
      );
      assert.equal((handoffErrors.rows[0] as { count: number }).count, 0);
      const reservation = await f.db.query(
        `SELECT status FROM guardrail_budget_reservation WHERE reservation_id = '${requestId}/managed/1'`,
      );
      assert.equal((reservation.rows[0] as { status: string } | undefined)?.status, 'released');
      const windows = await f.db.query('SELECT held FROM guardrail_budget_window');
      assert.ok(windows.rows.length > 0);
      assert.ok(windows.rows.every((row) => Number((row as { held: unknown }).held) === 0));
      const alerts = await f.db.query(
        'SELECT dedup_key FROM guardrail_budget_alert ORDER BY dedup_key',
      );
      assert.deepEqual(
        alerts.rows.map((row) => (row as { dedup_key: string }).dedup_key),
        [...observedKeys].sort(),
      );
      const sinkDeadline = Date.now() + 2500;
      while (!sinkRejected && Date.now() < sinkDeadline)
        await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(sinkRejected, true);
      const retry = await f.postChat({
        model: 'auto',
        provider: { zdr: false },
        messages: [{ role: 'user', content: 'hello' }],
        ...(streaming ? { stream: true } : {}),
      });
      assert.equal(retry.status, 200);
      await retry.body?.cancel();
      assert.equal(sinkCalls, 1);
      assert.equal(f.upstreamCalls.length, 1);
      assert.equal(unhandled.length, 0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await f.db.close();
    }
  }
});

test('cancellation between SQL admission commit and alert delivery still emits the committed alerts once', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  const f = await selfServiceFixture();
  try {
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    await f.exec(
      await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
    );
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    const configuration = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await configuration.writeModel(actor, { accountId: 'openai', enabled: true });
    await configuration.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['openai'],
      maxAttempts: 1,
      totalTimeoutMs: 2000,
      liabilityCeilingUsd: '0.10',
    });
    const principal = await f.principal('user:embedding-cancel-after-commit', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
      [principal.id],
    );
    const controller = new AbortController();
    let abortOnAdmissionReturn = true;
    let secretReads = 0;
    let sends = 0;
    const sink = { calls: 0, keys: [] as string[] };
    const connection: typeof f.connection = {
      query: (sql, params) => {
        if (sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes'))
          secretReads++;
        return f.connection.query(sql, params);
      },
      transaction: async (work) => {
        let admission = false;
        const result = await f.connection.transaction((tx) =>
          work({
            exec: tx.exec,
            query: (sql, params) => {
              if (sql.includes('SAVEPOINT guardrail_egress_reserve')) admission = true;
              if (
                sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes')
              )
                secretReads++;
              return tx.query(sql, params);
            },
          }),
        );
        if (admission && abortOnAdmissionReturn) {
          abortOnAdmissionReturn = false;
          controller.abort();
        }
        return result;
      },
    };
    const runtime = createEmbeddingRuntime({
      configuration,
      connection,
      now: () => 1000,
      wrappingKeyFile: f.keyFile,
      assertPrincipal: async () => {},
      guardrailEgress: {
        orgId: 'org',
        policyStore: {
          loadScopes: async () => [
            {
              scopeKind: 'org',
              scopeId: 'org',
              version: 1,
              generation: 1,
              requireZdr: true,
              requestsPerDay: 1,
              alertThresholdPercent: 80,
            },
          ],
        },
        bindingDetails: () => ({
          credentialRevision: 7,
          region: 'us',
          tierOrPlan: 'standard',
          modelVersion: null,
        }),
        evidenceStore: {
          loadAttestations: async (target) => guardrailVerifiedEvidence(target),
        },
        onAlertHandoff: (handoff) => {
          sink.calls++;
          sink.keys.push(...handoff.dedupKeys);
        },
      },
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(() => {
        sends++;
        return {
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: Array(1536).fill(0.5) }],
            usage: { prompt_tokens: 2, total_tokens: 2 },
          }),
        };
      }),
    });
    const first = await runtime.invoke({
      principal,
      requestId: 'embedding-cancel-after-commit-1',
      body: { model: 'embedding/default', input: 'private input' },
      signal: controller.signal,
    });
    assert.equal(first.status, 503);
    const handoffDeadline = Date.now() + 1500;
    let handedOff = false;
    while (!handedOff && Date.now() < handoffDeadline) {
      const rows = await f.connection.query(
        "SELECT handed_off FROM routing_reservation_attempts WHERE request_id = 'embedding-cancel-after-commit-1' AND attempt_id IS NOT NULL",
        [],
      );
      handedOff = (rows.rows[0] as { handed_off?: boolean } | undefined)?.handed_off === true;
      if (!handedOff) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(handedOff, true);
    assert.equal(secretReads, 0);
    assert.equal(sends, 0);
    assert.equal(sink.calls, 1);
    assert.equal(sink.keys.length, 2);
    await assertKnownPreContactHandoff(f, 'embedding-cancel-after-commit-1', sink);
    const retry = await runtime.invoke({
      principal,
      requestId: 'embedding-cancel-after-commit-2',
      body: { model: 'embedding/default', input: 'private input' },
      signal: new AbortController().signal,
    });
    assert.equal(retry.status, 200, await retry.clone().text());
    assert.equal(sends, 1);
    assert.equal(sink.calls, 1);
    assert.equal(unhandled.length, 0);
    await assertKnownPreContactHandoff(f, 'embedding-cancel-after-commit-1', sink);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await f.close();
  }
});

async function withAttemptStartAdmissionDelay<T>(delayMs: number, work: () => Promise<T>) {
  const prototype = PGlite.prototype as unknown as {
    transaction: (callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
  };
  const original = prototype.transaction;
  prototype.transaction = function (
    this: unknown,
    callback: (tx: unknown) => Promise<unknown>,
  ): Promise<unknown> {
    return original.call(this, (tx: unknown) =>
      callback(
        new Proxy(tx as object, {
          get(target, property) {
            if (property === 'query') {
              return async (sql: unknown, params?: unknown) => {
                const result = await (
                  target as { query: (sql: unknown, params?: unknown) => Promise<unknown> }
                ).query(sql, params);
                if (
                  delayMs > 0 &&
                  typeof sql === 'string' &&
                  sql.includes('UPDATE routing_reservation_attempts SET attempt_id')
                )
                  await new Promise((resolve) => setTimeout(resolve, delayMs));
                return result;
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      ),
    );
  };
  try {
    return await work();
  } finally {
    prototype.transaction = original;
  }
}

test('slow admission does not consume provider timeout when guardrails are omitted or disabled', async () => {
  for (const streaming of [false, true] as const)
    for (const mode of ['omitted', 'disabled'] as const) {
      let scopeReads = 0;
      const f = await setupOwnedJevFixture({
        streaming,
        executionLeaseMs: 5000,
        providerTimeoutMs: 200,
        ...(mode === 'disabled'
          ? {
              guardrailEgress: {
                enabled: false,
                orgId: 'org',
                policyStore: {
                  loadScopes: async () => {
                    scopeReads++;
                    throw new Error('disabled guardrail must not read scopes');
                  },
                },
              },
            }
          : {}),
      });
      try {
        const body = {
          model: 'auto',
          messages: [{ role: 'user', content: 'hello' }],
          ...(streaming ? { stream: true } : {}),
        };
        const response = await withAttemptStartAdmissionDelay(350, () => f.postChat(body));
        const responseText = await response.clone().text();
        assert.equal(response.status, 200, `${mode}/${streaming}: ${responseText}`);
        await response.text();
        assert.equal(scopeReads, 0);
        assert.equal(f.upstreamCalls.length, 1);
        assert.equal(f.resolvedSecrets.length, 1);
        const attempts = await f.db.query(
          "SELECT attempt_id FROM routing_reservation_attempts WHERE request_id = 'req-1' AND attempt_id IS NOT NULL",
        );
        assert.equal(attempts.rows.length, 1);
        const usage = await f.db.query(
          "SELECT record FROM usage_records WHERE request_id = 'req-1'",
        );
        assert.equal(usage.rows.length, 1);
        const record = (usage.rows[0] as { record: unknown }).record;
        const parsed = (typeof record === 'string' ? JSON.parse(record) : record) as {
          outcome?: string;
        };
        if (!streaming) assert.equal(parsed.outcome, 'succeeded', `${mode}/${streaming}`);
      } finally {
        await f.db.close();
      }
    }
});

test('slow guarded admission stays bounded by the provider timeout with one failed attempt and no fallback', async () => {
  for (const streaming of [false, true] as const) {
    const f = await setupOwnedJevFixture({
      streaming,
      executionLeaseMs: 5000,
      providerTimeoutMs: 200,
      guardrailEgress: {
        orgId: 'org',
        bindingDetails: () => ({
          credentialRevision: 7,
          region: 'us',
          tierOrPlan: 'standard',
          modelVersion: null,
        }),
        policyStore: {
          loadScopes: async () => [
            {
              scopeKind: 'router',
              scopeId: 'owned-auto',
              version: 1,
              generation: 1,
              requireZdr: true,
              requestsPerDay: 1,
              alertThresholdPercent: 80,
            },
          ],
        },
        evidenceStore: {
          loadAttestations: async (target) => guardrailVerifiedEvidence(target),
        },
      },
    });
    try {
      await f.db.exec(
        await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
      );
      const body = {
        model: 'auto',
        provider: { zdr: false },
        messages: [{ role: 'user', content: 'hello' }],
        ...(streaming ? { stream: true } : {}),
      };
      const started = Date.now();
      const response = await withAttemptStartAdmissionDelay(350, () => f.postChat(body));
      assert.equal(response.status, 503);
      assert.ok(Date.now() - started < 2000, 'guarded admission remains bounded');
      assert.deepEqual(f.upstreamCalls, []);
      assert.deepEqual(f.resolvedSecrets, []);
      const attempts = await f.db.query(
        "SELECT attempt_id FROM routing_reservation_attempts WHERE request_id = 'req-1' AND attempt_id IS NOT NULL",
      );
      assert.equal(attempts.rows.length, 1);
      const usage = await f.db.query("SELECT record FROM usage_records WHERE request_id = 'req-1'");
      assert.equal(usage.rows.length, 1);
      const record = (usage.rows[0] as { record: unknown }).record;
      const parsed = (typeof record === 'string' ? JSON.parse(record) : record) as {
        outcome?: string;
        possiblyBilled?: boolean;
      };
      assert.equal(parsed.outcome, 'failed');
      assert.equal(parsed.possiblyBilled, false);
    } finally {
      await f.db.close();
    }
  }
});
