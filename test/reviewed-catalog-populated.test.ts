import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';
import { test } from 'node:test';

const verifiedPair = {
  providerKind: 'kilo' as const,
  upstreamModelId: 'kilo/verified-chat',
  basePath: '/verified-path',
  modality: 'chat' as const,
  origin: 'https://api.kilo.ai',
  catalogRevision: 'v0.16.91',
  recordedAt: '2026-12-29T09:22:43Z',
};
const fixture = `export const REVIEWED_FREE_MODEL_CATALOG = Object.freeze(${JSON.stringify([verifiedPair])});`;
const fixtureUrl = `data:text/javascript,${encodeURIComponent(fixture)}`;
const loader = `
  export function resolve(specifier, context, nextResolve) {
    if (
      specifier === './reviewed-free-catalog.ts' &&
      context.parentURL?.endsWith('/src/providers/provider-catalog.ts')
    )
      return { url: ${JSON.stringify(fixtureUrl)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`;
register(`data:text/javascript,${encodeURIComponent(loader)}`);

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

test('verified nondefault path flows from eligibility through discovery and sync to activation', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'kilo-console',
      providerKind: 'kilo',
      origin: 'https://api.kilo.ai',
      credential: 'synthetic-kilo-key',
    });
    const eligible = (await f.service.listAccountEligibility()).find(
      (entry) => entry.accountId === 'kilo-console',
    );
    assert.equal(eligible?.eligible, true);
    assert.equal(eligible?.basePath, verifiedPair.basePath);

    const discovered = await f.service.discoveryCandidates('kilo-console', [
      {
        id: verifiedPair.upstreamModelId,
        freeEvidence: true as const,
        modality: 'chat' as const,
        supportedEndpoints: ['/v1/chat/completions'] as const,
        classificationSource: 'provider' as const,
      },
      {
        id: 'kilo/unverified-chat',
        freeEvidence: true as const,
        modality: 'chat' as const,
        supportedEndpoints: ['/v1/chat/completions'] as const,
        classificationSource: 'provider' as const,
      },
    ]);
    const matched = discovered.data.find((entry) => entry.id === verifiedPair.upstreamModelId);
    const sibling = discovered.data.find((entry) => entry.id === 'kilo/unverified-chat');
    assert.equal(matched?.recommended, true);
    assert.equal(matched?.basePath, verifiedPair.basePath);
    assert.ok(sibling);
    assert.equal(sibling.recommended, false);
    assert.equal('basePath' in sibling, false);

    const synchronized = await f.service.synchronizeModels(actor, 'kilo-console', discovered.data);
    assert.equal(synchronized.added, 1);
    const synced = (await f.service.listModels()).find(
      (model) => model.upstreamModelId === verifiedPair.upstreamModelId,
    );
    assert.ok(synced);
    assert.equal(synced.basePath, verifiedPair.basePath);
    assert.equal(synced.enabled, false);

    const syncedRow = async () =>
      (
        await f.connection.query(
          'SELECT definition, updated_at_ms::text AS updated_at_ms FROM self_service_registered_models WHERE model_id=$1',
          [synced.id],
        )
      ).rows;
    const unchangedRow = await syncedRow();
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'activate',
        models: [
          {
            id: synced.id,
            accountId: 'kilo-console',
            upstreamModelId: verifiedPair.upstreamModelId,
            basePath: '/different',
          },
        ],
      }),
      (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
    );
    assert.deepEqual(await syncedRow(), unchangedRow);
    assert.equal(
      (await f.service.listModels()).find((model) => model.id === synced.id)?.enabled,
      false,
    );

    await f.service.writeModel(actor, {
      action: 'activate',
      models: [
        {
          id: synced.id,
          accountId: 'kilo-console',
          upstreamModelId: verifiedPair.upstreamModelId,
        },
      ],
    });
    const activatedSynced = (await f.service.listModels()).find((model) => model.id === synced.id);
    assert.equal(activatedSynced?.enabled, true);
    assert.equal(activatedSynced?.basePath, verifiedPair.basePath);

    await f.service.writeModel(actor, {
      action: 'activate',
      models: [
        {
          id: 'kilo-console-model',
          accountId: 'kilo-console',
          upstreamModelId: verifiedPair.upstreamModelId,
          basePath: verifiedPair.basePath,
        },
      ],
    });
    const activated = (await f.service.listModels()).find(
      (model) => model.id === 'kilo-console-model',
    );
    assert.equal(activated?.enabled, true);
    assert.equal(activated?.basePath, verifiedPair.basePath);

    for (const model of [
      {
        id: 'kilo-wrong-path',
        accountId: 'kilo-console',
        upstreamModelId: verifiedPair.upstreamModelId,
        basePath: '/different',
      },
      {
        id: 'kilo-omitted-path',
        accountId: 'kilo-console',
        upstreamModelId: verifiedPair.upstreamModelId,
      },
    ]) {
      await assert.rejects(
        f.service.writeModel(actor, { action: 'activate', models: [model] }),
        (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
      );
    }
  } finally {
    await f.close();
  }
});

test('501-entry reviewed discovery filters verified B-only pairs before the cap for both recommendation and sync', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'kilo-cap',
      providerKind: 'kilo',
      origin: 'https://api.kilo.ai',
      credential: 'synthetic-kilo-key',
    });
    const siblings = Array.from({ length: 500 }, (_, index) => ({
      id: `kilo/a-${String(index).padStart(3, '0')}`,
      freeEvidence: true as const,
      modality: 'chat' as const,
      supportedEndpoints: ['/v1/chat/completions'] as const,
      classificationSource: 'provider' as const,
    }));
    const entries = [
      ...siblings,
      {
        id: verifiedPair.upstreamModelId,
        freeEvidence: true as const,
        modality: verifiedPair.modality,
        supportedEndpoints: ['/v1/chat/completions'] as const,
        classificationSource: 'provider' as const,
      },
    ];
    const discovered = await f.service.discoveryCandidates('kilo-cap', entries);
    const matched = discovered.data.find((entry) => entry.id === verifiedPair.upstreamModelId);
    assert.equal(matched?.recommended, true);
    assert.equal(matched?.basePath, verifiedPair.basePath);
    assert.equal(discovered.data.filter((entry) => entry.recommended).length, 1);

    const synchronized = await f.service.synchronizeModels(actor, 'kilo-cap', discovered.data);
    assert.equal(synchronized.added, 1);
    const stored = (await f.service.listModels()).filter((model) => model.accountId === 'kilo-cap');
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.id, `model/kilo-cap/${verifiedPair.upstreamModelId}`);
    assert.equal(stored[0]?.upstreamModelId, verifiedPair.upstreamModelId);
    assert.equal(stored[0]?.basePath, verifiedPair.basePath);
    assert.equal(stored[0]?.enabled, false);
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
