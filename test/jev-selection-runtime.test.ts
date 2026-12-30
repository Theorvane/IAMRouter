import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { createConfiguredJevChoiceClient } from '../src/gateway/builtin-management-jev-custody.ts';
import type { ChatRequest } from '../src/gateway/chat-handler.ts';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import type { HttpsRequestPort } from '../src/providers/public-endpoint-network.ts';
import { REVIEWED_VISION_CATALOG } from '../src/providers/reviewed-vision-catalog.ts';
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
            coverage?: string;
            rows?: readonly unknown[];
            candidateIds?: readonly string[];
            shortlistedCount?: number;
          };
        };
      };
    };
    assert.equal(body.trace?.jev?.selection?.coverage, 'process-local');
    assert.deepEqual(body.trace?.jev?.selection?.rows, []);
    assert.deepEqual(body.trace?.jev?.selection?.candidateIds, []);
    assert.equal(body.trace?.jev?.selection?.shortlistedCount, 2);
    const rawTrace = runtime.trace('req-trace-redaction', true);
    const redactedTrace = runtime.trace('req-trace-redaction', false);
    assert.equal(rawTrace?.jev?.selection?.rows.length, 2);
    assert.deepEqual(redactedTrace?.jev?.selection?.rows, []);
    assert.equal(JSON.stringify(result.body).includes('data:image'), false);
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
