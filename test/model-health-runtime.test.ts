import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { ManagementJevChoicePort } from '../src/gateway/builtin-management-jev-custody.ts';
import { SelfServiceError } from '../src/gateway/self-service-models.ts';
import {
  createSelfServiceRuntime,
  createSoftCooldownStore,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import {
  classifyCatalogEntry,
  classifyModelId,
  isModelChatEligible,
  MODEL_MODALITIES,
  projectHealthModality,
  ROUTER_PURPOSES,
  routerPurposeFor,
} from '../src/providers/model-modality.ts';
import { createRoutingTargetStateStore } from '../src/routing/target-state.ts';
import { createModelHealthStore, modelHealthKey } from '../src/storage/model-health-store.ts';
import {
  actor,
  selfServiceFixture,
  syntheticUpstream,
  type UpstreamReply,
} from './helpers/self-service-fixture.ts';

type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;
const healthSql = await readFile(
  new URL('../contracts/sql/model-health.sql', import.meta.url),
  'utf8',
);
const auditIndexSql = `
  CREATE INDEX IF NOT EXISTS gateway_audit_succeeded_time_idx
    ON gateway_audit_events (occurred_at_ms DESC, event_id DESC)
    WHERE kind IN ('attempt', 'delegated-attempt')
      AND details->>'outcome' = 'succeeded';`;
const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];

function model(id: string, accountId = 'one', upstreamModelId = id) {
  return { id, accountId, upstreamModelId };
}

function arbitraryPrompt() {
  return 'synthetic private prompt';
}

async function installHealth(f: Fixture) {
  await f.exec(healthSql);
}

async function insertLegacyModel(
  f: Fixture,
  input: {
    readonly id: string;
    readonly accountId?: string;
    readonly upstreamModelId: string;
    readonly enabled?: boolean;
    readonly extra?: Record<string, unknown>;
  },
) {
  const definition = {
    id: input.id,
    accountId: input.accountId ?? 'one',
    upstreamModelId: input.upstreamModelId,
    basePath: '/v1',
    enabled: input.enabled ?? true,
    capabilities: ['text'],
    maxInputTokens: 32768,
    maxOutputTokens: 4096,
    liabilityCeilingUsd: '1',
    timeoutMs: 30000,
    ...(input.extra ?? {}),
  };
  await f.connection.query(
    'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
    [definition.id, definition.accountId, JSON.stringify(definition), 1000],
  );
}

function revisionOf(result: unknown): string | undefined {
  return typeof result === 'object' && result !== null && 'revision' in result
    ? (result as { revision?: string }).revision
    : undefined;
}

async function insertRouter(f: Fixture, routers: unknown) {
  await f.connection.query(
    'UPDATE self_service_router_configuration SET generation=generation+1,routers=$1::jsonb WHERE singleton=true',
    [JSON.stringify(routers)],
  );
}

let requestSeq = 0;
async function chat(
  runtime: ReturnType<typeof createSelfServiceRuntime>,
  principal: Awaited<ReturnType<Fixture['principal']>>,
  modelId: string,
) {
  return runtime.playground(
    principal,
    { model: modelId, messages: [{ role: 'user', content: arbitraryPrompt() }] },
    new AbortController().signal,
    `health-runtime-${++requestSeq}`,
  );
}

function okCompletion(modelName: string) {
  return JSON.stringify({
    id: 'response',
    object: 'chat.completion',
    created: 1,
    model: modelName,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: `Answer ${modelName}` },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  });
}

function runtimeFor(
  f: Fixture,
  reply: (modelId: string) => UpstreamReply,
  options: {
    readonly now?: () => number;
    readonly jevChoice?: ManagementJevChoicePort;
    readonly connection?: SelfServiceRuntimePorts['connection'];
    readonly targetStateStore?: SelfServiceRuntimePorts['targetStateStore'];
  } = {},
) {
  return createSelfServiceRuntime({
    connection: options.connection ?? f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: options.now ?? (() => 1000),
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticUpstream(({ body }) => {
      const modelId = (JSON.parse(body) as { model: string }).model;
      return reply(modelId);
    }),
    ...(options.jevChoice ? { jevChoice: options.jevChoice } : {}),
    ...(options.targetStateStore ? { targetStateStore: options.targetStateStore } : {}),
  });
}

test('Phase 2 modality projection preserves legacy taxonomy and maps Phase 1 fine labels', () => {
  assert.deepEqual(MODEL_MODALITIES, [
    'chat',
    'image',
    'video',
    'audio',
    'embeddings',
    'rerank',
    'moderation',
    'unknown',
  ]);
  assert.deepEqual(ROUTER_PURPOSES, [
    'chat',
    'embeddings',
    'rerank',
    'image',
    'audio-stt',
    'audio-tts',
    'completion',
    'other',
  ]);
  const cases = [
    ['fastino/gliner2-pii', 'other', 'other', false],
    ['bigcode/starcoder2-15b', 'completion', 'completion', false],
    ['gpt-3.5-turbo-instruct', 'completion', 'completion', false],
    ['openai/whisper-large-v3', 'audio-stt', 'audio-stt', false],
    ['openai/tts-1-hd', 'audio-tts', 'audio-tts', false],
    ['sora-2', 'other', 'other', false],
    ['openai/gpt-4o', 'chat', 'chat', true],
    ['mystery-vendor/opaque-v1', 'unknown', 'chat', true],
  ] as const;
  for (const [id, health, purpose, chatEligible] of cases) {
    const classification = classifyModelId(id);
    const projected = projectHealthModality(classification, id);
    assert.equal(projected, health, id);
    assert.equal(routerPurposeFor(projected), purpose, id);
    assert.equal(isModelChatEligible(classification, id), chatEligible, id);
  }
  const gliner = classifyModelId('fastino/gliner2-pii');
  assert.equal(isModelChatEligible(gliner, 'fastino/gliner2-pii', true), true);

  // Provider evidence always wins over ID heuristics.
  const providerChat = classifyCatalogEntry('openai', 'fastino/gliner2-pii', {
    id: 'fastino/gliner2-pii',
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  });
  assert.equal(providerChat.modality, 'chat');
  assert.equal(providerChat.classificationSource, 'provider');
  assert.equal(projectHealthModality(providerChat, 'fastino/gliner2-pii'), 'chat');
  assert.equal(isModelChatEligible(providerChat, 'fastino/gliner2-pii'), true);
  const providerBlocked = classifyCatalogEntry('openai', 'gpt-4o', {
    id: 'gpt-4o',
    architecture: { input_modalities: ['text'], output_modalities: ['embeddings'] },
  });
  assert.equal(projectHealthModality(providerBlocked, 'gpt-4o'), 'embeddings');
  assert.equal(isModelChatEligible(providerBlocked, 'gpt-4o', true), false);
});

test('gliner2-pii and starcoder2-15b stay visible, never auto-sync, and stay out of default chat discovery and 2-8 Jev shortlist until manual opt-in', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    const catalog = parseModelCatalog('openai', {
      data: [
        { id: 'gpt-4o-mini', pricing: { prompt: '0', completion: '0' } },
        { id: 'fastino/gliner2-pii', pricing: { prompt: '0', completion: '0' } },
        { id: 'bigcode/starcoder2-15b', pricing: { prompt: '0', completion: '0' } },
      ],
    });
    assert.ok(catalog);
    await f.service.synchronizeModels(actor, 'one', catalog.models);
    assert.deepEqual((await f.service.listModels()).map((entry) => entry.upstreamModelId).sort(), [
      'gpt-4o-mini',
    ]);

    await insertLegacyModel(f, { id: 'gliner', upstreamModelId: 'fastino/gliner2-pii' });
    await insertLegacyModel(f, { id: 'starcoder', upstreamModelId: 'bigcode/starcoder2-15b' });
    await insertLegacyModel(f, { id: 'chat-one', upstreamModelId: 'claude-3-5-sonnet' });
    await insertLegacyModel(f, { id: 'chat-two', upstreamModelId: 'gpt-4o' });
    await insertRouter(f, [
      {
        id: 'router/jev-health',
        purpose: 'chat',
        enabled: true,
        strategy: 'jev',
        candidates: [
          { modelId: 'starcoder', priority: 0, weight: 1 },
          { modelId: 'gliner', priority: 0, weight: 1 },
          { modelId: 'chat-one', priority: 0, weight: 1 },
          { modelId: 'chat-two', priority: 0, weight: 1 },
        ],
        maxAttempts: 4,
        totalTimeoutMs: 60000,
        sharePrompt: false,
      },
    ]);
    const principal = await f.principal('user:gliner', ALLOW_ALL);
    const projected = await f.service.listProjectedModels();
    const byId = new Map(projected.map((row) => [row.id, row]));
    assert.equal(byId.get('gliner')?.healthModality, 'other');
    assert.equal(byId.get('gliner')?.purpose, 'other');
    assert.equal(byId.get('starcoder')?.healthModality, 'completion');
    assert.equal(byId.get('starcoder')?.purpose, 'completion');

    const jevSeen: string[][] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.sanhouse.kr',
      decide: async ({ candidates }) => {
        jevSeen.push(candidates.map((entry) => entry.id));
        return {
          outcome: 'selected',
          choice: candidates[0]?.id ?? null,
          fallbackStrategy: 'priority',
        };
      },
    };
    const runtime = runtimeFor(f, (modelId) => ({ body: okCompletion(modelId) }), { jevChoice });
    const listed = await runtime.listPublishedModels(principal);
    assert.ok(!listed.some((entry) => entry.alias === 'gliner' || entry.alias === 'starcoder'));
    const answer = await chat(runtime, principal, 'router/jev-health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.ok(jevSeen.length >= 1);
    for (const options of jevSeen) {
      assert.ok(options.length >= 2 && options.length <= 8, JSON.stringify(options));
      assert.ok(!options.includes('starcoder'));
      assert.ok(!options.includes('gliner'));
    }

    // Explicitly audited opt-in makes gliner chat-eligible and visible.
    const disabled = await f.service.writeModel(actor, {
      action: 'set-enabled',
      id: 'gliner',
      enabled: false,
    });
    assert.match(revisionOf(disabled) ?? '', /^[0-9a-f]{64}$/u);
    const enabled = await f.service.writeModel(actor, {
      action: 'set-enabled',
      id: 'gliner',
      enabled: true,
      allowUnclassified: true,
    });
    assert.match(revisionOf(enabled) ?? '', /^[0-9a-f]{64}$/u);
    const optedIn = (await f.service.listModels()).find((entry) => entry.id === 'gliner');
    assert.equal(optedIn?.chatOptIn, true);
    jevSeen.length = 0;
    await chat(runtime, principal, 'router/jev-health');
    assert.ok(jevSeen[0]?.includes('gliner'));
    assert.ok(!jevSeen[0]?.includes('starcoder'));
  } finally {
    await f.close();
  }
});

