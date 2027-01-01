import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { test } from 'node:test';
import {
  createConfiguredJevChoiceClient,
  type ManagementJevChoicePort,
} from '../src/gateway/builtin-management-jev-custody.ts';
import type { AuthenticatedPrincipal, ChatRequest } from '../src/gateway/chat-handler.ts';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import type { HttpsRequestPort } from '../src/providers/public-endpoint-network.ts';
import { REVIEWED_VISION_CATALOG } from '../src/providers/reviewed-vision-catalog.ts';
import {
  REVIEWED_ROUTING_EXCLUSIONS,
  type ReviewedRoutingExclusionSeed,
} from '../src/routing/reviewed-routing-exclusions.ts';
import type { ReviewedRoutingQualitySeed } from '../src/routing/reviewed-routing-quality.ts';
import {
  createRoutingTargetStateStore,
  type RoutingTargetStateStore,
} from '../src/routing/target-state.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];
const LLM_ONLY = [
  { effect: 'Allow' as const, actions: ['llm:InvokeModel', 'llm:UseProvider'], resources: ['*'] },
];

function completion(model: string) {
  return JSON.stringify({
    id: 'response',
    object: 'chat.completion',
    created: 1,
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'Answer' },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  });
}

function quotaUpstream(
  headersForCall: (call: number) => Record<string, string[]>,
  model: string,
): { readonly port: HttpsRequestPort; readonly calls: () => number } {
  let count = 0;
  return {
    port: (_options, receive) => {
      const request = new EventEmitter() as ClientRequest;
      request.destroy = () => request;
      request.end = (() => {
        count++;
        const response = new EventEmitter() as IncomingMessage;
        Object.assign(response, {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          headersDistinct: headersForCall(count),
          destroy: () => response,
        });
        queueMicrotask(() => {
          receive(response);
          response.emit('data', Buffer.from(completion(model)));
          response.emit('end');
        });
        return request;
      }) as ClientRequest['end'];
      return request;
    },
    calls: () => count,
  };
}

async function setupRouter(
  f: Awaited<ReturnType<typeof selfServiceFixture>>,
  options: {
    readonly strategy: 'priority' | 'jev';
    readonly candidates: readonly { readonly modelId: string; readonly priority: number }[];
    readonly models?: readonly { readonly id: string; readonly upstreamModelId: string }[];
  },
) {
  await f.addAccount({ accountId: 'one' });
  const models =
    options.models ??
    options.candidates.map((candidate) => ({
      id: candidate.modelId,
      upstreamModelId: `claude/${candidate.modelId}`,
    }));
  await f.service.writeModel(actor, {
    action: 'activate',
    allowUnclassified: true,
    models: models.map((model) => ({ ...model, accountId: 'one' })),
  });
  const routerId = `router/${options.strategy}`;
  await f.service.saveRouters(actor, {
    expectedGeneration: 0,
    routers: [
      {
        id: routerId,
        strategy: options.strategy,
        maxAttempts: Math.max(2, options.candidates.length),
        totalTimeoutMs: 5000,
        candidates: options.candidates.map((candidate) => ({
          modelId: candidate.modelId,
          priority: candidate.priority,
          weight: 1,
        })),
      },
    ],
  });
  return routerId;
}

const QUALITY_ORIGIN = 'https://api.cerebras.ai';
const QUALITY_BASE_PATH = '/v1';
const QUALITY_NOW = 1000;
const QUALITY_EXPIRES_AT = 10_000_000;

function qualityUpstream(upstreamModelId: string): string {
  return upstreamModelId.startsWith('gemini-')
    ? upstreamModelId
    : `claude/${upstreamModelId.replace(/^claude\//u, '')}`;
}

function qualitySeed(
  upstreamModelId: string,
  overrides: Partial<ReviewedRoutingQualitySeed> = {},
): ReviewedRoutingQualitySeed {
  return {
    canonicalOrigin: QUALITY_ORIGIN,
    basePath: QUALITY_BASE_PATH,
    upstreamModelId: qualityUpstream(upstreamModelId),
    revision: 'rev-1',
    supportedLanguages: ['en', 'ko'],
    verifiedAtMs: 900,
    expiresAtMs: QUALITY_EXPIRES_AT,
    sourceRef: 'reviewed-quality-test',
    ...overrides,
  };
}

async function seedBenchmark(
  f: Awaited<ReturnType<typeof selfServiceFixture>>,
  input: {
    readonly accountId?: string;
    readonly origin?: string;
    readonly basePath?: string;
    readonly upstreamModelId: string;
    readonly task: 'chat' | 'code' | 'vision' | 'reasoning';
    readonly tier: 'low' | 'mid' | 'high';
    readonly revision?: string;
    readonly reviewedAtMs?: number;
    readonly expiresAtMs?: number;
  },
) {
  await f.connection.query(
    `INSERT INTO self_service_jev_benchmarks(
       account_id, canonical_origin, base_path, upstream_model_id,
       source_id, revision, task, tier, reviewed_at_ms, expires_at_ms)
     VALUES ($1, $2, $3, $4, 'bench-test', $5, $6, $7, $8, $9)
     ON CONFLICT(account_id, canonical_origin, base_path, upstream_model_id, task)
     DO UPDATE SET source_id=EXCLUDED.source_id, revision=EXCLUDED.revision,
       tier=EXCLUDED.tier, reviewed_at_ms=EXCLUDED.reviewed_at_ms,
       expires_at_ms=EXCLUDED.expires_at_ms`,
    [
      input.accountId ?? 'one',
      input.origin ?? QUALITY_ORIGIN,
      input.basePath ?? QUALITY_BASE_PATH,
      qualityUpstream(input.upstreamModelId),
      input.revision ?? 'bench-rev-1',
      input.task,
      input.tier,
      input.reviewedAtMs ?? 950,
      input.expiresAtMs ?? QUALITY_EXPIRES_AT,
    ],
  );
}

async function seedPrice(
  f: Awaited<ReturnType<typeof selfServiceFixture>>,
  upstreamModelId: string,
  inputRate: string,
) {
  await f.connection.query(
    `INSERT INTO self_service_jev_prices(
       account_id, canonical_origin, base_path, upstream_model_id,
       source_id, revision, currency, unit, input_rate, output_rate,
       observed_at_ms, expires_at_ms)
     VALUES ('one', $1, $2, $3, 'price-test', 'price-rev-1', 'USD',
       'million_tokens', $4, $4, 900, 1000000)
     ON CONFLICT(account_id, canonical_origin, base_path, upstream_model_id)
     DO UPDATE SET input_rate=EXCLUDED.input_rate, output_rate=EXCLUDED.output_rate,
       observed_at_ms=EXCLUDED.observed_at_ms, expires_at_ms=EXCLUDED.expires_at_ms`,
    [QUALITY_ORIGIN, QUALITY_BASE_PATH, qualityUpstream(upstreamModelId), inputRate],
  );
}

async function writeQualityModels(
  f: Awaited<ReturnType<typeof selfServiceFixture>>,
  models: readonly {
    readonly id: string;
    readonly accountId?: string;
    readonly upstreamModelId: string;
    readonly basePath?: string;
    readonly timeoutMs?: number;
  }[],
) {
  await f.service.writeModel(actor, {
    action: 'activate',
    allowUnclassified: true,
    models: models.map((model) => ({
      id: model.id,
      accountId: model.accountId ?? 'one',
      upstreamModelId: qualityUpstream(model.upstreamModelId),
      ...(model.basePath === undefined ? {} : { basePath: model.basePath }),
      ...(model.timeoutMs === undefined ? {} : { timeoutMs: model.timeoutMs }),
    })),
  });
}

async function writeQualityRouters(
  f: Awaited<ReturnType<typeof selfServiceFixture>>,
  routers: readonly {
    readonly id: string;
    readonly strategy: 'priority' | 'jev';
    readonly maxAttempts?: number;
    readonly totalTimeoutMs?: number;
    readonly candidates: readonly {
      readonly modelId: string;
      readonly priority?: number;
      readonly weight?: number;
    }[];
  }[],
) {
  await f.service.saveRouters(actor, {
    expectedGeneration: 0,
    routers: routers.map((router) => ({
      id: router.id,
      strategy: router.strategy,
      maxAttempts: router.maxAttempts ?? Math.max(1, router.candidates.length),
      totalTimeoutMs: router.totalTimeoutMs ?? 5000,
      candidates: router.candidates.map((candidate) => ({
        modelId: candidate.modelId,
        priority: candidate.priority ?? 0,
        weight: candidate.weight ?? 1,
      })),
    })),
  });
}

function countingConnection(base: Awaited<ReturnType<typeof selfServiceFixture>>['connection']) {
  const statements: string[] = [];
  const normalize = (sql: string) => sql.replace(/\s+/gu, ' ').trim();
  const wrap = (target: {
    query: (sql: string, params?: readonly unknown[]) => Promise<unknown>;
  }) => ({
    query: (sql: string, params: readonly unknown[] = []) => {
      statements.push(normalize(sql));
      return target.query(sql, params);
    },
  });
  const connection = {
    query: (sql: string, params: readonly unknown[] = []) => {
      statements.push(normalize(sql));
      return base.query(sql, params);
    },
    transaction: (callback: (tx: unknown) => Promise<unknown>) =>
      base.transaction((tx) => callback(wrap(tx as never))),
  };
  return { connection, statements };
}

function countingRuntime(
  f: Awaited<ReturnType<typeof selfServiceFixture>>,
  options: {
    readonly connection?: Awaited<ReturnType<typeof selfServiceFixture>>['connection'];
    readonly now?: () => number;
    readonly enabled?: boolean;
    readonly manifest?: readonly ReviewedRoutingQualitySeed[];
    readonly exclusions?: readonly ReviewedRoutingExclusionSeed[];
    readonly jevChoice?: ManagementJevChoicePort;
    readonly httpsRequest?: HttpsRequestPort;
    readonly targetStateStore?: RoutingTargetStateStore;
    readonly allowSemanticNonAnswerRetry?: boolean;
  } = {},
) {
  return createSelfServiceRuntime({
    connection: options.connection ?? f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: options.now ?? (() => QUALITY_NOW),
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    routingQualityEnforcementEnabled: options.enabled ?? true,
    reviewedRoutingQuality: options.manifest ?? [],
    ...(options.exclusions === undefined ? {} : { reviewedRoutingExclusions: options.exclusions }),
    ...(options.jevChoice === undefined ? {} : { jevChoice: options.jevChoice }),
    ...(options.httpsRequest === undefined ? {} : { httpsRequest: options.httpsRequest }),
    ...(options.targetStateStore === undefined
      ? {}
      : { targetStateStore: options.targetStateStore }),
    ...(options.allowSemanticNonAnswerRetry === undefined
      ? {}
      : { allowSemanticNonAnswerRetry: options.allowSemanticNonAnswerRetry }),
  });
}

function conflictingBenchmarkConnection(
  base: Awaited<ReturnType<typeof selfServiceFixture>>['connection'],
) {
  const wrapTransaction = (tx: unknown) => {
    const target = tx as {
      query: (
        sql: string,
        params?: readonly unknown[],
      ) => Promise<{
        readonly rows: readonly Record<string, unknown>[];
      }>;
    };
    return {
      query: async (sql: string, params: readonly unknown[] = []) => {
        const result = await target.query(sql, params);
        if (!sql.includes('FROM self_service_jev_benchmarks b')) return result;
        const rows = [...result.rows];
        const first = rows[0];
        if (first !== undefined)
          rows.push({ ...first, tier: 'low', revision: 'conflicting-benchmark-revision' });
        return { ...result, rows };
      },
    };
  };
  return {
    query: base.query,
    transaction: (callback: (tx: unknown) => Promise<unknown>) =>
      base.transaction((tx) => callback(wrapTransaction(tx))),
  };
}

async function invokeOwned(
  runtime: ReturnType<typeof createSelfServiceRuntime>,
  principal: AuthenticatedPrincipal,
  routerId: string,
  requestId: string,
  messages: readonly unknown[],
  extra: Record<string, unknown> = {},
  signal?: AbortSignal,
) {
  const route = await runtime.resolveRoute(routerId, principal);
  assert.ok(route, `route ${routerId}`);
  return runtime.invokeOwned({
    route,
    principal,
    requestId,
    request: { model: routerId, messages: messages as never, ...extra },
    signal: signal ?? new AbortController().signal,
  });
}

test('image requests fail closed on fresh provider vision evidence and remove unknown fallback before send', async () => {
  const f = await selfServiceFixture();
  try {
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const setMetadata = async (
      upstreamModelId: string,
      inputModalities: readonly string[],
      classificationSource: 'provider' | 'heuristic' | 'unknown',
    ) =>
      f.connection.query(
        `INSERT INTO self_service_model_metadata(
           account_id, upstream_model_id, primary_modality, sub_modality,
           input_modalities, output_modalities, supported_endpoints,
           classification_source, observed_at_ms)
         VALUES ('one', $1, 'chat', NULL, $2::jsonb, '["text"]'::jsonb,
                 '["/v1/chat/completions"]'::jsonb, $3, 1000)
         ON CONFLICT (account_id, upstream_model_id) DO UPDATE SET
           input_modalities = EXCLUDED.input_modalities,
           classification_source = EXCLUDED.classification_source`,
        [upstreamModelId, JSON.stringify(inputModalities), classificationSource],
      );
    const routerId = await setupRouter(f, {
      strategy: 'jev',
      models: [
        { id: 'primary', upstreamModelId: 'claude/primary' },
        { id: 'backup', upstreamModelId: 'claude/backup' },
      ],
      candidates: [
        { modelId: 'primary', priority: 0 },
        { modelId: 'backup', priority: 1 },
      ],
    });
    const principal = await f.principal('user:vision', ALLOW_ALL);
    const imageRequest = {
      model: routerId,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe the image' },
            {
              type: 'image_url',
              image_url: { url: 'data:image/png;base64,AAAA' },
            },
          ],
        },
      ],
    };
    let contacted: string[] = [];
    const runtimeFor = (handler?: (model: string) => Promise<void> | void) =>
      createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(async ({ body }) => {
          const model = (JSON.parse(body) as { model: string }).model;
          contacted.push(model);
          if (handler) await handler(model);
          if (model === 'claude/primary') return { status: 503, body: '{"error":"busy"}' };
          return { status: 200, body: completion(model) };
        }),
      });

    await setMetadata('claude/primary', ['text'], 'provider');
    await setMetadata('claude/backup', ['text'], 'provider');
    contacted = [];
    const rejected = await runtimeFor().playground(
      principal,
      imageRequest,
      new AbortController().signal,
      'req-vision-rejected',
    );
    assert.equal(rejected.status, 400, JSON.stringify(rejected.body));
    assert.deepEqual(contacted, []);

    // Stale in-process provider metadata cannot bypass the fresh table read.
    await f.service.recordClassifications('one', [
      {
        id: 'claude/primary',
        modality: 'chat',
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
        supportedEndpoints: ['/v1/chat/completions'],
        classificationSource: 'provider',
      },
      {
        id: 'claude/backup',
        modality: 'chat',
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
        supportedEndpoints: ['/v1/chat/completions'],
        classificationSource: 'provider',
      },
    ]);
    await setMetadata('claude/primary', ['text', 'image'], 'heuristic');
    await setMetadata('claude/backup', ['text', 'image'], 'heuristic');
    contacted = [];
    const stale = await runtimeFor().playground(
      principal,
      imageRequest,
      new AbortController().signal,
      'req-vision-stale',
    );
    assert.equal(stale.status, 400, JSON.stringify(stale.body));
    assert.deepEqual(contacted, []);

    // Only positively provider-declared vision candidates survive the first filter.
    await setMetadata('claude/primary', ['text'], 'provider');
    await setMetadata('claude/backup', ['text', 'image'], 'provider');
    contacted = [];
    const selected = await runtimeFor().playground(
      principal,
      imageRequest,
      new AbortController().signal,
      'req-vision-selected',
    );
    assert.equal(selected.status, 200, JSON.stringify(selected.body));
    assert.deepEqual(contacted, ['claude/backup']);

    // Metadata can change between attempts; the removed backup is never contacted.
    await setMetadata('claude/primary', ['text', 'image'], 'provider');
    await setMetadata('claude/backup', ['text', 'image'], 'provider');
    contacted = [];
    const fallbackRuntime = runtimeFor(async (model) => {
      if (model === 'claude/primary')
        await setMetadata('claude/backup', ['text', 'image'], 'heuristic');
    });
    const changed = await fallbackRuntime.playground(
      principal,
      imageRequest,
      new AbortController().signal,
      'req-vision-fallback',
    );
    assert.notEqual(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(contacted, ['claude/primary']);
  } finally {
    await f.close();
  }
});

