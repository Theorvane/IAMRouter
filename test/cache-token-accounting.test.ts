import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { build as esbuild } from 'esbuild';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import type { CatalogElement } from '../src/management/catalog-view.ts';
import { readOverviewSummary } from '../src/management/overview-summary.ts';
import {
  buildProviderUsageSummary,
  type ProviderUsageSummary,
} from '../src/management/shadcn/lib/provider-usage.ts';
import { summarizeUsageAnalytics } from '../src/management/usage-page-summary.ts';
import { renderUsageRecordDetails } from '../src/management/usage-record-view.ts';
import { normalizeAnthropicChatUsage } from '../src/providers/anthropic-chat-usage.ts';
import { normalizeGoogleChatUsage } from '../src/providers/google-chat-usage.ts';
import { invokeManagedRoute } from '../src/routing/invoke-jev-managed-route.ts';
import {
  createRoutingTraceStore,
  redactRoutingTraceForSelf,
  sanitizeRoutingTrace,
} from '../src/routing/routing-trace.ts';
import { serializeUsageCsv } from '../src/usage/csv.ts';
import { estimateUsageCost } from '../src/usage/estimate-cost.ts';
import { createPostgresUsageLedger, UsageLedgerConflict } from '../src/usage/postgres-ledger.ts';
import {
  buildUsageRecord,
  InvalidUsageRecordInput,
  summarizeCacheTokenMetrics,
  type UsageRecord,
} from '../src/usage/record-usage.ts';
import { parseStoredUsageRecord } from '../src/usage/stored-record.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

const base = {
  principalId: 'person-1',
  credentialId: 'credential-1',
  policyVersions: [{ id: 'policy-1', version: 'v1' }],
  requestId: 'request-1',
  attemptId: 'request-1/attempt-1',
  modelAlias: 'chat',
  routeKind: 'managed' as const,
  upstreamModelId: 'model',
  selectedCandidateId: 'candidate-1',
  actualInferenceProviderId: 'openai',
  occurredAt: 100,
  latencyMs: 5,
  outcome: 'succeeded' as const,
  possiblyBilled: true,
  possibleDuplicate: false,
};

function record(overrides: Record<string, unknown> = {}): UsageRecord {
  return buildUsageRecord({ ...base, ...overrides } as Parameters<typeof buildUsageRecord>[0]);
}

test('record writer preserves unknown, explicit zero and positive cache counters without changing prompt totals', () => {
  const unknown = record({
    providerUsage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  });
  assert.deepEqual(unknown.usage, {
    status: 'reported',
    promptTokens: 10,
    completionTokens: 2,
    totalTokens: 12,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  });

  const zero = record({
    providerUsage: {
      prompt_tokens: 10,
      completion_tokens: 2,
      total_tokens: 12,
      prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    },
  });
  assert.deepEqual(zero.usage, {
    status: 'reported',
    promptTokens: 10,
    completionTokens: 2,
    totalTokens: 12,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });

  const positive = record({
    providerUsage: {
      prompt_tokens: 12,
      completion_tokens: 2,
      total_tokens: 14,
      prompt_tokens_details: {
        cached_tokens: 5,
        cache_write_tokens: 4,
        private: 'unchecked provider payload',
      },
    },
  });
  assert.deepEqual(positive.usage, {
    status: 'reported',
    promptTokens: 12,
    completionTokens: 2,
    totalTokens: 14,
    cacheReadTokens: 5,
    cacheWriteTokens: 4,
  });
  assert.equal(JSON.stringify(positive).includes('private'), false);

  const invalidDetails = record({
    providerUsage: {
      prompt_tokens: 10,
      completion_tokens: 2,
      total_tokens: 12,
      prompt_tokens_details: {
        cached_tokens: -1,
        cache_write_tokens: Number.MAX_SAFE_INTEGER + 1,
      },
    },
  });
  assert.equal(invalidDetails.usage.status, 'reported');
  assert.equal(invalidDetails.usage.promptTokens, 10);
  assert.equal(invalidDetails.usage.cacheReadTokens, null);
  assert.equal(invalidDetails.usage.cacheWriteTokens, null);

  for (const [details, read, write] of [
    [{ cached_tokens: 1.5, cache_write_tokens: '4' }, null, null],
    [{ cached_tokens: null, cache_write_tokens: 0 }, null, 0],
    [{ cached_tokens: 7 }, 7, null],
  ] as const) {
    const built = record({
      providerUsage: {
        prompt_tokens: 10,
        completion_tokens: 2,
        total_tokens: 12,
        prompt_tokens_details: details,
      },
    });
    assert.equal(built.usage.cacheReadTokens, read);
    assert.equal(built.usage.cacheWriteTokens, write);
    assert.equal(built.usage.promptTokens, 10);
    assert.equal(built.usage.totalTokens, 12);
  }

  // Missing or invalid aggregates never manufacture cache reporting.
  for (const providerUsage of [
    undefined,
    { prompt_tokens: -1, cache_details: { cached_tokens: 1 } },
    { prompt_tokens_details: { cached_tokens: 1, cache_write_tokens: 1 } },
  ]) {
    const built = record(providerUsage === undefined ? {} : { providerUsage });
    assert.equal(built.usage.cacheReadTokens, null);
    assert.equal(built.usage.cacheWriteTokens, null);
  }
});

