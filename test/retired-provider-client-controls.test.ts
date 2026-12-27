import assert from 'node:assert/strict';
import test from 'node:test';
import {
  probabilityFixture,
  probabilityPrivacy,
  probabilityTools,
} from './nonstream-logprobs-fixture.ts';

const controls: readonly [string, Record<string, unknown>][] = [
  ['default', {}],
  ['probabilities', { logprobs: true, top_logprobs: 2 }],
  ['user', { user: 'synthetic-user' }],
  ['metadata', { metadata: { session: 'synthetic-session' } }],
  ['prediction', { prediction: { type: 'content', content: 'synthetic prediction' } }],
  ['cache key', { prompt_cache_key: 'synthetic-cache-key' }],
  ['session', { session_id: 'synthetic-session' }],
  ['text modality', { modalities: ['text'] }],
  ['service tier', { service_tier: 'default' }],
  ['priority service tier', { service_tier: 'priority' }],
];

for (const base of ['/v1', '/api/v1'])
  for (const mode of ['nonstream', 'text-stream', 'function-stream'])
    for (const [name, fields] of controls)
      test(`retired ${base} ${mode} ${name}: client controls cannot restore hosted execution`, async () => {
        const f = probabilityFixture('openrouter', undefined, { stream: mode !== 'nonstream' });
        const response = await f.handler(
          f.request(base, {
            ...fields,
            ...(mode === 'nonstream' ? {} : { stream: true }),
            ...(mode === 'function-stream' ? { tools: probabilityTools } : {}),
          }),
        );
        const invalidCombination = mode === 'function-stream' && name === 'prediction';
        assert.equal(response.status, invalidCombination ? 400 : 503);
        assert.equal(response.headers.get('content-type'), 'application/json');
        assert.equal(response.headers.get('retry-after'), null);
        assert.equal(f.counts().routes, invalidCombination ? 0 : 1);
        assert.equal(f.counts().secrets, 0);
        assert.deepEqual(f.sent, []);
        assert.deepEqual(f.records, []);
        assert.equal(f.audits.length, 1);
        assert.deepEqual(
          f.audits.map((event) => (event as { kind: string }).kind),
          [invalidCombination ? 'request-denied' : 'delegated-denied'],
        );
        probabilityPrivacy(f);
      });
