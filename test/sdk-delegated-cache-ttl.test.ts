import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { OpenRouter } from '@openrouter/sdk';
import OpenAI from 'openai';
import { createNodeChatServer } from '../src/gateway/node-chat-server.ts';
import { delegatedCacheOptions } from './delegated-cache-ttl-fixture.ts';
import { probabilityTools } from './nonstream-logprobs-fixture.ts';
import { cacheOptionsFixture, cacheOptionsPrivacy } from './prompt-cache-options-fixture.ts';

for (const kind of ['openrouter'] as const)
  for (const base of ['/v1', '/api/v1'])
    for (const mode of ['text', 'refusal', 'function'] as const)
      for (const stream of [false, true])
        test(`${kind} ${mode} stream=${stream}: retired12h options deny both actual SDK sockets without provider work on ${base}`, async () => {
          const f = cacheOptionsFixture(kind, { mode, stream }),
            server = createNodeChatServer(f.ports);
          await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
          try {
            const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${base}`;
            const controls = {
              model: 'chat',
              messages: [{ role: 'user' as const, content: 'private prompt' }],
              stream,
              ...(mode === 'function' ? { tools: probabilityTools } : {}),
            };
            const raw = new OpenAI({
              apiKey: 'fixture-proxy-key',
              baseURL: url,
              maxRetries: 0,
              timeout: 3000,
            });
            const extension: Record<string, unknown> = {
              prompt_cache_options: delegatedCacheOptions,
            };
            await assert.rejects(
              raw.chat.completions.create({ ...controls, ...extension }),
              (error: unknown) => {
                assert.ok(error instanceof OpenAI.APIError);
                assert.equal(error.status, 503);
                return true;
              },
            );
            const client = new OpenRouter({
              apiKey: 'fixture-proxy-key',
              serverURL: url,
              retryConfig: { strategy: 'none' },
              timeoutMs: 3000,
            });
            await assert.rejects(
              client.chat.send({
                chatRequest: { ...controls, promptCacheOptions: delegatedCacheOptions },
              }),
              (error: unknown) => {
                assert.ok(
                  error instanceof Error &&
                    'rawResponse' in error &&
                    error.rawResponse instanceof Response,
                );
                assert.equal(error.rawResponse.status, 503);
                return true;
              },
            );
            assert.equal(f.counts().secrets, 0);
            assert.deepEqual(f.sent, []);
            assert.deepEqual(f.records, []);
            cacheOptionsPrivacy(f);
            assert.doesNotMatch(JSON.stringify([f.records, f.audits]), /12h/u);
          } finally {
            server.closeAllConnections();
            await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
          }
        });