test('router purpose is strict, old editor omission preserves non-chat purpose, validation is per router, and non-chat purposes are config-only', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('chat-ok', 'one', 'gpt-4o-mini')],
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { ...model('painter', 'one', 'acme-image-assistant'), enabled: false },
    });
    await insertLegacyModel(f, { id: 'legacy-mismatch', upstreamModelId: 'acme-image-assistant' });

    const saved = await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/images',
          purpose: 'image',
          strategy: 'priority',
          candidates: [{ modelId: 'painter', priority: 0, weight: 1 }],
        },
        {
          id: 'router/chat',
          strategy: 'priority',
          candidates: [{ modelId: 'chat-ok', priority: 0, weight: 1 }],
        },
      ],
    });
    assert.equal(saved.routers[0]?.purpose, 'image');
    assert.equal(saved.routers[1]?.purpose, 'chat');

    // Old editor omits purpose: preserve the stored image purpose.
    await f.service.saveRouters(actor, {
      expectedGeneration: saved.generation,
      routers: [
        {
          id: 'router/images',
          strategy: 'priority',
          candidates: [{ modelId: 'painter', priority: 0, weight: 1 }],
        },
        {
          id: 'router/chat',
          strategy: 'priority',
          candidates: [{ modelId: 'chat-ok', priority: 0, weight: 1 }],
        },
      ],
    });
    assert.equal(
      (await f.service.listRouters()).routers.find((router) => router.id === 'router/images')
        ?.purpose,
      'image',
    );

    // Non-chat purposes are config-only: hidden from discovery and rejected on chat invocation.
    const principal = await f.principal('user:router-purpose', ALLOW_ALL);
    let contact = 0;
    const runtime = runtimeFor(f, (modelId) => {
      contact++;
      return { body: okCompletion(modelId) };
    });
    const listed = await runtime.listPublishedModels(principal);
    assert.ok(
      !listed.some((entry) => entry.alias === 'router/images' || entry.alias === 'painter'),
    );
    const refused = await chat(runtime, principal, 'router/images');
    assert.equal(refused.status, 400);
    assert.equal(
      (refused.body as { error?: { code?: string } }).error?.code,
      'model_modality_unsupported',
    );
    assert.equal(contact, 0);

    // New mismatch additions are rejected per router, even if that model exists elsewhere.
    await insertRouter(f, [
      {
        id: 'router/legacy-chat',
        purpose: 'chat',
        enabled: true,
        strategy: 'priority',
        candidates: [{ modelId: 'legacy-mismatch', priority: 0, weight: 1 }],
        maxAttempts: 4,
        totalTimeoutMs: 60000,
        sharePrompt: false,
      },
    ]);
    const generation = (await f.service.listRouters()).generation;
    await assert.rejects(
      f.service.saveRouters(actor, {
        expectedGeneration: generation,
        routers: [
          {
            id: 'router/copied',
            strategy: 'priority',
            candidates: [{ modelId: 'legacy-mismatch', priority: 0, weight: 1 }],
          },
        ],
      }),
      (error: unknown) =>
        error instanceof SelfServiceError && error.code === 'model_modality_unsupported',
    );
    // Existing same-purpose legacy mismatch can be kept or removed.
    await f.service.saveRouters(actor, {
      expectedGeneration: generation,
      routers: [
        {
          id: 'router/legacy-chat',
          strategy: 'priority',
          candidates: [
            { modelId: 'legacy-mismatch', priority: 0, weight: 1 },
            { modelId: 'chat-ok', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const nextGeneration = (await f.service.listRouters()).generation;
    await f.service.saveRouters(actor, {
      expectedGeneration: nextGeneration,
      routers: [
        {
          id: 'router/legacy-chat',
          strategy: 'priority',
          candidates: [{ modelId: 'chat-ok', priority: 0, weight: 1 }],
        },
      ],
    });
    const cleanGeneration = (await f.service.listRouters()).generation;

    // Purpose change validates every candidate against the new purpose.
    await assert.rejects(
      f.service.saveRouters(actor, {
        expectedGeneration: cleanGeneration,
        routers: [
          {
            id: 'router/legacy-chat',
            purpose: 'image',
            strategy: 'priority',
            candidates: [{ modelId: 'chat-ok', priority: 0, weight: 1 }],
          },
        ],
      }),
      (error: unknown) =>
        error instanceof SelfServiceError && error.code === 'model_modality_unsupported',
    );
  } finally {
    await f.close();
  }
});

test('chatOptIn is stored only from audited allowUnclassified, reflected in revisions, retained on same-binding edits, and cleared on disable or rebind', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        model: model('heuristic', 'one', 'acme-image-assistant'),
      }),
      (error: unknown) =>
        error instanceof SelfServiceError && error.code === 'model_modality_unsupported',
    );
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: { ...model('client-opt-in', 'one', 'acme-image-assistant'), chatOptIn: true },
      }),
      (error: unknown) => error instanceof SelfServiceError && error.status === 400,
    );
    const created = await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { ...model('heuristic', 'one', 'acme-image-assistant'), enabled: true },
    });
    assert.match(revisionOf(created) ?? '', /^[0-9a-f]{64}$/u);
    const storedBefore = (
      await f.connection.query(
        "SELECT definition FROM self_service_registered_models WHERE model_id='heuristic'",
        [],
      )
    ).rows[0] as { definition: Record<string, unknown> };
    assert.equal(storedBefore.definition.chatOptIn, true);

    const projected = (await f.service.listProjectedModels()).find(
      (entry) => entry.id === 'heuristic',
    );
    assert.equal(projected?.healthModality, 'image');
    assert.equal(projected?.purpose, 'image');
    assert.equal(projected?.chatOptIn, true);

    // Same-binding settings edit without allowUnclassified retains chatOptIn.
    const edited = await f.service.writeModel(actor, {
      action: 'update',
      model: {
        ...model('heuristic', 'one', 'acme-image-assistant'),
        enabled: true,
        maxOutputTokens: 2048,
      },
    });
    assert.notEqual(revisionOf(edited), revisionOf(created));
    const storedEdited = (
      await f.connection.query(
        "SELECT definition FROM self_service_registered_models WHERE model_id='heuristic'",
        [],
      )
    ).rows[0] as { definition: Record<string, unknown> };
    assert.equal(storedEdited.definition.chatOptIn, true);

    // Disabling clears chatOptIn and changes revision; re-enabling needs audited confirmation.
    const disabled = await f.service.writeModel(actor, {
      action: 'set-enabled',
      id: 'heuristic',
      enabled: false,
    });
    const storedDisabled = (
      await f.connection.query(
        "SELECT definition FROM self_service_registered_models WHERE model_id='heuristic'",
        [],
      )
    ).rows[0] as { definition: Record<string, unknown> };
    assert.equal(Object.hasOwn(storedDisabled.definition, 'chatOptIn'), false);
    await assert.rejects(
      f.service.writeModel(actor, { action: 'set-enabled', id: 'heuristic', enabled: true }),
      (error: unknown) =>
        error instanceof SelfServiceError && error.code === 'model_modality_unsupported',
    );
    const reenabled = await f.service.writeModel(actor, {
      action: 'set-enabled',
      id: 'heuristic',
      enabled: true,
      allowUnclassified: true,
    });
    assert.notEqual(revisionOf(reenabled), revisionOf(disabled));

    // Rebind to ordinary chat model clears chatOptIn.
    const rebound = await f.service.writeModel(actor, {
      action: 'update',
      model: { ...model('heuristic', 'one', 'gpt-4o-mini'), enabled: true },
    });
    assert.match(revisionOf(rebound) ?? '', /^[0-9a-f]{64}$/u);
    const storedRebound = (
      await f.connection.query(
        "SELECT definition FROM self_service_registered_models WHERE model_id='heuristic'",
        [],
      )
    ).rows[0] as { definition: Record<string, unknown> };
    assert.equal(Object.hasOwn(storedRebound.definition, 'chatOptIn'), false);
    const auditOps = (
      await f.connection.query(
        "SELECT operation FROM self_service_management_audit WHERE resource_id='heuristic' ORDER BY event_id",
        [],
      )
    ).rows.map((row) => (row as { operation: string }).operation);
    assert.ok(auditOps.includes('model:unclassified:create'));
    assert.ok(auditOps.includes('model:unclassified:set-enabled'));
  } finally {
    await f.close();
  }
});