test('strict stored reader accepts legacy rows as null and preserves explicit values while rejecting malformed counters', () => {
  const stored = {
    ...record({
      providerUsage: {
        prompt_tokens: 12,
        completion_tokens: 2,
        total_tokens: 14,
        prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 0 },
      },
    }),
  };
  const legacy = {
    ...stored,
    usage: { status: 'reported', promptTokens: 12, completionTokens: 2, totalTokens: 14 },
  };
  assert.deepEqual(parseStoredUsageRecord(legacy).usage, {
    status: 'reported',
    promptTokens: 12,
    completionTokens: 2,
    totalTokens: 14,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  });
  assert.deepEqual(parseStoredUsageRecord(stored).usage, {
    status: 'reported',
    promptTokens: 12,
    completionTokens: 2,
    totalTokens: 14,
    cacheReadTokens: 5,
    cacheWriteTokens: 0,
  });
  assert.equal(
    parseStoredUsageRecord({
      ...stored,
      usage: { ...stored.usage, cacheReadTokens: null, cacheWriteTokens: null },
    }).usage.cacheReadTokens,
    null,
  );
  for (const value of [-1, 1.5, '0', Number.MAX_SAFE_INTEGER + 1, true]) {
    assert.throws(
      () =>
        parseStoredUsageRecord({
          ...stored,
          usage: { ...stored.usage, cacheReadTokens: value },
        }),
      (error: unknown) => error instanceof InvalidUsageRecordInput,
      String(value),
    );
  }
  // Cache counters cannot appear on malformed/missing aggregates.
  assert.throws(
    () =>
      parseStoredUsageRecord({
        ...stored,
        usage: {
          status: 'missing',
          promptTokens: null,
          completionTokens: null,
          totalTokens: null,
          cacheReadTokens: 5,
        },
      }),
    InvalidUsageRecordInput,
  );
});

test('PostgreSQL usage ledger persists cache counters and reads legacy rows after SQL updates', async () => {
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(new URL('../migrations/001_usage_records.sql', import.meta.url), 'utf8'),
    );
    const writeUsage = createPostgresUsageLedger({
      query: (sql, params) => db.query(sql, [...params]),
    });
    await writeUsage(
      record({
        providerUsage: {
          prompt_tokens: 12,
          completion_tokens: 2,
          total_tokens: 14,
          prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 0 },
        },
      }),
    );
    const rows = await db.query<{ record: unknown }>('SELECT record FROM usage_records');
    const read = parseStoredUsageRecord(rows.rows[0]?.record);
    assert.equal(read.usage.cacheReadTokens, 5);
    assert.equal(read.usage.cacheWriteTokens, 0);
    const raw = rows.rows[0]?.record as { usage: Record<string, unknown> };
    assert.equal(raw.usage.cacheReadTokens, 5);
    assert.equal(raw.usage.cacheWriteTokens, 0);

    await db.query(
      `UPDATE usage_records SET record = record #- '{usage,cacheReadTokens}' #- '{usage,cacheWriteTokens}'`,
      [],
    );
    const legacy = await db.query<{ record: unknown }>('SELECT record FROM usage_records');
    const parsedLegacy = parseStoredUsageRecord(legacy.rows[0]?.record);
    assert.equal(parsedLegacy.usage.cacheReadTokens, null);
    assert.equal(parsedLegacy.usage.cacheWriteTokens, null);
  } finally {
    await db.close();
  }
});

