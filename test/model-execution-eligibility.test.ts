import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registeredModelSchema } from '../src/gateway/self-service-models.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

test('registered projections distinguish capability, live endpoint, activation and routing without rewriting definitions', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'capability' });
    const cases = [
      {
        id: 'declared-chat',
        modality: 'chat',
        classificationSource: 'provider',
        enabled: false,
        execution: {
          liveEndpoint: '/v1/chat/completions',
          canActivate: true,
          requiresConfirmation: false,
          routingEligibility: 'model_disabled',
        },
      },
      {
        id: 'declared-image',
        modality: 'image',
        classificationSource: 'provider',
        enabled: true,
        execution: {
          liveEndpoint: null,
          canActivate: false,
          requiresConfirmation: false,
          routingEligibility: 'unsupported_modality',
        },
      },
      {
        id: 'unknown',
        modality: 'unknown',
        classificationSource: 'unknown',
        enabled: true,
        execution: {
          liveEndpoint: null,
          canActivate: false,
          requiresConfirmation: false,
          routingEligibility: 'unsupported_modality',
        },
      },
      {
        id: 'heuristic-image',
        modality: 'image',
        classificationSource: 'heuristic',
        enabled: true,
        execution: {
          liveEndpoint: null,
          canActivate: false,
          requiresConfirmation: false,
          routingEligibility: 'unsupported_modality',
        },
      },
    ] as const;
    for (const item of cases) {
      const model = registeredModelSchema.parse({
        id: item.id,
        accountId: 'capability',
        upstreamModelId: item.id,
        enabled: item.enabled,
      });
      await f.service.recordClassifications('capability', [
        {
          id: item.id,
          modality: item.modality,
          classificationSource: item.classificationSource,
          outputModalities: item.modality === 'image' ? ['image'] : ['text'],
          supportedEndpoints: [],
        },
      ]);
      const projected = f.service.projectModel(model);
      assert.deepEqual((projected as unknown as { execution: unknown }).execution, item.execution);
      assert.equal(projected.enabled, item.enabled);
      assert.equal(projected.classificationSource, item.classificationSource);
      // Existing strict configuration accepts only the original definition.
      assert.equal(registeredModelSchema.safeParse(projected).success, false);
    }
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        model: { id: 'image', accountId: 'capability', upstreamModelId: 'declared-image' },
        allowUnclassified: true,
      }),
      { code: 'model_modality_unsupported' },
    );
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        model: { id: 'unknown-enabled', accountId: 'capability', upstreamModelId: 'unknown' },
        allowUnclassified: true,
      }),
      { code: 'model_modality_unsupported' },
    );
    await f.service.writeModel(actor, {
      action: 'create',
      model: {
        id: 'unknown-enabled',
        accountId: 'capability',
        upstreamModelId: 'gpt-4o-mini',
      },
    });
    const stored = (await f.service.listModels())[0];
    assert.ok(stored);
    assert.equal('execution' in stored, false);
    const projected = (await f.service.listProjectedModels())[0] as unknown as {
      execution: { routingEligibility: string };
    };
    assert.equal(projected.execution.routingEligibility, 'eligible');
    const routersBefore = await f.service.listRouters();
    await f.service.synchronizeModels(actor, 'capability', [
      {
        id: 'new-chat',
        freeEvidence: true,
        modality: 'chat',
        classificationSource: 'provider',
        supportedEndpoints: ['/v1/chat/completions'],
      },
    ]);
    assert.equal(
      (await f.service.listModels()).find((m) => m.upstreamModelId === 'new-chat')?.enabled,
      false,
    );
    assert.equal(
      (await f.service.listModels()).find((m) => m.id === 'unknown-enabled')?.enabled,
      true,
    );
    assert.deepEqual(await f.service.listRouters(), routersBefore);
    await f.service.recordClassifications('capability', [
      {
        id: 'gpt-4o-mini',
        modality: 'image',
        classificationSource: 'provider',
        supportedEndpoints: [],
      },
    ]);
    const changed = (await f.service.listProjectedModels()).find((m) => m.id === 'unknown-enabled');
    assert.equal(changed?.enabled, true);
    assert.equal(changed?.execution.routingEligibility, 'unsupported_modality');
    assert.deepEqual(await f.service.listRouters(), routersBefore);
  } finally {
    await f.close();
  }
});