test('live inference records fresh quota observations while Playground never writes quota evidence', async () => {
  const f = await selfServiceFixture();
  try {
    const routerId = await setupRouter(f, {
      strategy: 'priority',
      candidates: [{ modelId: 'a', priority: 0 }],
    });
    const principal = await f.principal('user:live-quota', ALLOW_ALL);
    const upstream = quotaUpstream(
      (call) => ({
        'x-ratelimit-remaining-requests': [call === 1 ? '1' : '9'],
        'x-ratelimit-limit-requests': ['10'],
        'x-ratelimit-reset-requests': ['30s'],
      }),
      'claude/a',
    );
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: upstream.port,
    });

    // Playground has the same route but is explicitly excluded from quota capture.
    const playground = await runtime.playground(
      principal,
      { model: routerId, messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-playground-quota',
    );
    assert.equal(playground.status, 200, JSON.stringify(playground.body));

    const route = await runtime.resolveRoute(routerId, principal);
    assert.ok(route);
    const request: ChatRequest = {
      model: routerId,
      messages: [{ role: 'user', content: 'Hello' }],
    };
    const live = await runtime.invokeOwned({
      route,
      principal,
      requestId: 'req-live-quota',
      request,
      signal: new AbortController().signal,
    });
    assert.equal(live.status, 'invoked');
    assert.equal(upstream.calls(), 2);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const rows = await f.connection.query(
      `SELECT account_id, upstream_model_id, remaining::text AS remaining,
              limit_units::text AS limit_units, unit
       FROM self_service_jev_quota`,
      [],
    );
    assert.deepEqual(rows.rows, [
      {
        account_id: 'one',
        upstream_model_id: 'claude/a',
        remaining: '9',
        limit_units: '10',
        unit: 'requests',
      },
    ]);
  } finally {
    await f.close();
  }
});

test('Playground traces and self-scoped trace reads strip v2 selection rows without configuration read', async () => {
  const f = await selfServiceFixture();
  try {
    const routerId = await setupRouter(f, {
      strategy: 'jev',
      candidates: [
        { modelId: 'primary', priority: 0 },
        { modelId: 'backup', priority: 0 },
      ],
    });
    const principal = await f.principal('user:trace-redaction', LLM_ONLY);
    let decisions = 0;
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_input, init) => {
        decisions++;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { options: string[] };
        return Response.json({
          license: 'CC-BY-NC-4.0',
          commercial_use_authorized: false,
          action_authorization: false,
          probabilities_calibrated: false,
          truncated: false,
          index: 0,
          choice: parsed.options[0],
          probabilities: parsed.options.map((_option, index) =>
            index === 0 ? 0.9 : 0.1 / Math.max(1, parsed.options.length - 1),
          ),
        });
      },
    });
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => ({
        status: 200,
        body: completion((JSON.parse(body) as { model: string }).model),
      })),
    });
    const result = await runtime.playground(
      principal,
      { model: routerId, messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-trace-redaction',
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(decisions, 1);
    const body = result.body as {
      trace?: {
        jev?: {
          selection?: {
            version?: number;
            coverage?: string;
            options?: readonly unknown[];
            optionIds?: readonly string[];
            candidateIds?: readonly string[];
            selectedIndex?: number | null;
            shortlistedCount?: number;
          };
        };
      };
    };
    assert.equal(body.trace?.jev?.selection?.coverage, 'process-local');
    assert.equal(body.trace?.jev?.selection?.version, 3);
    assert.deepEqual(body.trace?.jev?.selection?.options, []);
    assert.deepEqual(body.trace?.jev?.selection?.optionIds, []);
    assert.deepEqual(body.trace?.jev?.selection?.candidateIds, []);
    assert.equal(body.trace?.jev?.selection?.selectedIndex, null);
    assert.equal(body.trace?.jev?.selection?.shortlistedCount, 2);
    const rawTrace = runtime.trace('req-trace-redaction', true);
    const redactedTrace = runtime.trace('req-trace-redaction', false);
    const rawSelection = rawTrace?.jev?.selection;
    assert.equal(rawSelection?.version === 3 ? rawSelection.options.length : -1, 2);
    assert.equal(rawSelection?.version === 3 ? rawSelection.optionIds.length : -1, 2);
    assert.equal(rawTrace?.jev?.selectionOptions?.optionIds.length, 2);
    assert.equal(redactedTrace?.jev?.selectionOptions, undefined);
    assert.deepEqual(
      redactedTrace?.jev?.selection?.version === 3
        ? redactedTrace.jev.selection.options
        : undefined,
      [],
    );
    assert.equal(JSON.stringify(result.body).includes('data:image'), false);
  } finally {
    await f.close();
  }
});

test('routing quality enforcement is default off even with an empty reviewed manifest', async () => {
  const f = await selfServiceFixture();
  try {
    const routerId = await setupRouter(f, {
      strategy: 'priority',
      candidates: [{ modelId: 'a', priority: 0 }],
    });
    const principal = await f.principal('user:quality-off', ALLOW_ALL);
    for (const [index, config] of [
      {},
      { routingQualityEnforcementEnabled: false, reviewedRoutingQuality: [] },
    ].entries()) {
      let sends = 0;
      const runtime = createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => QUALITY_NOW,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        ...config,
        httpsRequest: syntheticUpstream(({ body }) => {
          sends++;
          return {
            status: 200,
            body: completion((JSON.parse(body) as { model: string }).model),
          };
        }),
      });
      const result = await runtime.playground(
        principal,
        {
          model: routerId,
          messages: [{ role: 'user', content: 'Write a Python function that sorts numbers' }],
        },
        new AbortController().signal,
        `req-quality-off-${index}`,
      );
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(sends, 1);
    }
  } finally {
    await f.close();
  }
});

test('enabled routing quality enforcement with an empty manifest returns 403 no_eligible_model with zero reserve, Jev, sends, usage, and leaked IDs', async () => {
  const f = await selfServiceFixture();
  try {
    const routerId = await setupRouter(f, {
      strategy: 'jev',
      candidates: [
        { modelId: 'primary', priority: 0 },
        { modelId: 'backup', priority: 0 },
      ],
    });
    const principal = await f.principal('user:quality-empty', ALLOW_ALL);
    const counted = countingConnection(f.connection);
    let sends = 0;
    let jevCalls = 0;
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://configured.synthetic.test',
      decide: async () => {
        jevCalls++;
        return { outcome: 'error', choice: null, fallbackStrategy: 'priority' };
      },
    };
    const runtime = createSelfServiceRuntime({
      connection: counted.connection as never,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => QUALITY_NOW,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      routingQualityEnforcementEnabled: true,
      reviewedRoutingQuality: [],
      jevChoice,
      httpsRequest: syntheticUpstream(() => {
        sends++;
        return { status: 200, body: completion('claude/primary') };
      }),
    });
    const result = await runtime.playground(
      principal,
      {
        model: routerId,
        messages: [{ role: 'user', content: 'React 리액트 컴포넌트를 만들어줘' }],
      },
      new AbortController().signal,
      'req-quality-empty-pool',
    );
    assert.equal(result.status, 403, JSON.stringify(result.body));
    const body = result.body as { error?: { code?: string; message?: string } };
    assert.equal(body.error?.code, 'no_eligible_model');
    const serialized = JSON.stringify(result.body);
    for (const leaked of ['primary', 'backup', 'capability', 'manifest', 'tier', 'claude/'])
      assert.equal(serialized.includes(leaked), false, leaked);
    assert.equal(sends, 0);
    assert.equal(jevCalls, 0);
    for (const statement of counted.statements) {
      assert.doesNotMatch(
        statement,
        /reservation_principals|routing_reservations|INSERT INTO self_service_attempt_liabilities|INSERT INTO usage_records/iu,
        statement,
      );
    }
    const audit = await f.connection.query(
      "SELECT details FROM gateway_audit_events WHERE kind='owned-denied' AND request_id=$1",
      ['req-quality-empty-pool'],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(
      (audit.rows[0] as { details: { reason: string } }).details.reason,
      'no-candidates',
    );
  } finally {
    await f.close();
  }
});

test('enabled enforcement classification gates low greetings versus high code, reasoning, mixed, and historical Korean prompts', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({
      accountId: 'google-one',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-secret',
    });
    const models = [
      { id: 'low-ko', upstreamModelId: 'org/low-ko' },
      { id: 'low-en', upstreamModelId: 'org/low-en' },
      { id: 'high-ko', upstreamModelId: 'org/high-ko' },
      { id: 'high-ko-only', upstreamModelId: 'org/high-ko-only' },
      { id: 'high-both', upstreamModelId: 'org/high-both' },
      { id: 'high-no-code', upstreamModelId: 'org/high-no-code' },
      {
        id: 'gemini',
        accountId: 'google-one',
        upstreamModelId: 'gemini-3.8-flash',
        basePath: '/v1',
      },
    ] as const;
    await writeQualityModels(f, models);
    await seedBenchmark(f, { upstreamModelId: 'org/low-ko', task: 'chat', tier: 'low' });
    await seedBenchmark(f, { upstreamModelId: 'org/low-en', task: 'chat', tier: 'low' });
    for (const task of ['chat', 'code', 'reasoning'] as const)
      await seedBenchmark(f, { upstreamModelId: 'org/high-ko', task, tier: 'high' });
    await seedBenchmark(f, { upstreamModelId: 'org/high-ko-only', task: 'code', tier: 'high' });
    for (const task of ['chat', 'code', 'reasoning'] as const)
      await seedBenchmark(f, { upstreamModelId: 'org/high-both', task, tier: 'high' });
    await seedBenchmark(f, { upstreamModelId: 'org/high-no-code', task: 'chat', tier: 'high' });
    await seedBenchmark(f, {
      accountId: 'google-one',
      origin: 'https://generativelanguage.googleapis.com',
      upstreamModelId: 'gemini-3.8-flash',
      task: 'chat',
      tier: 'high',
    });
    const manifest: ReviewedRoutingQualitySeed[] = [
      qualitySeed('org/low-ko'),
      qualitySeed('org/low-en', { supportedLanguages: ['en'] }),
      qualitySeed('org/high-ko'),
      qualitySeed('org/high-ko-only', { supportedLanguages: ['ko'] }),
      qualitySeed('org/high-both'),
      qualitySeed('org/high-no-code', { supportedLanguages: ['en'] }),
      qualitySeed('gemini-3.8-flash', {
        canonicalOrigin: 'https://generativelanguage.googleapis.com',
        supportedLanguages: ['en', 'ko'],
      }),
    ];
    const routers = [
      ...models.map((model) => ({
        id: `router/${model.id}`,
        strategy: 'priority' as const,
        maxAttempts: 1,
        candidates: [{ modelId: model.id, priority: 0 }],
      })),
    ];
    await writeQualityRouters(f, routers);
    const principal = await f.principal('user:quality-gate', ALLOW_ALL);
    let sends = 0;
    const contacted: string[] = [];
    const httpsRequest = syntheticUpstream(({ options, body }) => {
      sends++;
      if (String(options.path).includes(':generateContent')) {
        const model = /\/models\/([^:]+):generateContent/u.exec(String(options.path))?.[1] ?? '';
        contacted.push(model);
        return {
          status: 200,
          body: JSON.stringify({
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'Answer gemini' }] },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
          }),
        };
      }
      const model = (JSON.parse(body) as { model: string }).model;
      contacted.push(model);
      return { status: 200, body: completion(model) };
    });
    const runtime = countingRuntime(f, { manifest, httpsRequest });
    const request = async (
      routerId: string,
      content: unknown,
      requestId: string,
      extra: Record<string, unknown> = {},
      manifestOverride?: readonly ReviewedRoutingQualitySeed[],
    ) => {
      const activeRuntime =
        manifestOverride === undefined
          ? runtime
          : countingRuntime(f, { manifest: manifestOverride, httpsRequest });
      return activeRuntime.playground(
        principal,
        {
          model: routerId,
          messages: [{ role: 'user', content }],
          ...extra,
        },
        new AbortController().signal,
        requestId,
      );
    };

    let before = sends;
    const greeting = await request('router/low-ko', '안녕하세요', 'req-ko-low');
    assert.equal(greeting.status, 200, JSON.stringify(greeting.body));
    assert.equal(sends, before + 1);

    before = sends;
    const unverifiedKo = await request('router/low-en', '안녕하세요', 'req-ko-missing');
    assert.equal(unverifiedKo.status, 403, JSON.stringify(unverifiedKo.body));
    assert.equal(
      (unverifiedKo.body as { error: { code: string } }).error.code,
      'no_eligible_model',
    );
    assert.equal(sends, before);

    before = sends;
    const history = await runtime.playground(
      principal,
      {
        model: 'router/low-ko',
        messages: [
          { role: 'user', content: '안녕' },
          { role: 'assistant', content: 'Hello' },
          { role: 'user', content: '안녕하세요' },
        ],
      },
      new AbortController().signal,
      'req-ko-history',
    );
    assert.equal(history.status, 403, JSON.stringify(history.body));
    assert.equal(sends, before);

    before = sends;
    const nonGreetingLow = await request('router/low-ko', '오늘 날씨 알려줘', 'req-ko-low-chat');
    assert.equal(nonGreetingLow.status, 403, JSON.stringify(nonGreetingLow.body));
    assert.equal(sends, before);
    const nonGreetingHigh = await request('router/high-ko', '오늘 날씨 알려줘', 'req-ko-high-chat');
    assert.equal(nonGreetingHigh.status, 200, JSON.stringify(nonGreetingHigh.body));

    before = sends;
    const mixedCode = await request(
      'router/high-ko',
      'React 리액트 컴포넌트를 만들어줘',
      'req-ko-mixed-code',
    );
    assert.equal(mixedCode.status, 200, JSON.stringify(mixedCode.body));
    before = sends;
    const incompleteLanguages = await request(
      'router/high-ko-only',
      'React 리액트 컴포넌트를 만들어줘',
      'req-ko-only-mixed',
    );
    assert.equal(incompleteLanguages.status, 403, JSON.stringify(incompleteLanguages.body));
    assert.equal(sends, before);

    before = sends;
    const reasoningLow = await request('router/low-ko', 'Explain this', 'req-reasoning-low', {
      reasoning_effort: 'high',
    });
    assert.equal(reasoningLow.status, 403, JSON.stringify(reasoningLow.body));
    assert.equal(sends, before);
    const reasoningHigh = await request('router/high-both', 'Explain this', 'req-reasoning-high', {
      reasoning_effort: 'high',
    });
    assert.equal(reasoningHigh.status, 200, JSON.stringify(reasoningHigh.body));

    before = sends;
    const wrongTask = await request(
      'router/high-no-code',
      'Write a Python function that sorts numbers',
      'req-wrong-task',
    );
    assert.equal(wrongTask.status, 403, JSON.stringify(wrongTask.body));
    assert.equal(sends, before);

    const expired = await request('router/low-ko', '안녕하세요', 'req-expired-seed', {}, [
      qualitySeed('org/low-ko', { expiresAtMs: 500 }),
    ]);
    assert.equal(expired.status, 403, JSON.stringify(expired.body));
    const conflicting = await request('router/low-ko', '안녕하세요', 'req-conflicting-seed', {}, [
      qualitySeed('org/low-ko'),
      qualitySeed('org/low-ko', { revision: 'rev-2' }),
    ]);
    assert.equal(conflicting.status, 403, JSON.stringify(conflicting.body));

    before = sends;
    contacted.length = 0;
    const google = await request('router/gemini', '안녕하세요', 'req-google-paid');
    assert.equal(google.status, 200, JSON.stringify(google.body));
    assert.equal(sends, before + 1);
    assert.deepEqual(contacted, ['gemini-3.8-flash']);
  } finally {
    await f.close();
  }
});

test('enabled enforcement ranks lower price ahead of higher price with identical priority, tier, and rolling evidence', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'price-low', upstreamModelId: 'org/price-low' },
      { id: 'price-high', upstreamModelId: 'org/price-high' },
    ]);
    for (const upstreamModelId of ['org/price-low', 'org/price-high']) {
      await seedBenchmark(f, { upstreamModelId, task: 'chat', tier: 'high' });
    }
    await seedPrice(f, 'org/price-low', '0.001');
    await seedPrice(f, 'org/price-high', '1000000');
    await writeQualityRouters(f, [
      {
        id: 'router/price',
        strategy: 'priority',
        maxAttempts: 2,
        candidates: [
          { modelId: 'price-high', priority: 0 },
          { modelId: 'price-low', priority: 0 },
        ],
      },
    ]);
    const principal = await f.principal('user:quality-price', ALLOW_ALL);
    const runtime = countingRuntime(f, {
      manifest: [qualitySeed('org/price-low'), qualitySeed('org/price-high')],
      httpsRequest: syntheticUpstream(({ body }) => ({
        status: 200,
        body: completion((JSON.parse(body) as { model: string }).model),
      })),
    });
    const result = await invokeOwned(runtime, principal, 'router/price', 'req-price-tie', [
      { role: 'user', content: 'Explain how queues work' },
    ]);
    assert.equal(result.status, 'invoked');
    assert.equal(result.status === 'invoked' ? result.candidate.id : '', 'price-low');
    const trace = runtime.trace('req-price-tie', true);
    assert.equal(trace?.plannedCandidates[0]?.candidateId, 'price-low');
  } finally {
    await f.close();
  }
});

