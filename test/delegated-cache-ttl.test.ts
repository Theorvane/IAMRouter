import assert from 'node:assert/strict';
import test from 'node:test';
import { ttlHistory } from './breakpoint-ttl-fixture.ts';
import { delegatedCacheOptions } from './delegated-cache-ttl-fixture.ts';
import { probabilityTools } from './nonstream-logprobs-fixture.ts';
import { cacheOptionsFixture, cacheOptionsPrivacy } from './prompt-cache-options-fixture.ts';

const bases = ['/v1', '/api/v1'];
for (const stream of [false, true])
  for (const mode of ['text', 'refusal', 'function'] as const) {
    const controls = { stream, ...(mode === 'function' ? { tools: probabilityTools } : {}) };
    test(`delegated ${mode} stream=${stream}: retired12h inputs stay intact and unavailable on both bases`, async () => {
      for (const base of bases)
        for (const messages of [undefined, ttlHistory('30m')]) {
          const f = cacheOptionsFixture('openrouter', { mode, stream });
          const fields = {
            ...controls,
            prompt_cache_options: delegatedCacheOptions,
            ...(messages ? { messages } : {}),
          };
          const before = structuredClone(fields);
          const r = await f.handler(f.request(base, fields));
          assert.equal(r.status, 503);
          assert.doesNotMatch(
            await r.text(),
            /prompt_cache_options|12h|private reusable|\[DONE\]/u,
          );
          assert.deepEqual(fields, before);
          assert.equal(f.counts().secrets, 0);
          assert.deepEqual(f.sent, []);
          assert.deepEqual(f.records, []);
          cacheOptionsPrivacy(f);
        }
    });
    test(`delegated ${mode} stream=${stream}: root12h retains authentication, policy, limits and required persistence`, async () => {
      for (const [gate, status] of [
        ['auth', 401],
        ['implicit', 403],
        ['model', 403],
        ['provider', 403],
        ['limit', 503],
        ['selection', 503],
        ['audit', 503],
        ['usage', 503],
      ] as const)
        for (const base of bases) {
          const f = cacheOptionsFixture('openrouter', { mode, stream, gate });
          const r = await f.handler(
            f.request(base, { ...controls, prompt_cache_options: delegatedCacheOptions }),
          );
          assert.equal(r.status, status);
          assert.doesNotMatch(await r.text(), /12h|prompt_cache_options|fixture-.*key|\[DONE\]/u);
          assert.equal(f.counts().secrets, 0);
          assert.deepEqual(f.sent, []);
          assert.deepEqual(f.records, []);
          cacheOptionsPrivacy(f);
        }
    });
  }
for (const stream of [false, true]) {
  test(`delegated stream=${stream}: root12h captures own getters before credentials and ignores mutation`, async () => {
    let root = 0,
      mode = 0,
      ttl = 0;
    const options = {
      get mode() {
        mode++;
        return 'explicit';
      },
      get ttl() {
        ttl++;
        return '12h';
      },
    };
    const fields = {
      get prompt_cache_options() {
        root++;
        return options;
      },
    };
    const f = cacheOptionsFixture('openrouter', {
      stream,
      mutate: () => assert.fail('retired credential lookup'),
    });
    await assert.rejects(() => (stream ? f.stream(false, fields) : f.call(fields)));
    assert.deepEqual([root, mode, ttl], [1, 1, 1]);
    assert.equal(f.counts().secrets, 0);
    assert.deepEqual(f.sent, []);
    cacheOptionsPrivacy(f);
  });
  test(`delegated stream=${stream}: retired root12h never opens transport or invents billing`, async () => {
    for (const options of [{ missingUsage: true }, { transportFails: true }]) {
      const f = cacheOptionsFixture('openrouter', { stream, ...options });
      const r = await f.handler(
        f.request('/api/v1', { stream, prompt_cache_options: delegatedCacheOptions }),
      );
      assert.equal(r.status, 503);
      await r.text();
      assert.equal(f.counts().secrets, 0);
      assert.deepEqual(f.sent, []);
      assert.deepEqual(f.records, []);
      cacheOptionsPrivacy(f);
    }
  });
}
for (const kind of ['openai', 'anthropic', 'google'] as const)
  for (const stream of [false, true])
    for (const mode of ['text', 'refusal', 'function'] as const)
      test(`${kind} ${mode} stream=${stream}: root12h remains unsupported before any native credentials`, async () => {
        for (const base of bases) {
          const f = cacheOptionsFixture(kind, { mode, stream });
          const r = await f.handler(
            f.request(base, {
              stream,
              prompt_cache_options: delegatedCacheOptions,
              ...(mode === 'function' ? { tools: probabilityTools } : {}),
            }),
          );
          assert.equal(r.status, 502);
          assert.equal(f.counts().secrets, 0);
          assert.equal(f.sent.length, 0);
          assert.doesNotMatch(await r.text(), /private|12h|prompt_cache_options/u);
          cacheOptionsPrivacy(f);
        }
        const f = cacheOptionsFixture(kind, { mode, stream });
        const fields = {
          prompt_cache_options: delegatedCacheOptions,
          ...(mode === 'function' ? { tools: probabilityTools } : {}),
        };
        await assert.rejects(() =>
          stream ? f.stream(mode === 'function', fields) : f.call(fields),
        );
        assert.equal(f.counts().secrets, 0);
      });