test('absent health SQL keeps legacy routing, full SQL records failure cooldowns and skips cooled candidates, and read-only SQL consumes cooldowns without writes', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('beta')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/health',
          strategy: 'priority',
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:health', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    const calls: string[] = [];
    const reply = (modelId: string): UpstreamReply =>
      modelId === 'alpha'
        ? { status: 503, body: '{"error":"upstream secret body"}' }
        : { body: okCompletion(modelId) };
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return reply(modelId);
      },
      { now: () => clock },
    );

    // Absent table: legacy request still falls over within one request and repeats next time.
    let answer = await chat(runtime, principal, 'router/health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
    calls.length = 0;
    answer = await chat(runtime, principal, 'router/health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    // Full table: alpha failure records a short cooldown and is skipped next request.
    calls.length = 0;
    await installHealth(f);
    answer = await chat(runtime, principal, 'router/health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
    const healthStore = createModelHealthStore(f.connection);
    const recorded = await healthStore.getHealthMap(['one']);
    const alphaKey = modelHealthKey('one', 'alpha');
    const betaKey = modelHealthKey('one', 'beta');
    assert.equal(recorded.get(alphaKey)?.status, 'error');
    assert.equal(recorded.get(alphaKey)?.cooldownKind, 'short');
    assert.equal(recorded.get(alphaKey)?.reasonCode, 'http_5xx');
    assert.equal(recorded.get(alphaKey)?.consecutiveFailures, 1);
    assert.equal(recorded.get(alphaKey)?.cooldownUntilMs, clock + 30_000);
    assert.equal(recorded.get(betaKey)?.status, 'ok');
    assert.equal(recorded.get(betaKey)?.reasonCode, 'http_200');

    calls.length = 0;
    answer = await chat(runtime, principal, 'router/health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(calls, ['beta']);

    // Expiry retries alpha; second transient failure uses the 60s step and store double-increments.
    clock += 30_001;
    calls.length = 0;
    answer = await chat(runtime, principal, 'router/health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
    const second = (await healthStore.getHealthMap(['one'])).get(alphaKey);
    assert.equal(second?.consecutiveFailures, 2);
    assert.equal(second?.cooldownUntilMs, clock + 60_000);

    // Read-only role consumes existing cooldown rows without writing new outcomes.
    await f.exec(`DELETE FROM model_health_state`);
    await healthStore.recordHealthResult({
      accountId: 'one',
      modelId: 'alpha',
      status: 'rate_limited',
      cooldownKind: 'short',
      cooldownUntilMs: clock + 45_000,
      httpStatus: 429,
      reasonCode: 'http_429',
      checkedAtMs: clock,
      source: 'runtime',
    });
    const role = `health_reader_${Date.now()}_${Math.floor(Math.random() * 10_000)}`;
    await f.exec(`
      CREATE ROLE ${role};
      GRANT USAGE ON SCHEMA public TO ${role};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role};
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${role};
      REVOKE INSERT, UPDATE, DELETE ON model_health_state FROM ${role};
    `);
    const readOnlyConnection: SelfServiceRuntimePorts['connection'] = {
      query: (sql, params) =>
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          return tx.query(sql, params);
        }),
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          return callback(tx);
        }),
    };
    const readOnlyCalls: string[] = [];
    const readOnlyRuntime = runtimeFor(
      f,
      (modelId) => {
        readOnlyCalls.push(modelId);
        return { body: okCompletion(modelId) };
      },
      { now: () => clock, connection: readOnlyConnection },
    );
    answer = await chat(readOnlyRuntime, principal, 'router/health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(readOnlyCalls, ['beta']);
    const untouched = (await healthStore.getHealthMap(['one'])).get(alphaKey);
    assert.equal(untouched?.status, 'rate_limited');
    assert.equal(untouched?.cooldownUntilMs, clock + 45_000);
    assert.equal((await healthStore.getHealthMap(['one'])).get(betaKey), undefined);

    // Incompatible shape degrades to legacy routing without crashing.
    await f.exec('ALTER TABLE model_health_state DROP COLUMN reason_code');
    readOnlyCalls.length = 0;
    const brokenRuntime = runtimeFor(
      f,
      (modelId) => {
        readOnlyCalls.push(modelId);
        return { body: okCompletion(modelId) };
      },
      { now: () => clock },
    );
    answer = await chat(brokenRuntime, principal, 'router/health');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(readOnlyCalls, ['alpha']);
  } finally {
    await f.close();
  }
});

test('manual reset clears durable cooldown and durable ok resets an older local target block', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('beta')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/reset',
          strategy: 'priority',
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:reset', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let alphaFails = true;
    const calls: string[] = [];
    const stateStore = createRoutingTargetStateStore({ failureThreshold: 1 });
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'alpha' && alphaFails
          ? { status: 404, body: JSON.stringify({ detail: 'Not Found' }) }
          : { body: okCompletion(modelId) };
      },
      { now: () => clock, targetStateStore: stateStore },
    );
    // Absent health SQL: legacy breaker opens the local target state for alpha.
    const first = await chat(runtime, principal, 'router/reset');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
    assert.ok(stateStore.snapshot(clock).some((entry) => entry.circuit === 'open'));

    // Full SQL plus durable ok record resets the older local block during planning.
    await installHealth(f);
    const healthStore = createModelHealthStore(f.connection);
    await healthStore.recordHealthResult({
      accountId: 'one',
      modelId: 'alpha',
      status: 'ok',
      cooldownKind: 'none',
      cooldownUntilMs: null,
      httpStatus: 200,
      reasonCode: 'http_200',
      checkedAtMs: clock,
      source: 'runtime',
    });
    alphaFails = false;
    calls.length = 0;
    const second = await chat(runtime, principal, 'router/reset');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(calls, ['alpha']);

    // Durable 404 failure is recorded and suppresses the duplicate local failure block.
    alphaFails = true;
    calls.length = 0;
    const third = await chat(runtime, principal, 'router/reset');
    assert.equal(third.status, 200, JSON.stringify(third.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
    const failed = (await healthStore.getHealthMap(['one'])).get(modelHealthKey('one', 'alpha'));
    assert.equal(failed?.status, 'not_found');
    assert.equal(failed?.cooldownUntilMs, clock + 86_400_000);

    // Manual reset clears the durable cooldown; the durable writer never opened a local block.
    await healthStore.resetHealth('one', 'alpha', clock + 1);
    alphaFails = false;
    clock += 2;
    calls.length = 0;
    const fourth = await chat(runtime, principal, 'router/reset');
    assert.equal(fourth.status, 200, JSON.stringify(fourth.body));
    assert.deepEqual(calls, ['alpha']);
  } finally {
    await f.close();
  }
});

test('verified HTTP 200 ranking requires numeric 200, current routeVersion and readable indexed audit; flexible priority ranks within fallbackTier', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('beta')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/rank',
          strategy: 'priority',
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 0, weight: 1 },
          ],
        },
        {
          id: 'router/priority',
          strategy: 'priority',
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    await installHealth(f);
    await f.exec(auditIndexSql);
    const principal = await f.principal('user:rank', ALLOW_ALL);
    const calls: string[] = [];
    const runtime = runtimeFor(f, (modelId) => {
      calls.push(modelId);
      return { body: okCompletion(modelId) };
    });
    const first = await chat(runtime, principal, 'router/rank');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['alpha']);
    const trace = (first.body as { trace?: { routeVersion?: string } }).trace?.routeVersion;
    assert.ok(trace);
    const succeededAudit = await f.connection.query(
      `SELECT details FROM gateway_audit_events WHERE kind='attempt' AND details->>'outcome'='succeeded'`,
      [],
    );
    assert.equal(
      (succeededAudit.rows[0] as { details: Record<string, unknown> }).details.httpStatus,
      200,
    );
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    const insertAudit = (details: Record<string, unknown>) =>
      f.connection.query(
        `INSERT INTO gateway_audit_events
           (occurred_at_ms, kind, request_id, principal_id, credential_id, policy_versions, details)
         VALUES ($1, $2, $3, 'human:x', 'cred-1', '[]'::jsonb, $4::jsonb)`,
        [1000, 'attempt', `seed-${Math.random()}`, JSON.stringify(details)],
      );
    await insertAudit({
      routeVersion: trace,
      modelAlias: 'router/rank',
      candidateId: 'beta',
      outcome: 'succeeded',
      httpStatus: 200,
    });
    calls.length = 0;
    const second = await chat(runtime, principal, 'router/rank');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(calls, ['beta']);

    // String httpStatus "200" and stale routeVersion do not verify.
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    await insertAudit({
      routeVersion: trace,
      modelAlias: 'router/rank',
      candidateId: 'beta',
      outcome: 'succeeded',
      httpStatus: '200',
    });
    await insertAudit({
      routeVersion: 'v-stale',
      modelAlias: 'router/rank',
      candidateId: 'beta',
      outcome: 'succeeded',
      httpStatus: 200,
    });
    calls.length = 0;
    await chat(runtime, principal, 'router/rank');
    assert.deepEqual(calls, ['alpha']);

    // Missing optional audit index degrades to unverified.
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    await insertAudit({
      routeVersion: trace,
      modelAlias: 'router/rank',
      candidateId: 'beta',
      outcome: 'succeeded',
      httpStatus: 200,
    });
    await f.exec('DROP INDEX gateway_audit_succeeded_time_idx');
    calls.length = 0;
    await chat(runtime, principal, 'router/rank');
    assert.deepEqual(calls, ['alpha']);
    await f.exec(auditIndexSql);

    // Unique delegated upstream identity within authorized scope can also verify.
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    await f.connection.query(
      `INSERT INTO gateway_audit_events
         (occurred_at_ms, kind, request_id, principal_id, credential_id, policy_versions, details)
       VALUES (1000, 'delegated-attempt', 'seed-delegated', 'human:x', 'cred-1', '[]'::jsonb, $1::jsonb)`,
      [
        JSON.stringify({
          routeVersion: trace,
          modelAlias: 'router/rank',
          upstreamModelId: 'beta',
          candidateIds: ['x'],
          authorizedProviderSlugs: ['one'],
          outcome: 'succeeded',
          httpStatus: 200,
        }),
      ],
    );
    calls.length = 0;
    await chat(runtime, principal, 'router/rank');
    assert.deepEqual(calls, ['beta']);

    // Flexible self-service priority treats saved priority as within-account order while preserving verified tier separation.
    const priorityFirst = await chat(runtime, principal, 'router/priority');
    assert.equal(priorityFirst.status, 200, JSON.stringify(priorityFirst.body));
    const priorityTrace = (priorityFirst.body as { trace?: { routeVersion?: string } }).trace
      ?.routeVersion;
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    await f.connection.query(
      `INSERT INTO gateway_audit_events
         (occurred_at_ms, kind, request_id, principal_id, credential_id, policy_versions, details)
       VALUES (1000, 'delegated-attempt', 'seed-delegated', 'human:x', 'cred-1', '[]'::jsonb, $1::jsonb)`,
      [
        JSON.stringify({
          routeVersion: priorityTrace,
          modelAlias: 'router/priority',
          upstreamModelId: 'beta',
          candidateIds: ['x'],
          authorizedProviderSlugs: ['one'],
          outcome: 'succeeded',
          httpStatus: 200,
        }),
      ],
    );
    calls.length = 0;
    await chat(runtime, principal, 'router/priority');
    assert.deepEqual(calls, ['beta']);
  } finally {
    await f.close();
  }
});