test('Korean React timeout excludes allam-2-7b from options, reservation, and sends while a verified high alternate runs', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'primary', upstreamModelId: 'org/qwen4-35b-a3b', timeoutMs: 500 },
      { id: 'weak-allam', upstreamModelId: 'allam-2-7b' },
      { id: 'strong', upstreamModelId: 'org/strong-ko' },
    ]);
    for (const [upstreamModelId, task, tier] of [
      ['org/qwen4-35b-a3b', 'code', 'high'],
      ['allam-2-7b', 'code', 'high'],
      ['org/strong-ko', 'code', 'high'],
      ['org/strong-ko', 'chat', 'high'],
    ] as const)
      await seedBenchmark(f, { upstreamModelId, task, tier });
    await writeQualityRouters(f, [
      {
        id: 'router/korean',
        strategy: 'jev',
        maxAttempts: 3,
        candidates: [
          { modelId: 'primary', priority: 0 },
          { modelId: 'weak-allam', priority: 0 },
          { modelId: 'strong', priority: 0 },
        ],
      },
      {
        id: 'router/allam-only',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'weak-allam', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:korean-core', ALLOW_ALL);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limit-v1','USD',60000,100,100,9000000000,false)",
      [principal.id],
    );
    const manifest = [
      qualitySeed('org/qwen4-35b-a3b'),
      qualitySeed('allam-2-7b'),
      qualitySeed('org/strong-ko'),
    ];
    const contacted: string[] = [];
    let jevCandidateIds: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://configured.synthetic.test',
      decide: async ({ candidates }) => {
        jevCandidateIds = candidates.map((candidate) => candidate.id);
        return { outcome: 'error', choice: null, fallbackStrategy: 'priority' };
      },
    };
    const runtime = countingRuntime(f, {
      manifest,
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        if (model === 'claude/org/qwen4-35b-a3b') return { hang: true };
        return { status: 200, body: completion(model) };
      }),
    });
    const result = await invokeOwned(runtime, principal, 'router/korean', 'req-korean-timeout', [
      { role: 'user', content: 'React 리액트 컴포넌트를 만들어줘' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    assert.equal(result.status === 'invoked' ? result.candidate.id : '', 'strong');
    assert.deepEqual(contacted, ['claude/org/qwen4-35b-a3b', 'claude/org/strong-ko']);
    assert.equal(jevCandidateIds.includes('weak-allam'), false);
    assert.deepEqual([...jevCandidateIds].sort(), ['primary', 'strong']);
    const reserved = await f.connection.query(
      'SELECT candidate_id FROM routing_reservation_attempts WHERE request_id=$1 ORDER BY candidate_id',
      ['req-korean-timeout'],
    );
    assert.deepEqual(
      reserved.rows.map((row) => (row as { candidate_id: string }).candidate_id),
      ['primary', 'strong'],
    );
    const trace = runtime.trace('req-korean-timeout', true);
    assert.equal(trace?.attempts[0]?.candidateId, 'primary');
    assert.equal(trace?.attempts[0]?.errorClass, 'timeout');
    assert.ok(
      trace?.excluded.some(
        (entry) => entry.candidateId === 'weak-allam' && entry.reason === 'capability',
      ),
    );
    const auditStarted = await f.connection.query(
      "SELECT details FROM gateway_audit_events WHERE kind='owned-selection-started' AND request_id=$1",
      ['req-korean-timeout'],
    );
    assert.deepEqual(
      (auditStarted.rows[0] as { details: { candidateIds: string[] } }).details.candidateIds,
      ['primary', 'strong'],
    );

    contacted.length = 0;
    const emptyPool = await runtime.playground(
      principal,
      {
        model: 'router/allam-only',
        messages: [{ role: 'user', content: 'React 리액트 컴포넌트를 만들어줘' }],
      },
      new AbortController().signal,
      'req-allam-only',
    );
    assert.equal(emptyPool.status, 403, JSON.stringify(emptyPool.body));
    assert.equal((emptyPool.body as { error: { code: string } }).error.code, 'no_eligible_model');
    assert.deepEqual(contacted, []);
  } finally {
    await f.close();
  }
});

test('active reviewed exclusion veto blocks allam-2-7b on easy prompts with a positive high ko benchmark while another groq model runs', async () => {
  const f = await selfServiceFixture();
  try {
    const verifiedAtMs = 1_798_710_120_000;
    const expiresAtMs = 1_814_262_120_000;
    const activeNowMs = verifiedAtMs + 1_000;
    await f.addAccount({
      accountId: 'one',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        {
          id: 'weak-allam',
          accountId: 'one',
          upstreamModelId: 'allam-2-7b',
          basePath: '/openai/v1',
        },
        {
          id: 'control-groq',
          accountId: 'one',
          upstreamModelId: 'openai/gpt-4o-mini',
          basePath: '/openai/v1',
        },
      ],
    });
    for (const upstreamModelId of ['allam-2-7b', 'openai/gpt-4o-mini']) {
      await f.connection.query(
        `INSERT INTO self_service_jev_benchmarks(
           account_id, canonical_origin, base_path, upstream_model_id,
           source_id, revision, task, tier, reviewed_at_ms, expires_at_ms)
         VALUES ('one', 'https://api.groq.com', '/openai/v1', $1,
           'bench-test', 'bench-rev-1', 'chat', 'high', $2, $3)`,
        [upstreamModelId, verifiedAtMs + 500, expiresAtMs],
      );
    }
    await writeQualityRouters(f, [
      {
        id: 'router/allam-veto',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'weak-allam', priority: 0 }],
      },
      {
        id: 'router/groq-control',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'control-groq', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:reviewed-exclusion', ALLOW_ALL);
    const contacted: string[] = [];
    const seedFor = (upstreamModelId: string) => ({
      canonicalOrigin: 'https://api.groq.com',
      basePath: '/openai/v1',
      upstreamModelId,
      revision: 'rev-1',
      supportedLanguages: ['en', 'ko'],
      verifiedAtMs,
      expiresAtMs,
      sourceRef: 'reviewed-quality-test',
    });
    const runtime = countingRuntime(f, {
      now: () => activeNowMs,
      manifest: [seedFor('allam-2-7b'), seedFor('openai/gpt-4o-mini')],
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        return { status: 200, body: completion(model) };
      }),
    });
    const denied = await runtime.playground(
      principal,
      {
        model: 'router/allam-veto',
        messages: [{ role: 'user', content: '2+2' }],
      },
      new AbortController().signal,
      'req-allam-veto',
    );
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(
      (denied.body as { error?: { code?: string } }).error?.code,
      'no_eligible_model',
      JSON.stringify(denied.body),
    );
    assert.deepEqual(contacted, []);
    const control = await runtime.playground(
      principal,
      {
        model: 'router/groq-control',
        messages: [{ role: 'user', content: '2+2' }],
      },
      new AbortController().signal,
      'req-groq-control',
    );
    assert.equal(control.status, 200, JSON.stringify(control.body));
    assert.deepEqual(contacted, ['openai/gpt-4o-mini']);
  } finally {
    await f.close();
  }
});

test('default reviewed exclusion veto blocks allam-2-7b with enforcement disabled across fallback and Jev while other bindings run', async () => {
  const f = await selfServiceFixture();
  try {
    const verifiedAtMs = 1_798_710_120_000;
    const activeNowMs = verifiedAtMs + 1_000;
    await f.addAccount({
      accountId: 'groq-one',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
    });
    await f.addAccount({ accountId: 'cerebras-one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        {
          id: 'weak-allam',
          accountId: 'groq-one',
          upstreamModelId: 'allam-2-7b',
          basePath: '/openai/v1',
        },
        {
          id: 'control-groq',
          accountId: 'groq-one',
          upstreamModelId: 'openai/gpt-4o-mini',
          basePath: '/openai/v1',
        },
        {
          id: 'control-cerebras',
          accountId: 'cerebras-one',
          upstreamModelId: 'gpt-4o',
          basePath: '/v1',
        },
        {
          id: 'other-origin-allam',
          accountId: 'cerebras-one',
          upstreamModelId: 'allam-2-7b',
          basePath: '/openai/v1',
        },
        {
          id: 'other-basepath-allam',
          accountId: 'groq-one',
          upstreamModelId: 'allam-2-7b',
          basePath: '/v1',
        },
      ],
    });
    await writeQualityRouters(f, [
      {
        id: 'router/fallback-veto',
        strategy: 'priority',
        maxAttempts: 2,
        candidates: [
          { modelId: 'weak-allam', priority: 0 },
          { modelId: 'control-cerebras', priority: 1 },
        ],
      },
      {
        id: 'router/jev-veto',
        strategy: 'jev',
        maxAttempts: 2,
        candidates: [
          { modelId: 'weak-allam', priority: 0 },
          { modelId: 'control-groq', priority: 0 },
          { modelId: 'control-cerebras', priority: 0 },
        ],
      },
      {
        id: 'router/other-origin',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'other-origin-allam', priority: 0 }],
      },
      {
        id: 'router/other-basepath',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'other-basepath-allam', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:veto-default', ALLOW_ALL);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limit-v1','USD',60000,100,100,9000000000000,false)",
      [principal.id],
    );
    const contacted: string[] = [];
    let jevCandidateIds: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://configured.synthetic.test',
      decide: async ({ candidates }) => {
        jevCandidateIds = candidates.map((candidate) => candidate.id);
        return { outcome: 'selected', choice: 'control-cerebras', fallbackStrategy: 'priority' };
      },
    };
    // Omitted routingQualityEnforcementEnabled and omitted reviewedRoutingExclusions use defaults.
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => activeNowMs,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        return { status: 200, body: completion(model) };
      }),
    });

    const fallback = await invokeOwned(
      runtime,
      principal,
      'router/fallback-veto',
      'req-veto-fallback',
      [{ role: 'user', content: 'Explain how queues work' }],
    );
    assert.equal(fallback.status, 'invoked', JSON.stringify(fallback));
    assert.equal(fallback.status === 'invoked' ? fallback.candidate.id : '', 'control-cerebras');
    assert.deepEqual(contacted, ['gpt-4o']);
    const fallbackReserved = await f.connection.query(
      'SELECT candidate_id FROM routing_reservation_attempts WHERE request_id=$1 ORDER BY candidate_id',
      ['req-veto-fallback'],
    );
    assert.deepEqual(
      fallbackReserved.rows.map((row) => (row as { candidate_id: string }).candidate_id),
      ['control-cerebras'],
    );
    const fallbackLiabilities = await f.connection.query(
      'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1 ORDER BY model_id',
      ['req-veto-fallback'],
    );
    assert.deepEqual(
      fallbackLiabilities.rows.map((row) => (row as { model_id: string }).model_id),
      ['control-cerebras'],
    );

    contacted.length = 0;
    jevCandidateIds = [];
    const jevResult = await invokeOwned(runtime, principal, 'router/jev-veto', 'req-veto-jev', [
      { role: 'user', content: 'Explain how queues work' },
    ]);
    assert.equal(jevResult.status, 'invoked', JSON.stringify(jevResult));
    assert.equal(jevResult.status === 'invoked' ? jevResult.candidate.id : '', 'control-cerebras');
    assert.deepEqual([...jevCandidateIds].sort(), ['control-cerebras', 'control-groq']);
    assert.deepEqual(contacted, ['gpt-4o']);
    const jevReserved = await f.connection.query(
      'SELECT candidate_id FROM routing_reservation_attempts WHERE request_id=$1 ORDER BY candidate_id',
      ['req-veto-jev'],
    );
    assert.deepEqual(
      jevReserved.rows.map((row) => (row as { candidate_id: string }).candidate_id),
      ['control-cerebras', 'control-groq'],
    );
    const jevLiabilities = await f.connection.query(
      'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1 ORDER BY model_id',
      ['req-veto-jev'],
    );
    assert.deepEqual(
      jevLiabilities.rows.map((row) => (row as { model_id: string }).model_id),
      ['control-cerebras'],
    );

    contacted.length = 0;
    for (const [routerId, requestId] of [
      ['router/other-origin', 'req-veto-other-origin'],
      ['router/other-basepath', 'req-veto-other-basepath'],
    ] as const) {
      const result = await invokeOwned(runtime, principal, routerId, requestId, [
        { role: 'user', content: 'Hello' },
      ]);
      assert.equal(result.status, 'invoked', `${routerId}: ${JSON.stringify(result)}`);
      assert.equal(
        result.status === 'invoked' ? result.candidate.id : '',
        routerId === 'router/other-origin' ? 'other-origin-allam' : 'other-basepath-allam',
      );
    }
    assert.deepEqual(contacted, ['allam-2-7b', 'allam-2-7b']);

    // Explicit empty injection disables the default catalog only where explicitly requested.
    const overrideSends: string[] = [];
    const overrideRuntime = countingRuntime(f, {
      enabled: false,
      exclusions: [],
      now: () => activeNowMs,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        overrideSends.push(model);
        return { status: 200, body: completion(model) };
      }),
    });
    const override = await invokeOwned(
      overrideRuntime,
      principal,
      'router/fallback-veto',
      'req-veto-override',
      [{ role: 'user', content: 'Hello' }],
    );
    assert.equal(override.status, 'invoked', JSON.stringify(override));
    assert.equal(override.status === 'invoked' ? override.candidate.id : '', 'weak-allam');
    assert.deepEqual(overrideSends, ['allam-2-7b']);
    assert.equal(REVIEWED_ROUTING_EXCLUSIONS.length, 1);
  } finally {
    await f.close();
  }
});

