import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';

for (const size of [2000, 5000]) {
  test(`provider discovery returns all ${size} models without truncation`, () => {
    const data = Array.from({ length: size }, (_, n) => ({ id: `chat-${n}` }));
    const result = parseModelCatalog('openai', { data });
    assert.equal(result?.models.length, size);
    assert.deepEqual(
      result?.models.map(({ id }) => id),
      data.map(({ id }) => id),
    );
  });
}

test('provider discovery rejects overflow rather than returning a partial list', () => {
  assert.equal(
    parseModelCatalog('openai', {
      data: Array.from({ length: 8193 }, (_, n) => ({ id: `chat-${n}` })),
    }),
    undefined,
  );
});