test('IAM denial precedes modality/health checks and no health write occurs for denied requests', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('beta')],
    });
    await insertLegacyModel(f, { id: 'blocked-image', upstreamModelId: 'acme-image-assistant' });
    await insertRouter(f, [
      {
        id: 'router/iam',
        purpose: 'chat',
        enabled: true,
        strategy: 'priority',
        candidates: [
          { modelId: 'alpha', priority: 0, weight: 1 },
          { modelId: 'beta', priority: 1, weight: 1 },
        ],
        maxAttempts: 4,
        totalTimeoutMs: 60000,
        sharePrompt: false,
      },
    ]);
    await installHealth(f);
    const allowed = await f.principal('user:iam-allowed', [
      ...ALLOW_ALL,
      { effect: 'Deny', actions: ['llm:InvokeModel'], resources: ['model:alpha'] },
    ]);
    const deniedAlias = await f.principal('user:iam-denied', [
      ...ALLOW_ALL,
      {
        effect: 'Deny',
        actions: ['llm:InvokeModel'],
        resources: ['model:router/iam', 'model:blocked-image'],
      },
    ]);
    const calls: string[] = [];
    const runtime = runtimeFor(f, (modelId) => {
      calls.push(modelId);
      return { body: okCompletion(modelId) };
    });
    const answer = await chat(runtime, allowed, 'router/iam');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(calls, ['beta']);
    const denied = await chat(runtime, deniedAlias, 'router/iam');
    assert.notEqual(denied.status, 200);
    const deniedModality = await chat(runtime, deniedAlias, 'blocked-image');
    assert.notEqual(deniedModality.status, 400);
    assert.equal(calls.includes('blocked-image'), false);
    const allowedModality = await chat(runtime, allowed, 'blocked-image');
    assert.equal(allowedModality.status, 400);
    assert.equal(
      (allowedModality.body as { error?: { code?: string } }).error?.code,
      'model_modality_unsupported',
    );
    const rows = await f.connection.query(
      'SELECT account_id, model_id FROM model_health_state',
      [],
    );
    assert.ok(!rows.rows.some((row) => (row as { model_id: string }).model_id === 'alpha'));
  } finally {
    await f.close();
  }
});

test('failover records durable health without fingerprint drift and never persists raw upstream text', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha'), model('beta')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/failover',
          strategy: 'priority',
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    await installHealth(f);
    const principal = await f.principal('user:failover', ALLOW_ALL);
    const clock = 1_750_000_000_000;
    const calls: string[] = [];
    const rawSecret = 'RAW_UPSTREAM_SECRET_9f8e7d6c';
    const rawPrompt = 'PROMPT_SECRET_1a2b3c';
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        if (modelId === 'alpha')
          return {
            status: 503,
            body: JSON.stringify({ error: { message: `${rawSecret} ${rawPrompt}` } }),
          };
        return { body: okCompletion(modelId) };
      },
      { now: () => clock },
    );
    const response = await runtime.playground(
      principal,
      { model: 'router/failover', messages: [{ role: 'user', content: rawPrompt }] },
      new AbortController().signal,
      'health-failover-raw',
    );
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
    const health = await createModelHealthStore(f.connection).getHealthMap(['one']);
    assert.equal(health.get(modelHealthKey('one', 'alpha'))?.status, 'error');
    assert.equal(health.get(modelHealthKey('one', 'alpha'))?.reasonCode, 'http_5xx');
    assert.equal(health.get(modelHealthKey('one', 'beta'))?.status, 'ok');
    const auditText = JSON.stringify(
      (await f.connection.query('SELECT details FROM gateway_audit_events', [])).rows,
    );
    const healthText = JSON.stringify(
      (await f.connection.query('SELECT * FROM model_health_state', [])).rows,
    );
    const responseText = JSON.stringify(response.body);
    for (const payload of [auditText, healthText, responseText]) {
      assert.equal(payload.includes(rawSecret), false);
      assert.equal(payload.includes(rawPrompt), false);
    }

    // Health state does not change the resolve fingerprint: same-request fallback already succeeded,
    // and the next request skips the cooling primary.
    calls.length = 0;
    const next = await chat(runtime, principal, 'router/failover');
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.deepEqual(calls, ['beta']);

    // 404 writes a 24h long cooldown.
    await f.connection.query('DELETE FROM model_health_state', []);
    const longRuntime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'alpha'
          ? { status: 404, body: JSON.stringify({ detail: 'Not Found' }) }
          : { body: okCompletion(modelId) };
      },
      { now: () => clock },
    );
    const longRes = await chat(longRuntime, principal, 'router/failover');
    assert.equal(longRes.status, 200, JSON.stringify(longRes.body));
    const longRecord = (await createModelHealthStore(f.connection).getHealthMap(['one'])).get(
      modelHealthKey('one', 'alpha'),
    );
    assert.equal(longRecord?.status, 'not_found');
    assert.equal(longRecord?.cooldownUntilMs, clock + 86_400_000);
  } finally {
    await f.close();
  }
});

test('failed 404 attempts persist enum-only diagnostics and canonical non-usage 404 shapes retry unverified', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('primary'), model('backup')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/404',
          strategy: 'priority',
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:404', ALLOW_ALL);
    const canonicalBodies = [
      'Not Found',
      '404 page not found',
      JSON.stringify({ detail: 'Not Found' }),
      JSON.stringify({ message: 'Not Found' }),
      JSON.stringify({ code: 404, message: 'Not Found' }),
      JSON.stringify({ error: 'Not Found' }),
    ];
    for (const body of canonicalBodies) {
      const calls: string[] = [];
      const runtime = runtimeFor(f, (modelId) => {
        calls.push(modelId);
        if (modelId === 'primary') return { status: 404, body };
        return { body: okCompletion(modelId) };
      });
      const result = await chat(runtime, principal, 'router/404');
      assert.equal(result.status, 200, `${body}: ${JSON.stringify(result.body)}`);
      assert.deepEqual(calls, ['primary', 'backup'], body);
      const trace = (
        result.body as {
          trace?: {
            attempts?: readonly {
              status: string;
              httpStatus?: number;
              possiblyBilled?: boolean;
              billingGuarantee?: string;
            }[];
          };
        }
      ).trace;
      assert.equal(trace?.attempts?.[0]?.status, 'failed', body);
      assert.equal(trace?.attempts?.[0]?.httpStatus, 404, body);
      assert.equal(trace?.attempts?.[0]?.possiblyBilled, true, body);
      assert.equal(trace?.attempts?.[0]?.billingGuarantee, 'unverified', body);
      const audit = await f.connection.query(
        `SELECT details FROM gateway_audit_events
         WHERE kind='attempt' AND details->>'outcome'='failed'
         ORDER BY event_id DESC LIMIT 1`,
        [],
      );
      const details = (audit.rows[0] as { details: Record<string, unknown> }).details;
      assert.equal(details.diagnosticReason, 'non-openai-no-usage-404', body);
      assert.equal(details.retryBlockedBy, 'none', body);
      assert.ok(
        typeof details.bodyShape === 'string' && details.bodyShape.length > 0,
        JSON.stringify(details),
      );
      assert.ok(
        typeof details.contentTypeClass === 'string' && details.contentTypeClass.length > 0,
        JSON.stringify(details),
      );
    }

    // A blocked 404 persists enum-only diagnostic fields and never any raw secret/body text.
    const secret = 'SECRET_404_BODY_TEXT';
    const blockedCalls: string[] = [];
    const blockedRuntime = runtimeFor(f, (modelId) => {
      blockedCalls.push(modelId);
      return {
        status: 404,
        body: JSON.stringify({
          error: { message: `${secret} generated_text` },
          usage: { prompt_tokens: 1 },
        }),
      };
    });
    const blocked = await chat(blockedRuntime, principal, 'router/404');
    assert.equal(blocked.status, 502);
    assert.deepEqual(blockedCalls, ['primary']);
    const blockedAudit = await f.connection.query(
      `SELECT details FROM gateway_audit_events
       WHERE kind='attempt' AND details->>'outcome'='failed'
       ORDER BY event_id DESC LIMIT 1`,
      [],
    );
    const blockedDetails = (blockedAudit.rows[0] as { details: Record<string, unknown> }).details;
    assert.equal(blockedDetails.diagnosticReason, 'usage-present');
    assert.equal(blockedDetails.bodyShape, 'json_object');
    assert.equal(blockedDetails.retryBlockedBy, 'usage');
    assert.equal(JSON.stringify(blockedDetails).includes(secret), false);
  } finally {
    await f.close();
  }
});

