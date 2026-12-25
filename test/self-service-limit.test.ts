import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSelfServiceModels, SelfServiceError } from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;
const model = (id: string, accountId = 'one') => ({ id, accountId, upstreamModelId: id });
const refusedWith = (code: string) => (error: unknown) =>
  error instanceof SelfServiceError && error.status === 409 && error.code === code;
/** Stores enabled definitions directly, so a full store does not need thousands of writes. */
async function fill(f: Fixture, count: number, from = 0) {
  await f.service.writeModel(actor, {
    action: 'activate',
    allowUnclassified: true,
    models: [model('template')],
  });
  await f.connection.query(
    `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
     SELECT 'filler-'||n,account_id,definition||jsonb_build_object('id','filler-'||n,'upstreamModelId','filler-'||n),updated_at_ms
     FROM self_service_registered_models, generate_series($1::int,$2::int) n WHERE model_id='template'`,
    [from + 1, from + count],
  );
  await f.connection.query(
    "DELETE FROM self_service_registered_models WHERE model_id='template'",
    [],
  );
}
const audited = async (f: Fixture, operation: string) =>
  (
    await f.connection.query(
      'SELECT resource_id FROM self_service_management_audit WHERE operation=$1 ORDER BY event_id',
      [operation],
    )
  ).rows.map((row) => (row as { resource_id: string }).resource_id);

test('a full store refuses new models with its own reason and still turns saved ones on', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await fill(f, 8191);
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'activate',
        allowUnclassified: true,
        models: [model('a'), model('b')],
      }),
      refusedWith('model_limit_reached'),
    );
    assert.equal((await f.service.listModels()).length, 8191);
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: model('a'),
    });
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: model('b'),
      }),
      refusedWith('model_limit_reached'),
    );
    // A repeated create is a conflict on that ID, not a capacity problem.
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: model('a'),
      }),
      refusedWith('self_service_unavailable'),
    );
    await f.service.writeModel(actor, { action: 'deactivate', ids: ['a'] });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('a')],
    });
    assert.equal((await f.service.listModels()).length, 8192);
  } finally {
    await f.close();
  }
});

test('bulk removal is atomic, audited per model, frees places and allows activation again', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: { ...model('a'), maxOutputTokens: 77 },
    });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('b'), model('c')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [{ id: 'router/x', strategy: 'priority', candidates: [{ modelId: 'c' }] }],
    });
    for (const mutation of [
      { action: 'remove', ids: ['a', 'c'] },
      { action: 'delete', id: 'c' },
    ])
      await assert.rejects(
        f.service.writeModel(actor, mutation),
        refusedWith('model_in_router'),
        mutation.action,
      );
    await assert.rejects(
      f.service.writeModel(actor, { action: 'remove', ids: ['a', 'missing'] }),
      (error) => error instanceof SelfServiceError && error.status === 404,
    );
    for (const ids of [[], ['a', 'a'], Array.from({ length: 257 }, (_, n) => `m${n}`)])
      await assert.rejects(
        f.service.writeModel(actor, { action: 'remove', ids }),
        (error) => error instanceof SelfServiceError && error.status === 400,
      );
    assert.deepEqual(
      (await f.service.listModels()).map((entry) => entry.id),
      ['a', 'b', 'c'],
    );
    assert.deepEqual(await audited(f, 'model:remove'), []);

    assert.deepEqual(await f.service.writeModel(actor, { action: 'remove', ids: ['a', 'b'] }), {
      ids: ['a', 'b'],
    });
    assert.deepEqual(await audited(f, 'model:remove'), ['a', 'b']);
    // The router that was left alone can still be saved.
    const { generation, routers } = await f.service.listRouters();
    await f.service.saveRouters(actor, { expectedGeneration: generation, routers });

    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('a')],
    });
    const again = (await f.service.listModels()).find((entry) => entry.id === 'a');
    assert.deepEqual([again?.enabled, again?.maxOutputTokens], [true, 4096]);
  } finally {
    await f.close();
  }
});

test('a removal that cannot be audited removes nothing', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [model('a')],
    });
    await f.connection.query(
      "ALTER TABLE self_service_management_audit ADD CONSTRAINT refuse CHECK (operation<>'model:remove') NOT VALID",
      [],
    );
    await assert.rejects(f.service.writeModel(actor, { action: 'remove', ids: ['a'] }));
    assert.equal((await f.service.listModels()).length, 1);
  } finally {
    await f.close();
  }
});

test('a listing runs its shared checks once and still decides every model by itself', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    let queries = 0;
    const connection = {
      ...f.connection,
      query: (sql: string, params: readonly unknown[]) => {
        queries++;
        return f.connection.query(sql, params);
      },
    };
    const ports = { connection, wrappingKeyFile: f.keyFile, now: () => 1000 };
    const runtime = createSelfServiceRuntime({
      ...ports,
      models: createSelfServiceModels(ports),
    });
    const principal = {
      id: 'user:reader',
      active: true,
      statements: [
        { effect: 'Allow' as const, actions: ['*'], resources: ['*'] },
        { effect: 'Deny' as const, actions: ['llm:InvokeModel'], resources: ['model:filler-2'] },
      ],
    };
    const counted = async () => {
      queries = 0;
      const listed = await runtime.listPublishedModels(principal);
      return { queries, ids: listed.map((entry) => entry.alias) };
    };
    await fill(f, 3);
    const few = await counted();
    assert.deepEqual(few.ids, ['filler-1', 'filler-3']);
    await fill(f, 57, 3);
    const many = await counted();
    assert.equal(many.ids.length, 59);
    assert.ok(!many.ids.includes('filler-2'));
    assert.equal(many.queries, few.queries, 'queries must not grow with the number of models');
    assert.ok(many.queries <= 6, `${many.queries} queries for one listing`);

    // An alias taken over by the approved catalog still closes the listing, on the next read.
    await f.connection.query(
      "INSERT INTO catalog_models(alias,enabled,created_at_seconds) VALUES('filler-9',true,1)",
      [],
    );
    await assert.rejects(runtime.listPublishedModels(principal));
  } finally {
    await f.close();
  }
});
