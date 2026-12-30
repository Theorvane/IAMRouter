import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { ManagementJevChoicePort } from '../src/gateway/builtin-management-jev-custody.ts';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { type CatalogEntry, parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import {
  actor,
  selfServiceFixture,
  syntheticUpstream,
  type UpstreamReply,
} from './helpers/self-service-fixture.ts';

type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;

const metadataSql = await readFile(
  new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
  'utf8',
);
const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];

async function seedMetadata(
  f: Fixture,
  upstreamModelId: string,
  modality: 'chat' | 'embeddings' | 'moderation' | 'unknown' | 'audio' | 'image',
  source: 'provider' | 'heuristic' | 'unknown',
  options: {
    readonly accountId?: string;
    readonly subModality?: string;
    readonly outputModalities?: readonly string[] | undefined;
  } = {},
) {
  await f.connection.query(
    `INSERT INTO self_service_model_metadata(
      account_id, upstream_model_id, primary_modality, sub_modality,
      output_modalities, classification_source, observed_at_ms
    ) VALUES($1, $2, $3, $4, $5::jsonb, $6, 1000)`,
    [
      options.accountId ?? 'one',
      upstreamModelId,
      modality,
      options.subModality ?? null,
      options.outputModalities === undefined ? null : JSON.stringify(options.outputModalities),
      source,
    ],
  );
}

async function insertModel(
  f: Fixture,
  id: string,
  upstreamModelId: string,
  extra: Record<string, unknown> = {},
) {
  const definition = {
    id,
    accountId: 'one',
    upstreamModelId,
    basePath: '/v1',
    enabled: true,
    capabilities: ['text'],
    maxInputTokens: 32768,
    maxOutputTokens: 4096,
    liabilityCeilingUsd: '1',
    timeoutMs: 30000,
    ...extra,
  };
  await f.connection.query(
    'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
    [definition.id, definition.accountId, JSON.stringify(definition), 1000],
  );
}

async function insertRouter(f: Fixture, id: string, modelIds: readonly string[]) {
  await f.connection.query(
    'UPDATE self_service_router_configuration SET generation=generation+1,routers=$1::jsonb WHERE singleton=true',
    [
      JSON.stringify([
        {
          id,
          purpose: 'chat',
          enabled: true,
          strategy: 'jev',
          candidates: modelIds.map((modelId) => ({ modelId, priority: 0, weight: 1 })),
          maxAttempts: 4,
          totalTimeoutMs: 60000,
          sharePrompt: false,
        },
      ]),
    ],
  );
}