test('only vetoed binding returns 403 no_eligible_model without leakage or reservation lookups while IAM Deny stays forbidden', async () => {
  const f = await selfServiceFixture();
  try {
    const verifiedAtMs = 1_798_710_120_000;
    const activeNowMs = verifiedAtMs + 1_000;
    await f.addAccount({
      accountId: 'groq-one',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        {
          id: 'weak-allam',
          accountId: 'groq-one',
          upstreamModelId: 'allam-2-7b',
          basePath: '/openai/v1',
        },
      ],
    });
    await writeQualityRouters(f, [
      {
        id: 'router/allam-only',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'weak-allam', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:veto-only', ALLOW_ALL);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limit-v1','USD',60000,100,100,9000000000000,false)",
      [principal.id],
    );
    const contacted: string[] = [];
    const counted = countingConnection(f.connection);
    const runtime = countingRuntime(f, {
      connection: counted.connection as never,
      enabled: false,
      now: () => activeNowMs,
      httpsRequest: syntheticUpstream(({ body }) => {
        contacted.push((JSON.parse(body) as { model: string }).model);
        return { status: 200, body: completion('allam-2-7b') };
      }),
    });
    const denied = await runtime.playground(
      principal,
      { model: 'router/allam-only', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-veto-only',
    );
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(
      (denied.body as { error?: { code?: string } }).error?.code,
      'no_eligible_model',
      JSON.stringify(denied.body),
    );
    const serialized = JSON.stringify(denied.body);
    for (const leaked of [
      'weak-allam',
      'allam-2-7b',
      'language-mismatch',
      'claude/',
      'capability',
      'exclusion',
    ]) {
      assert.equal(serialized.includes(leaked), false, leaked);
    }
    assert.deepEqual(contacted, []);
    for (const statement of counted.statements) {
      assert.doesNotMatch(
        statement,
        /reservation_principals|routing_reservations|INSERT INTO self_service_attempt_liabilities|INSERT INTO usage_records/iu,
        statement,
      );
    }
    const audit = await f.connection.query(
      "SELECT details FROM gateway_audit_events WHERE kind='owned-denied' AND request_id=$1",
      ['req-veto-only'],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(
      (audit.rows[0] as { details: { reason: string } }).details.reason,
      'no-candidates',
    );

    const deniedPrincipal = await f.principal('user:veto-iam-denied', [
      ...ALLOW_ALL,
      {
        effect: 'Deny' as const,
        actions: ['llm:InvokeModel'],
        resources: ['model:weak-allam'],
      },
    ]);
    const forbidden = await runtime.playground(
      deniedPrincipal,
      { model: 'router/allam-only', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-veto-iam-denied',
    );
    assert.equal(forbidden.status, 403, JSON.stringify(forbidden.body));
    assert.equal(
      (forbidden.body as { error?: { code?: string } }).error?.code,
      'forbidden',
      JSON.stringify(forbidden.body),
    );
    assert.deepEqual(contacted, []);
  } finally {
    await f.close();
  }
});

for (const boundary of [
  'policy read',
  'reservation lock',
  'reservation lock fallback',
  'empty reservation lock',
  'attempt lock',
  'shared RPD 1',
  'shared RPD 2',
  'reservation insert',
  'quota lock',
  'reply judgment',
] as const) {
  test(`reviewed veto activates at ${boundary} with quality enforcement off`, async () => {
    const f = await selfServiceFixture();
    try {
      const lockedSelection = boundary.startsWith('reservation lock');
      const fallback = boundary === 'reservation lock fallback';
      const selection = boundary === 'policy read' || lockedSelection;
      const shared = boundary === 'shared RPD 1' || boundary === 'shared RPD 2';
      const judging = shared || boundary === 'reply judgment';
      const mixed = judging || selection;
      const controls = [
        { id: 'control-cerebras', upstreamModelId: 'gpt-4o' },
        ...(selection || shared ? [{ id: 'second-control', upstreamModelId: 'gpt-4o-mini' }] : []),
        ...(lockedSelection ? [{ id: 'third-control', upstreamModelId: 'gpt-4.1' }] : []),
      ];
      await f.addAccount({
        accountId: 'groq-one',
        providerKind: 'groq',
        origin: 'https://api.groq.com',
      });
      await f.addAccount({ accountId: 'cerebras-one' });
      if (shared)
        await f.accounts.write(actor, {
          action: 'update',
          accountId: 'cerebras-one',
          label: 'controls',
          enabled: true,
          quotaUnit: 'RPD',
          quotaLimit: boundary === 'shared RPD 1' ? 1 : 2,
        });
      await f.service.writeModel(actor, {
        action: 'activate',
        allowUnclassified: true,
        models: [
          {
            id: 'weak-allam',
            accountId: 'groq-one',
            upstreamModelId: 'allam-2-7b',
            basePath: '/openai/v1',
          },
          ...controls.map((model) => ({ ...model, accountId: 'cerebras-one', basePath: '/v1' })),
        ],
      });
      await writeQualityRouters(f, [
        {
          id: 'router/boundary',
          strategy: mixed ? 'jev' : 'priority',
          maxAttempts: judging ? controls.length + 1 : 1,
          candidates: [
            { modelId: 'weak-allam', priority: 0 },
            ...(mixed
              ? controls.map(({ id }) => ({ modelId: id, priority: fallback ? 1 : 0 }))
              : []),
          ],
        },
      ]);
      const principal = await f.principal('user:veto-admission', LLM_ONLY);
      await f.connection.query(
        "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limit-v1','USD',60000,100,100,9000000000000,false)",
        [principal.id],
      );
      const verifiedAtMs = 1_798_710_120_000;
      let time = verifiedAtMs - 1;
      const calls: string[] = [];
      const options: string[] = [];
      const retry = boundary === 'shared RPD 2';
      const runtime = countingRuntime(f, {
        enabled: false,
        now: () => time,
        connection: {
          query: async (sql, params) => {
            const result = await f.connection.query(sql, params);
            if (
              boundary === 'policy read' &&
              sql.includes('SELECT version FROM reservation_principals')
            )
              time = verifiedAtMs;
            return result;
          },
          transaction: (callback) =>
            f.connection.transaction((tx) => {
              let quotaLocked = false;
              return callback({
                ...tx,
                query: async (sql, params) => {
                  const result = await tx.query(sql, params);
                  if (sql.includes('pg_advisory_xact_lock(hashtextextended($1, 1211))'))
                    quotaLocked = true;
                  if (
                    sql.includes('FROM reservation_principals') &&
                    sql.includes('FOR UPDATE') &&
                    ((boundary === 'attempt lock' && quotaLocked) ||
                      lockedSelection ||
                      boundary === 'empty reservation lock')
                  )
                    time = verifiedAtMs;
                  if (
                    (boundary === 'reservation insert' &&
                      sql.includes('INSERT INTO routing_reservations(')) ||
                    (boundary === 'quota lock' &&
                      sql.includes('pg_advisory_xact_lock(hashtextextended($1, 1211))'))
                  )
                    time = verifiedAtMs;
                  return result;
                },
              });
            }),
        },
        allowSemanticNonAnswerRetry: true,
        jevChoice: {
          origin: 'https://configured.synthetic.test',
          decide: async ({ candidates }) => {
            options.push(...candidates.map((c) => c.id));
            if (fallback) return { outcome: 'error', choice: null, fallbackStrategy: 'priority' };
            return {
              outcome: 'selected',
              choice:
                selection && candidates.some((c) => c.id === 'weak-allam')
                  ? 'weak-allam'
                  : 'control-cerebras',
              fallbackStrategy: 'priority',
            };
          },
          judgeReply: async () => {
            if (judging) time = verifiedAtMs;
            return {
              outcome: 'service_error_only',
              selectedProbability: 0.96,
              margin: 0.94,
              minProbability: 0.9,
              minMargin: 0.8,
            };
          },
        },
        httpsRequest: syntheticUpstream(({ body }) => {
          const { model } = JSON.parse(body);
          calls.push(model);
          const reply = JSON.parse(completion(model));
          if (judging && model === 'gpt-4o') {
            delete reply.usage;
            reply.choices[0].message.content = 'Service unavailable.';
          }
          return { status: 200, body: JSON.stringify(reply) };
        }),
      });
      const id = 'req-boundary';
      const result = await runtime.playground(
        principal,
        {
          model: 'router/boundary',
          messages: [{ role: 'user', content: 'Hello' }],
        },
        new AbortController().signal,
        id,
      );
      assert.equal(time, verifiedAtMs);
      const liabilities = await f.connection.query(
        'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1 ORDER BY attempt_id',
        [id],
      );
      assert.deepEqual(
        liabilities.rows,
        mixed
          ? [{ model_id: 'control-cerebras' }, ...(retry ? [{ model_id: 'second-control' }] : [])]
          : [],
      );
      assert.deepEqual(calls, mixed ? ['gpt-4o', ...(retry ? ['gpt-4o-mini'] : [])] : []);
      if (selection) {
        const reserved = await f.connection.query(
          'SELECT candidate_id FROM routing_reservation_attempts WHERE request_id=$1 ORDER BY candidate_id',
          [id],
        );
        assert.deepEqual(
          reserved.rows,
          controls.map(({ id }) => ({ candidate_id: id })),
        );
        assert.deepEqual(
          runtime.trace(id, true)?.plannedCandidates.map((c) => c.candidateId),
          ['control-cerebras'],
        );
        assert.deepEqual(
          options.sort(),
          controls.map(({ id }) => id),
        );
      }
      if (mixed) {
        assert.equal(result.status, 200, JSON.stringify(result.body));
        const usage = await f.connection.query(
          "SELECT record->>'outcome' AS outcome FROM usage_records WHERE request_id=$1 ORDER BY attempt_id",
          [id],
        );
        assert.deepEqual(usage.rows, [
          ...(retry ? [{ outcome: 'failed' }] : []),
          { outcome: 'succeeded' },
        ]);
        if (judging)
          assert.equal(runtime.trace(id, true)?.attempts[0]?.jevJudgment?.retryTriggered, retry);
      } else {
        assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.equal((result.body as { error: { code: string } }).error.code, 'no_eligible_model');
        assert.doesNotMatch(JSON.stringify(result.body), /weak-allam|allam-2-7b|"trace"/u);
        const slots = await f.connection.query(
          'SELECT attempt_id,started_at_ms FROM routing_reservation_attempts WHERE request_id=$1',
          [id],
        );
        if (boundary === 'empty reservation lock') assert.deepEqual(slots.rows, []);
        else {
          assert.deepEqual(slots.rows, [{ attempt_id: null, started_at_ms: null }]);
          assert.equal(runtime.trace(id, true)?.attempts[0]?.status, 'skipped');
        }
        assert.equal(runtime.trace(id, false), undefined);
        const audit = await f.connection.query(
          "SELECT details->>'reason' AS reason FROM gateway_audit_events WHERE request_id=$1 AND kind='owned-denied'",
          [id],
        );
        assert.deepEqual(audit.rows, [{ reason: 'no-candidates' }]);
      }
    } finally {
      await f.close();
    }
  });
}

test('admission rechecks reviewed exclusions across verifiedAtMs and expiresAtMs boundaries before liability or send', async () => {
  const f = await selfServiceFixture();
  try {
    const verifiedAtMs = 1_798_710_120_000;
    const expiresAtMs = 1_814_262_120_000;
    await f.addAccount({
      accountId: 'groq-one',
      providerKind: 'groq',
      origin: 'https://api.groq.com',
    });
    await f.addAccount({ accountId: 'cerebras-one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        {
          id: 'weak-allam',
          accountId: 'groq-one',
          upstreamModelId: 'allam-2-7b',
          basePath: '/openai/v1',
        },
        {
          id: 'control-cerebras',
          accountId: 'cerebras-one',
          upstreamModelId: 'gpt-4o',
          basePath: '/v1',
        },
      ],
    });
    await writeQualityRouters(f, [
      {
        id: 'router/allam-admission',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'weak-allam', priority: 0 }],
      },
      {
        id: 'router/midflight',
        strategy: 'jev',
        maxAttempts: 2,
        candidates: [
          { modelId: 'weak-allam', priority: 0 },
          { modelId: 'control-cerebras', priority: 0 },
        ],
      },
    ]);
    const principal = await f.principal('user:veto-admission', LLM_ONLY);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limit-v1','USD',60000,100,100,9000000000000,false)",
      [principal.id],
    );
    let currentTime = verifiedAtMs - 1;
    const contacted: string[] = [];
    const jevCandidateIds: string[] = [];
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => currentTime,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice: {
        origin: 'https://configured.synthetic.test',
        decide: async ({ candidates }) => {
          for (const candidate of candidates) jevCandidateIds.push(candidate.id);
          currentTime = verifiedAtMs;
          return { outcome: 'selected', choice: 'weak-allam', fallbackStrategy: 'priority' };
        },
      },
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        return { status: 200, body: completion(model) };
      }),
    });

    const route = await runtime.resolveRoute('router/allam-admission', principal);
    assert.ok(route);
    currentTime = verifiedAtMs;
    const denied = await runtime.invokeOwned({
      route,
      principal,
      requestId: 'req-admission-active',
      request: { model: 'router/allam-admission', messages: [{ role: 'user', content: 'Hello' }] },
      signal: new AbortController().signal,
    });
    assert.equal(denied.status, 'denied', JSON.stringify(denied));
    assert.equal(denied.status === 'denied' ? denied.reason : '', 'no-eligible-model');
    assert.deepEqual(contacted, []);
    const deniedLiabilities = await f.connection.query(
      'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1',
      ['req-admission-active'],
    );
    assert.equal(deniedLiabilities.rows.length, 0);
    const deniedReservations = await f.connection.query(
      'SELECT candidate_id FROM routing_reservation_attempts WHERE request_id=$1',
      ['req-admission-active'],
    );
    assert.equal(deniedReservations.rows.length, 0);

    const routeAtActive = await runtime.resolveRoute('router/allam-admission', principal);
    assert.ok(routeAtActive);
    currentTime = expiresAtMs;
    const expired = await runtime.invokeOwned({
      route: routeAtActive,
      principal,
      requestId: 'req-admission-expired',
      request: { model: 'router/allam-admission', messages: [{ role: 'user', content: 'Hello' }] },
      signal: new AbortController().signal,
    });
    assert.equal(expired.status, 'invoked', JSON.stringify(expired));
    assert.equal(expired.status === 'invoked' ? expired.candidate.id : '', 'weak-allam');
    assert.deepEqual(contacted, ['allam-2-7b']);

    contacted.length = 0;
    currentTime = verifiedAtMs - 1;
    const midflight = await invokeOwned(
      runtime,
      principal,
      'router/midflight',
      'req-midflight-veto',
      [{ role: 'user', content: 'Hello' }],
    );
    assert.equal(midflight.status, 'invoked', JSON.stringify(midflight));
    assert.equal(midflight.status === 'invoked' ? midflight.candidate.id : '', 'control-cerebras');
    assert.deepEqual([...jevCandidateIds].sort(), ['control-cerebras', 'weak-allam']);
    assert.deepEqual(contacted, ['gpt-4o']);
    const midflightLiabilities = await f.connection.query(
      'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1 ORDER BY model_id',
      ['req-midflight-veto'],
    );
    assert.deepEqual(
      midflightLiabilities.rows.map((row) => (row as { model_id: string }).model_id),
      ['control-cerebras'],
    );
  } finally {
    await f.close();
  }
});

test('reviewed vision allowlist covers Google synthesized text-only and NVIDIA metadata gaps with expiry, denial precedence, and attempt rechecks', async () => {
  const f = await selfServiceFixture();
  try {
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const setMetadata = async (
      accountId: string,
      upstreamModelId: string,
      classification: {
        readonly modality: string;
        readonly source: 'provider' | 'heuristic' | 'unknown';
        readonly input: readonly string[];
        readonly output: readonly string[];
      },
    ) =>
      f.connection.query(
        `INSERT INTO self_service_model_metadata(
           account_id, upstream_model_id, primary_modality, sub_modality,
           input_modalities, output_modalities, supported_endpoints,
           classification_source, observed_at_ms)
         VALUES ($1, $2, $3, NULL, $4::jsonb, $5::jsonb,
                 '["/v1/chat/completions"]'::jsonb, $6, 1000)
         ON CONFLICT (account_id, upstream_model_id) DO UPDATE SET
           primary_modality = EXCLUDED.primary_modality,
           input_modalities = EXCLUDED.input_modalities,
           output_modalities = EXCLUDED.output_modalities,
           classification_source = EXCLUDED.classification_source`,
        [
          accountId,
          upstreamModelId,
          classification.modality,
          JSON.stringify(classification.input),
          JSON.stringify(classification.output),
          classification.source,
        ],
      );
    await f.addAccount({
      accountId: 'google-one',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'synthetic-google-secret',
    });
    await f.addAccount({
      accountId: 'nvidia-one',
      providerKind: 'nvidia',
      origin: 'https://integrate.api.nvidia.com',
      credential: 'synthetic-nvidia-secret',
    });
    const googleModel = 'gemini-3.8-flash';
    const nvidiaModel = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
    const deniedModel = 'minimaxai/minimax-m3.1-flash';
    let observedAt = 1000;
    const discoveryModels = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => ++observedAt,
    });
    const discoverGoogle = async (inputs?: string[]) => {
      const runtime = createSelfServiceRuntime({
        connection: f.connection,
        models: discoveryModels,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(() => ({
          status: 200,
          body: JSON.stringify({
            models: [
              {
                name: `models/${googleModel}`,
                supportedGenerationMethods: ['generateContent'],
                input_modalities: inputs,
              },
            ],
          }),
        })),
      });
      const result = await runtime.discover('google-one');
      assert.equal(result.data[0]?.id, googleModel);
    };
    await discoverGoogle();
    await setMetadata('nvidia-one', nvidiaModel, {
      modality: 'chat',
      source: 'heuristic',
      input: ['text'],
      output: ['text'],
    });
    await setMetadata('nvidia-one', deniedModel, {
      modality: 'chat',
      source: 'provider',
      input: ['text'],
      output: ['text'],
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: false,
      models: [
        { id: 'google-g', accountId: 'google-one', upstreamModelId: googleModel, basePath: '/v1' },
        { id: 'nvidia-n', accountId: 'nvidia-one', upstreamModelId: nvidiaModel, basePath: '/v1' },
        {
          id: 'nvidia-denied',
          accountId: 'nvidia-one',
          upstreamModelId: deniedModel,
          basePath: '/v1',
        },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/google-vision',
          strategy: 'priority',
          maxAttempts: 1,
          totalTimeoutMs: 5000,
          candidates: [{ modelId: 'google-g', priority: 0, weight: 1 }],
        },
        {
          id: 'router/nvidia-vision',
          strategy: 'priority',
          maxAttempts: 1,
          totalTimeoutMs: 5000,
          candidates: [{ modelId: 'nvidia-n', priority: 0, weight: 1 }],
        },
        {
          id: 'router/denied-vision',
          strategy: 'priority',
          maxAttempts: 1,
          totalTimeoutMs: 5000,
          candidates: [{ modelId: 'nvidia-denied', priority: 0, weight: 1 }],
        },
        {
          id: 'router/fallback-vision',
          strategy: 'priority',
          maxAttempts: 2,
          totalTimeoutMs: 5000,
          candidates: [
            { modelId: 'nvidia-n', priority: 0, weight: 1 },
            { modelId: 'google-g', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:reviewed-vision', ALLOW_ALL);
    const imageRequest = (routerId: string) => ({
      model: routerId,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe the image' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
      ],
    });
    let contacted: string[] = [];
    const runtimeFor = (nowMs: number, duringDns?: () => Promise<void>) =>
      createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => nowMs,
        resolveHost: async () => {
          await duringDns?.();
          return [{ address: '8.8.8.8', family: 4 }];
        },
        httpsRequest: syntheticUpstream(async ({ options, body }) => {
          const path = String(options.path);
          if (path.includes(':generateContent')) {
            const model = /\/models\/([^:]+):generateContent/u.exec(path)?.[1] ?? 'unknown';
            contacted.push(model);
            return {
              status: 200,
              body: JSON.stringify({
                candidates: [
                  {
                    content: { role: 'model', parts: [{ text: 'Answer gemini' }] },
                    finishReason: 'STOP',
                  },
                ],
                usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
              }),
            };
          }
          const model = (JSON.parse(body) as { model: string }).model;
          contacted.push(model);
          return { status: 200, body: completion(model) };
        }),
      });

    contacted = [];
    const googleResult = await runtimeFor(1000).playground(
      principal,
      imageRequest('router/google-vision'),
      new AbortController().signal,
      'req-reviewed-google',
    );
    assert.equal(googleResult.status, 200, JSON.stringify(googleResult.body));
    assert.deepEqual(contacted, [googleModel]);

    contacted = [];
    const nvidiaResult = await runtimeFor(1000).playground(
      principal,
      imageRequest('router/nvidia-vision'),
      new AbortController().signal,
      'req-reviewed-nvidia',
    );
    assert.equal(nvidiaResult.status, 200, JSON.stringify(nvidiaResult.body));
    assert.deepEqual(contacted, [nvidiaModel]);

    // Provider-declared text-only blocks a reviewed entry even when the model is allowlisted.
    contacted = [];
    const deniedResult = await runtimeFor(1000).playground(
      principal,
      imageRequest('router/denied-vision'),
      new AbortController().signal,
      'req-reviewed-denied',
    );
    assert.equal(deniedResult.status, 400, JSON.stringify(deniedResult.body));
    assert.deepEqual(contacted, []);

    // Expiry fails closed at now >= expiresAt.
    const googleEntry = REVIEWED_VISION_CATALOG.find(
      (item) =>
        item.upstreamModelId === googleModel &&
        item.canonicalOrigin === 'https://generativelanguage.googleapis.com',
    );
    assert.ok(googleEntry);
    contacted = [];
    const expiredResult = await runtimeFor(Date.parse(googleEntry.expiresAt)).playground(
      principal,
      imageRequest('router/google-vision'),
      new AbortController().signal,
      'req-reviewed-expired',
    );
    assert.equal(expiredResult.status, 400, JSON.stringify(expiredResult.body));
    assert.deepEqual(contacted, []);

    await setMetadata('nvidia-one', nvidiaModel, {
      modality: 'chat',
      source: 'provider',
      input: ['text', 'image'],
      output: ['text'],
    });
    // Refresh Google after selection but before fallback. Only omission permits the send.
    for (const denied of [false, true]) {
      contacted = [];
      const fallbackRuntime = createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(async ({ options, body }) => {
          if (String(options.path).includes(':generateContent')) {
            contacted.push(googleModel);
          } else {
            contacted.push((JSON.parse(body) as { model: string }).model);
            if (denied) await discoverGoogle(['text']);
          }
          return { status: 503, body: '{"error":"busy"}' };
        }),
      });
      await fallbackRuntime.playground(
        principal,
        imageRequest('router/fallback-vision'),
        new AbortController().signal,
        `req-reviewed-fallback-${denied}`,
      );
      assert.deepEqual(contacted, denied ? [nvidiaModel] : [nvidiaModel, googleModel]);
    }
    contacted = [];
    const explicit = await runtimeFor(1000).playground(
      principal,
      imageRequest('router/google-vision'),
      new AbortController().signal,
      'req-reviewed-google-denied',
    );
    assert.equal(explicit.status, 400);
    assert.deepEqual(contacted, []);

    // A new explicit denial after the attempt gate must still block the pinned send.
    await discoverGoogle();
    let refreshed = false;
    const changed = await runtimeFor(1000, async () => {
      await discoverGoogle(['text']);
      refreshed = true;
    }).playground(
      principal,
      imageRequest('router/google-vision'),
      new AbortController().signal,
      'req-reviewed-google-send',
    );
    assert.equal(refreshed, true);
    assert.notEqual(changed.status, 200);
    assert.deepEqual(contacted, []);
  } finally {
    await f.close();
  }
});