test('mixed-version ledger replay treats absent and null cache counters equivalently only for unknown counters', async () => {
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(new URL('../migrations/001_usage_records.sql', import.meta.url), 'utf8'),
    );
    const writeUsage = createPostgresUsageLedger({
      query: (sql, params) => db.query(sql, [...params]),
    });
    const raw = async (attemptId: string) =>
      (
        await db.query<{ record: Record<string, unknown> }>(
          'SELECT record FROM usage_records WHERE attempt_id=$1',
          [attemptId],
        )
      ).rows[0]?.record;
    const baseProviderUsage = { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 };
    const legacyRecord = (attemptId: string) => {
      const built = record({ attemptId, providerUsage: baseProviderUsage });
      return {
        ...built,
        usage: {
          status: built.usage.status,
          promptTokens: built.usage.promptTokens,
          completionTokens: built.usage.completionTokens,
          totalTokens: built.usage.totalTokens,
        },
      };
    };
    const insertRaw = async (value: unknown) => {
      const parsed = parseStoredUsageRecord(value);
      await db.query(
        `INSERT INTO usage_records(attempt_id,request_id,principal_id,occurred_at_ms,record)
         VALUES($1,$2,$3,$4,$5::jsonb)`,
        [
          parsed.attemptId,
          parsed.requestId,
          parsed.principalId,
          parsed.occurredAt,
          JSON.stringify(value),
        ],
      );
    };
    const legacyReplay = async (attemptId: string, value: unknown) => {
      const payload = JSON.stringify(value);
      const inserted = await db.query(
        `INSERT INTO usage_records(attempt_id,request_id,principal_id,occurred_at_ms,record)
         VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT (attempt_id) DO NOTHING RETURNING attempt_id`,
        [
          (value as UsageRecord).attemptId,
          (value as UsageRecord).requestId,
          (value as UsageRecord).principalId,
          (value as UsageRecord).occurredAt,
          payload,
        ],
      );
      if (inserted.rows.length === 1) return;
      const matched = await db.query<{ matches: boolean }>(
        'SELECT record = $2::jsonb AS matches FROM usage_records WHERE attempt_id=$1',
        [attemptId, payload],
      );
      if (matched.rows[0]?.matches !== true) throw new UsageLedgerConflict();
    };

    // Legacy (main) row replayed by the new writer.
    const legacyRow = legacyRecord('legacy-to-new');
    await insertRaw(legacyRow);
    await writeUsage(record({ attemptId: 'legacy-to-new', providerUsage: baseProviderUsage }));
    assert.equal(
      Object.hasOwn((await raw('legacy-to-new'))?.usage as object, 'cacheReadTokens'),
      false,
    );

    // New writer row with unknown counters keeps legacy JSONB shape and replays under main equality.
    const newRow = record({ attemptId: 'new-to-legacy', providerUsage: baseProviderUsage });
    await writeUsage(newRow);
    const storedNew = await raw('new-to-legacy');
    assert.ok(storedNew);
    const storedUsage = storedNew.usage as Record<string, unknown>;
    assert.equal(Object.hasOwn(storedUsage, 'cacheReadTokens'), false);
    assert.equal(Object.hasOwn(storedUsage, 'cacheWriteTokens'), false);
    const legacyPayload = JSON.stringify({
      ...storedNew,
      usage: {
        status: storedUsage.status,
        promptTokens: storedUsage.promptTokens,
        completionTokens: storedUsage.completionTokens,
        totalTokens: storedUsage.totalTokens,
      },
    });
    const legacyMatches = await db.query<{ matches: boolean }>(
      'SELECT record = $2::jsonb AS matches FROM usage_records WHERE attempt_id=$1',
      ['new-to-legacy', legacyPayload],
    );
    assert.equal(legacyMatches.rows[0]?.matches, true);
    await legacyReplay('new-to-legacy', JSON.parse(legacyPayload));

    // Rows from the first PR attempt may contain explicit null keys; new writer still matches.
    const explicitNull = legacyRecord('explicit-null');
    await insertRaw({
      ...explicitNull,
      usage: { ...explicitNull.usage, cacheReadTokens: null, cacheWriteTokens: null },
    });
    await writeUsage(record({ attemptId: 'explicit-null', providerUsage: baseProviderUsage }));

    // Explicit zero differs from absent/null; positive counts also conflict on change.
    const zeroRecord = record({
      attemptId: 'zero-vs-absent',
      providerUsage: {
        prompt_tokens: 3,
        completion_tokens: 4,
        total_tokens: 7,
        prompt_tokens_details: { cached_tokens: 0 },
      },
    });
    await insertRaw(legacyRecord('zero-vs-absent'));
    await assert.rejects(writeUsage(zeroRecord), UsageLedgerConflict);
    await db.query('DELETE FROM usage_records WHERE attempt_id=$1', ['zero-vs-absent']);
    await writeUsage(zeroRecord);
    await assert.rejects(
      legacyReplay('zero-vs-absent', legacyRecord('zero-vs-absent')),
      UsageLedgerConflict,
    );

    const positive = record({
      attemptId: 'positive',
      providerUsage: {
        prompt_tokens: 3,
        completion_tokens: 4,
        total_tokens: 7,
        prompt_tokens_details: { cached_tokens: 5 },
      },
    });
    await writeUsage(positive);
    await assert.rejects(
      writeUsage(
        record({
          attemptId: 'positive',
          providerUsage: {
            prompt_tokens: 3,
            completion_tokens: 4,
            total_tokens: 7,
            prompt_tokens_details: { cached_tokens: 6 },
          },
        }),
      ),
      UsageLedgerConflict,
    );
  } finally {
    await db.close();
  }
});