test('runtime 400/422 bounded complete error messages classify modality mismatch as 24h non_chat without persisting raw text', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha')],
    });
    await installHealth(f);
    const principal = await f.principal('user:400-422', ALLOW_ALL);
    const clock = 1_750_000_000_000;
    let reply: UpstreamReply = { status: 400, body: '{}' };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return reply;
      },
      { now: () => clock },
    );
    const healthStore = createModelHealthStore(f.connection);
    const healthKey = modelHealthKey('one', 'alpha');
    const rawMessages: string[] = [];
    const bodies: string[] = [];
    const cases = [
      {
        status: 400,
        message: 'This model does not support chat completions. PRIVATE_MARKER_400',
        statusCode: 'non_chat',
        cooldownKind: 'long',
        cooldownMs: 86_400_000,
        reasonCode: 'modality_mismatch',
      },
      {
        status: 422,
        message: 'This model does not support chat completions. PRIVATE_MARKER_422',
        statusCode: 'non_chat',
        cooldownKind: 'long',
        cooldownMs: 86_400_000,
        reasonCode: 'modality_mismatch',
      },
      {
        status: 400,
        message: 'This model does not support chat completions with images. PRIVATE_FEATURE_400',
        statusCode: 'error',
        cooldownKind: 'short',
        cooldownMs: 30_000,
        reasonCode: 'http_400',
      },
      {
        status: 422,
        message:
          'This model does not support chat completions with tools enabled. PRIVATE_FEATURE_422',
        statusCode: 'error',
        cooldownKind: 'short',
        cooldownMs: 30_000,
        reasonCode: 'http_422',
      },
      {
        status: 400,
        message: 'invalid parameter PRIVATE_ORDINARY_400',
        statusCode: 'error',
        cooldownKind: 'short',
        cooldownMs: 30_000,
        reasonCode: 'http_400',
      },
      {
        status: 422,
        message: 'invalid parameter PRIVATE_ORDINARY_422',
        statusCode: 'error',
        cooldownKind: 'short',
        cooldownMs: 30_000,
        reasonCode: 'http_422',
      },
    ] as const;
    for (const item of cases) {
      await f.connection.query('DELETE FROM model_health_state', []);
      rawMessages.push(item.message);
      reply = { status: item.status, body: JSON.stringify({ error: { message: item.message } }) };
      const response = await chat(runtime, principal, 'alpha');
      bodies.push(JSON.stringify(response.body));
      const row = (await healthStore.getHealthMap(['one'])).get(healthKey);
      assert.equal(row?.status, item.statusCode, `${item.status} ${item.message}`);
      assert.equal(row?.cooldownKind, item.cooldownKind, `${item.status} ${item.message}`);
      assert.equal(row?.reasonCode, item.reasonCode, `${item.status} ${item.message}`);
      assert.equal(row?.httpStatus, item.status, `${item.status} ${item.message}`);
      assert.equal(row?.cooldownUntilMs, clock + item.cooldownMs, `${item.status} ${item.message}`);
    }
    // Incomplete bounded 400 body must not reach modality classification: short cooldown only.
    await f.connection.query('DELETE FROM model_health_state', []);
    const incompleteMessage = `This model does not support chat completions. PRIVATE_INCOMPLETE_${'x'.repeat(17000)}`;
    rawMessages.push(incompleteMessage);
    reply = { status: 400, body: JSON.stringify({ error: { message: incompleteMessage } }) };
    await chat(runtime, principal, 'alpha');
    const incomplete = (await healthStore.getHealthMap(['one'])).get(healthKey);
    assert.equal(incomplete?.status, 'error');
    assert.equal(incomplete?.cooldownKind, 'short');
    assert.equal(incomplete?.cooldownUntilMs, clock + 30_000);
    assert.equal(incomplete?.reasonCode, 'http_400');

    const persisted = JSON.stringify({
      health: (await f.connection.query('SELECT * FROM model_health_state', [])).rows,
      audit: (await f.connection.query('SELECT * FROM gateway_audit_events', [])).rows,
      liabilities: (await f.connection.query('SELECT * FROM self_service_attempt_liabilities', []))
        .rows,
      management: (await f.connection.query('SELECT * FROM self_service_management_audit', []))
        .rows,
      responses: bodies,
    });
    for (const raw of rawMessages) {
      assert.equal(persisted.includes(raw), false);
    }
    assert.equal(persisted.includes('PRIVATE_'), false);
  } finally {
    await f.close();
  }
});

test('local HTTP 200 response-size and malformed-body rejections write no health cooldown while validated completion keeps httpStatus 200', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha')],
    });
    await installHealth(f);
    const principal = await f.principal('user:200-local', ALLOW_ALL);
    const clock = 1_750_000_000_000;
    let reply: UpstreamReply = { status: 200, body: '{}' };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return reply;
      },
      { now: () => clock },
    );
    const healthStore = createModelHealthStore(f.connection);
    const healthKey = modelHealthKey('one', 'alpha');
    const readAudit = async () =>
      (await f.connection.query('SELECT details FROM gateway_audit_events ORDER BY event_id', []))
        .rows as { details: Record<string, unknown> }[];

    // >1 MiB HTTP 200 response rejected locally at the size cap: no durable cooldown.
    reply = { status: 200, body: 'x'.repeat(1_048_577) };
    const oversized = await chat(runtime, principal, 'alpha');
    assert.notEqual(oversized.status, 200);
    assert.equal(calls.length, 1);
    assert.equal((await healthStore.getHealthMap(['one'])).get(healthKey), undefined);
    const oversizedAudit = await readAudit();
    assert.ok(!oversizedAudit.some((row) => row.details.outcome === 'succeeded'));
    assert.equal(
      oversizedAudit.find((row) => row.details.outcome === 'failed')?.details.httpStatus,
      200,
    );

    // Small malformed HTTP 200 response rejected locally during validation: no durable cooldown.
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    calls.length = 0;
    reply = { status: 200, body: '{"id":' };
    const malformed = await chat(runtime, principal, 'alpha');
    assert.notEqual(malformed.status, 200);
    assert.equal(calls.length, 1);
    assert.equal((await healthStore.getHealthMap(['one'])).get(healthKey), undefined);
    const malformedAudit = await readAudit();
    assert.ok(!malformedAudit.some((row) => row.details.outcome === 'succeeded'));
    assert.equal(
      malformedAudit.find((row) => row.details.outcome === 'failed')?.details.httpStatus,
      200,
    );

    // A validated completion still records ok health and the successful attempt marker.
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    reply = { status: 200, body: okCompletion('alpha') };
    const answered = await chat(runtime, principal, 'alpha');
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    const okRow = (await healthStore.getHealthMap(['one'])).get(healthKey);
    assert.equal(okRow?.status, 'ok');
    assert.equal(okRow?.httpStatus, 200);
    const successAudit = await readAudit();
    const succeeded = successAudit.filter((row) => row.details.outcome === 'succeeded');
    assert.equal(succeeded.length, 1);
    assert.equal(succeeded[0]?.details.httpStatus, 200);
  } finally {
    await f.close();
  }
});

test('bounded soft cooldown records 300s for complete non-usage 404, sinks cooled rows, expires, retains fallback, and clears on 200', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'one'), model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/soft',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:soft', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let alphaReply: UpstreamReply = {
      status: 404,
      body: JSON.stringify({ detail: 'Not Found' }),
    };
    let betaReply: UpstreamReply = { body: okCompletion('beta') };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'alpha' ? alphaReply : betaReply;
      },
      { now: () => clock },
    );
    const first = await chat(runtime, principal, 'router/soft');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    calls.length = 0;
    const second = await chat(runtime, principal, 'router/soft');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(calls, ['beta']);
    const secondTrace = (
      second.body as {
        trace?: { plannedCandidates?: readonly { candidateId: string }[] };
      }
    ).trace;
    assert.deepEqual(
      secondTrace?.plannedCandidates?.map((candidate) => candidate.candidateId),
      ['beta', 'alpha'],
    );

    // At the 300s boundary the entry has expired and alpha is fresh again.
    clock += 300_000;
    alphaReply = { body: okCompletion('alpha') };
    calls.length = 0;
    const expired = await chat(runtime, principal, 'router/soft');
    assert.equal(expired.status, 200, JSON.stringify(expired.body));
    assert.deepEqual(calls, ['alpha']);

    // Re-learn, then verify cooled fallback still works when the fresh peer fails and 200 clears it.
    alphaReply = { status: 404, body: JSON.stringify({ detail: 'Not Found' }) };
    betaReply = { status: 503, body: '{}' };
    calls.length = 0;
    const failed = await chat(runtime, principal, 'router/soft');
    assert.equal(failed.status, 502, JSON.stringify(failed.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    alphaReply = { body: okCompletion('alpha') };
    calls.length = 0;
    const fallback = await chat(runtime, principal, 'router/soft');
    assert.equal(fallback.status, 200, JSON.stringify(fallback.body));
    assert.deepEqual(calls, ['beta', 'alpha']);

    betaReply = { body: okCompletion('beta') };
    calls.length = 0;
    const cleared = await chat(runtime, principal, 'router/soft');
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.deepEqual(calls, ['alpha']);
  } finally {
    await f.close();
  }
});

