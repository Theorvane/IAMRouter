import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { registeredModelSchema } from '../src/gateway/self-service-models.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

for (const [variable, sha] of [
  ['IAMROUTER_DISCOVERY_BASELINE_B1', 'b1d389c2d90301cede99d1e6b853fa2ad28c00de'],
  ['IAMROUTER_DISCOVERY_BASELINE_B7', 'b7dbba81389f5eb7be7eb8f03440d3acd161f8bf'],
] as const) {
  const baseline = process.env[variable];
  test(`exact ${sha.slice(0, 8)} preserves 3357/2218/34 and ordered 2218 candidates with and without policy store`, {
    skip: !baseline || !process.env.IAMROUTER_MIGRATION_TEST_SOCKET,
  }, async () => {
    assert.ok(baseline);
    assert.equal(
      (await promisify(execFile)('git', ['-C', baseline, 'rev-parse', 'HEAD'])).stdout.trim(),
      sha,
    );
    const prior = await import(
      pathToFileURL(join(baseline, 'src/gateway/self-service-models.ts')).href
    );
    const oldAccounts = await import(
      pathToFileURL(join(baseline, 'src/gateway/postgres-builtin-provider-accounts.ts')).href
    );
    const f = await selfServiceFixture();
    try {
      for (let n = 0; n < 34; n++) await f.addAccount({ accountId: `preserve-${n}` });
      const models = Array.from({ length: 3357 }, (_, n) =>
        registeredModelSchema.parse({
          id: `model/preserve-${String(n).padStart(4, '0')}`,
          accountId: `preserve-${n % 34}`,
          upstreamModelId: `gpt-4o-${n}`,
          enabled: n < 2218,
        }),
      );
      await f.connection.query(
        `INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms)
        SELECT value->>'id',value->>'accountId',value,1000 FROM jsonb_array_elements($1::jsonb)`,
        [JSON.stringify(models)],
      );
      const candidates = models
        .slice(0, 2218)
        .map((m, priority) => ({ modelId: m.id, priority, weight: 1 }));
      await f.service.saveRouters(actor, {
        expectedGeneration: 0,
        routers: [{ id: 'router/custom-1', strategy: 'priority', candidates }],
      });
      const options = { connection: f.connection, wrappingKeyFile: f.keyFile, now: () => 2000 };
      const old = prior.createSelfServiceModels(options);
      for (const provisioned of [false, true]) {
        if (provisioned) {
          await f.exec(
            await readFile(
              new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
              'utf8',
            ),
          );
          await f.service.writeModel(actor, {
            action: 'discovery-policy',
            accountId: 'preserve-0',
            policy: 'all',
          });
        }
        const before = await f.service.listModels();
        const routers = await f.service.listRouters();
        assert.deepEqual(await old.listModels(), before);
        await old.writeModel(actor, { action: 'update', model: before[0] });
        await old.writeModel(actor, { action: 'set-enabled', id: before[0]?.id, enabled: false });
        await old.writeModel(actor, { action: 'set-enabled', id: before[0]?.id, enabled: true });
        await old.saveRouters(actor, {
          expectedGeneration: routers.generation,
          routers: routers.routers,
        });
        assert.deepEqual(await f.service.listModels(), before);
        assert.deepEqual((await f.service.listRouters()).routers, routers.routers);
        assert.deepEqual((await f.service.listRouters()).routers[0]?.candidates, candidates);
      }
      assert.equal((await f.service.listModels()).length, 3357);
      assert.equal((await f.service.listModels()).filter((m) => m.enabled).length, 2218);
      assert.equal(
        (await f.connection.query('SELECT account_id FROM management_provider_accounts', [])).rows
          .length,
        34,
      );
      // Old-binary lifecycle uses the side-store FK too; a reused ID inherits no preference.
      const legacyAccounts = oldAccounts.createPostgresBuiltinProviderAccountsPort(options);
      await legacyAccounts.write(actor, { action: 'delete', accountId: 'preserve-0' });
      await f.addAccount({ accountId: 'preserve-0' });
      assert.equal(
        (await f.connection.query('SELECT policy FROM self_service_discovery_policy', [])).rows
          .length,
        0,
      );
    } finally {
      await f.close();
    }
  });
}