test('self-service runtime writer preserves normalized cache, partial and invalid usage', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      credential: 'synthetic-openai-key',
    });
    await f.addAccount({
      accountId: 'google',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-key',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        {
          id: 'openai-model',
          accountId: 'openai',
          upstreamModelId: 'gpt-4o',
          capabilities: ['text'],
        },
        {
          id: 'google-model',
          accountId: 'google',
          upstreamModelId: 'gemini-2.5-flash',
          capabilities: ['text'],
        },
        {
          id: 'google-prompt-omitted',
          accountId: 'google',
          upstreamModelId: 'gemini-2.0-flash',
          capabilities: ['text'],
        },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/cache',
          strategy: 'priority',
          candidates: [{ modelId: 'openai-model', priority: 0, weight: 1 }],
        },
        {
          id: 'router/google',
          strategy: 'priority',
          candidates: [{ modelId: 'google-model', priority: 0, weight: 1 }],
        },
        {
          id: 'router/anthropic-shaped',
          strategy: 'priority',
          candidates: [{ modelId: 'google-prompt-omitted', priority: 0, weight: 1 }],
        },
      ],
    });
    const traces = createRoutingTraceStore();
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      traceStore: traces,
      now: () => 1000,
      random: () => 0,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(({ options, body }) => {
        const path = String(options.path);
        if (path.includes(':generateContent')) {
          const promptOmitted = path.includes('/gemini-2.0-flash:');
          return {
            body: JSON.stringify({
              responseId: 'google-response',
              candidates: [
                {
                  index: 0,
                  content: { role: 'model', parts: [{ text: 'Google answer' }] },
                  finishReason: 'STOP',
                },
              ],
              usageMetadata: promptOmitted
                ? {
                    candidatesTokenCount: 2,
                    cachedContentTokenCount: 5,
                  }
                : {
                    promptTokenCount: 9,
                    candidatesTokenCount: 2,
                    cachedContentTokenCount: 4,
                  },
            }),
          };
        }
        if (body.includes('Invalid-usage')) {
          return {
            body: JSON.stringify({
              id: 'invalid-response',
              object: 'chat.completion',
              created: 1,
              model: 'gpt-4o',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'Answer' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: -1, completion_tokens: 2 },
            }),
          };
        }
        assert.ok(body.includes('Hello'));
        return {
          body: JSON.stringify({
            id: 'response',
            object: 'chat.completion',
            created: 1,
            model: 'gpt-4o',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Answer' },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 2,
              total_tokens: 14,
              prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 0 },
            },
          }),
        };
      }),
    });
    const handler = createPostgresOwnedChatHandler({
      connection: f.connection,
      now: () => 1000,
      newRequestId: (() => {
        let n = 0;
        return () => `cache-req-${++n}`;
      })(),
      bindingKey: { id: 'test', key: Buffer.alloc(32, 1) },
      resolveSecret: async () => {
        throw new Error('legacy secret used');
      },
      loadRuntimeApproval: async () => {
        throw new Error('legacy approval used');
      },
      readHealth: () => {
        throw new Error('legacy health used');
      },
      resolveEvidence: async () => undefined,
      selfServiceRuntime: runtime,
    });
    const principal = await f.principal('user:reader', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    const token = await createProxyTokenService({
      store: createPostgresProxyCredentialStore(f.connection),
      now: () => 1000,
    }).issue({
      principalId: 'user:reader',
      actorId: 'user:reader',
      requestId: 'issue',
      expiresAt: 100000,
    });
    assert.ok(principal);
    const ask = async (model: string, content = 'Hello') => {
      const response = await handler(
        new Request('https://gateway.example.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
        }),
      );
      assert.equal(response.status, 200, await response.clone().text());
      await response.text();
    };
    await ask('router/cache');
    await ask('router/google');
    await ask('router/anthropic-shaped');
    await ask('router/cache', 'Invalid-usage');
    const rows = await f.connection.query(
      'SELECT record FROM usage_records ORDER BY attempt_id',
      [],
    );
    assert.equal(rows.rows.length, 4);
    const usages = rows.rows.map((row) => {
      const parsed = parseStoredUsageRecord((row as { record: unknown }).record);
      return parsed.usage;
    });
    assert.deepEqual(usages, [
      {
        status: 'reported',
        promptTokens: 12,
        completionTokens: 2,
        totalTokens: 14,
        cacheReadTokens: 5,
        cacheWriteTokens: 0,
      },
      {
        status: 'partial',
        promptTokens: 9,
        completionTokens: 2,
        totalTokens: null,
        cacheReadTokens: 4,
        cacheWriteTokens: null,
      },
      {
        status: 'partial',
        promptTokens: null,
        completionTokens: 2,
        totalTokens: null,
        cacheReadTokens: 5,
        cacheWriteTokens: null,
      },
      {
        status: 'invalid',
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
      },
    ]);
    const trace = traces.get('cache-req-1');
    assert.equal(trace?.attempts[0]?.cacheReadTokens, 5);
    assert.equal(trace?.attempts[0]?.cacheWriteTokens, 0);
    assert.equal(redactRoutingTraceForSelf(trace as never)?.attempts[0]?.cacheReadTokens, 5);
  } finally {
    await f.close();
  }
});

function metricRecord(
  overrides: {
    readonly cacheReadTokens?: number | null;
    readonly cacheWriteTokens?: number | null;
    readonly promptTokens?: number | null;
    readonly possibly?: boolean;
    readonly duplicate?: boolean;
  } = {},
): UsageRecord {
  const built = record();
  return {
    ...built,
    possiblyBilled: overrides.possibly ?? true,
    possibleDuplicate: overrides.duplicate ?? false,
    usage: {
      status: 'reported',
      promptTokens: overrides.promptTokens === undefined ? 100 : overrides.promptTokens,
      completionTokens: 10,
      totalTokens:
        overrides.promptTokens === null || overrides.promptTokens === undefined
          ? 110
          : overrides.promptTokens + 10,
      ...(overrides.cacheReadTokens === undefined
        ? {}
        : { cacheReadTokens: overrides.cacheReadTokens }),
      ...(overrides.cacheWriteTokens === undefined
        ? {}
        : { cacheWriteTokens: overrides.cacheWriteTokens }),
    },
  };
}

test('cache metrics compute coverage, hit rate and token fraction only over reporting rows', () => {
  const metrics = summarizeCacheTokenMetrics([
    metricRecord({ cacheReadTokens: 20, cacheWriteTokens: 5, promptTokens: 100 }),
    metricRecord({ cacheReadTokens: 0, cacheWriteTokens: 0, promptTokens: 80 }),
    metricRecord({ cacheReadTokens: null, cacheWriteTokens: null, promptTokens: 200 }),
    metricRecord({ promptTokens: 300 }),
  ]);
  assert.equal(metrics.attempts, 4);
  assert.equal(metrics.cacheReadReportedAttempts, 2);
  assert.equal(metrics.cacheReadPositiveAttempts, 1);
  assert.equal(metrics.hitRate, 0.5);
  assert.equal(metrics.hitRatePct, 50);
  assert.equal(metrics.cacheReadTokensTotal, 20);
  assert.equal(metrics.cacheWriteReportedAttempts, 2);
  assert.equal(metrics.cacheWriteTokensTotal, 5);
  assert.equal(metrics.cacheReadPromptMatchedAttempts, 2);
  assert.equal(metrics.cacheReadMatchedTokensTotal, 20);
  assert.equal(metrics.promptMatchedTokensTotal, 180);
  assert.equal(metrics.tokenFraction, 20 / 180);
  assert.equal(metrics.tokenFractionPct, 11.1);

  const unknown = summarizeCacheTokenMetrics([
    metricRecord({ cacheReadTokens: null, cacheWriteTokens: null, promptTokens: 50 }),
    metricRecord({ cacheReadTokens: 0, cacheWriteTokens: null, promptTokens: 50 }),
  ]);
  assert.equal(unknown.cacheReadReportedAttempts, 1);
  assert.equal(unknown.hitRate, 0);
  assert.equal(unknown.cacheReadTokensTotal, 0);
  assert.equal(unknown.cacheWriteReportedAttempts, 0);
  assert.equal(unknown.cacheWriteTokensTotal, null);
  assert.equal(unknown.tokenFraction, 0);

  const zeroDenominator = summarizeCacheTokenMetrics([
    metricRecord({ cacheReadTokens: 0, promptTokens: 0 }),
    metricRecord({ cacheReadTokens: null, promptTokens: 100 }),
    metricRecord({ cacheReadTokens: 4, promptTokens: null }),
  ]);
  assert.equal(zeroDenominator.cacheReadReportedAttempts, 2);
  assert.equal(zeroDenominator.cacheReadPositiveAttempts, 1);
  assert.equal(zeroDenominator.hitRate, 0.5);
  assert.equal(zeroDenominator.tokenFraction, null);
  assert.equal(zeroDenominator.tokenFractionPct, null);

  const none = summarizeCacheTokenMetrics([]);
  assert.equal(none.attempts, 0);
  assert.equal(none.cacheReadReportedAttempts, 0);
  assert.equal(none.hitRate, null);
  assert.equal(none.tokenFraction, null);
  assert.equal(none.cacheReadTokensTotal, null);
  assert.equal(none.cacheWriteTokensTotal, null);

  const withDuplicates = summarizeCacheTokenMetrics([
    metricRecord({ cacheReadTokens: 10, duplicate: true, possibly: true }),
    metricRecord({ cacheReadTokens: 0, duplicate: false }),
  ]);
  assert.equal(withDuplicates.possibleDuplicateAttempts, 1);
  assert.equal(withDuplicates.possiblyBilledAttempts, 2);
  assert.equal(withDuplicates.cacheReadReportedAttempts, 2);
});

