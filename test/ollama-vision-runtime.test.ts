import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import {
  actor,
  chatCompletion,
  selfServiceFixture,
  syntheticUpstream,
} from './helpers/self-service-fixture.ts';

test('fresh Ollama exclusions revoke stored image permission without entering inventory', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
        'utf8',
      ),
    );
    const accountId = 'ollama';
    await f.addAccount({ accountId, providerKind: 'ollama', origin: 'https://ollama.com' });
    const principal = await f.principal('user:ollama', [
      { effect: 'Allow', actions: ['*'], resources: ['*'] },
    ]);
    const id = 'gemma4:31b';
    const survivor = 'llama-chat';
    const vision = { slug: id, input_modalities: ['text', 'image'] };
    const disabled = { ...vision, supported_in_api: false };
    let time = 1;
    const ports = { connection: f.connection, wrappingKeyFile: f.keyFile, now: () => time };
    const models = createSelfServiceModels(ports);
    const reader = createSelfServiceModels(ports);
    const sends: string[] = [];
    let excludeDuringAttempt = false;
    let catalog: unknown;
    const runtimeFor = (models: typeof reader) =>
      createSelfServiceRuntime({
        ...ports,
        models,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(async ({ options, body }) => {
          if (options.method === 'GET') return { body: JSON.stringify(catalog) };
          const model = (JSON.parse(body) as { model: string }).model;
          sends.push(model);
          if (model === survivor) {
            if (excludeDuringAttempt) await refresh([disabled]);
            return { status: 503, body: '{"error":"busy"}' };
          }
          return { body: chatCompletion(model) };
        }),
      });
    const runtime = runtimeFor(models);
    const independent = runtimeFor(reader);
    async function refresh(rows: unknown[], only = false) {
      time++;
      catalog = {
        data: only ? [{ id }] : [{ id }, { id: survivor }],
        models: only ? rows : [...rows, { ...vision, slug: survivor }],
      };
      return (await runtime.discover(accountId, { refresh: true })).data.map((row) => row.id);
    }
    await refresh([vision]);
    await models.writeModel(actor, {
      action: 'activate',
      models: [
        { id: 'primary', accountId, upstreamModelId: survivor },
        { id: 'backup', accountId, upstreamModelId: id },
      ],
    });
    await models.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/vision',
          strategy: 'priority',
          maxAttempts: 2,
          totalTimeoutMs: 5000,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    let requestNumber = 0;
    async function invoke(model: string, image = true, target = runtime) {
      sends.length = 0;
      return target.playground(
        principal,
        {
          model,
          messages: [
            {
              role: 'user',
              content: image
                ? [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }]
                : 'Hello',
            },
          ],
        },
        new AbortController().signal,
        `req-ollama-${++requestNumber}`,
      );
    }
    for (const [name, rows, only] of [
      ['disabled', [disabled], false],
      ['duplicate', [vision, { slug: id, input_modalities: ['text'] }], false],
      ['cross-keyed', [{ ...vision, id: 'other' }], false],
      ['all excluded', [disabled], true],
    ] as const) {
      await t.test(name, async () => {
        await refresh([vision]);
        assert.equal((await invoke('backup')).status, 200);
        assert.deepEqual(sends, [id]);
        assert.deepEqual(await refresh([...rows], only), only ? [] : [survivor]);
        const result = await invoke('backup');
        assert.deepEqual(sends, []);
        assert.notEqual(result.status, 200);
      });
    }
    for (const exclusionFirst of [true, false]) {
      await t.test(
        `same-time exclusion wins (first=${exclusionFirst}) and a newer positive recovers`,
        async () => {
          await refresh([exclusionFirst ? disabled : vision]);
          time--;
          await refresh([exclusionFirst ? vision : disabled]);
          await invoke('backup', true, independent);
          assert.deepEqual(sends, []);
          await refresh([vision]);
          assert.equal((await invoke('backup', true, independent)).status, 200);
        },
      );
    }
    await t.test(
      'failed revocation and retry backoff block only affected image sends until recovery',
      async () => {
        await refresh([vision]);
        assert.equal((await invoke('backup')).status, 200);
        await f.exec(`CREATE FUNCTION reject_vision_write() RETURNS trigger LANGUAGE plpgsql AS $trigger$ BEGIN RAISE EXCEPTION 'write denied'; END $trigger$;
        CREATE TRIGGER deny_write BEFORE INSERT OR UPDATE OR DELETE ON self_service_model_metadata FOR EACH ROW EXECUTE FUNCTION reject_vision_write()`);
        try {
          assert.deepEqual(await refresh([disabled]), [survivor]);
          assert.equal(await models.sharedMetadataStatus(), 'unavailable');
          for (const target of [runtime, independent]) {
            await invoke('backup', true, target);
            assert.deepEqual(sends, []);
            const text = await invoke('backup', false, target);
            assert.equal(text.status, 200, JSON.stringify(text.body));
          }
          await invoke('primary', true, independent);
          assert.deepEqual(sends, [survivor]);
        } finally {
          await f.exec('DROP TRIGGER deny_write ON self_service_model_metadata');
        }
        // The survivor is now excluded during backoff. Neither model may borrow the old rows.
        time++;
        catalog = {
          data: [{ id }, { id: survivor }],
          models: [vision, { ...disabled, slug: survivor }],
        };
        assert.deepEqual(
          (await runtime.discover(accountId, { refresh: true })).data.map((row) => row.id),
          [id],
        );
        await invoke('primary', true, independent);
        assert.deepEqual(sends, []);
        await invoke('backup', true, independent);
        assert.deepEqual(sends, []);
        time += 1001;
        await refresh([vision]);
        assert.equal((await invoke('backup', true, independent)).status, 200);
      },
    );
    await t.test('refresh between attempts removes an eligible fallback', async () => {
      await refresh([vision]);
      await invoke('router/vision');
      assert.deepEqual(sends, [survivor, id]);
      excludeDuringAttempt = true;
      await refresh([vision]);
      await invoke('router/vision');
      assert.deepEqual(sends, [survivor]);
    });
  } finally {
    await f.close();
  }
});