test('fresh negative vision evidence survives rediscovery and inventory synchronization', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const principal = await f.principal('user:vision-refresh', ALLOW_ALL);
    let time = 1;
    let sends = 0;
    const ports = { connection: f.connection, wrappingKeyFile: f.keyFile, now: () => time };
    const a = createSelfServiceModels(ports);
    const b = createSelfServiceModels(ports);
    for (const [providerKind, origin, basePath, id] of [
      ['google', 'https://generativelanguage.googleapis.com', '/v1', 'gemini-3.8-flash'],
      ['nvidia', 'https://integrate.api.nvidia.com', '/v1', 'minimaxai/minimax-m3.1-flash'],
      ['zhipu', 'https://api.z.ai', '/api/paas/v4', 'glm-5.4'],
    ] as const) {
      const google = providerKind === 'google';
      const accountId = `refresh-${providerKind}`;
      const model = `direct-${providerKind}`;
      await f.addAccount({ accountId, providerKind, origin });
      let fetches = 0;
      const runtime = (models: typeof a, fields: Record<string, unknown>) =>
        createSelfServiceRuntime({
          ...ports,
          models,
          resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
          httpsRequest: syntheticUpstream(({ options }) => {
            if (options.method !== 'GET') {
              sends++;
              return { status: 500 };
            }
            fetches++;
            return {
              status: 200,
              body: JSON.stringify(
                google
                  ? {
                      models: [
                        {
                          name: `models/${id}`,
                          supportedGenerationMethods: ['generateContent'],
                          ...fields,
                        },
                      ],
                    }
                  : { data: [{ id, ...fields }] },
              ),
            };
          }),
        });
      const cached = runtime(a, {});
      await cached.discover(accountId);
      await a.writeModel(actor, {
        action: 'activate',
        models: [{ id: model, accountId, upstreamModelId: id, basePath }],
      });
      const blocked = async () => {
        sends = 0;
        const result = await cached.playground(
          principal,
          {
            model,
            messages: [
              {
                role: 'user',
                content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }],
              },
            ],
          },
          new AbortController().signal,
          `req-${providerKind}-${time}`,
        );
        assert.equal(sends, 0);
        assert.equal(result.status, 400, JSON.stringify(result.body));
      };
      if (google)
        await t.test('stale inventory cannot overwrite a newer denial', async () => {
          time = 2;
          await runtime(b, { input_modalities: ['text'] }).discover(accountId, { refresh: true });
          time = 3;
          const saved = await cached.discover(accountId);
          assert.equal(fetches, 2);
          await a.synchronizeModels(actor, accountId, saved.data);
          const stored = await f.connection.query(
            'SELECT input_modalities,observed_at_ms::text AS observed FROM self_service_model_metadata WHERE account_id=$1',
            [accountId],
          );
          assert.deepEqual(stored.rows, [{ input_modalities: ['text'], observed: '2' }]);
          await blocked();
        });
      await t.test(`${providerKind} vision:false prevents a send after refresh`, async () => {
        time++;
        await runtime(b, {
          capabilities: { ...(google ? { chat: true } : {}), vision: false },
        }).discover(accountId, { refresh: true });
        await blocked();
      });
    }
  } finally {
    await f.close();
  }
});

test('125 same-group candidates expose a later-account rolling winner in bounded options and deterministic fallback with winner account credit and attempt cap', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'acct-a' });
    await f.addAccount({ accountId: 'acct-b' });
    const entries = Array.from({ length: 125 }, (_, index) => {
      const id = `m-${String(index).padStart(3, '0')}`;
      return {
        id,
        accountId: index === 124 ? 'acct-b' : 'acct-a',
        upstreamModelId: `vendor/${id}`,
      };
    });
    await writeQualityModels(f, entries);
    const manifest = entries.map((entry) => qualitySeed(entry.upstreamModelId));
    for (const entry of entries) {
      await seedBenchmark(f, {
        accountId: entry.accountId,
        upstreamModelId: entry.upstreamModelId,
        task: 'chat',
        tier: 'high',
      });
    }
    await writeQualityRouters(f, [
      {
        id: 'router/quality-125',
        strategy: 'jev',
        maxAttempts: 2,
        candidates: entries.map((entry) => ({ modelId: entry.id, priority: 0 })),
      },
    ]);
    const principal = await f.principal('user:quality-125', ALLOW_ALL);
    let phase: 'populate' | 'final' = 'populate';
    let capturedOptions: readonly string[] | undefined;
    const delegate = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_input, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { options?: string[] };
        capturedOptions = parsed.options ?? [];
        return new Response('{"error":"busy"}', {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const jevChoice: ManagementJevChoicePort = {
      origin: delegate.origin,
      decide: async (input) =>
        phase === 'populate'
          ? { outcome: 'selected', choice: 'm-124', fallbackStrategy: 'priority' }
          : delegate.decide(input),
    };
    const contacted: string[] = [];
    const runtime = countingRuntime(f, {
      manifest,
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        if (phase === 'final' && model === 'claude/vendor/m-124')
          return { status: 503, body: '{"error":"busy"}' };
        return { status: 200, body: completion(model) };
      }),
    });
    for (let index = 0; index < 3; index++) {
      const result = await invokeOwned(
        runtime,
        principal,
        'router/quality-125',
        `req-125-populate-${index}`,
        [{ role: 'user', content: 'Explain how queues work' }],
      );
      assert.equal(result.status, 'invoked', JSON.stringify(result));
      assert.equal(result.status === 'invoked' ? result.candidate.id : '', 'm-124');
    }
    phase = 'final';
    const beforeFinal = contacted.length;
    const finalResult = await invokeOwned(
      runtime,
      principal,
      'router/quality-125',
      'req-125-final',
      [{ role: 'user', content: 'Explain how queues work' }],
    );
    assert.equal(finalResult.status, 'invoked', JSON.stringify(finalResult));
    assert.equal(finalResult.status === 'invoked' ? finalResult.candidate.id : '', 'm-000');
    assert.deepEqual(contacted.slice(beforeFinal), ['claude/vendor/m-124', 'claude/vendor/m-000']);
    assert.ok(capturedOptions, 'bounded options captured');
    assert.deepEqual(capturedOptions, [...'ABCDEF']);
    assert.ok(capturedOptions.length <= 8, String(capturedOptions.length));
    const trace = runtime.trace('req-125-final', true);
    const traceSelection = trace?.jev?.selection;
    assert.equal(traceSelection?.version, 3);
    assert.deepEqual(traceSelection?.version === 3 ? traceSelection.candidateIds : [], [
      'm-124',
      'm-000',
      'm-001',
      'm-002',
      'm-003',
      'm-004',
    ]);
    assert.deepEqual(
      traceSelection?.version === 3 ? traceSelection.optionIds : [],
      capturedOptions,
    );
    assert.equal(
      traceSelection?.version === 3 ? traceSelection.options[0]?.candidateId : '',
      'm-124',
    );
    assert.equal(
      traceSelection?.version === 3 ? traceSelection.options[1]?.candidateId : '',
      'm-000',
    );
    assert.equal(trace?.jev?.selectionOptions?.optionIds.length, 6);
    assert.equal(trace?.maxAttempts, 2);
    assert.deepEqual(
      trace?.attempts.map((attempt) => [attempt.candidateId, attempt.providerId]),
      [
        ['m-124', 'acct-b'],
        ['m-000', 'acct-a'],
      ],
    );
    const usage = await f.connection.query(
      `SELECT record->>'selectedCandidateId' AS candidate,
              record->>'actualInferenceProviderId' AS provider
       FROM usage_records WHERE request_id=$1
       ORDER BY (record->>'attemptNumber')::int`,
      ['req-125-final'],
    );
    assert.deepEqual(usage.rows, [
      { candidate: 'm-124', provider: 'acct-b' },
      { candidate: 'm-000', provider: 'acct-a' },
    ]);
  } finally {
    await f.close();
  }
});

test('rolling quarantine enforces 0/4, 0/5, 1/5, 1/6 boundaries with expiry and revision isolation', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'flaky-zero', upstreamModelId: 'org/flaky-zero' },
      { id: 'flaky-one', upstreamModelId: 'org/flaky-one' },
    ]);
    for (const upstreamModelId of ['org/flaky-zero', 'org/flaky-one'])
      await seedBenchmark(f, { upstreamModelId, task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/flaky-zero',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'flaky-zero', priority: 0 }],
      },
      {
        id: 'router/flaky-one',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'flaky-one', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:quality-quarantine', ALLOW_ALL);
    let time = QUALITY_NOW;
    let mode: 'ok' | 'fail' = 'fail';
    let sends = 0;
    const runtime = countingRuntime(f, {
      now: () => time,
      manifest: [qualitySeed('org/flaky-zero'), qualitySeed('org/flaky-one')],
      httpsRequest: syntheticUpstream(({ body }) => {
        sends++;
        const model = (JSON.parse(body) as { model: string }).model;
        return mode === 'ok'
          ? { status: 200, body: completion(model) }
          : { status: 200, body: '{}' };
      }),
    });
    const send = (routerId: string, requestId: string) =>
      invokeOwned(runtime, principal, routerId, requestId, [
        { role: 'user', content: 'Explain how queues work' },
      ]);

    for (let index = 0; index < 4; index++) {
      const result = await send('router/flaky-zero', `req-flaky0-${index}`);
      assert.equal(result.status, 'failed', JSON.stringify(result));
    }
    assert.equal(sends, 4);
    const fourthAllowed = await send('router/flaky-zero', 'req-flaky0-5');
    assert.equal(fourthAllowed.status, 'failed', JSON.stringify(fourthAllowed));
    assert.equal(sends, 5);
    const quarantined = await send('router/flaky-zero', 'req-flaky0-6');
    assert.deepEqual(quarantined, { status: 'denied', reason: 'no-eligible-model' });
    assert.equal(sends, 5);
    const audit = await f.connection.query(
      "SELECT details FROM gateway_audit_events WHERE kind='owned-denied' AND request_id=$1",
      ['req-flaky0-6'],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(
      (audit.rows[0] as { details: { reason: string } }).details.reason,
      'no-candidates',
    );

    time += 300_001;
    mode = 'ok';
    const afterExpiry = await send('router/flaky-zero', 'req-flaky0-expired');
    assert.equal(afterExpiry.status, 'invoked', JSON.stringify(afterExpiry));
    assert.equal(sends, 6);

    mode = 'ok';
    const firstOk = await send('router/flaky-one', 'req-flaky1-0');
    assert.equal(firstOk.status, 'invoked', JSON.stringify(firstOk));
    mode = 'fail';
    for (let index = 1; index <= 4; index++) {
      const result = await send('router/flaky-one', `req-flaky1-${index}`);
      assert.equal(result.status, 'failed', JSON.stringify(result));
    }
    const sendsBeforeAllowed = sends;
    const oneOfFiveAllowed = await send('router/flaky-one', 'req-flaky1-5');
    assert.equal(oneOfFiveAllowed.status, 'failed', JSON.stringify(oneOfFiveAllowed));
    assert.equal(sends, sendsBeforeAllowed + 1);
    const oneOfSixQuarantined = await send('router/flaky-one', 'req-flaky1-6');
    assert.deepEqual(oneOfSixQuarantined, { status: 'denied', reason: 'no-eligible-model' });
    assert.equal(sends, sendsBeforeAllowed + 1);

    await seedBenchmark(f, {
      upstreamModelId: 'org/flaky-one',
      task: 'chat',
      tier: 'high',
      revision: 'bench-rev-2',
    });
    mode = 'ok';
    const afterRevision = await send('router/flaky-one', 'req-flaky1-revision');
    assert.equal(afterRevision.status, 'invoked', JSON.stringify(afterRevision));
    assert.equal(sends, sendsBeforeAllowed + 2);
  } finally {
    await f.close();
  }
});

test('invalid or timed-out Jev decisions cannot restore quality-excluded candidates', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'eligible-a', upstreamModelId: 'org/eligible-a' },
      { id: 'eligible-b', upstreamModelId: 'org/eligible-b' },
      { id: 'excluded-weak', upstreamModelId: 'allam-2-7b' },
    ]);
    for (const upstreamModelId of ['org/eligible-a', 'org/eligible-b', 'allam-2-7b'])
      await seedBenchmark(f, { upstreamModelId, task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/jev-excluded',
        strategy: 'jev',
        maxAttempts: 2,
        candidates: [
          { modelId: 'excluded-weak', priority: 0 },
          { modelId: 'eligible-b', priority: 0 },
          { modelId: 'eligible-a', priority: 0 },
        ],
      },
    ]);
    const principal = await f.principal('user:jev-excluded', ALLOW_ALL);
    let receivedIds: string[] = [];
    let behavior: 'invalid' | 'timeout' = 'invalid';
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://configured.synthetic.test',
      decide: async ({ candidates }) => {
        receivedIds = candidates.map((candidate) => candidate.id);
        if (behavior === 'timeout') throw new Error('synthetic timeout');
        return { outcome: 'selected', choice: 'excluded-weak', fallbackStrategy: 'priority' };
      },
    };
    const contacted: string[] = [];
    const runtime = countingRuntime(f, {
      manifest: [
        qualitySeed('org/eligible-a'),
        qualitySeed('org/eligible-b'),
        qualitySeed('allam-2-7b'),
      ],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        return { status: 200, body: completion(model) };
      }),
    });
    for (const requestId of ['req-jev-invalid', 'req-jev-timeout']) {
      receivedIds = [];
      behavior = requestId === 'req-jev-invalid' ? 'invalid' : 'timeout';
      const result = await invokeOwned(runtime, principal, 'router/jev-excluded', requestId, [
        { role: 'user', content: 'Explain how queues work' },
      ]);
      assert.equal(result.status, 'invoked', JSON.stringify(result));
      assert.equal(result.status === 'invoked' ? result.candidate.id : '', 'eligible-a');
      assert.deepEqual([...receivedIds].sort(), ['eligible-a', 'eligible-b']);
    }
    assert.deepEqual(contacted, ['claude/org/eligible-a', 'claude/org/eligible-a']);
  } finally {
    await f.close();
  }
});

