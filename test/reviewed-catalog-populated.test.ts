import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const verifiedPair = {
  providerKind: 'kilo' as const,
  upstreamModelId: 'kilo/verified-chat',
  basePath: '/verified-path',
  modality: 'chat' as const,
  origin: 'https://api.kilo.ai',
  catalogRevision: 'v0.16.91',
  recordedAt: '2026-12-29T09:22:43Z',
};
const catalogDirectory = await mkdtemp(join(tmpdir(), 'iamrouter-reviewed-catalog-'));
const fixturePath = join(catalogDirectory, 'reviewed-free-catalog.ts');
await writeFile(
  fixturePath,
  `export const REVIEWED_FREE_MODEL_CATALOG = Object.freeze(${JSON.stringify([verifiedPair])});\n`,
);
const fixtureUrl = pathToFileURL(fixturePath).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './reviewed-free-catalog.ts' &&
      context.parentURL?.endsWith('/src/providers/provider-catalog.ts')
    )
      return { url: fixtureUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const {
  PROVIDER_CATALOG,
  REVIEWED_FREE_MODEL_CATALOG,
  getProviderCatalogEntry,
  isVerifiedFreeModelPair,
  listProviderCatalog,
} = await import('../src/providers/provider-catalog.ts');
const { createBuiltinManagementOperations } = await import(
  '../src/gateway/builtin-management-operations.ts'
);
const { createSelfServiceRuntime } = await import('../src/gateway/self-service-runtime.ts');
const { actor, selfServiceFixture, syntheticUpstream } = await import(
  './helpers/self-service-fixture.ts'
);

after(async () => {
  hooks.deregister();
  await rm(catalogDirectory, { recursive: true, force: true });
});

test('populated reviewed catalog keeps one immutable snapshot across catalog endpoint and admission', async () => {
  assert.equal(Object.isFrozen(REVIEWED_FREE_MODEL_CATALOG), true);
  assert.equal(
    isVerifiedFreeModelPair('kilo', verifiedPair.upstreamModelId, '/verified-path', 'chat'),
    true,
  );
  assert.equal(
    isVerifiedFreeModelPair('kilo', verifiedPair.upstreamModelId, '/different', 'chat'),
    false,
  );
  const kilo = PROVIDER_CATALOG.find((entry) => entry.kind === 'kilo');
  assert.ok(kilo);
  assert.deepEqual(getProviderCatalogEntry('kilo'), kilo);
  assert.deepEqual(listProviderCatalog(), PROVIDER_CATALOG);
  const operations = createBuiltinManagementOperations({
    client: { query: async () => ({ rows: [] }) },
    now: () => 1000,
  });
  const result = await operations.listProviderCatalog(
    {
      id: 'user:catalog-check',
      statements: [
        {
          effect: 'Allow',
          actions: ['routing:ReadConfiguration'],
          resources: ['routing-configuration:organization'],
        },
      ],
      policyVersions: [],
    },
    'request',
  );
  assert.equal(result.kind, 'json');
  assert.deepEqual((result.body as { data: unknown }).data, PROVIDER_CATALOG);
  assert.deepEqual(
    (result.body as { data: readonly { kind: string }[] }).data.find(
      (entry) => entry.kind === 'kilo',
    ),
    getProviderCatalogEntry('kilo'),
  );

  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'kilo-populated',
      providerKind: 'kilo',
      origin: 'https://api.kilo.ai',
      credential: 'synthetic-kilo-key',
    });
    assert.equal((await f.service.requireAccount('kilo-populated')).providerKind, 'kilo');
  } finally {
    await f.close();
  }
});

test('path-only and default-path updates cannot save an unverified B-only binding while disable and remove succeed', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'kilo-paths',
      providerKind: 'kilo',
      origin: 'https://api.kilo.ai',
      credential: 'synthetic-kilo-key',
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'verified-model',
        accountId: 'kilo-paths',
        upstreamModelId: verifiedPair.upstreamModelId,
        basePath: verifiedPair.basePath,
        enabled: true,
      },
    });
    const stored = (await f.service.listModels()).find((model) => model.id === 'verified-model');
    assert.ok(stored);
    assert.equal(stored.basePath, verifiedPair.basePath);
    const updateBase = {
      id: 'verified-model',
      accountId: 'kilo-paths',
      upstreamModelId: verifiedPair.upstreamModelId,
      enabled: true,
      capabilities: stored.capabilities,
      maxInputTokens: stored.maxInputTokens,
      maxOutputTokens: stored.maxOutputTokens,
      liabilityCeilingUsd: stored.liabilityCeilingUsd,
      timeoutMs: stored.timeoutMs,
    };
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'update',
        model: { ...updateBase, basePath: '/different' },
      }),
      (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
    );
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'update',
        model: updateBase,
      }),
      (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
    );
    assert.equal(
      (await f.service.listModels()).find((model) => model.id === 'verified-model')?.basePath,
      verifiedPair.basePath,
    );
    await f.service.writeModel(actor, {
      action: 'set-enabled',
      id: 'verified-model',
      enabled: false,
    });
    await f.service.writeModel(actor, { action: 'remove', ids: ['verified-model'] });
    assert.deepEqual(await f.service.listModels(), []);
  } finally {
    await f.close();
  }
});

test('probe preflight rejects an unverified B-only sibling before DNS when one verified pair exists', async () => {
  const f = await selfServiceFixture();
  try {
    await f.exec(
      await readFile(new URL('../contracts/sql/model-health.sql', import.meta.url), 'utf8'),
    );
    await f.addAccount({
      accountId: 'kilo-probe',
      providerKind: 'kilo',
      origin: 'https://api.kilo.ai',
      credential: 'synthetic-kilo-key',
    });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'verified-model',
        accountId: 'kilo-probe',
        upstreamModelId: verifiedPair.upstreamModelId,
        basePath: verifiedPair.basePath,
        enabled: true,
      },
    });
    await f.connection.query(
      'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,1000)',
      [
        'unverified-sibling',
        'kilo-probe',
        JSON.stringify({
          id: 'unverified-sibling',
          accountId: 'kilo-probe',
          upstreamModelId: 'kilo/unverified-chat',
          basePath: verifiedPair.basePath,
          enabled: true,
          capabilities: ['text'],
          maxInputTokens: 32768,
          maxOutputTokens: 4096,
          liabilityCeilingUsd: '1',
          timeoutMs: 30000,
        }),
      ],
    );
    const sibling = (await f.service.listProjectedModels()).find(
      (model) => model.id === 'unverified-sibling',
    );
    assert.ok(sibling?.revision);
    let dns = 0;
    let contacts = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => {
        dns++;
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: syntheticUpstream(() => {
        contacts++;
        return {
          status: 200,
          body: JSON.stringify({
            id: 'response',
            object: 'chat.completion',
            created: 1,
            model: 'kilo/unverified-chat',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'unexpected' },
                finish_reason: 'stop',
              },
            ],
          }),
        };
      }),
    });
    const principal = await f.principal('user:probe', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    await assert.rejects(
      runtime.probeModel({
        principal,
        id: 'unverified-sibling',
        expectedRevision: sibling.revision,
        confirmBillingRisk: true,
        requestId: 'probe-unverified-sibling',
        signal: new AbortController().signal,
      }),
      (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
    );
    assert.equal(dns, 0);
    assert.equal(contacts, 0);
  } finally {
    await f.close();
  }
});
