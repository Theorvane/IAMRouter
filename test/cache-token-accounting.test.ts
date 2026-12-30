import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import type { CatalogElement } from '../src/management/catalog-view.ts';
import {
  buildProviderUsageSummary,
  type ProviderUsageSummary,
} from '../src/management/shadcn/lib/provider-usage.ts';
import { summarizeUsageAnalytics } from '../src/management/usage-page-summary.ts';
import { renderUsageRecordDetails } from '../src/management/usage-record-view.ts';
import {
  createRoutingTraceStore,
  redactRoutingTraceForSelf,
  sanitizeRoutingTrace,
} from '../src/routing/routing-trace.ts';
import { serializeUsageCsv } from '../src/usage/csv.ts';
import { estimateUsageCost } from '../src/usage/estimate-cost.ts';
import { createPostgresUsageLedger } from '../src/usage/postgres-ledger.ts';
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

test('self-service runtime writer persists normalized cache details', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'openai',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      credential: 'synthetic-openai-key',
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
      httpsRequest: syntheticUpstream(({ body }) => {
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
    const response = await handler(
      new Request('https://gateway.example.com/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'router/cache',
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      }),
    );
    assert.equal(response.status, 200, await response.clone().text());
    await response.text();
    const rows = await f.connection.query(
      'SELECT record FROM usage_records ORDER BY attempt_id',
      [],
    );
    assert.equal(rows.rows.length, 1);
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