function completion(model: string) {
  return JSON.stringify({
    id: 'response',
    object: 'chat.completion',
    created: 1,
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: `Answer ${model}` },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

function runtimeFor(
  f: Fixture,
  jevSeen: string[][],
  options: { readonly jevChoice?: ManagementJevChoicePort } = {},
) {
  const jevChoice: ManagementJevChoicePort = options.jevChoice ?? {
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
  return createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticUpstream(({ body }) => {
      const model = (JSON.parse(body) as { model: string }).model;
      return { status: 200, body: completion(model) } satisfies UpstreamReply;
    }),
    jevChoice,
  });
}

let requestSeq = 0;
async function chat(
  runtime: ReturnType<typeof createSelfServiceRuntime>,
  principal: Awaited<ReturnType<Fixture['principal']>>,
  modelId: string,
) {
  return runtime.playground(
    principal,
    { model: modelId, messages: [{ role: 'user', content: 'hello' }] },
    new AbortController().signal,
    `stale-metadata-${++requestSeq}`,
  );
}

test('base-version heuristic and unknown metadata rows are re-evaluated so all seven specialists stay out of published chat and Jev shortlist until audited opt-in', async () => {
  const f = await selfServiceFixture();
  try {
    await f.exec(metadataSql);
    await f.addAccount({ accountId: 'one' });
    const specialists = [
      {
        alias: 'riva',
        upstream: 'nvidia/riva-translate-4b-instruct-v2',
        modality: 'chat' as const,
        source: 'heuristic' as const,
      },
      {
        alias: 'nemoguard',
        upstream: 'nvidia/llama-3.1-nemoguard-8b-topic-control',
        modality: 'chat' as const,
        source: 'heuristic' as const,
      },
      {
        alias: 'safetyguard',
        upstream: 'nvidia/llama-3.1-nemotron-safety-guard-8b-v3',
        modality: 'chat' as const,
        source: 'heuristic' as const,
      },
      {
        alias: 'decision',
        upstream: 'nvidia/nemotron-3.5-decision-8b',
        modality: 'chat' as const,
        source: 'heuristic' as const,
      },
      {
        alias: 'nvclip',
        upstream: 'nvidia/nvclip',
        modality: 'unknown' as const,
        source: 'unknown' as const,
      },
      {
        alias: 'ising',
        upstream: 'nvidia/ising-calibration-1.5-31b',
        modality: 'unknown' as const,
        source: 'unknown' as const,
      },
      {
        alias: 'decider',
        upstream: 'perplexity-ai/pplx-decider-v1.3',
        modality: 'unknown' as const,
        source: 'unknown' as const,
      },
    ];
    const controls = [
      {
        alias: 'llama',
        upstream: 'meta/llama-3.3-70b-instruct',
        modality: 'chat' as const,
        source: 'provider' as const,
      },
      {
        alias: 'gemma',
        upstream: 'google/gemma-3-12b-it',
        modality: 'chat' as const,
        source: 'provider' as const,
      },
      {
        alias: 'nemotron',
        upstream: 'nvidia/nemotron-ultra-253b-instruct',
        modality: 'chat' as const,
        source: 'provider' as const,
      },
      {
        alias: 'cosmos',
        upstream: 'nvidia/cosmos-reason2-8b',
        modality: 'chat' as const,
        source: 'provider' as const,
      },
      {
        alias: 'gpt',
        upstream: 'openai/gpt-4o-mini',
        modality: 'chat' as const,
        source: 'provider' as const,
      },
    ];
    for (const entry of [...specialists, ...controls]) {
      await seedMetadata(f, entry.upstream, entry.modality, entry.source);
      await insertModel(f, entry.alias, entry.upstream);
    }
    const specialistAliases = new Set(specialists.map((entry) => entry.alias));
    const controlAliases = controls.map((entry) => entry.alias);
    await insertRouter(f, 'router/specialists', [
      ...specialists.map((entry) => entry.alias),
      ...controlAliases,
    ]);
    const principal = await f.principal('user:stale-metadata', ALLOW_ALL);

    const projected = new Map(
      (await f.service.listProjectedModels()).map((entry) => [entry.id, entry]),
    );
    assert.equal(projected.get('nvclip')?.modality, 'embeddings');
    assert.equal(projected.get('nvclip')?.healthModality, 'embeddings');
    assert.equal(projected.get('nemoguard')?.modality, 'moderation');
    assert.equal(projected.get('decision')?.subModality, 'decision');
    for (const entry of specialists) {
      assert.notEqual(projected.get(entry.alias)?.healthModality, 'chat', entry.alias);
    }
    for (const alias of controlAliases) {
      assert.equal(projected.get(alias)?.healthModality, 'chat', alias);
    }

    const jevSeen: string[][] = [];
    const runtime = runtimeFor(f, jevSeen);
    const published = (await runtime.listPublishedModels(principal)).map((entry) => entry.alias);
    for (const alias of specialistAliases) {
      assert.ok(!published.includes(alias), `${alias} must stay out of published chat`);
    }
    for (const alias of controlAliases) {
      assert.ok(published.includes(alias), `${alias} must remain published chat`);
    }

    const answer = await chat(runtime, principal, 'router/specialists');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.ok(jevSeen.length >= 1);
    for (const options of jevSeen) {
      assert.ok(options.length >= 2 && options.length <= 8, JSON.stringify(options));
      for (const alias of specialistAliases) {
        assert.ok(!options.includes(alias), `${alias} must stay out of Jev shortlist`);
      }
      for (const alias of controlAliases) {
        assert.ok(options.includes(alias), `${alias} must remain in Jev shortlist`);
      }
    }

    const current = await f.service.readRegisteredModel('riva');
    assert.ok(current);
    await assert.rejects(
      f.service.setModelChatOptIn(actor, {
        id: 'riva',
        expectedRevision: current.revision,
        enabled: true,
      }),
      { code: 'model_modality_unsupported' },
    );
    // Old opt-in flags never bypass the strict gate; specialists stay hidden from published chat.
    await f.connection.query(
      "UPDATE self_service_registered_models SET definition=definition||'{\"chatOptIn\":true}'::jsonb WHERE model_id='riva'",
      [],
    );
    const optedPublished = (await runtime.listPublishedModels(principal)).map(
      (entry) => entry.alias,
    );
    for (const alias of specialistAliases) assert.ok(!optedPublished.includes(alias), alias);
    for (const alias of controlAliases) assert.ok(optedPublished.includes(alias), alias);
    const optedAnswer = await chat(runtime, principal, 'router/specialists');
    assert.equal(optedAnswer.status, 200, JSON.stringify(optedAnswer.body));
    assert.ok(jevSeen.length >= 1);
    for (const options of jevSeen) {
      for (const alias of specialistAliases) {
        assert.ok(!options.includes(alias), alias);
      }
      for (const alias of controlAliases) assert.ok(options.includes(alias), alias);
    }
  } finally {
    await f.close();
  }
});

test('authoritative provider metadata evidence survives non-provider re-evaluation', async () => {
  const f = await selfServiceFixture();
  try {
    await f.exec(metadataSql);
    await f.addAccount({ accountId: 'one' });
    await seedMetadata(f, 'nvidia/riva-translate-4b-instruct-v2', 'chat', 'provider');
    await seedMetadata(f, 'meta/llama-3.3-70b-instruct', 'embeddings', 'provider');
    await insertModel(f, 'provider-chat', 'nvidia/riva-translate-4b-instruct-v2');
    await insertModel(f, 'provider-embed', 'meta/llama-3.3-70b-instruct', {
      chatOptIn: true,
    });
    await insertModel(f, 'fresh-chat', 'openai/gpt-4o-mini');
    const principal = await f.principal('user:provider-evidence', ALLOW_ALL);

    const projected = new Map(
      (await f.service.listProjectedModels()).map((entry) => [entry.id, entry]),
    );
    assert.equal(projected.get('provider-chat')?.modality, 'chat');
    assert.equal(projected.get('provider-chat')?.classificationSource, 'provider');
    assert.equal(projected.get('provider-chat')?.healthModality, 'chat');
    assert.equal(projected.get('provider-embed')?.modality, 'embeddings');
    assert.equal(projected.get('provider-embed')?.classificationSource, 'provider');
    assert.equal(projected.get('provider-embed')?.healthModality, 'embeddings');
    assert.equal(
      projected.get('provider-embed')?.execution.routingEligibility,
      'unsupported_modality',
    );
    assert.equal(projected.get('fresh-chat')?.healthModality, 'chat');

    const jevSeen: string[][] = [];
    const runtime = runtimeFor(f, jevSeen);
    const published = (await runtime.listPublishedModels(principal)).map((entry) => entry.alias);
    assert.ok(published.includes('provider-chat'));
    assert.ok(published.includes('fresh-chat'));
    assert.ok(!published.includes('provider-embed'));
  } finally {
    await f.close();
  }
});

const liveNonChatModels = [
  { accountId: 'google', upstreamModelId: 'gemini-live-1' },
  { accountId: 'google', upstreamModelId: 'gemini-live-duplex-1' },
  { accountId: 'google', upstreamModelId: 'gemini-nano-banana-2.1' },
  { accountId: 'google', upstreamModelId: 'gemini-nano-banana-3' },
  { accountId: 'google', upstreamModelId: 'gemini-transcribe-1' },
  { accountId: 'google', upstreamModelId: 'lyria-3.5' },
  { accountId: 'google', upstreamModelId: 'lyria-3-clip-preview' },
  { accountId: 'google', upstreamModelId: 'lyria-3-pro-preview' },
  { accountId: 'google', upstreamModelId: 'lyria-4' },
  { accountId: 'mistral', upstreamModelId: 'voxtral-small-2507' },
  { accountId: 'mistral', upstreamModelId: 'voxtral-small-latest' },
] as const;
const liveChatControls = [
  { accountId: 'google', upstreamModelId: 'gemini-2.5-flash' },
  { accountId: 'google', upstreamModelId: 'gemini-3.5-flash' },
  { accountId: 'google', upstreamModelId: 'gemini-4-argon' },
  { accountId: 'mistral', upstreamModelId: 'mistral-large-latest' },
  { accountId: 'openai', upstreamModelId: 'gpt-4o' },
] as const;
const liveMetadataScenarios = [
  { name: 'bare fresh IDs', metadata: undefined },
  {
    name: 'stale heuristic chat metadata',
    metadata: {
      modality: 'chat' as const,
      source: 'heuristic' as const,
      outputModalities: undefined as readonly ['text'] | undefined,
    },
  },
  {
    name: 'stale provider chat metadata with absent output',
    metadata: {
      modality: 'chat' as const,
      source: 'provider' as const,
      outputModalities: undefined as readonly ['text'] | undefined,
    },
  },
  {
    name: 'stale provider chat metadata with text-only output',
    metadata: {
      modality: 'chat' as const,
      source: 'provider' as const,
      outputModalities: ['text'] as readonly ['text'],
    },
  },
] as const;

for (const scenario of liveMetadataScenarios) {
  test(`live non-chat models stay out of discovery, published chat, router/custom-1, and Jev for ${scenario.name}`, async () => {
    const f = await selfServiceFixture();
    try {
      await f.exec(metadataSql);
      await f.addAccount({
        accountId: 'google',
        providerKind: 'google',
        origin: 'https://generativelanguage.googleapis.com',
      });
      await f.addAccount({
        accountId: 'mistral',
        providerKind: 'mistral',
        origin: 'https://api.mistral.ai',
      });
      await f.addAccount({
        accountId: 'openai',
        providerKind: 'openai',
        origin: 'https://api.openai.com',
      });
      const accounts = [
        { accountId: 'google', dialect: 'google' as const },
        { accountId: 'mistral', dialect: 'openai' as const },
        { accountId: 'openai', dialect: 'openai' as const },
      ];
      const models = [
        ...liveNonChatModels.map((entry, index) => ({
          ...entry,
          role: 'live' as const,
          alias: `live-${index}`,
        })),
        ...liveChatControls.map((entry, index) => ({
          ...entry,
          role: 'control' as const,
          alias: `control-${index}`,
        })),
      ];
      for (const entry of models) {
        await insertModel(f, entry.alias, entry.upstreamModelId, { accountId: entry.accountId });
        if (scenario.metadata) {
          await seedMetadata(
            f,
            entry.upstreamModelId,
            scenario.metadata.modality,
            scenario.metadata.source,
            {
              accountId: entry.accountId,
              outputModalities: scenario.metadata.outputModalities,
            },
          );
        }
      }
      await insertRouter(
        f,
        'router/custom-1',
        models.map((entry) => entry.alias),
      );
      const principal = await f.principal('user:live-nonchat', ALLOW_ALL);

      const projected = new Map(
        (await f.service.listProjectedModels()).map((entry) => [entry.id, entry]),
      );
      for (const entry of models) {
        const row = projected.get(entry.alias);
        assert.ok(row, `${scenario.name}:${entry.alias}`);
        if (entry.role === 'live') {
          assert.notEqual(row.modality, 'chat', `${scenario.name}:${entry.upstreamModelId}`);
          assert.notEqual(row.healthModality, 'chat', `${scenario.name}:${entry.upstreamModelId}`);
          assert.equal(
            row.execution.routingEligibility,
            'unsupported_modality',
            `${scenario.name}:${entry.upstreamModelId}`,
          );
        } else {
          assert.equal(row.modality, 'chat', `${scenario.name}:${entry.upstreamModelId}`);
          assert.equal(row.healthModality, 'chat', `${scenario.name}:${entry.upstreamModelId}`);
          assert.equal(
            row.execution.routingEligibility,
            'eligible',
            `${scenario.name}:${entry.upstreamModelId}`,
          );
        }
      }

      for (const account of accounts) {
        const live = liveNonChatModels.filter((entry) => entry.accountId === account.accountId);
        const controls = liveChatControls.filter((entry) => entry.accountId === account.accountId);
        if (!live.length && !controls.length) continue;
        const catalogIds = (entries: readonly { readonly upstreamModelId: string }[]): unknown =>
          account.dialect === 'google'
            ? { models: entries.map((entry) => ({ name: `models/${entry.upstreamModelId}` })) }
            : { data: entries.map((entry) => ({ id: entry.upstreamModelId })) };
        let entries: readonly CatalogEntry[];
        if (!scenario.metadata) {
          const catalog = parseModelCatalog(account.dialect, catalogIds([...live, ...controls]));
          assert.ok(catalog);
          entries = catalog.models;
        } else {
          const controlCatalog = parseModelCatalog(account.dialect, catalogIds(controls));
          assert.ok(controlCatalog);
          entries = [
            ...live.map(
              (entry): CatalogEntry => ({
                id: entry.upstreamModelId,
                modality: 'chat',
                classificationSource: scenario.metadata.source,
                inputModalities: ['text'],
                ...(scenario.metadata.outputModalities === undefined
                  ? {}
                  : { outputModalities: scenario.metadata.outputModalities }),
                supportedEndpoints: ['/v1/chat/completions'],
              }),
            ),
            ...controlCatalog.models,
          ];
        }
        const discovery = await f.service.discoveryCandidates(account.accountId, entries);
        const discovered = discovery.data.map((entry) => entry.id);
        for (const entry of live) {
          assert.ok(
            !discovered.includes(entry.upstreamModelId),
            `${scenario.name}:${account.accountId}:${entry.upstreamModelId} must stay out of discovery`,
          );
        }
        for (const entry of controls) {
          assert.ok(
            discovered.includes(entry.upstreamModelId),
            `${scenario.name}:${account.accountId}:${entry.upstreamModelId} must stay discovered`,
          );
        }
      }

      const jevSeen: string[][] = [];
      const runtime = runtimeFor(f, jevSeen);
      const published = (await runtime.listPublishedModels(principal)).map((entry) => entry.alias);
      const liveAliases = models
        .filter((entry) => entry.role === 'live')
        .map((entry) => entry.alias);
      const controlAliases = models
        .filter((entry) => entry.role === 'control')
        .map((entry) => entry.alias);
      for (const alias of liveAliases) {
        assert.ok(!published.includes(alias), `${scenario.name}:${alias} must stay unpublished`);
      }
      for (const alias of controlAliases) {
        assert.ok(published.includes(alias), `${scenario.name}:${alias} must remain published`);
      }
      assert.ok(published.includes('router/custom-1'), scenario.name);

      const answer = await chat(runtime, principal, 'router/custom-1');
      assert.equal(answer.status, 200, `${scenario.name}:${JSON.stringify(answer.body)}`);
      assert.ok(jevSeen.length >= 1, scenario.name);
      for (const options of jevSeen) {
        assert.ok(options.length >= 2 && options.length <= 8, `${scenario.name}:${options.length}`);
        for (const alias of liveAliases) {
          assert.ok(
            !options.includes(alias),
            `${scenario.name}:${alias} must stay out of Jev shortlist`,
          );
        }
        for (const alias of controlAliases) {
          assert.ok(
            options.includes(alias),
            `${scenario.name}:${alias} must remain in Jev shortlist`,
          );
        }
      }

      // Authorized cleanup remains available for legacy excluded rows.
      const [cleanupAlias] = liveAliases;
      assert.ok(cleanupAlias);
      await f.service.writeModel(actor, {
        action: 'set-enabled',
        id: cleanupAlias,
        enabled: false,
      });
      assert.equal(
        (await f.service.readRegisteredModel(cleanupAlias))?.model.enabled,
        false,
        `${scenario.name}: excluded row must remain disableable`,
      );
      const currentRouters = await f.service.listRouters();
      await f.service.saveRouters(actor, {
        expectedGeneration: currentRouters.generation,
        routers: [],
      });
      await f.service.writeModel(actor, { action: 'remove', ids: [cleanupAlias] });
      assert.equal(
        await f.service.readRegisteredModel(cleanupAlias),
        undefined,
        `${scenario.name}: excluded row must remain removable after unrank`,
      );
    } finally {
      await f.close();
    }
  });
}

test('excluded models preserve authoritative provider non-chat observations alongside stale chat rows', async () => {
  const f = await selfServiceFixture();
  try {
    await f.exec(metadataSql);
    await f.addAccount({
      accountId: 'google',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
    });
    await f.addAccount({
      accountId: 'google-record',
      providerKind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
    });
    await seedMetadata(f, 'gemini-live-1', 'audio', 'provider', {
      accountId: 'google',
      subModality: 'speech',
      outputModalities: ['audio'],
    });
    await seedMetadata(f, 'gemini-live-duplex-1', 'chat', 'provider', { accountId: 'google' });
    await seedMetadata(f, 'lyria-4', 'chat', 'provider', {
      accountId: 'google',
      outputModalities: ['text'],
    });
    await seedMetadata(f, 'voxtral-small-latest', 'chat', 'heuristic', { accountId: 'google' });
    await insertModel(f, 'provider-audio', 'gemini-live-1', { accountId: 'google' });
    await insertModel(f, 'stale-provider-absent', 'gemini-live-duplex-1', { accountId: 'google' });
    await insertModel(f, 'stale-provider-text', 'lyria-4', { accountId: 'google' });
    await insertModel(f, 'stale-heuristic', 'voxtral-small-latest', { accountId: 'google' });
    await insertModel(f, 'recorded-audio', 'gemini-live-1', { accountId: 'google-record' });
    await insertModel(f, 'recorded-image', 'gemini-nano-banana-3', { accountId: 'google-record' });

    const recordedCatalog = parseModelCatalog('google', {
      models: [
        {
          name: 'models/gemini-live-1',
          architecture: { output_modalities: ['audio'] },
        },
        {
          name: 'models/gemini-nano-banana-3',
          architecture: { output_modalities: ['image'] },
        },
      ],
    });
    assert.ok(recordedCatalog);
    assert.equal(recordedCatalog.models[0]?.modality, 'audio');
    assert.equal(recordedCatalog.models[1]?.modality, 'image');
    await f.service.recordClassifications('google-record', recordedCatalog.models);

    const reloaded = createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
    });
    const projected = new Map(
      (await reloaded.listProjectedModels()).map((entry) => [entry.id, entry]),
    );
    for (const [alias, modality, subModality, output] of [
      ['provider-audio', 'audio', 'speech', ['audio']],
      ['recorded-audio', 'audio', 'speech', ['audio']],
      ['recorded-image', 'image', undefined, ['image']],
    ] as const) {
      const row = projected.get(alias);
      assert.ok(row, alias);
      assert.equal(row.modality, modality, alias);
      assert.equal(row.classificationSource, 'provider', alias);
      assert.equal(row.subModality, subModality, alias);
      assert.deepEqual(row.outputModalities, output, alias);
      assert.notEqual(row.healthModality, 'chat', alias);
      assert.equal(row.execution.routingEligibility, 'unsupported_modality', alias);
    }
    for (const alias of ['stale-provider-absent', 'stale-provider-text', 'stale-heuristic']) {
      const row = projected.get(alias);
      assert.ok(row, alias);
      assert.notEqual(row.modality, 'chat', alias);
      assert.notEqual(row.healthModality, 'chat', alias);
      assert.equal(row.execution.routingEligibility, 'unsupported_modality', alias);
    }
  } finally {
    await f.close();
  }
});
