import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import { resolveVisionSupport } from '../src/providers/reviewed-vision-catalog.ts';
import { selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

test('vision observations respect exact reviewed bindings and retire recovered denials', async (t) => {
  const f = await selfServiceFixture();
  t.after(() => f.close());
  await f.exec(
    await readFile(
      new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
      'utf8',
    ),
  );
  let time = Date.UTC(2026, 11, 31);
  const ports = { connection: f.connection, wrappingKeyFile: f.keyFile, now: () => time };
  const createModels = () => createSelfServiceModels(ports);
  const reader = createModels();
  const failWrites = async () =>
    f.exec('ALTER TABLE self_service_model_metadata RENAME TO unavailable_metadata');
  const restoreWrites = async () =>
    f.exec('ALTER TABLE unavailable_metadata RENAME TO self_service_model_metadata');
  const miniMax = 'minimaxai/minimax-m3.1-flash';
  for (const [accountId, providerKind, origin, basePath, upstreamModelId] of [
    ['nvidia', 'nvidia', 'https://integrate.api.nvidia.com', '/v1', 'qwen/qwen4-35b-a3b'],
    ['zhipu', 'zhipu', 'https://api.z.ai', '/api/paas/v4', 'glm-4.5'],
    ['reviewed', 'nvidia', 'https://integrate.api.nvidia.com', '/v1', miniMax],
    ['wrong-path', 'nvidia', 'https://integrate.api.nvidia.com', '/other', miniMax],
    ['expired', 'nvidia', 'https://integrate.api.nvidia.com', '/v1', miniMax],
  ] as const) {
    const reviewed = accountId === 'reviewed';
    time = accountId === 'expired' ? Date.UTC(2027, 5, 28) : Date.UTC(2026, 11, 31);
    await f.addAccount({ accountId, providerKind, origin });
    const models = createModels();
    const bare = { id: upstreamModelId };
    const positive = { ...bare, input_modalities: ['text', 'image'], output_modalities: ['text'] };
    let row = bare;
    const runtime = createSelfServiceRuntime({
      ...ports,
      models,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(() => ({ body: JSON.stringify({ data: [row] }) })),
    });
    async function observe(value: typeof bare) {
      row = value;
      await runtime.discover(accountId, { refresh: true, basePath });
    }
    async function source() {
      const fresh = await reader.readFreshClassifications([{ accountId, upstreamModelId }]);
      return resolveVisionSupport({
        origin,
        basePath,
        upstreamModelId,
        nowMs: time,
        classification: fresh.get(`${accountId}\0${upstreamModelId}`),
      })?.source;
    }
    for (const bareFirst of [true, false]) {
      await t.test(`${accountId} tie, bare first = ${bareFirst}`, async () => {
        time++;
        await observe(bareFirst ? bare : positive);
        await observe(bareFirst ? positive : bare);
        assert.equal(await source(), reviewed ? (bareFirst ? 'reviewed' : 'provider') : undefined);
      });
    }
    await t.test(`${accountId} failed bare refresh`, async () => {
      time++;
      await observe(positive);
      assert.equal(await source(), 'provider');
      time++;
      await failWrites();
      try {
        await observe(bare);
      } finally {
        await restoreWrites();
      }
      assert.equal(await source(), reviewed ? 'provider' : undefined);
    });
  }

  await t.test(
    'six embedding denials retire only after newer successful writes without image reads',
    async (t) => {
      const accountId = 'embeddings';
      await f.addAccount({ accountId });
      const data = Array.from({ length: 6 }, (_, i) => ({
        id: `text-embedding-3-${i}`,
        type: 'embeddings',
      }));
      const catalog = parseModelCatalog('openai', { data });
      assert.ok(catalog);
      assert.ok(catalog.models.every((row) => row.modality === 'embeddings'));
      const record = () => createModels().recordClassifications(accountId, catalog.models);
      const keys = data.map(({ id }) => `${f.keyFile}\0${accountId}\0${id}`);
      // Capture the guard during failure so checking it cannot itself retire entries.
      await failWrites();
      const sets = t.mock.method(Map.prototype, 'set');
      try {
        await record();
        time++;
        await record();
      } finally {
        sets.mock.restore();
        await restoreWrites();
      }
      const guard = sets.mock.calls.find((call) => call.arguments[0] === keys[0])?.this;
      assert.ok(guard instanceof Map);
      const pending = () => keys.filter((key) => guard.has(key)).length;
      assert.equal(pending(), 6);
      time--;
      await record();
      assert.equal(pending(), 6);
      time++;
      await record();
      assert.equal(pending(), 6);
      time++;
      await record();
      assert.equal(pending(), 0);
    },
  );
});
