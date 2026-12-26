import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createEmbeddingConfiguration } from '../src/gateway/embedding-configuration.ts';
import {
  type createSelfServiceModels,
  registeredModelSchema,
} from '../src/gateway/self-service-models.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

const baselinePath = process.env.IAMROUTER_CAPABILITY_ROLLBACK_BASELINE;
const baselineSha = 'b7dbba81389f5eb7be7eb8f03440d3acd161f8bf';

test('isolated b7dbba81 rollback preserves 3357 models, 2218 enabled, 34 accounts and every ordered router candidate', {
  skip: !baselinePath || !process.env.IAMROUTER_MIGRATION_TEST_SOCKET,
}, async () => {
  assert.ok(baselinePath);
  const revision = await promisify(execFile)('git', ['-C', baselinePath, 'rev-parse', 'HEAD']);
  assert.equal(revision.stdout.trim(), baselineSha);
  const baselineModule = await import(
    pathToFileURL(join(baselinePath, 'src/gateway/self-service-models.ts')).href
  );
  const baselineMigrations = await import(
    pathToFileURL(join(baselinePath, 'src/storage/postgres-migration-sources.ts')).href
  );
  assert.deepEqual(
    await loadPostgresMigrationSources(),
    await baselineMigrations.loadPostgresMigrationSources(),
  );
  const f = await selfServiceFixture();
  try {
    for (let n = 0; n < 34; n++)
      await f.addAccount({
        accountId: `rollback-${n}`,
        ...(n === 0 ? { providerKind: 'openai' as const, origin: 'https://api.openai.com' } : {}),
      });
    await f.connection.transaction(async (tx) =>
      tx.exec(
        await readFile(
          new URL('../contracts/sql/self-service-embeddings.sql', import.meta.url),
          'utf8',
        ),
      ),
    );
    const embeddings = createEmbeddingConfiguration({
      connection: f.connection,
      models: f.service,
      now: () => 1000,
      enabled: true,
    });
    await embeddings.writeModel(actor, { accountId: 'rollback-0', enabled: true });
    await embeddings.saveRouting(actor, {
      expectedGeneration: 0,
      candidates: ['rollback-0'],
      maxAttempts: 1,
      totalTimeoutMs: 1000,
      liabilityCeilingUsd: '0.1',
    });
    const embeddingBefore = await embeddings.read();
    await f.connection.query(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
      [],
    );
    const models = Array.from({ length: 3357 }, (_, n) =>
      registeredModelSchema.parse({
        id: `model/rollback-${String(n).padStart(4, '0')}`,
        accountId: `rollback-${n % 34}`,
        upstreamModelId: `gpt-4o-${n}`,
        enabled: n < 2218,
      }),
    );
    await f.connection.query(
      `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
      SELECT value->>'id', value->>'accountId', value, 1000 FROM jsonb_array_elements($1::jsonb)`,
      [JSON.stringify(models)],
    );
    const candidates = models
      .filter((model) => model.enabled)
      .map((model, n) => ({ modelId: model.id, priority: n, weight: 1 }));
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [{ id: 'router/custom-1', strategy: 'priority', candidates }],
    });
    await f.service.writeModel(actor, {
      action: 'update',
      model: { ...models[0], displayName: 'Preserved settings' },
    });
    const before = await f.service.listModels();
    const routerBefore = await f.service.listRouters();
    const previous = baselineModule.createSelfServiceModels({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 2000,
    }) as ReturnType<typeof createSelfServiceModels>;
    assert.deepEqual(await previous.listModels(), before);
    assert.deepEqual(await previous.listRouters(), routerBefore);
    const first = before[0];
    assert.ok(first);
    await previous.writeModel(actor, { action: 'update', model: first });
    await previous.writeModel(actor, { action: 'set-enabled', id: first.id, enabled: false });
    await previous.writeModel(actor, { action: 'set-enabled', id: first.id, enabled: true });
    await previous.saveRouters(actor, {
      expectedGeneration: routerBefore.generation,
      routers: routerBefore.routers,
    });
    assert.deepEqual(await previous.listModels(), before);
    assert.deepEqual((await previous.listRouters()).routers, routerBefore.routers);
    assert.deepEqual(await f.service.listModels(), before);
    assert.deepEqual((await f.service.listRouters()).routers, routerBefore.routers);
    assert.deepEqual(
      await embeddings.read(),
      embeddingBefore,
      'old chat readers leave embedding storage untouched',
    );
    assert.equal(before.length, 3357);
    assert.equal(before.filter((model) => model.enabled).length, 2218);
    assert.equal(
      (await f.connection.query('SELECT account_id FROM management_provider_accounts', [])).rows
        .length,
      34,
    );
    assert.deepEqual((await previous.listRouters()).routers[0]?.candidates, candidates);
    console.log(
      JSON.stringify({
        baseline: baselineSha,
        saved: before.length,
        enabled: 2218,
        accounts: 34,
        router: 'router/custom-1',
        orderedCandidates: candidates.length,
        configurationSha256: createHash('sha256')
          .update(JSON.stringify({ models: before, routers: routerBefore.routers }))
          .digest('hex'),
      }),
    );
  } finally {
    await f.close();
  }
});
