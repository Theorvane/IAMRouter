import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { ManagementJevChoicePort } from '../src/gateway/builtin-management-jev-custody.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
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
  modality: 'chat' | 'embeddings' | 'moderation' | 'unknown',
  source: 'provider' | 'heuristic' | 'unknown',
) {
  await f.connection.query(
    `INSERT INTO self_service_model_metadata(
      account_id, upstream_model_id, primary_modality, classification_source, observed_at_ms
    ) VALUES('one', $1, $2, $3, 1000)`,
    [upstreamModelId, modality, source],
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
          candidates: modelIds.map((modelId, priority) => ({ modelId, priority, weight: 1 })),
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
        source: 'heuristic' as const,
      },
      {
        alias: 'gemma',
        upstream: 'google/gemma-3-12b-it',
        modality: 'chat' as const,
        source: 'heuristic' as const,
      },
      {
        alias: 'nemotron',
        upstream: 'nvidia/nemotron-ultra-253b-instruct',
        modality: 'chat' as const,
        source: 'heuristic' as const,
      },
      {
        alias: 'cosmos',
        upstream: 'nvidia/cosmos-reason2-8b',
        modality: 'unknown' as const,
        source: 'unknown' as const,
      },
      {
        alias: 'gpt',
        upstream: 'openai/gpt-4o-mini',
        modality: 'chat' as const,
        source: 'heuristic' as const,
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
      assert.equal(
        projected.get(alias)?.healthModality,
        alias === 'cosmos' ? 'unknown' : 'chat',
        alias,
      );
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
    await f.service.setModelChatOptIn(actor, {
      id: 'riva',
      expectedRevision: current.revision,
      enabled: true,
    });
    assert.equal(
      (await f.service.listProjectedModels()).find((entry) => entry.id === 'riva')?.chatOptIn,
      true,
    );
    jevSeen.length = 0;
    const optedPublished = (await runtime.listPublishedModels(principal)).map(
      (entry) => entry.alias,
    );
    assert.ok(optedPublished.includes('riva'));
    for (const alias of specialistAliases) {
      if (alias !== 'riva') assert.ok(!optedPublished.includes(alias), alias);
    }
    for (const alias of controlAliases) assert.ok(optedPublished.includes(alias), alias);
    const optedAnswer = await chat(runtime, principal, 'router/specialists');
    assert.equal(optedAnswer.status, 200, JSON.stringify(optedAnswer.body));
    assert.ok(jevSeen.length >= 1);
    for (const options of jevSeen) {
      assert.ok(options.includes('riva'));
      for (const alias of specialistAliases) {
        if (alias !== 'riva') assert.ok(!options.includes(alias), alias);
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