test('client cancellation, overall deadline, and hard quota preserve failure semantics and stay out of rolling counts', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'cancel-target', upstreamModelId: 'org/cancel-target' },
      { id: 'deadline-target', upstreamModelId: 'org/deadline-target' },
      { id: 'quota-target', upstreamModelId: 'org/quota-target' },
    ]);
    for (const upstreamModelId of ['org/cancel-target', 'org/deadline-target', 'org/quota-target'])
      await seedBenchmark(f, { upstreamModelId, task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/cancel',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'cancel-target', priority: 0 }],
      },
      {
        id: 'router/deadline',
        strategy: 'priority',
        maxAttempts: 1,
        totalTimeoutMs: 500,
        candidates: [{ modelId: 'deadline-target', priority: 0 }],
      },
      {
        id: 'router/quota',
        strategy: 'priority',
        maxAttempts: 2,
        candidates: [
          { modelId: 'quota-target', priority: 0 },
          { modelId: 'cancel-target', priority: 1 },
        ],
      },
    ]);
    const principal = await f.principal('user:quality-lifecycle', ALLOW_ALL);
    const manifest = [
      qualitySeed('org/cancel-target'),
      qualitySeed('org/deadline-target'),
      qualitySeed('org/quota-target'),
    ];
    let mode: 'hang' | 'ok' | 'quota' = 'hang';
    const contacted: string[] = [];
    const runtime = countingRuntime(f, {
      manifest,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        if (mode === 'hang') return { hang: true };
        if (mode === 'quota')
          return {
            status: 429,
            body: '{"error":{"code":"insufficient_quota","message":"quota exhausted"}}',
          };
        return { status: 200, body: completion(model) };
      }),
      targetStateStore: createRoutingTargetStateStore({ failureThreshold: 1000 }),
    });

    for (let index = 0; index < 5; index++) {
      const controller = new AbortController();
      const pending = invokeOwned(
        runtime,
        principal,
        'router/cancel',
        `req-cancel-${index}`,
        [{ role: 'user', content: 'Explain how queues work' }],
        {},
        controller.signal,
      );
      setTimeout(() => controller.abort(), 30);
      const result = await pending;
      assert.equal(result.status, 'failed', JSON.stringify(result));
    }
    mode = 'ok';
    const afterCancel = await invokeOwned(runtime, principal, 'router/cancel', 'req-cancel-ok', [
      { role: 'user', content: 'Explain how queues work' },
    ]);
    assert.equal(afterCancel.status, 'invoked', JSON.stringify(afterCancel));

    mode = 'hang';
    for (let index = 0; index < 5; index++) {
      const result = await invokeOwned(
        runtime,
        principal,
        'router/deadline',
        `req-deadline-${index}`,
        [{ role: 'user', content: 'Explain how queues work' }],
      );
      assert.equal(result.status, 'failed', JSON.stringify(result));
    }
    mode = 'ok';
    const afterDeadline = await invokeOwned(
      runtime,
      principal,
      'router/deadline',
      'req-deadline-ok',
      [{ role: 'user', content: 'Explain how queues work' }],
    );
    assert.equal(afterDeadline.status, 'invoked', JSON.stringify(afterDeadline));

    contacted.length = 0;
    mode = 'quota';
    const hardQuota = await invokeOwned(runtime, principal, 'router/quota', 'req-hard-quota', [
      { role: 'user', content: 'Explain how queues work' },
    ]);
    assert.equal(hardQuota.status, 'failed', JSON.stringify(hardQuota));
    assert.deepEqual(contacted, ['claude/org/quota-target']);
  } finally {
    await f.close();
  }
});

test('explicit coding and reasoning directives require matching high task benchmarks before send', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'mid-chat', upstreamModelId: 'org/mid-chat' },
      { id: 'high-code', upstreamModelId: 'org/high-code' },
      { id: 'high-reasoning', upstreamModelId: 'org/high-reasoning' },
    ]);
    await seedBenchmark(f, { upstreamModelId: 'org/mid-chat', task: 'chat', tier: 'mid' });
    await seedBenchmark(f, { upstreamModelId: 'org/high-code', task: 'code', tier: 'high' });
    await seedBenchmark(f, {
      upstreamModelId: 'org/high-reasoning',
      task: 'reasoning',
      tier: 'high',
    });
    await writeQualityRouters(f, [
      {
        id: 'router/mid-chat',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'mid-chat', priority: 0 }],
      },
      {
        id: 'router/high-code',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'high-code', priority: 0 }],
      },
      {
        id: 'router/high-reasoning',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'high-reasoning', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:explicit-task', ALLOW_ALL);
    const contacted: string[] = [];
    const counted = countingConnection(f.connection);
    const runtime = countingRuntime(f, {
      connection: counted.connection as never,
      manifest: [
        qualitySeed('org/mid-chat'),
        qualitySeed('org/high-code'),
        qualitySeed('org/high-reasoning'),
      ],
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        return { status: 200, body: completion(model) };
      }),
    });

    for (const [requestId, content] of [
      ['req-hyphen', 'Implement quick-sort'],
      ['req-spaced', 'Implement bubble sort'],
      ['req-through', 'Reason through this step by step'],
      ['req-explain', 'Explain your reasoning step by step'],
      ['req-implement-quicksort', 'Implement quicksort'],
      ['req-reason-step-by-step', 'Reason step by step about why the sky is blue'],
    ] as const) {
      const denied = await invokeOwned(runtime, principal, 'router/mid-chat', requestId, [
        { role: 'user', content },
      ]);
      assert.deepEqual(denied, { status: 'denied', reason: 'no-eligible-model' }, content);
    }
    assert.deepEqual(contacted, []);
    assert.doesNotMatch(
      counted.statements.join('\n'),
      /reservation_principals|routing_reservations|INSERT INTO self_service_attempt_liabilities|INSERT INTO usage_records/iu,
    );

    const code = await invokeOwned(runtime, principal, 'router/high-code', 'req-implement-code', [
      { role: 'user', content: 'Implement quicksort' },
    ]);
    assert.equal(code.status, 'invoked', JSON.stringify(code));
    const reasoning = await invokeOwned(
      runtime,
      principal,
      'router/high-reasoning',
      'req-reason-high',
      [{ role: 'user', content: 'Reason step by step about why the sky is blue' }],
    );
    assert.equal(reasoning.status, 'invoked', JSON.stringify(reasoning));
    assert.deepEqual(contacted, ['claude/org/high-code', 'claude/org/high-reasoning']);
    for (const [index, [router, content]] of (
      [
        ['mid-chat', 'Reply in brief'],
        ['mid-chat', 'Reply in two sentences'],
        ['mid-chat', 'Explain what happened in 2024'],
        ['mid-chat', 'Explain why leaves change color in autumn'],
        ['high-code', 'Write a function in Kotlin'],
        ['high-code', 'Write a query in PostgreSQL'],
      ] as const
    ).entries()) {
      const result = await invokeOwned(
        runtime,
        principal,
        `router/${router}`,
        `req-language-control-${index}`,
        [{ role: 'user', content }],
      );
      assert.equal(result.status, 'invoked', content);
      assert.equal(contacted.at(-1), `claude/org/${router}`);
    }
  } finally {
    await f.close();
  }
});

test('explicit Korean output directives require verified Korean coverage and high tier', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'high-en', upstreamModelId: 'org/high-en' },
      { id: 'mid-ko', upstreamModelId: 'org/mid-ko' },
      { id: 'high-ko', upstreamModelId: 'org/high-ko' },
    ]);
    await seedBenchmark(f, { upstreamModelId: 'org/high-en', task: 'chat', tier: 'high' });
    await seedBenchmark(f, { upstreamModelId: 'org/mid-ko', task: 'chat', tier: 'mid' });
    await seedBenchmark(f, { upstreamModelId: 'org/high-ko', task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/high-en',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'high-en', priority: 0 }],
      },
      {
        id: 'router/mid-ko',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'mid-ko', priority: 0 }],
      },
      {
        id: 'router/high-ko-coverage',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'high-ko', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:explicit-korean-output', ALLOW_ALL);
    const contacted: string[] = [];
    const counted = countingConnection(f.connection);
    const runtime = countingRuntime(f, {
      connection: counted.connection as never,
      manifest: [
        qualitySeed('org/high-en', { supportedLanguages: ['en'] }),
        qualitySeed('org/mid-ko'),
        qualitySeed('org/high-ko'),
      ],
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        return { status: 200, body: completion(model) };
      }),
    });
    for (const [index, text] of [
      'Reply in JSON in Korean',
      'Reply in brief in Korean',
      'Write a short poem about the blue sea in Korean',
      'Reply in English and Korean',
      'Answer in "Korean" only',
      'Write a short poem in Korean',
      'Respond in Korean only',
      'Reply in Korean',
      'Output only in Korean',
    ].entries()) {
      for (const routerId of ['router/high-en', 'router/mid-ko']) {
        const denied = await invokeOwned(
          runtime,
          principal,
          routerId,
          `req-korean-output-${routerId}-${index}`,
          [{ role: 'user', content: text }],
        );
        assert.deepEqual(denied, { status: 'denied', reason: 'no-eligible-model' }, routerId);
      }
    }
    for (const [index, content] of [
      'Respond in Korean and French',
      'Reply in Korean, Japanese, and French',
      'Answer in Finnish',
      'Reply in Klingon',
      'Respond in Klingon',
      'Reply in Finnish',
      'Answer in Elvish language',
    ].entries()) {
      const denied = await invokeOwned(
        runtime,
        principal,
        'router/high-ko-coverage',
        `req-uncovered-${index}`,
        [{ role: 'user', content }],
      );
      assert.deepEqual(denied, { status: 'denied', reason: 'no-eligible-model' }, content);
    }
    assert.deepEqual(contacted, []);
    assert.doesNotMatch(
      counted.statements.join('\n'),
      /reservation_principals|routing_reservations|INSERT INTO self_service_attempt_liabilities|INSERT INTO usage_records/iu,
    );
    const allowed = await invokeOwned(
      runtime,
      principal,
      'router/high-ko-coverage',
      'req-korean-output-high-ko',
      [{ role: 'user', content: 'Respond in Korean only' }],
    );
    assert.equal(allowed.status, 'invoked', JSON.stringify(allowed));
    assert.deepEqual(contacted, ['claude/org/high-ko']);
  } finally {
    await f.close();
  }
});

for (const source of [
  'upstream',
  'upstream flag off',
  'flag off during judgment',
  'admission',
  'primary first',
  'two backups',
  'during judgment',
  'failed refresh with one backup',
  'failed refresh with two backups',
  'healthy third account during judgment',
  'healthy third account',
] as const) {
  test(`402-cooled accounts and semantic retry eligibility (${source})`, async () => {
    const f = await selfServiceFixture();
    try {
      const retry = source.startsWith('healthy third account');
      const failRefresh = source.startsWith('failed refresh');
      const duringJudgment = failRefresh || source.endsWith('during judgment');
      const enabled = !source.includes('flag off');
      const upstream = source.startsWith('upstream');
      const rejectedFirst = upstream || source === 'admission';
      const twoBackups = rejectedFirst || source.endsWith('two backups');
      if (retry) await f.addAccount({ accountId: 'three' });
      for (const accountId of ['one', 'two']) await f.addAccount({ accountId });
      if (!upstream)
        await f.exec(
          await readFile(new URL('../contracts/sql/model-health.sql', import.meta.url), 'utf8'),
        );
      const models = [
        'payment',
        'primary',
        ...(twoBackups ? ['sibling'] : []),
        ...(retry ? ['third'] : []),
        'unreviewed',
      ].map((id) => ({
        id,
        accountId: id === 'primary' ? 'one' : id === 'third' ? 'three' : 'two',
        upstreamModelId: `org/${id}`,
      }));
      await writeQualityModels(f, models);
      const reviewed = models.slice(0, -1);
      for (const model of reviewed)
        await seedBenchmark(f, { ...model, task: 'chat', tier: 'high' });
      await writeQualityRouters(f, [
        {
          id: 'router/payment',
          strategy: 'jev',
          candidates: reviewed.map(({ id }) => ({
            modelId: id,
            priority: id === 'sibling' || id === 'third' ? 1 : 0,
          })),
        },
        {
          id: 'router/unreviewed',
          strategy: 'priority',
          candidates: [{ modelId: 'unreviewed' }],
        },
      ]);
      const principal = await f.principal('user:payment-quality', ALLOW_ALL);
      if (duringJudgment)
        await f.connection.query(
          "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limit-v1','USD',60000,100,100,9000000000,false)",
          [principal.id],
        );
      let failedReads = 0;
      let judgments = 0;
      const calls: string[] = [];
      let time = QUALITY_NOW;
      const primaryRanks: (number | undefined)[] = [];
      const blockBackup = () =>
        f.connection.query(
          "INSERT INTO model_health_state(account_id,model_id,status,cooldown_kind,cooldown_until_ms,http_status,last_checked_at_ms,updated_at_ms) VALUES('two','claude/org/payment','error','short',31000,402,1000,1000)",
          [],
        );
      const runtime = countingRuntime(f, {
        enabled,
        now: () => time,
        connection: {
          transaction: f.connection.transaction,
          query: (sql, params) => {
            if (
              failRefresh &&
              judgments === 1 &&
              failedReads === 0 &&
              /^\s*SELECT/iu.test(sql) &&
              sql.includes('FROM model_health_state')
            ) {
              failedReads++;
              throw new Error('post-judgment health read failed');
            }
            return f.connection.query(sql, params);
          },
        },
        manifest: reviewed.map((m) => qualitySeed(m.upstreamModelId)),
        allowSemanticNonAnswerRetry: true,
        jevChoice: {
          origin: 'https://configured.synthetic.test',
          decide: async ({ candidates }) => {
            primaryRanks.push(candidates.find(({ id }) => id === 'primary')?.selectionRank);
            if (time !== QUALITY_NOW)
              return { outcome: 'error', choice: null, fallbackStrategy: 'priority' };
            if (!upstream && !duringJudgment) await blockBackup();
            return {
              outcome: 'selected',
              choice: rejectedFirst ? 'payment' : 'primary',
              fallbackStrategy: 'priority',
            };
          },
          judgeReply: async () => {
            judgments++;
            if (duringJudgment) await blockBackup();
            return {
              outcome: 'service_error_only',
              selectedProbability: 0.96,
              margin: 0.94,
              minProbability: 0.9,
              minMargin: 0.8,
            };
          },
        },
        httpsRequest: syntheticUpstream(({ body }) => {
          const model = (JSON.parse(body) as { model: string }).model;
          calls.push(model);
          if (model === 'claude/org/third' || time !== QUALITY_NOW)
            return { status: 200, body: completion(model) };
          if (model === 'claude/org/payment')
            return { status: 402, body: '{"error":{"message":"Payment required"}}' };
          return {
            status: 200,
            body: JSON.stringify({
              id: 'response',
              object: 'chat.completion',
              created: 1,
              model,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'Service unavailable.' },
                  finish_reason: 'stop',
                },
              ],
            }),
          };
        }),
      });
      const messages = [{ role: 'user', content: 'Explain how queues work' }];
      const result = await invokeOwned(
        runtime,
        principal,
        'router/payment',
        'req-payment',
        messages,
      );
      assert.equal(failedReads, failRefresh ? 1 : 0);
      const cooled = await invokeOwned(
        runtime,
        principal,
        'router/unreviewed',
        'req-cooled',
        messages,
      );
      assert.deepEqual(cooled, { status: 'denied', reason: 'no-candidates' });
      assert.deepEqual(calls, [
        ...(upstream ? ['claude/org/payment'] : []),
        'claude/org/primary',
        ...(retry ? ['claude/org/third'] : []),
      ]);
      assert.equal(judgments, retry || duringJudgment ? 1 : 0);
      const usage = await f.connection.query(
        "SELECT record->>'outcome' AS outcome FROM usage_records WHERE request_id=$1 ORDER BY (record->>'attemptNumber')::int",
        ['req-payment'],
      );
      assert.deepEqual(usage.rows, [
        ...(retry || upstream ? [{ outcome: 'failed' }] : []),
        { outcome: 'succeeded' },
      ]);
      assert.equal(result.status, 'invoked', JSON.stringify(result));
      if (result.status === 'invoked')
        assert.equal(result.candidate.id, retry ? 'third' : 'primary');
      if (duringJudgment) {
        const started = await f.connection.query(
          'SELECT candidate_id, handed_off FROM routing_reservation_attempts WHERE request_id=$1 AND (attempt_id IS NOT NULL OR handed_off) ORDER BY attempt_id',
          ['req-payment'],
        );
        assert.deepEqual(started.rows, [
          { candidate_id: 'primary', handed_off: true },
          ...(retry ? [{ candidate_id: 'third', handed_off: true }] : []),
        ]);
        assert.equal(
          runtime.trace('req-payment', true)?.attempts[0]?.jevJudgment?.retryTriggered,
          retry,
        );
      }
      if (!retry && !rejectedFirst) {
        // After expiry the untouched "payment" wins an ASCII tie. Only a rolling
        // success puts "primary" ahead on this same route with equal evidence.
        time += 30_001;
        const next = await invokeOwned(
          runtime,
          principal,
          'router/payment',
          'req-rolling',
          messages,
        );
        assert.equal(
          next.status === 'invoked' && next.candidate.id,
          enabled ? 'primary' : 'payment',
        );
        assert.deepEqual(primaryRanks, enabled ? [1, 0] : [1, 1]);
      }
    } finally {
      await f.close();
    }
  });
}
const semanticRetryScenarios = [
  'shared RPD 1',
  'shared RPD 2',
  'independent RPD 1',
  'excluded',
  'spent first',
  'spent last',
  'spent during selection',
] as const;
for (const scenario of semanticRetryScenarios) {
  test(`semantic retry checks remaining capacity with backup ${scenario}`, () =>
    checkSemanticRetry(scenario));
}