test('cache aggregate totals report unsafe sums as unavailable instead of rounding', () => {
  const unsafe = summarizeCacheTokenMetrics([
    metricRecord({
      cacheReadTokens: Number.MAX_SAFE_INTEGER,
      cacheWriteTokens: Number.MAX_SAFE_INTEGER,
      promptTokens: Number.MAX_SAFE_INTEGER,
    }),
    metricRecord({ cacheReadTokens: 2, cacheWriteTokens: 2, promptTokens: 2 }),
  ]);
  assert.equal(unsafe.cacheReadReportedAttempts, 2);
  assert.equal(unsafe.cacheReadPositiveAttempts, 2);
  assert.equal(unsafe.hitRate, 1);
  assert.equal(unsafe.cacheReadTokensTotal, null);
  assert.equal(unsafe.cacheWriteTokensTotal, null);
  assert.equal(unsafe.cacheReadMatchedTokensTotal, null);
  assert.equal(unsafe.promptMatchedTokensTotal, null);
  assert.equal(unsafe.tokenFraction, null);
  assert.equal(unsafe.tokenFractionPct, null);

  const exact = summarizeCacheTokenMetrics([
    metricRecord({
      cacheReadTokens: Number.MAX_SAFE_INTEGER,
      promptTokens: Number.MAX_SAFE_INTEGER,
    }),
  ]);
  assert.equal(exact.cacheReadTokensTotal, Number.MAX_SAFE_INTEGER);
  assert.equal(exact.cacheReadMatchedTokensTotal, Number.MAX_SAFE_INTEGER);
  assert.equal(exact.promptMatchedTokensTotal, Number.MAX_SAFE_INTEGER);
  assert.equal(exact.tokenFraction, 1);
});

test('page analytics, provider summary, CSV and detail view surface cache metrics and explicit unknowns', () => {
  const rows: readonly UsageRecord[] = [
    metricRecord({ cacheReadTokens: 20, cacheWriteTokens: 5, promptTokens: 100, duplicate: true }),
    metricRecord({ cacheReadTokens: 0, cacheWriteTokens: 0, promptTokens: 80 }),
    {
      ...metricRecord({ promptTokens: 200 }),
      usage: {
        status: 'missing' as const,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
      },
    },
  ];
  const analytics = summarizeUsageAnalytics(rows);
  assert.equal(analytics.cache.cacheReadReportedAttempts, 2);
  assert.equal(analytics.cache.hitRatePct, 50);
  assert.equal(analytics.cache.tokenFractionPct, 11.1);
  assert.equal(analytics.cache.possibleDuplicateAttempts, 1);

  const summary: ProviderUsageSummary = buildProviderUsageSummary(rows);
  assert.equal(summary.cache.cacheReadReportedAttempts, 2);
  assert.equal(summary.cache.hitRate, 0.5);
  assert.equal(summary.cache.tokenFraction, 20 / 180);
  assert.equal(summary.cache.cacheWriteTokensTotal, 5);
  assert.equal(summary.cache.possibleDuplicateAttempts, 1);

  const csv = serializeUsageCsv(rows);
  const lines = csv.trim().split('\r\n');
  assert.ok(lines[0]?.includes('"cache_read_tokens","cache_write_tokens"'));
  assert.ok(lines[1]?.includes('"reported","100","10","110","20","5"'));
  assert.ok(lines[2]?.includes('"reported","80","10","90","0","0"'));
  assert.ok(lines[3]?.includes('"missing","","","","",""'));

  class Element implements CatalogElement {
    textContent: string | null = null;
    value = '';
    children: Element[] = [];
    attributes: Record<string, string> = {};
    listeners: Record<string, () => void> = {};
    ownerDocument = { createElement: (tag: string) => new Element(tag) };
    readonly tag: string;
    constructor(tag = 'div') {
      this.tag = tag;
    }
    append(...nodes: Element[]) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes: Element[]) {
      this.children = nodes;
    }
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    }
    addEventListener(type: string, listener: () => void) {
      this.listeners[type] = listener;
    }
    focus() {}
  }
  const nodes = (root: Element): Element[] => [root, ...root.children.flatMap(nodes)];
  const fields = (root: Element) => {
    const result: Record<string, string | null> = {};
    const all = nodes(root);
    for (const [i, node] of all.entries()) {
      if (node.tag !== 'dt') continue;
      const value = all[i + 1];
      assert.ok(value);
      result[node.textContent ?? ''] = value.textContent;
    }
    return result;
  };
  const known = fields(renderUsageRecordDetails(new Element(), rows[0]) as Element);
  assert.equal(known['Cache read tokens'], '20');
  assert.equal(known['Cache write tokens'], '5');
  assert.equal(known['Cache read hit'], 'Yes');
  const zero = fields(renderUsageRecordDetails(new Element(), rows[1]) as Element);
  assert.equal(zero['Cache read tokens'], '0');
  assert.equal(zero['Cache write tokens'], '0');
  assert.equal(zero['Cache read hit'], 'No');
  const missing = fields(renderUsageRecordDetails(new Element(), rows[2]) as Element);
  assert.equal(missing['Cache read tokens'], 'Unknown');
  assert.equal(missing['Cache write tokens'], 'Unknown');
  assert.equal(missing['Cache read hit'], 'Unknown');
});

