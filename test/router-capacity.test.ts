import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routerModelSchema } from '../src/gateway/self-service-models.ts';

test('router capacity validation separates configured models from request attempts', () => {
  const candidates = Array.from({ length: 8192 }, (_, priority) => ({
    modelId: `model-${priority}`,
    priority,
  }));
  const router = { id: 'router/large', strategy: 'priority', candidates, maxAttempts: 32 };
  const parsed = routerModelSchema.parse(router);
  assert.equal(parsed.candidates.length, 8192);
  assert.equal(parsed.maxAttempts, 32);
  for (const invalid of [
    { ...router, candidates: [...candidates, { modelId: 'extra', priority: 0 }] },
    { ...router, candidates: [{ modelId: 'bad-rank', priority: 8192 }] },
    { ...router, maxAttempts: 33 },
    { ...router, totalTimeoutMs: 120001 },
    { ...router, candidates: [] },
  ])
    assert.equal(routerModelSchema.safeParse(invalid).success, false);
  const legacy = routerModelSchema.parse({
    id: 'router/old',
    strategy: 'priority',
    candidates: [{ modelId: 'old' }],
  });
  assert.equal(legacy.maxAttempts, 4);
  assert.equal(legacy.totalTimeoutMs, 60000);
  assert.deepEqual(legacy.candidates, [{ modelId: 'old', priority: 0, weight: 1 }]);
});