async function checkSemanticRetry(scenario: (typeof semanticRetryScenarios)[number]) {
  const backupAccount = scenario.startsWith('shared') ? 'one' : 'two';
  const expectRetry = scenario === 'shared RPD 2' || scenario === 'independent RPD 1';
  const skipFirst = scenario === 'spent first' || scenario === 'spent during selection';
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    if (backupAccount === 'two') await f.addAccount({ accountId: 'two' });
    await writeQualityModels(f, [
      { id: 'primary', upstreamModelId: 'org/primary' },
      { id: 'spent', accountId: backupAccount, upstreamModelId: 'org/spent' },
    ]);
    await seedBenchmark(f, { upstreamModelId: 'org/primary', task: 'chat', tier: 'high' });
    await seedBenchmark(f, {
      accountId: backupAccount,
      upstreamModelId: 'org/spent',
      task: 'chat',
      tier: 'high',
    });
    const spend = () =>
      f.connection.query(
        "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms) VALUES('prior','prior','user:semantic-excluded','spent','two',1,1000)",
        [],
      );
    if (scenario.includes('RPD')) {
      await f.accounts.write(actor, {
        action: 'update',
        accountId: 'one',
        label: 'one',
        enabled: true,
        quotaUnit: 'RPD',
        quotaLimit: scenario === 'shared RPD 2' ? 2 : 1,
      });
    } else if (scenario !== 'excluded') {
      await f.accounts.write(actor, {
        action: 'update',
        accountId: 'two',
        label: 'two',
        enabled: true,
        quotaUnit: 'RPD',
        quotaLimit: 1,
      });
      if (scenario !== 'spent during selection') await spend();
    }
    await writeQualityRouters(f, [
      {
        id: 'router/jev-excluded-alternate',
        strategy: 'jev',
        maxAttempts: 2,
        candidates: [
          { modelId: 'primary', priority: 0 },
          { modelId: 'spent', priority: 0 },
        ],
      },
    ]);
    const principal = await f.principal('user:semantic-excluded', ALLOW_ALL);
    let judgeCalls = 0;
    const contacted: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://configured.synthetic.test',
      decide: async () => {
        if (scenario === 'spent during selection') await spend();
        return {
          outcome: 'selected',
          choice: skipFirst ? 'spent' : 'primary',
          fallbackStrategy: 'priority',
        };
      },
      judgeReply: async () => {
        judgeCalls++;
        return {
          outcome: 'service_error_only',
          selectedProbability: 0.96,
          margin: 0.94,
          minProbability: 0.9,
          minMargin: 0.8,
        };
      },
    };
    const runtime = countingRuntime(f, {
      manifest:
        scenario === 'excluded'
          ? [qualitySeed('org/primary')]
          : [qualitySeed('org/primary'), qualitySeed('org/spent')],
      jevChoice,
      allowSemanticNonAnswerRetry: true,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        if (model === 'claude/org/spent') return { status: 200, body: completion(model) };
        return {
          status: 200,
          body: JSON.stringify({
            id: 'response',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Service unavailable.' },
                finish_reason: 'stop',
              },
            ],
          }),
        };
      }),
    });
    const result = await invokeOwned(
      runtime,
      principal,
      'router/jev-excluded-alternate',
      'req-semantic-excluded-alternate',
      [{ role: 'user', content: 'Explain how queues work' }],
    );
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    assert.equal(judgeCalls, expectRetry ? 1 : 0);
    assert.deepEqual(
      contacted,
      expectRetry ? ['claude/org/primary', 'claude/org/spent'] : ['claude/org/primary'],
    );
    const trace = runtime.trace('req-semantic-excluded-alternate', true);
    assert.deepEqual(
      trace?.attempts.map((attempt) => attempt.status),
      expectRetry ? ['failed', 'succeeded'] : skipFirst ? ['skipped', 'succeeded'] : ['succeeded'],
    );
    const usage = await f.connection.query(
      "SELECT record->>'outcome' AS outcome FROM usage_records WHERE request_id=$1 ORDER BY (record->>'attemptNumber')::int",
      ['req-semantic-excluded-alternate'],
    );
    assert.deepEqual(
      usage.rows,
      expectRetry ? [{ outcome: 'failed' }, { outcome: 'succeeded' }] : [{ outcome: 'succeeded' }],
    );
    assert.equal(trace?.attempts.at(-1)?.jevJudgment, undefined);
  } finally {
    await f.close();
  }
}

test('enforced selection rows use capped effective tier for ranking and compact evidence', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'weak', upstreamModelId: 'org/weak' },
      { id: 'mid', upstreamModelId: 'org/mid' },
    ]);
    await seedBenchmark(f, { upstreamModelId: 'org/weak', task: 'chat', tier: 'high' });
    await seedBenchmark(f, { upstreamModelId: 'org/mid', task: 'chat', tier: 'mid' });
    await writeQualityRouters(f, [
      {
        id: 'router/capped-tier',
        strategy: 'jev',
        maxAttempts: 2,
        candidates: [
          { modelId: 'weak', priority: 0 },
          { modelId: 'mid', priority: 0 },
        ],
      },
    ]);
    const principal = await f.principal('user:capped-tier', ALLOW_ALL);
    const capturedCandidates: string[] = [];
    const capturedBench: Record<string, string | undefined> = {};
    const contacted: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://configured.synthetic.test',
      decide: async ({ candidates, requestState }) => {
        capturedCandidates.push(...candidates.map((candidate) => candidate.id));
        for (const candidate of candidates)
          capturedBench[candidate.id] = requestState?.evidence?.[candidate.id]?.selection?.bench;
        return { outcome: 'error', choice: null, fallbackStrategy: 'priority' };
      },
    };
    const runtime = countingRuntime(f, {
      manifest: [qualitySeed('org/weak', { explicitWeak: true }), qualitySeed('org/mid')],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        return { status: 200, body: completion(model) };
      }),
    });
    const result = await invokeOwned(runtime, principal, 'router/capped-tier', 'req-capped-tier', [
      { role: 'user', content: 'hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    assert.equal(result.status === 'invoked' ? result.candidate.id : '', 'mid');
    assert.deepEqual(contacted, ['claude/org/mid']);
    assert.deepEqual(capturedCandidates, ['mid', 'weak']);
    assert.equal(capturedBench.weak, 'low');
    assert.equal(capturedBench.mid, 'mid');
  } finally {
    await f.close();
  }
});

test('known exhausted local quota is not reported as quality-only no_eligible_model', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [{ id: 'quota-target', upstreamModelId: 'org/quota-target' }]);
    await seedBenchmark(f, { upstreamModelId: 'org/quota-target', task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/quota-target',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'quota-target', priority: 0 }],
      },
    ]);
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'one',
      label: 'one',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 1,
    });
    await f.connection.query(
      "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms) VALUES('prior','prior','user:quota-local','quota-target','one',1,1000)",
      [],
    );
    const principal = await f.principal('user:quota-local', ALLOW_ALL);
    let sends = 0;
    const httpsRequest = syntheticUpstream(({ body }) => {
      sends++;
      return { status: 200, body: completion((JSON.parse(body) as { model: string }).model) };
    });

    const emptyManifestRuntime = countingRuntime(f, { manifest: [], httpsRequest });
    const emptyResult = await emptyManifestRuntime.playground(
      principal,
      { model: 'router/quota-target', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'req-quota-empty-manifest',
    );
    assert.equal(emptyResult.status, 403, JSON.stringify(emptyResult.body));
    assert.equal(
      (emptyResult.body as { error?: { code?: string } }).error?.code,
      'forbidden',
      JSON.stringify(emptyResult.body),
    );
    assert.equal(sends, 0);

    const seededRuntime = countingRuntime(f, {
      manifest: [qualitySeed('org/quota-target')],
      httpsRequest,
    });
    const route = await seededRuntime.resolveRoute('router/quota-target', principal);
    assert.ok(route);
    const admitted = await seededRuntime.invokeOwned({
      route,
      principal,
      requestId: 'req-quota-seeded',
      request: { model: 'router/quota-target', messages: [{ role: 'user', content: 'hello' }] },
      signal: new AbortController().signal,
    });
    assert.equal(admitted.status, 'failed', JSON.stringify(admitted));
    assert.equal(admitted.status === 'failed' ? admitted.reason : '', 'provider-failed');
    assert.equal(
      (admitted as { upstreamStatus?: number }).upstreamStatus,
      429,
      JSON.stringify(admitted),
    );
    assert.equal(sends, 0);
  } finally {
    await f.close();
  }
});

for (const elapsed of [6999, 7000, 7001, 30001]) {
  test(`Playground rolling success respects attempt and overall budgets at ${elapsed}ms`, () =>
    checkPlaygroundSuccess(elapsed));
}
async function checkPlaygroundSuccess(elapsed: number) {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'a-normal', upstreamModelId: 'org/a-normal' },
      { id: 'z-late', upstreamModelId: 'org/z-late' },
    ]);
    for (const upstreamModelId of ['org/a-normal', 'org/z-late'])
      await seedBenchmark(f, { upstreamModelId, task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/rolling-late',
        strategy: 'jev',
        maxAttempts: 2,
        totalTimeoutMs: 30000,
        candidates: [
          { modelId: 'a-normal', priority: 0 },
          { modelId: 'z-late', priority: 0 },
        ],
      },
    ]);
    const principal = await f.principal('user:late-success', ALLOW_ALL);
    let time = QUALITY_NOW;
    let phase: 'late' | 'pick' = 'late';
    const contacted: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://configured.synthetic.test',
      decide: async () =>
        phase === 'late'
          ? { outcome: 'selected', choice: 'z-late', fallbackStrategy: 'priority' }
          : { outcome: 'error', choice: null, fallbackStrategy: 'priority' },
    };
    const runtime = countingRuntime(f, {
      now: () => time,
      manifest: [qualitySeed('org/a-normal'), qualitySeed('org/z-late')],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        contacted.push(model);
        if (model === 'claude/org/z-late' && phase === 'late')
          return {
            status: 200,
            body: completion(model),
            beforeEnd: () => {
              time += elapsed;
            },
          };
        return { status: 200, body: completion(model) };
      }),
    });
    const late = await runtime.playground(
      principal,
      { model: 'router/rolling-late', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'req-late-success',
    );
    assert.equal(late.status, 200, JSON.stringify(late.body));
    assert.deepEqual(contacted, ['claude/org/z-late']);

    phase = 'pick';
    const picked = await invokeOwned(
      runtime,
      principal,
      'router/rolling-late',
      'req-after-late-success',
      [{ role: 'user', content: 'hello' }],
    );
    assert.equal(picked.status, 'invoked', JSON.stringify(picked));
    const expected = elapsed < 7000 ? 'z-late' : 'a-normal';
    assert.equal(picked.status === 'invoked' ? picked.candidate.id : '', expected);
    assert.deepEqual(contacted, ['claude/org/z-late', `claude/org/${expected}`]);
  } finally {
    await f.close();
  }
}

test('conflicting duplicate benchmark rows injected at the query boundary fail closed under enforcement', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [{ id: 'primary', upstreamModelId: 'org/primary' }]);
    await seedBenchmark(f, { upstreamModelId: 'org/primary', task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/duplicate-benchmark',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'primary', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:duplicate-benchmark', ALLOW_ALL);
    let sends = 0;
    const runtime = countingRuntime(f, {
      connection: conflictingBenchmarkConnection(f.connection) as never,
      manifest: [qualitySeed('org/primary')],
      httpsRequest: syntheticUpstream(({ body }) => {
        sends++;
        return { status: 200, body: completion((JSON.parse(body) as { model: string }).model) };
      }),
    });
    const result = await runtime.playground(
      principal,
      { model: 'router/duplicate-benchmark', messages: [{ role: 'user', content: 'hello' }] },
      new AbortController().signal,
      'req-duplicate-benchmark',
    );
    assert.equal(result.status, 403, JSON.stringify(result.body));
    assert.equal(
      (result.body as { error?: { code?: string } }).error?.code,
      'no_eligible_model',
      JSON.stringify(result.body),
    );
    assert.equal(sends, 0);
  } finally {
    await f.close();
  }
});

test('enforced floor boundaries pin English history mid and trivial easy low with coverage', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await writeQualityModels(f, [
      { id: 'low-en', upstreamModelId: 'org/low-en' },
      { id: 'mid-en', upstreamModelId: 'org/mid-en' },
      { id: 'low-fr', upstreamModelId: 'org/low-fr' },
      { id: 'low-ko', upstreamModelId: 'org/low-ko' },
      { id: 'mid-ko', upstreamModelId: 'org/mid-ko' },
    ]);
    await seedBenchmark(f, { upstreamModelId: 'org/low-en', task: 'chat', tier: 'low' });
    await seedBenchmark(f, { upstreamModelId: 'org/mid-en', task: 'chat', tier: 'mid' });
    await seedBenchmark(f, { upstreamModelId: 'org/low-fr', task: 'chat', tier: 'low' });
    await seedBenchmark(f, { upstreamModelId: 'org/low-ko', task: 'chat', tier: 'low' });
    await seedBenchmark(f, { upstreamModelId: 'org/mid-ko', task: 'chat', tier: 'mid' });
    await writeQualityRouters(f, [
      {
        id: 'router/low-en',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'low-en', priority: 0 }],
      },
      {
        id: 'router/mid-en',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'mid-en', priority: 0 }],
      },
      {
        id: 'router/low-fr',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'low-fr', priority: 0 }],
      },
      {
        id: 'router/low-ko',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'low-ko', priority: 0 }],
      },
      {
        id: 'router/mid-ko',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'mid-ko', priority: 0 }],
      },
    ]);
    const principal = await f.principal('user:floor-boundaries', ALLOW_ALL);
    let sends = 0;
    const runtime = countingRuntime(f, {
      manifest: [
        qualitySeed('org/low-en', { supportedLanguages: ['en'] }),
        qualitySeed('org/mid-en', { supportedLanguages: ['en'] }),
        qualitySeed('org/low-fr', { supportedLanguages: ['en', 'fr'] }),
        qualitySeed('org/low-ko', { supportedLanguages: ['ko'] }),
        qualitySeed('org/mid-ko', { supportedLanguages: ['ko'] }),
      ],
      httpsRequest: syntheticUpstream(({ body }) => {
        sends++;
        return { status: 200, body: completion((JSON.parse(body) as { model: string }).model) };
      }),
    });
    const call = (routerId: string, requestId: string, messages: readonly unknown[]) =>
      runtime.playground(
        principal,
        { model: routerId, messages },
        new AbortController().signal,
        requestId,
      );

    const historyMessages = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'how are you' },
    ];
    const historyLow = await call('router/low-en', 'req-history-low', historyMessages);
    assert.equal(historyLow.status, 403, JSON.stringify(historyLow.body));
    const historyMid = await call('router/mid-en', 'req-history-mid', historyMessages);
    assert.equal(historyMid.status, 200, JSON.stringify(historyMid.body));

    const arithmetic = await call('router/low-en', 'req-arithmetic-low', [
      { role: 'user', content: '2+2' },
    ]);
    assert.equal(arithmetic.status, 200, JSON.stringify(arithmetic.body));
    const translation = await call('router/low-fr', 'req-translation-low', [
      { role: 'user', content: 'Translate cat to French' },
    ]);
    assert.equal(translation.status, 200, JSON.stringify(translation.body));
    const koGreeting = await call('router/low-ko', 'req-ko-greeting-low', [
      { role: 'user', content: '안녕하세요' },
    ]);
    assert.equal(koGreeting.status, 200, JSON.stringify(koGreeting.body));
    const beforeDenied = sends;
    const nonGreetingKo = await call('router/mid-ko', 'req-non-greeting-ko-mid', [
      { role: 'user', content: '한국어 설명해줘' },
    ]);
    assert.equal(nonGreetingKo.status, 403, JSON.stringify(nonGreetingKo.body));
    assert.equal(sends, beforeDenied);
    assert.equal(sends, 4);
  } finally {
    await f.close();
  }
});