test('cache counters do not change billing estimates', () => {
  const price = {
    kind: 'flat-token' as const,
    priceVersion: 'p1',
    currency: 'USD',
    inputPerToken: '0.000001',
    outputPerToken: '0.000002',
  };
  const plain = record({
    providerUsage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  });
  const cached = record({
    providerUsage: {
      prompt_tokens: 100,
      completion_tokens: 50,
      total_tokens: 150,
      prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 4 },
    },
  });
  assert.equal(cached.usage.cacheReadTokens, 80);
  assert.equal(cached.usage.promptTokens, 100);
  assert.deepEqual(estimateUsageCost(cached.usage, price), estimateUsageCost(plain.usage, price));
  assert.deepEqual(estimateUsageCost(cached.usage, price), {
    amountDecimal: '0.0002',
    currency: 'USD',
    priceVersion: 'p1',
  });
});

test('managed route reads response usage once and derives trace and ledger from that snapshot', async () => {
  let reads = 0;
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 2,
    total_tokens: 14,
    prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 0 },
  };
  const response: Record<string, unknown> = {};
  Object.defineProperty(response, 'usage', {
    enumerable: true,
    get() {
      reads += 1;
      return usage;
    },
  });
  const records: UsageRecord[] = [];
  const outcomes: {
    readonly cacheReadTokens?: number | null;
    readonly cacheWriteTokens?: number | null;
  }[] = [];
  const result = await invokeManagedRoute<Record<string, unknown>>({
    principalId: 'person-1',
    credentialId: 'credential-1',
    policyVersions: [],
    requestId: 'req-getter',
    routeVersion: 'v1',
    modelAlias: 'chat',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['*'], resources: ['*'] }],
    candidates: [{ id: 'one', kind: 'managed', providerId: 'openai', upstreamModelId: 'gpt-4o' }],
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => undefined,
      writeAudit: async () => {},
      writeUsage: async (record) => {
        records.push(record);
      },
      invokeDirect: async () => response,
      onAttemptOutcome: (outcome) => outcomes.push(outcome),
    },
  });
  assert.equal(result.status, 'invoked');
  assert.equal(reads, 1);
  assert.equal(records.length, 1);
  assert.equal(outcomes.length, 1);
  assert.equal(records[0]?.usage.cacheReadTokens, 5);
  assert.equal(records[0]?.usage.cacheWriteTokens, 0);
  assert.equal(outcomes[0]?.cacheReadTokens, records[0]?.usage.cacheReadTokens);
  assert.equal(outcomes[0]?.cacheWriteTokens, records[0]?.usage.cacheWriteTokens);
  assert.deepEqual(records[0]?.usage, {
    status: 'reported',
    promptTokens: 12,
    completionTokens: 2,
    totalTokens: 14,
    cacheReadTokens: 5,
    cacheWriteTokens: 0,
  });

  let throws = 0;
  const failingResponse: Record<string, unknown> = {};
  Object.defineProperty(failingResponse, 'usage', {
    enumerable: true,
    get() {
      throws += 1;
      throw new Error('private usage getter');
    },
  });
  const events: unknown[] = [];
  const failed = await invokeManagedRoute<Record<string, unknown>>({
    principalId: 'person-1',
    credentialId: 'credential-1',
    policyVersions: [],
    requestId: 'req-getter-fail',
    routeVersion: 'v1',
    modelAlias: 'chat',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['*'], resources: ['*'] }],
    candidates: [{ id: 'one', kind: 'managed', providerId: 'openai', upstreamModelId: 'gpt-4o' }],
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => undefined,
      writeAudit: async (event) => {
        events.push(event);
      },
      writeUsage: async () => {},
      invokeDirect: async () => failingResponse,
    },
  });
  assert.deepEqual(failed, {
    status: 'failed',
    reason: 'usage-unavailable',
    possiblyBilled: true,
  });
  assert.equal(throws, 1);
  assert.ok(
    events.some(
      (event) => (event as { kind?: string } | undefined)?.kind === 'usage-handoff-failed',
    ),
  );
});