test('bounded soft cooldown records 30s for a classified retryable attempt timeout', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [{ ...model('alpha', 'one'), timeoutMs: 500 }, model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/timeout',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:soft-timeout', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let alphaHangs = true;
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        if (modelId === 'alpha' && alphaHangs) return { hang: true };
        return { body: okCompletion(modelId) };
      },
      { now: () => clock },
    );
    const first = await chat(runtime, principal, 'router/timeout');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    clock += 29_999;
    calls.length = 0;
    const cooled = await chat(runtime, principal, 'router/timeout');
    assert.equal(cooled.status, 200, JSON.stringify(cooled.body));
    assert.deepEqual(calls, ['beta']);

    // At 30s the entry expires; alpha becomes eligible first again.
    clock += 1;
    alphaHangs = false;
    calls.length = 0;
    const expired = await chat(runtime, principal, 'router/timeout');
    assert.equal(expired.status, 200, JSON.stringify(expired.body));
    assert.deepEqual(calls, ['alpha']);
  } finally {
    await f.close();
  }
});

test('bounded soft cooldown isolates the same upstream model on distinct accounts', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'alpha', accountId: 'one', upstreamModelId: 'shared/model' },
        { id: 'beta', accountId: 'two', upstreamModelId: 'shared/model' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/shared',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:soft-shared', ALLOW_ALL);
    let contacts = 0;
    const runtime = runtimeFor(f, () => {
      contacts++;
      return contacts === 1
        ? { status: 404, body: JSON.stringify({ detail: 'Not Found' }) }
        : { body: okCompletion('shared/model') };
    });
    const first = await chat(runtime, principal, 'router/shared');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(contacts, 2);
    const second = await chat(runtime, principal, 'router/shared');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const trace = (
      second.body as unknown as { trace?: { attempts?: readonly { candidateId: string }[] } }
    ).trace;
    assert.equal(trace?.attempts?.[0]?.candidateId, 'beta');
  } finally {
    await f.close();
  }
});

test('durable read-only DB ok and manual_reset clear newer soft cooldown entries', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'one'), model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/readonly-soft',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    await installHealth(f);
    const principal = await f.principal('user:soft-readonly', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    const role = `soft_reader_${Date.now()}_${Math.floor(Math.random() * 10_000)}`;
    await f.exec(`
      CREATE ROLE ${role};
      GRANT USAGE ON SCHEMA public TO ${role};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role};
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${role};
      REVOKE INSERT, UPDATE, DELETE ON model_health_state FROM ${role};
    `);
    const readOnlyConnection: SelfServiceRuntimePorts['connection'] = {
      query: (sql, params) =>
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          return tx.query(sql, params);
        }),
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          return callback(tx);
        }),
    };
    let alphaReply: UpstreamReply = {
      status: 404,
      body: JSON.stringify({ detail: 'Not Found' }),
    };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'alpha' ? alphaReply : { body: okCompletion(modelId) };
      },
      { now: () => clock, connection: readOnlyConnection },
    );
    const first = await chat(runtime, principal, 'router/readonly-soft');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    calls.length = 0;
    const cooled = await chat(runtime, principal, 'router/readonly-soft');
    assert.equal(cooled.status, 200, JSON.stringify(cooled.body));
    assert.deepEqual(calls, ['beta']);

    const healthStore = createModelHealthStore(f.connection);
    await healthStore.recordHealthResult({
      accountId: 'one',
      modelId: 'alpha',
      status: 'ok',
      cooldownKind: 'none',
      cooldownUntilMs: null,
      httpStatus: 200,
      reasonCode: 'http_200',
      checkedAtMs: clock + 10,
      source: 'runtime',
    });
    clock += 10;
    alphaReply = { body: okCompletion('alpha') };
    calls.length = 0;
    const dbOk = await chat(runtime, principal, 'router/readonly-soft');
    assert.equal(dbOk.status, 200, JSON.stringify(dbOk.body));
    assert.deepEqual(calls, ['alpha']);

    alphaReply = { status: 404, body: JSON.stringify({ detail: 'Not Found' }) };
    calls.length = 0;
    const relearned = await chat(runtime, principal, 'router/readonly-soft');
    assert.equal(relearned.status, 200, JSON.stringify(relearned.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
    await healthStore.resetHealth('one', 'alpha', clock + 50);
    clock += 50;
    alphaReply = { body: okCompletion('alpha') };
    calls.length = 0;
    const manualReset = await chat(runtime, principal, 'router/readonly-soft');
    assert.equal(manualReset.status, 200, JSON.stringify(manualReset.body));
    assert.deepEqual(calls, ['alpha']);
  } finally {
    await f.close();
  }
});

test('failed durable health writes fall back cleanly to bounded soft cooldown', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'one'), model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/db-fail',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    await installHealth(f);
    const principal = await f.principal('user:soft-dbfail', ALLOW_ALL);
    const clock = 1_750_000_000_000;
    const wrappedConnection: SelfServiceRuntimePorts['connection'] = {
      query: (sql, params) =>
        sql.includes('INSERT INTO model_health_state')
          ? Promise.reject(new Error('durable write failed'))
          : f.connection.query(sql, params),
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          const wrappedTx: typeof tx = {
            exec: (sql) => tx.exec(sql),
            query: (sql, params) =>
              sql.includes('INSERT INTO model_health_state')
                ? Promise.reject(new Error('durable write failed'))
                : tx.query(sql, params),
            ...(tx.optional
              ? {
                  optional: (inner) =>
                    tx.optional?.(inner) ?? Promise.reject(new Error('optional')),
                }
              : {}),
          };
          return callback(wrappedTx);
        }),
    };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'alpha'
          ? { status: 404, body: JSON.stringify({ detail: 'Not Found' }) }
          : { body: okCompletion(modelId) };
      },
      { now: () => clock, connection: wrappedConnection },
    );
    const first = await chat(runtime, principal, 'router/db-fail');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    calls.length = 0;
    const second = await chat(runtime, principal, 'router/db-fail');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(calls, ['beta']);
    const trace = (
      second.body as unknown as {
        trace?: { plannedCandidates?: readonly { candidateId: string }[] };
      }
    ).trace;
    assert.equal(trace?.plannedCandidates?.[0]?.candidateId, 'beta');
  } finally {
    await f.close();
  }
});

test('soft cooldown never learns from deadline, abort, partial 2xx, 429, or transient 429', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'one'), model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/no-learn',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:soft-veto', ALLOW_ALL);

    async function assertAlphaFresh(
      firstFailure: (
        calls: string[],
        setClock: (value: number) => void,
        abort: () => void,
      ) => UpstreamReply,
      options: { readonly deadline?: boolean; readonly advanceAfter?: number } = {},
    ) {
      let clock = 1_750_000_000_000;
      let first = true;
      let controller = new AbortController();
      const calls: string[] = [];
      const runtime = runtimeFor(
        f,
        (modelId) => {
          if (first && modelId === 'alpha') {
            first = false;
            return firstFailure(
              calls,
              (value) => {
                clock = value;
              },
              () => controller.abort(),
            );
          }
          calls.push(modelId);
          return { body: okCompletion(modelId) };
        },
        { now: () => clock },
      );
      controller = new AbortController();
      const requestBody = {
        model: 'router/no-learn',
        messages: [{ role: 'user', content: 'Hello' }],
      };
      if (options.deadline) {
        await runtime.playground(
          principal,
          requestBody,
          controller.signal,
          `soft-veto-deadline-${Math.random()}`,
          clock + 1_000,
        );
      } else {
        await runtime.playground(
          principal,
          requestBody,
          controller.signal,
          `soft-veto-${Math.random()}`,
        );
      }
      if (options.advanceAfter !== undefined) clock += options.advanceAfter;
      const next = await runtime.playground(
        principal,
        requestBody,
        new AbortController().signal,
        `soft-veto-next-${Math.random()}`,
      );
      assert.equal(next.status, 200, JSON.stringify(next.body));
      const trace = (
        next.body as unknown as { trace?: { attempts?: readonly { candidateId: string }[] } }
      ).trace;
      assert.equal(trace?.attempts?.[0]?.candidateId, 'alpha');
    }

    await assertAlphaFresh(
      (_calls, setClock) => {
        setClock(1_750_000_002_500);
        return { status: 503, body: '{}' };
      },
      { deadline: true },
    );
    await assertAlphaFresh((_calls, _setClock, abort) => {
      abort();
      return { status: 503, body: '{}' };
    });
    await assertAlphaFresh(() => ({
      status: 200,
      body: okCompletion('alpha'),
      closeBeforeEnd: true,
    }));
    await assertAlphaFresh(() => ({
      status: 429,
      body: JSON.stringify({ error: { code: 'rate_limit_exceeded' } }),
      closeBeforeEnd: true,
    }));
    await assertAlphaFresh(
      () => ({
        status: 429,
        body: JSON.stringify({ error: { code: 'rate_limit_exceeded' } }),
      }),
      { advanceAfter: 30_001 },
    );
  } finally {
    await f.close();
  }
});