type PaymentReadScenario =
  | 'batch fails'
  | 'both reads fail'
  | 'expired'
  | 'invalid alternate'
  | 'sql';

async function exercisePaymentReads(scenario: PaymentReadScenario, enabled = true) {
  const f = await selfServiceFixture();
  try {
    await f.exec(
      await readFile(new URL('../contracts/sql/model-health.sql', import.meta.url), 'utf8'),
    );
    const invalidAlternate = scenario === 'invalid alternate';
    const withThird = !invalidAlternate && scenario !== 'sql';
    const models = [
      { id: 'primary', accountId: 'one', upstreamModelId: 'org/primary' },
      { id: 'backup', accountId: 'two', upstreamModelId: 'org/backup' },
      ...(withThird ? [{ id: 'third', accountId: 'three', upstreamModelId: 'org/third' }] : []),
    ];
    for (const { accountId } of models) await f.addAccount({ accountId });
    await writeQualityModels(f, models);
    for (const model of models) await seedBenchmark(f, { ...model, task: 'chat', tier: 'high' });
    await writeQualityRouters(f, [
      {
        id: 'router/payment-reads',
        strategy: 'jev',
        candidates: models.map(({ id }) => ({ modelId: id, priority: id === 'third' ? 1 : 0 })),
      },
    ]);
    const principal = await f.principal('user:payment-reads', ALLOW_ALL);
    await f.connection.query(
      "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms,blocked) VALUES($1,'limit-v1','USD',60000,100,100,9000000000,false)",
      [principal.id],
    );
    let time = QUALITY_NOW;
    const reads: string[][] = [];
    const calls: string[] = [];
    const counted = countingConnection({
      transaction: f.connection.transaction,
      query: (sql, params) => {
        if (/^\s*SELECT/iu.test(sql) && sql.includes('FROM model_health_state')) {
          const accounts = params[0] as string[];
          reads.push(accounts);
          // Planning, primary admission and judgment succeed before backup admission.
          if (
            withThird &&
            (reads.length === 4 ||
              (scenario !== 'batch fails' && accounts.length === 1 && accounts[0] === 'two'))
          ) {
            if (scenario === 'expired') time = 1100;
            throw new Error('unreadable backup admission');
          }
        }
        return f.connection.query(sql, params);
      },
    });
    const runtime = countingRuntime(f, {
      enabled,
      connection: counted.connection as never,
      now: () => time,
      manifest: models.map((model) => qualitySeed(model.upstreamModelId)),
      allowSemanticNonAnswerRetry: true,
      jevChoice: {
        origin: 'https://configured.synthetic.test',
        decide: async () => {
          if (scenario !== 'sql')
            await f.connection.query(
              "INSERT INTO model_health_state(account_id,model_id,status,cooldown_kind,cooldown_until_ms,http_status,last_checked_at_ms,updated_at_ms) VALUES('two','other','error','short',1100,402,1000,1000)",
              [],
            );
          if (invalidAlternate)
            await f.connection.query(
              "INSERT INTO model_health_state(account_id,model_id,status,last_checked_at_ms,updated_at_ms) VALUES('one','other','unverified',9223372036854775807,0)",
              [],
            );
          return {
            outcome: 'selected',
            choice: invalidAlternate ? 'backup' : 'primary',
            fallbackStrategy: 'priority',
          };
        },
        judgeReply: async () => ({
          outcome: 'service_error_only',
          selectedProbability: 0.96,
          margin: 0.94,
          minProbability: 0.9,
          minMargin: 0.8,
        }),
      },
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        calls.push(model);
        if (invalidAlternate || model !== 'claude/org/primary')
          return { status: 200, body: completion(model) };
        return {
          status: 200,
          body: JSON.stringify({
            id: 'response',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Service unavailable.' },
                finish_reason: 'stop',
              },
            ],
          }),
        };
      }),
    });
    const result = await invokeOwned(
      runtime,
      principal,
      'router/payment-reads',
      'req-payment-reads',
      [{ role: 'user', content: 'Explain how queues work' }],
    );
    const expected = invalidAlternate
      ? ['primary']
      : ['primary', scenario === 'expired' || scenario === 'sql' ? 'backup' : 'third'];
    assert.deepEqual(
      calls,
      expected.map((id) => `claude/org/${id}`),
    );
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const liabilities = await f.connection.query(
      'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1 ORDER BY attempt_id',
      ['req-payment-reads'],
    );
    assert.deepEqual(
      liabilities.rows,
      expected.map((model_id) => ({ model_id })),
    );
    if (scenario === 'sql') {
      assert.deepEqual(reads.slice(1), [enabled ? ['one', 'two'] : ['one'], ['two'], ['two']]);
    }
    if (withThird) {
      assert.deepEqual(reads[3], ['two', 'three']);
      assert.deepEqual(reads[4], ['two']);
    }
    if (invalidAlternate) assert.deepEqual(reads.slice(1), [['two', 'one'], ['two'], ['one']]);
    return counted.statements;
  } finally {
    await f.close();
  }
}

for (const scenario of [
  'batch fails',
  'both reads fail',
  'expired',
  'invalid alternate',
] as const) {
  test(`degraded 402 admission (${scenario})`, async () => {
    await exercisePaymentReads(scenario);
  });
}

test('confident Jev retry refreshes backup health with either enforcement setting', async () => {
  const off = await exercisePaymentReads('sql', false);
  const on = await exercisePaymentReads('sql');
  assert.equal(off.length, 157);
  assert.deepEqual(on, off);
});

test('routing quality enforcement adds zero SQL statements per request for one and 125 candidates', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    const models = [
      { id: 'single', upstreamModelId: 'vendor/single' },
      ...Array.from({ length: 125 }, (_, index) => ({
        id: `bulk-${String(index).padStart(3, '0')}`,
        upstreamModelId: `vendor/bulk-${String(index).padStart(3, '0')}`,
      })),
    ];
    await writeQualityModels(f, models);
    for (const model of models)
      await seedBenchmark(f, {
        upstreamModelId: model.upstreamModelId,
        task: 'chat',
        tier: 'high',
      });
    await writeQualityRouters(f, [
      {
        id: 'router/single',
        strategy: 'priority',
        maxAttempts: 1,
        candidates: [{ modelId: 'single', priority: 0 }],
      },
      {
        id: 'router/bulk',
        strategy: 'priority',
        maxAttempts: 2,
        candidates: models.slice(1).map((model) => ({ modelId: model.id, priority: 0 })),
      },
    ]);
    const principal = await f.principal('user:quality-sql', ALLOW_ALL);
    const manifest = models.map((model) => qualitySeed(model.upstreamModelId));
    const httpsRequest = syntheticUpstream(({ body }) => ({
      status: 200,
      body: completion((JSON.parse(body) as { model: string }).model),
    }));

    for (const routerId of ['router/single', 'router/bulk'] as const) {
      const offCounted = countingConnection(f.connection);
      const onCounted = countingConnection(f.connection);
      const offRuntime = countingRuntime(f, {
        connection: offCounted.connection as never,
        enabled: false,
        manifest: [],
        httpsRequest,
      });
      const onRuntime = countingRuntime(f, {
        connection: onCounted.connection as never,
        enabled: true,
        manifest,
        httpsRequest,
      });
      const offResult = await invokeOwned(
        offRuntime,
        principal,
        routerId,
        `req-sql-off-${routerId}`,
        [{ role: 'user', content: 'Explain how queues work' }],
      );
      assert.equal(offResult.status, 'invoked', JSON.stringify(offResult));
      offCounted.statements.length = 0;
      const offRequest = await invokeOwned(
        offRuntime,
        principal,
        routerId,
        `req-sql-off-again-${routerId}`,
        [{ role: 'user', content: 'Explain how queues work' }],
      );
      assert.equal(offRequest.status, 'invoked', JSON.stringify(offRequest));
      onCounted.statements.length = 0;
      const onRequest = await invokeOwned(
        onRuntime,
        principal,
        routerId,
        `req-sql-on-${routerId}`,
        [{ role: 'user', content: 'Explain how queues work' }],
      );
      assert.equal(onRequest.status, 'invoked', JSON.stringify(onRequest));
      assert.deepEqual(onCounted.statements, offCounted.statements);
    }
  } finally {
    await f.close();
  }
});

test('compact v3 state includes paid and free Google candidates with verified vision and zero balance leakage', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'google-paid',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'google-paid-secret',
    });
    await f.addAccount({
      accountId: 'google-free',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
      credential: 'google-free-secret',
    });
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.connection.query(
      `INSERT INTO self_service_model_metadata(
         account_id, upstream_model_id, primary_modality, sub_modality,
         input_modalities, output_modalities, supported_endpoints,
         classification_source, observed_at_ms)
       VALUES ($1, $2, 'chat', NULL, '["text","image"]'::jsonb, '["text"]'::jsonb,
               '["/v1/chat/completions"]'::jsonb, 'provider', 1000)`,
      ['google-paid', 'gemini-3.8-flash'],
    );
    await f.connection.query(
      `INSERT INTO self_service_model_metadata(
         account_id, upstream_model_id, primary_modality, sub_modality,
         input_modalities, output_modalities, supported_endpoints,
         classification_source, observed_at_ms)
       VALUES ($1, $2, 'chat', NULL, '["text","image"]'::jsonb, '["text"]'::jsonb,
               '["/v1/chat/completions"]'::jsonb, 'provider', 1000)`,
      ['google-free', 'gemini-3.5-flash-lite'],
    );
    await f.accounts.write(actor, {
      action: 'update',
      accountId: 'google-free',
      label: 'google-free',
      enabled: true,
      quotaUnit: 'RPD',
      quotaLimit: 100,
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        {
          id: 'google-paid-model',
          accountId: 'google-paid',
          upstreamModelId: 'gemini-3.8-flash',
          basePath: '/v1',
        },
        {
          id: 'google-free-model',
          accountId: 'google-free',
          upstreamModelId: 'gemini-3.5-flash-lite',
          basePath: '/v1',
        },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/google-paid-free',
          strategy: 'jev',
          maxAttempts: 2,
          totalTimeoutMs: 5000,
          candidates: [
            { modelId: 'google-paid-model', priority: 0, weight: 1 },
            { modelId: 'google-free-model', priority: 0, weight: 1 },
          ],
        },
      ],
    });
    const { createConfiguredJevChoiceClient } = await import(
      '../src/gateway/builtin-management-jev-custody.ts'
    );
    let seenWire:
      | {
          readonly options: readonly string[];
          readonly state: string;
          readonly instruction: string;
        }
      | undefined;
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_input, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          options: string[];
          state: string;
          instruction: string;
        };
        seenWire = parsed;
        return Response.json({
          license: 'CC-BY-NC-4.0',
          commercial_use_authorized: false,
          action_authorization: false,
          probabilities_calibrated: false,
          truncated: false,
          index: 0,
          choice: parsed.options[0],
          probabilities: parsed.options.map((_option, index) =>
            index === 0 ? 0.9 : 0.1 / Math.max(1, parsed.options.length - 1),
          ),
        });
      },
    });
    const principal = await f.principal('user:google-paid-free', ALLOW_ALL);
    let sends = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ options }) => {
        sends++;
        if (String(options.path).includes(':generateContent')) {
          return {
            status: 200,
            body: JSON.stringify({
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'Answer gemini' }] },
                  finishReason: 'STOP',
                },
              ],
              usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
            }),
          };
        }
        return { status: 200, body: completion('fallback') };
      }),
    });
    const result = await invokeOwned(
      runtime,
      principal,
      'router/google-paid-free',
      'req-google-paid-free',
      [{ role: 'user', content: 'Explain how caching works without exposing google-paid-secret' }],
    );
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    assert.equal(sends, 1);
    assert.ok(seenWire);
    assert.deepEqual(seenWire.options, ['A', 'B']);
    const state = JSON.parse(seenWire.state) as {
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
    assert.equal(state.task, 'chat');
    assert.deepEqual(state.languages, ['en']);
    assert.equal(state.needsImage, false);
    assert.equal(state.tools, false);
    assert.equal(state.v, 3);
    assert.equal(state.rows.length, 2);
    const column = (key: string) =>
      state.rows.map((row) => row.split(' ')[state.cols.indexOf(key)]);
    assert.deepEqual(column('id'), ['A', 'B']);
    assert.deepEqual(column('vision'), ['verified', 'verified']);
    assert.deepEqual(column('localRemaining'), ['high', 'unk']);
    for (const forbidden of [
      'google-paid-secret',
      'google-free-secret',
      'google-paid',
      'google-free',
      'google-paid-model',
      'google-free-model',
      'Explain how caching works',
      'https://',
      'gemini-',
      '987654321',
    ]) {
      assert.equal(seenWire.state.includes(forbidden), false, forbidden);
    }
    const audit = await f.connection.query(
      "SELECT details FROM gateway_audit_events WHERE kind='owned-selection' AND request_id=$1",
      ['req-google-paid-free'],
    );
    const details = (audit.rows[0] as { details: Record<string, unknown> }).details;
    const selectionOptions = details.selectionOptions as
      | {
          readonly version?: number;
          readonly optionIds?: readonly string[];
          readonly options?: readonly unknown[];
          readonly selectedIndex?: number | null;
        }
      | undefined;
    assert.equal(selectionOptions?.version, 3);
    assert.deepEqual(selectionOptions?.optionIds, ['A', 'B']);
    assert.equal(selectionOptions?.options?.length, 2);
    assert.equal(selectionOptions?.selectedIndex, 0);
    assert.equal(JSON.stringify(details).includes('google-paid-secret'), false);
  } finally {
    await f.close();
  }
});

test('guarded Playground skips Jev before custody, rejects stored cache and enforces committed budgets', async () => {
  const f = await selfServiceFixture();
  try {
    const model = await setupRouter(f, {
      strategy: 'jev',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 1 },
      ],
    });
    const principal = await f.principal('user:strict', ALLOW_ALL);
    let calls = 0,
      loads = 0,
      verified = false;
    const alerts: string[] = [];
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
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
            },
          ],
        },
        evidenceStore: {
          loadAttestations: async (target) =>
            verified
              ? [
                  {
                    ...target,
                    attestationId: 'attested',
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
                ]
              : [],
        },
        onAlertHandoff: async (handoff) => {
          alerts.push(...handoff.events.map((event) => event.kind));
        },
      },
      loadJevChoice: async () => {
        loads++;
        return undefined;
      },
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(() => {
        calls++;
        return { body: completion('claude/a') };
      }),
    });
    const run = (id: string, extra: Record<string, unknown> = {}) =>
      runtime.playground(
        principal,
        { model, messages: [{ role: 'user', content: 'canary' }], ...extra },
        new AbortController().signal,
        id,
      );
    assert.equal((await run('no-evidence')).status, 403);
    verified = true;
    for (const directive of [
      { google_cache: { mode: 'create' } },
      { cached_content: 'cachedContents/private' },
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'canary', prompt_cache_breakpoint: { mode: 'explicit' } },
            ],
          },
        ],
      },
      { prompt_cache_options: { mode: 'explicit' } },
      { cache_control: { type: 'ephemeral' } },
    ]) {
      const response = await run(`cache-${Object.keys(directive)[0]}`, directive);
      assert.equal(response.status, 403);
      assert.doesNotMatch(JSON.stringify(response.body), /private|canary/);
    }
    assert.equal(calls, 0);
    assert.equal(loads, 0);
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(new URL('../contracts/sql/guardrail-budgets.sql', import.meta.url), 'utf8'),
      ),
    );
    const allowed = await run('last-unit');
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.ok(alerts.includes('hard_stop'));
    const before = [...alerts];
    assert.equal((await run('over-limit')).status, 429);
    assert.deepEqual(alerts, before);
    assert.equal(calls, 1);
    assert.equal(loads, 0);
    assert.equal(
      (
        await f.connection.query(
          'select * from self_service_attempt_liabilities where request_id=$1',
          ['over-limit'],
        )
      ).rows.length,
      0,
    );
  } finally {
    await f.close();
  }
});

test('configured Jev custody rejects a strict Choice and judge before decryption or fetch', async () => {
  let reads = 0,
    calls = 0;
  const client = createConfiguredJevChoiceClient({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    resolveToken: async () => {
      reads++;
      return 'synthetic';
    },
    fetcher: async () => {
      calls++;
      throw new Error();
    },
  });
  const options = {
    route: {
      id: 'auto',
      alias: 'auto',
      strategy: 'jev' as const,
      candidates: [],
      research: { enabled: true, sharePrompt: false },
    },
    now: () => 1000,
    allowEgress: async () => false,
  };
  const decision = await client.decide({
    ...options,
    candidates: ['a', 'b'].map((id) => ({ id, providerId: id, upstreamModelId: id, priority: 0 })),
  });
  assert.equal(decision.outcome, 'disabled');
  const judgment = await client.judgeReply?.({
    ...options,
    replyDescriptors: ['service', 'unavailable'],
  });
  assert.equal(judgment?.reason, 'disabled');
  assert.equal(reads, 0);
  assert.equal(calls, 0);
});