async function renderUsageQuotaHero(
  locale: 'en' | 'ko',
  overview: unknown,
  overviewState?: 'loading' | 'ready' | 'unavailable',
) {
  const ssrBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PreferencesProvider } from './src/management/shadcn/lib/preferences.tsx';
        import { UsageQuotaHeroCard } from './src/management/shadcn/components/UsageQuotaHeroCard.tsx';
        export function render(locale, overview, overviewState) {
          return renderToStaticMarkup(
            React.createElement(
              PreferencesProvider,
              { initialLocale: locale, initialTheme: 'light' },
              React.createElement(UsageQuotaHeroCard, {
                overview,
                ...(overviewState === undefined ? {} : { overviewState }),
              }),
            ),
          );
        }
      `,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });
  const code = ssrBuild.outputFiles[0]?.text ?? '';
  const moduleRef: { exports: { render?: (...args: unknown[]) => string } } = { exports: {} };
  new Function('exports', 'module', 'require', 'process', 'Buffer', code)(
    moduleRef.exports,
    moduleRef,
    createRequire(import.meta.url),
    process,
    Buffer,
  );
  assert.ok(moduleRef.exports.render);
  return moduleRef.exports.render(locale, overview, overviewState);
}

test('overview summary computes scoped cache metrics and UsageQuotaHeroCard renders and withholds them correctly', async () => {
  const now = Date.UTC(2026, 11, 21, 12, 0, 0);
  const memberRecord = record({
    principalId: 'human:member',
    requestId: 'member-req',
    attemptId: 'member-attempt',
    actualInferenceProviderId: 'openai',
    providerUsage: {
      prompt_tokens: 12,
      completion_tokens: 2,
      total_tokens: 14,
      prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 0 },
    },
  });
  const otherRecord = record({
    principalId: 'human:other',
    requestId: 'other-req',
    attemptId: 'other-attempt',
    actualInferenceProviderId: 'anthropic',
    providerUsage: {
      prompt_tokens: 50,
      completion_tokens: 10,
      total_tokens: 60,
      prompt_tokens_details: { cached_tokens: 25, cache_write_tokens: 4 },
    },
  });
  const rows = [memberRecord, otherRecord];
  const calls: { sql: string; params: readonly unknown[] }[] = [];
  const client = {
    async query(sql: string, params: readonly unknown[]) {
      calls.push({ sql, params });
      if (sql.includes('FROM usage_records')) {
        const filtered = sql.includes('principal_id = $1')
          ? rows.filter((row) => row.principalId === params[0])
          : rows;
        return { rows: filtered.map((row) => ({ record: row })) };
      }
      return { rows: [] };
    },
  };
  const member = {
    id: 'human:member',
    statements: [
      {
        effect: 'Allow' as const,
        actions: ['usage:ReadSelf'],
        resources: ['principal:human:member'],
      },
    ],
    policyVersions: [],
  };
  const denied = { id: 'human:member', statements: [], policyVersions: [] };
  const result = await readOverviewSummary(client, member, now);
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  assert.equal(result.body.scope, 'self');
  assert.equal(result.body.providerUsage.totalTokens, 14);
  assert.deepEqual(result.body.providerUsage.cache, {
    attempts: 1,
    cacheReadReportedAttempts: 1,
    cacheReadPositiveAttempts: 1,
    hitRate: 1,
    hitRatePct: 100,
    cacheReadTokensTotal: 2,
    cacheWriteReportedAttempts: 1,
    cacheWriteTokensTotal: 0,
    cacheReadPromptMatchedAttempts: 1,
    cacheReadMatchedTokensTotal: 2,
    promptMatchedTokensTotal: 12,
    tokenFraction: 1 / 6,
    tokenFractionPct: 16.7,
    possibleDuplicateAttempts: 0,
    possiblyBilledAttempts: 1,
  });

  const reservationsOnly = {
    id: 'human:reservations-only',
    statements: [
      {
        effect: 'Allow' as const,
        actions: ['reservations:ReadSelf'],
        resources: ['principal:human:reservations-only'],
      },
    ],
    policyVersions: [],
  };
  const reservationOnlyCalls: string[] = [];
  const reservationsResult = await readOverviewSummary(
    {
      async query(sql) {
        reservationOnlyCalls.push(sql);
        return { rows: [] };
      },
    },
    reservationsOnly,
    now,
  );
  assert.equal(reservationsResult.status, 'ok');
  if (reservationsResult.status !== 'ok') return;
  assert.equal(Object.hasOwn(reservationsResult.body.providerUsage, 'cache'), false);
  assert.equal(
    reservationOnlyCalls.some((sql) => sql.includes('FROM usage_records')),
    false,
  );
  const emptyAuthorized = await readOverviewSummary(
    {
      async query() {
        return { rows: [] };
      },
    },
    member,
    now,
  );
  assert.equal(emptyAuthorized.status, 'ok');
  if (emptyAuthorized.status !== 'ok') return;
  assert.deepEqual(emptyAuthorized.body.providerUsage.cache, {
    attempts: 0,
    cacheReadReportedAttempts: 0,
    cacheReadPositiveAttempts: 0,
    hitRate: null,
    hitRatePct: null,
    cacheReadTokensTotal: null,
    cacheWriteReportedAttempts: 0,
    cacheWriteTokensTotal: null,
    cacheReadPromptMatchedAttempts: 0,
    cacheReadMatchedTokensTotal: 0,
    promptMatchedTokensTotal: 0,
    tokenFraction: null,
    tokenFractionPct: null,
    possibleDuplicateAttempts: 0,
    possiblyBilledAttempts: 0,
  });

  const deniedCallsBefore = calls.length;
  assert.deepEqual(await readOverviewSummary(client, denied, now), { status: 'denied' });
  assert.equal(calls.length, deniedCallsBefore);
  const unavailable = await readOverviewSummary(
    {
      async query() {
        throw new Error('private database failure');
      },
    },
    member,
    now,
  );
  assert.deepEqual(unavailable, { status: 'unavailable' });

  const en = await renderUsageQuotaHero('en', result.body);
  assert.match(en, /Cache read coverage: 1 of 1 attempts/u);
  assert.match(en, /Cache hit rate: 100% \(1\/1 reporting\)/u);
  assert.match(en, /Cache read share: 16\.7% \(2\/12\)/u);
  assert.match(en, /Cache writes: 0 \(1 reporting\)/u);
  const ko = await renderUsageQuotaHero('ko', result.body);
  assert.match(ko, /캐시 적중률: 100%/u);
  assert.match(ko, /캐시 읽기 비중: 16\.7%/u);
  for (const locale of ['en', 'ko'] as const) {
    const ready = await renderUsageQuotaHero(locale, result.body, 'ready');
    assert.match(ready, locale === 'en' ? /Cache hit rate: 100%/u : /캐시 적중률: 100%/u);
    // A populated card followed by a denied/failed refresh must hide stale cache metrics.
    for (const failedState of ['unavailable', 'loading'] as const) {
      const stale = await renderUsageQuotaHero(locale, result.body, failedState);
      assert.doesNotMatch(
        stale,
        locale === 'en'
          ? /Cache (?:read coverage|hit rate|read share|writes)/u
          : /캐시 (?:읽기 보고|적중률|읽기 비중|쓰기)/u,
      );
    }
  }
  const unavailableHtml = await renderUsageQuotaHero('en', null, 'unavailable');
  assert.match(unavailableHtml, /The usage summary is unavailable\./u);
  assert.doesNotMatch(unavailableHtml, /Cache hit rate|Cache read share/u);
  const loadingHtml = await renderUsageQuotaHero('en', null, 'loading');
  assert.doesNotMatch(loadingHtml, /Cache hit rate|Cache read share/u);
});

test('managed route trace cache counters match invalid normalized usage', async () => {
  for (const [index, normalized] of [
    normalizeAnthropicChatUsage({
      input_tokens: 3,
      output_tokens: 2,
      cache_read_input_tokens: 5,
      cache_creation_input_tokens: -1,
    }),
    normalizeGoogleChatUsage({
      promptTokenCount: -1,
      candidatesTokenCount: 2,
      cachedContentTokenCount: 4,
    }),
  ].entries()) {
    const records: UsageRecord[] = [];
    const outcomes: {
      readonly cacheReadTokens?: number | null;
      readonly cacheWriteTokens?: number | null;
    }[] = [];
    const result = await invokeManagedRoute<Record<string, unknown>>({
      principalId: 'person-1',
      credentialId: 'credential-1',
      policyVersions: [],
      requestId: `req-invalid-usage-${index}`,
      routeVersion: 'v1',
      modelAlias: 'chat',
      principalActive: true,
      statements: [{ effect: 'Allow', actions: ['*'], resources: ['*'] }],
      candidates: [{ id: 'one', kind: 'managed', providerId: 'openai', upstreamModelId: 'gpt-4o' }],
      ports: {
        checkLimit: async () => true,
        resolveSecret: async () => undefined,
        writeAudit: async () => {},
        writeUsage: async (record) => {
          records.push(record);
        },
        invokeDirect: async () => ({ usage: normalized }),
        onAttemptOutcome: (outcome) => outcomes.push(outcome),
      },
    });
    assert.equal(result.status, 'invoked');
    assert.equal(records.length, 1);
    assert.deepEqual(records[0]?.usage, {
      status: 'invalid',
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    });
    assert.equal(outcomes[0]?.cacheReadTokens, null);
    assert.equal(outcomes[0]?.cacheWriteTokens, null);
  }
});

test('routing trace sanitizer preserves bounded cache counters and drops invalid values', () => {
  const trace = sanitizeRoutingTrace({
    requestId: 'req-trace',
    occurredAtMs: 100,
    principalId: 'person-1',
    modelAlias: 'chat',
    routeVersion: 'v1',
    mode: 'live',
    strategy: 'priority',
    outcome: 'succeeded',
    totalDurationMs: 5,
    maxAttempts: 1,
    plannedCandidates: [],
    excluded: [],
    attempts: [
      {
        attemptNumber: 1,
        stage: 0,
        candidateId: 'candidate-1',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
        status: 'succeeded',
        latencyMs: 5,
        possiblyBilled: true,
        contentDelivered: true,
        cacheReadTokens: 5,
        cacheWriteTokens: 0,
      },
      {
        attemptNumber: 2,
        stage: 0,
        candidateId: 'candidate-2',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
        status: 'succeeded',
        latencyMs: 5,
        possiblyBilled: true,
        contentDelivered: true,
        cacheReadTokens: -1,
        cacheWriteTokens: 1.5,
      },
      {
        attemptNumber: 3,
        stage: 0,
        candidateId: 'candidate-3',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o',
        status: 'succeeded',
        latencyMs: 5,
        possiblyBilled: true,
        contentDelivered: true,
        cacheReadTokens: null,
        cacheWriteTokens: 3,
      },
    ],
  });
  assert.equal(trace.attempts[0]?.cacheReadTokens, 5);
  assert.equal(trace.attempts[0]?.cacheWriteTokens, 0);
  assert.equal(trace.attempts[1]?.cacheReadTokens, undefined);
  assert.equal(trace.attempts[1]?.cacheWriteTokens, undefined);
  assert.equal(trace.attempts[2]?.cacheReadTokens, null);
  assert.equal(trace.attempts[2]?.cacheWriteTokens, 3);
  const redacted = redactRoutingTraceForSelf(trace);
  assert.equal(redacted.attempts[0]?.cacheReadTokens, 5);
  assert.equal(redacted.attempts[0]?.cacheWriteTokens, 0);
  assert.equal(JSON.stringify(redacted).includes('private'), false);
});