test('runtime propagates started timeout to defer remaining account rows while keeping the planned trace original', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { ...model('alpha-0', 'one'), timeoutMs: 500 },
        model('alpha-1', 'one'),
        model('alpha-2', 'one'),
        model('beta-0', 'two'),
        model('beta-1', 'two'),
        model('beta-2', 'two'),
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/defer',
          strategy: 'priority',
          maxAttempts: 6,
          candidates: [
            { modelId: 'alpha-0', priority: 0, weight: 1 },
            { modelId: 'alpha-1', priority: 1, weight: 1 },
            { modelId: 'alpha-2', priority: 2, weight: 1 },
            { modelId: 'beta-0', priority: 3, weight: 1 },
            { modelId: 'beta-1', priority: 4, weight: 1 },
            { modelId: 'beta-2', priority: 5, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:defer-runtime', ALLOW_ALL);
    const calls: string[] = [];
    const runtime = runtimeFor(f, (modelId) => {
      calls.push(modelId);
      if (modelId === 'alpha-0') return { hang: true };
      if (modelId === 'beta-0') return { status: 503, body: '{}' };
      return { body: okCompletion(modelId) };
    });
    const result = await chat(runtime, principal, 'router/defer');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(calls, ['alpha-0', 'beta-0', 'beta-1']);
    const trace = (
      result.body as {
        trace?: {
          readonly plannedCandidates?: readonly { readonly candidateId: string }[];
          readonly attempts?: readonly { readonly candidateId: string }[];
        };
      }
    ).trace;
    assert.deepEqual(
      trace?.plannedCandidates?.map((candidate) => candidate.candidateId),
      ['alpha-0', 'beta-0', 'alpha-1', 'beta-1', 'alpha-2', 'beta-2'],
    );
    assert.deepEqual(
      trace?.attempts?.map((attempt) => attempt.candidateId),
      ['alpha-0', 'beta-0', 'beta-1'],
    );
  } finally {
    await f.close();
  }
});

test('soft cooldown store is bounded to 1024 insertion-ordered digest keys with refresh, eviction, and lazy TTL', () => {
  const store = createSoftCooldownStore();
  for (let index = 0; index < 1024; index++) {
    store.record(`account-${index}`, 'shared/model', 300_000, 1_000);
  }
  assert.equal(store.size(), 1024);
  assert.equal(store.isCooled('account-0', 'shared/model', 1_000), true);
  store.record('account-0', 'shared/model', 300_000, 1_001);
  store.record('account-overflow', 'shared/model', 300_000, 1_002);
  assert.equal(store.size(), 1024);
  assert.equal(store.isCooled('account-0', 'shared/model', 1_002), true);
  assert.equal(store.isCooled('account-1', 'shared/model', 1_002), false);
  assert.equal(store.isCooled('account-2', 'shared/model', 1_002), true);
  assert.equal(store.isCooled('account-2', 'shared/model', 301_000), false);
  assert.equal(store.size(), 1023);

  store.record('durable', 'model', 300_000, 2_000);
  store.reconcileDurable('durable', 'model', {
    status: 'ok',
    lastSource: 'runtime',
    lastCheckedAtMs: 1_999,
  });
  assert.equal(store.isCooled('durable', 'model', 2_000), true);
  store.reconcileDurable('durable', 'model', {
    status: 'ok',
    lastSource: 'runtime',
    lastCheckedAtMs: 2_000,
  });
  assert.equal(store.isCooled('durable', 'model', 2_000), false);

  store.record('manual', 'model', 300_000, 2_000);
  store.reconcileDurable('manual', 'model', {
    status: 'unverified',
    lastSource: 'manual_reset',
    lastCheckedAtMs: 2_000,
  });
  assert.equal(store.isCooled('manual', 'model', 2_000), false);
});

test('durable health taking over clears older bounded soft cooldown state', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'one'), model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/takeover',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:soft-takeover', ALLOW_ALL);
    let alphaReply: UpstreamReply = {
      status: 404,
      body: JSON.stringify({ detail: 'Not Found' }),
    };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'alpha' ? alphaReply : { body: okCompletion(modelId) };
      },
      { now: () => 1_750_000_000_000 },
    );
    const first = await chat(runtime, principal, 'router/takeover');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    await installHealth(f);
    alphaReply = { body: okCompletion('alpha') };
    calls.length = 0;
    const takenOver = await chat(runtime, principal, 'router/takeover');
    assert.equal(takenOver.status, 200, JSON.stringify(takenOver.body));
    assert.deepEqual(calls, ['alpha']);
  } finally {
    await f.close();
  }
});

test('failed usage or attempt-audit handoff never records a soft cooldown for a non-usage 404', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'one'), model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/soft-handoff',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:soft-handoff', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let failUsage = false;
    let failAttemptAudit = false;
    const shouldFail = (sql: string, params: readonly unknown[]) =>
      (failUsage && sql.includes('INSERT INTO usage_records')) ||
      (failAttemptAudit &&
        sql.includes('INSERT INTO gateway_audit_events') &&
        params[1] === 'attempt');
    const wrappedConnection: SelfServiceRuntimePorts['connection'] = {
      query: (sql, params) =>
        shouldFail(sql, params)
          ? Promise.reject(new Error('handoff failed'))
          : f.connection.query(sql, params),
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          const wrappedTx: typeof tx = {
            exec: (sql) => tx.exec(sql),
            query: (sql, params) =>
              shouldFail(sql, params)
                ? Promise.reject(new Error('handoff failed'))
                : tx.query(sql, params),
            ...(tx.optional
              ? {
                  optional: (inner) =>
                    tx.optional?.(inner) ?? Promise.reject(new Error('optional')),
                }
              : {}),
          };
          return callback(wrappedTx);
        }),
    };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'alpha'
          ? { status: 404, body: JSON.stringify({ detail: 'Not Found' }) }
          : { body: okCompletion(modelId) };
      },
      { now: () => clock, connection: wrappedConnection },
    );

    failUsage = true;
    calls.length = 0;
    const failedUsage = await chat(runtime, principal, 'router/soft-handoff');
    assert.notEqual(failedUsage.status, 200, JSON.stringify(failedUsage.body));
    assert.deepEqual(calls, ['alpha']);

    failUsage = false;
    calls.length = 0;
    const afterUsage = await chat(runtime, principal, 'router/soft-handoff');
    assert.equal(afterUsage.status, 200, JSON.stringify(afterUsage.body));
    assert.deepEqual(calls, ['alpha', 'beta']);

    clock += 300_000;
    failAttemptAudit = true;
    calls.length = 0;
    const failedAudit = await chat(runtime, principal, 'router/soft-handoff');
    assert.notEqual(failedAudit.status, 200, JSON.stringify(failedAudit.body));
    assert.deepEqual(calls, ['alpha']);

    failAttemptAudit = false;
    calls.length = 0;
    const afterAudit = await chat(runtime, principal, 'router/soft-handoff');
    assert.equal(afterAudit.status, 200, JSON.stringify(afterAudit.body));
    assert.deepEqual(calls, ['alpha', 'beta']);
  } finally {
    await f.close();
  }
});

test('verified-nonbillable direct OpenAI 404 records 300s soft cooldown while preserving billing guarantee', async () => {
  const f = await selfServiceFixture();
  try {
    await f.accounts.write(actor, {
      action: 'create',
      accountId: 'openai-direct',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
      label: 'OpenAI Direct',
      enabled: true,
      credential: 'synthetic-openai-secret',
    });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('alpha', 'openai-direct', 'gpt-4o-mini'), model('beta', 'two', 'gpt-4o')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/oa-soft',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:oa-soft', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let alphaReply: UpstreamReply = {
      status: 404,
      body: JSON.stringify({
        error: {
          message: 'The model `gpt-4o-mini` does not exist or you do not have access to it.',
          type: 'invalid_request_error',
          param: 'model',
          code: 'model_not_found',
        },
      }),
    };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'gpt-4o-mini' ? alphaReply : { body: okCompletion(modelId) };
      },
      { now: () => clock },
    );
    const first = await chat(runtime, principal, 'router/oa-soft');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['gpt-4o-mini', 'gpt-4o']);
    const firstAttempt = (
      first.body as {
        trace?: {
          attempts?: readonly {
            possiblyBilled?: boolean;
            billingGuarantee?: string;
            diagnosticReason?: string;
            disposition?: string;
          }[];
        };
      }
    ).trace?.attempts?.[0];
    assert.equal(firstAttempt?.possiblyBilled, false);
    assert.equal(firstAttempt?.billingGuarantee, 'verified-nonbillable');
    assert.equal(firstAttempt?.diagnosticReason, 'openai-model-not-found');
    assert.equal(firstAttempt?.disposition, 'failover');

    alphaReply = { body: okCompletion('gpt-4o-mini') };
    calls.length = 0;
    const second = await chat(runtime, principal, 'router/oa-soft');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(calls, ['gpt-4o']);
    const secondTrace = (
      second.body as {
        trace?: { plannedCandidates?: readonly { candidateId: string }[] };
      }
    ).trace;
    assert.equal(secondTrace?.plannedCandidates?.[0]?.candidateId, 'beta');

    clock += 300_000;
    calls.length = 0;
    const expired = await chat(runtime, principal, 'router/oa-soft');
    assert.equal(expired.status, 200, JSON.stringify(expired.body));
    assert.deepEqual(calls, ['gpt-4o-mini']);
  } finally {
    await f.close();
  }
});

test('soft cooldown clear epochs reject stale observations across 200, DB ok/manual_reset clears, and bounded clear-map eviction', () => {
  const store = createSoftCooldownStore();
  const staleBy200 = store.observe();
  store.clear('race-a', 'model');
  store.record('race-a', 'model', 300_000, 1_000, staleBy200);
  assert.equal(store.isCooled('race-a', 'model', 1_000), false);
  const freshAfter200 = store.observe();
  store.record('race-a', 'model', 300_000, 1_000, freshAfter200);
  assert.equal(store.isCooled('race-a', 'model', 1_000), true);

  const staleByDbOk = store.observe();
  store.reconcileDurable('race-b', 'model', {
    status: 'ok',
    lastSource: 'runtime',
    lastCheckedAtMs: 1_000,
  });
  store.record('race-b', 'model', 300_000, 1_000, staleByDbOk);
  assert.equal(store.isCooled('race-b', 'model', 1_000), false);
  const freshAfterDbOk = store.observe();
  store.record('race-b', 'model', 300_000, 1_000, freshAfterDbOk);
  assert.equal(store.isCooled('race-b', 'model', 1_000), true);

  const staleByManualReset = store.observe();
  store.reconcileDurable('race-c', 'model', {
    status: 'unverified',
    lastSource: 'manual_reset',
    lastCheckedAtMs: 1_000,
  });
  store.record('race-c', 'model', 300_000, 1_000, staleByManualReset);
  assert.equal(store.isCooled('race-c', 'model', 1_000), false);

  const olderDbObservation = store.observe();
  store.reconcileDurable('race-d', 'model', {
    status: 'ok',
    lastSource: 'runtime',
    lastCheckedAtMs: 999,
  });
  store.record('race-d', 'model', 300_000, 1_000, olderDbObservation);
  assert.equal(store.isCooled('race-d', 'model', 1_000), true);

  const staleBeforeEviction = store.observe();
  for (let index = 0; index < 1025; index++) {
    store.clear(`evict-${index}`, 'model');
  }
  store.record('evicted-key', 'model', 300_000, 1_000, staleBeforeEviction);
  assert.equal(store.isCooled('evicted-key', 'model', 1_000), false);
  const freshAfterEviction = store.observe();
  store.record('evicted-key', 'model', 300_000, 1_000, freshAfterEviction);
  assert.equal(store.isCooled('evicted-key', 'model', 1_000), true);
});

test('delayed health acknowledgments neither fence newer failures nor weaken newer clears', () => {
  const store = createSoftCooldownStore();
  const old = store.observe();
  store.clear('one', 'alpha', old, 1_000);
  const pending = store.observe();
  store.clear('one', 'alpha', old);
  store.reconcileDurable('one', 'alpha', {
    status: 'ok',
    lastSource: 'runtime',
    lastCheckedAtMs: 1_000,
  });
  store.record('one', 'alpha', 30_000, 1_000, pending);
  assert.equal(store.isCooled('one', 'alpha', 1_000), true);
  store.reconcileDurable('one', 'alpha', {
    status: 'unverified',
    lastSource: 'manual_reset',
    lastCheckedAtMs: 1_000,
  });
  assert.equal(store.isCooled('one', 'alpha', 1_000), false);
  const delayed = store.observe();
  store.clear('one', 'alpha');
  store.clear('one', 'alpha', old);
  store.record('one', 'alpha', 30_000, 1_001, delayed);
  assert.equal(store.isCooled('one', 'alpha', 1_001), false);
});

test('expired soft cooldown still rejects older and repeated failure sequences', () => {
  const store = createSoftCooldownStore();
  const older = store.observe();
  const newest = store.observe();
  store.record('one', 'alpha', 30_000, 1_000, newest);
  assert.equal(store.isCooled('one', 'alpha', 31_000), false);
  for (const seq of [older, newest]) {
    store.record('one', 'alpha', 300_000, 1_000, seq);
    assert.equal(store.isCooled('one', 'alpha', 31_000), false);
  }
});

test('stale DB snapshots cannot weaken a newer soft cooldown clear', () => {
  for (const clear of [
    { status: 'ok', lastSource: 'runtime' },
    { status: 'unverified', lastSource: 'manual_reset' },
  ]) {
    const store = createSoftCooldownStore();
    const delayed = store.observe();
    store.reconcileDurable('one', 'alpha', { ...clear, lastCheckedAtMs: 1_002 });
    store.reconcileDurable('one', 'alpha', { ...clear, lastCheckedAtMs: 999 });
    store.record('one', 'alpha', 300_000, 1_000, delayed);
    assert.equal(store.isCooled('one', 'alpha', 1_003), false);
  }
});

test('delayed failure handoff respects the newest soft cooldown observation', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.addAccount({ accountId: 'two' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [{ ...model('alpha', 'one'), timeoutMs: 500 }, model('beta', 'two')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/race',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:soft-race', ALLOW_ALL);
    const replies = {
      missing: { status: 404, body: JSON.stringify({ detail: 'Not Found' }) },
      timeout: { hang: true },
      ok: { body: okCompletion('alpha') },
    };
    async function race(
      mode: 'usage' | 'audit' | 'health',
      first: keyof typeof replies,
      second: keyof typeof replies,
      gapMs: number,
    ) {
      let clock = 1_750_000_000_000;
      const secondAt = clock + gapMs;
      if (mode === 'health') await f.exec('DELETE FROM model_health_state');
      let alphaReply: UpstreamReply = replies[first];
      const calls: string[] = [];
      const id = `${mode}-${first}-${second}-${gapMs}`;
      const heldRequestId = `race-slow-${id}`;
      let releaseHold = () => {};
      const holdGate = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
      let markHeld = () => {};
      const held = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      const shouldHold = (sql: string, params: readonly unknown[]) =>
        mode === 'usage'
          ? sql.includes('INSERT INTO usage_records') && params[1] === heldRequestId
          : mode === 'audit' &&
            sql.includes('INSERT INTO gateway_audit_events') &&
            params[1] === 'attempt' &&
            params[2] === heldRequestId;
      const wrappedConnection: SelfServiceRuntimePorts['connection'] = {
        query: async (sql, params) => {
          if (
            mode === 'health' &&
            sql.includes('INSERT INTO model_health_state') &&
            params[0] === 'one'
          ) {
            if ((params[2] === 'ok') === (first === 'ok')) {
              markHeld();
              await holdGate;
            }
            if (params[2] !== 'ok') throw new Error('durable write failed');
          }
          if (shouldHold(sql, params)) {
            markHeld();
            await holdGate;
          }
          return f.connection.query(sql, params);
        },
        transaction: (callback) =>
          f.connection.transaction(async (tx) => {
            const wrappedTx: typeof tx = {
              exec: (sql) => tx.exec(sql),
              query: async (sql, params) => {
                if (shouldHold(sql, params)) {
                  markHeld();
                  await holdGate;
                }
                return tx.query(sql, params);
              },
              ...(tx.optional
                ? {
                    optional: (inner) =>
                      tx.optional?.(inner) ?? Promise.reject(new Error('optional')),
                  }
                : {}),
            };
            return callback(wrappedTx);
          }),
      };
      const runtime = runtimeFor(
        f,
        (modelId) => {
          calls.push(modelId);
          return modelId === 'alpha' ? alphaReply : { body: okCompletion(modelId) };
        },
        { now: () => clock, connection: wrappedConnection },
      );
      const body = {
        model: 'router/race',
        messages: [{ role: 'user', content: 'Hello' }],
      };
      let slow: ReturnType<typeof runtime.playground>;
      try {
        slow = runtime.playground(principal, body, new AbortController().signal, heldRequestId);
        await Promise.race([
          held,
          new Promise<never>((_resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`timed out waiting for ${mode} hold`)),
              5_000,
            );
            timer.unref?.();
          }),
        ]);
        clock = secondAt;
        alphaReply = replies[second];
        calls.length = 0;
        const fast = await runtime.playground(
          principal,
          body,
          new AbortController().signal,
          `race-fast-${id}`,
        );
        assert.equal(fast.status, 200, JSON.stringify(fast.body));
        assert.deepEqual(calls, second === 'ok' ? ['alpha'] : ['alpha', 'beta']);
        clock += 10;
      } finally {
        releaseHold();
      }
      assert.equal((await slow).status, 200);
      alphaReply = replies.ok;
      if (first === 'ok') {
        const expiry = secondAt + (second === 'missing' ? 300_000 : 30_000);
        for (const instant of [clock + 1, expiry - 1, expiry]) {
          clock = instant;
          calls.length = 0;
          const result = await chat(runtime, principal, 'router/race');
          assert.equal(result.status, 200, JSON.stringify(result.body));
          assert.deepEqual(calls, [instant < expiry ? 'beta' : 'alpha']);
        }
        return;
      }
      if (second !== 'ok') clock += 30_001;
      const expected = second === 'missing' ? 'beta' : 'alpha';
      calls.length = 0;
      const third = await runtime.playground(
        principal,
        body,
        new AbortController().signal,
        `race-third-${id}`,
      );
      assert.equal(third.status, 200, JSON.stringify(third.body));
      assert.deepEqual(calls, [expected]);
      const trace = (
        third.body as {
          trace?: { plannedCandidates?: readonly { candidateId: string }[] };
        }
      ).trace;
      assert.equal(trace?.plannedCandidates?.[0]?.candidateId, expected);
    }
    for (const mode of ['usage', 'audit'] as const) {
      await t.test(`${mode} across valid 200`, () => race(mode, 'missing', 'ok', 0));
      for (const gap of [0, 10]) {
        await t.test(`${mode} timeout then 404 at +${gap}ms`, () =>
          race(mode, 'timeout', 'missing', gap),
        );
        await t.test(`${mode} 404 then timeout at +${gap}ms`, () =>
          race(mode, 'missing', 'timeout', gap),
        );
      }
    }
    await installHealth(f);
    for (const first of ['missing', 'timeout'] as const) {
      await t.test(`failed ${first} health write across valid 200`, () =>
        race('health', first, 'ok', 10),
      );
      for (const gap of [0, 10]) {
        await t.test(`delayed successful health write across ${first} at +${gap}ms`, () =>
          race('health', 'ok', first, gap),
        );
      }
    }
  } finally {
    await f.close();
  }
});
