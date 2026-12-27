import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { OpenRouter } from '@openrouter/sdk';
import OpenAI from 'openai';
import { createChatHandler } from '../../src/gateway/chat-handler.ts';
import { createNodeRequestServer } from '../../src/gateway/node-request-server.ts';
import { probabilityFixture, probabilityPrivacy } from '../nonstream-logprobs-fixture.ts';

/** Exercise the real retired HTTP boundary with intact synthetic client data. */
export async function assertRetiredClientRequest(
  fields: Record<string, unknown>,
  gate?: NonNullable<Parameters<typeof probabilityFixture>[2]>['gate'],
) {
  const before = structuredClone(fields);
  for (const base of ['/v1', '/api/v1']) {
    const f = probabilityFixture('openrouter', undefined, gate === undefined ? {} : { gate });
    const handler = createChatHandler({
      ...f.ports,
      checkLimit: async () => assert.fail('retired quota work'),
      resolveVerifiedProviderSlug: async () => assert.fail('retired mapping work'),
      ...(gate === 'audit'
        ? {
            writeAudit: async () => {
              throw Error('synthetic mandatory audit failure');
            },
          }
        : {}),
    });
    const response = await handler(f.request(base, fields));
    assert.equal(
      response.status,
      gate === 'auth'
        ? 401
        : gate === 'implicit' || gate === 'model' || gate === 'provider'
          ? 403
          : 503,
    );
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('retry-after'), null);
    assert.doesNotMatch(await response.text(), /private|fixture-.*key|\[DONE\]/u);
    assert.equal(f.counts().secrets, 0);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.records, []);
    assert.deepEqual(fields, before);
    probabilityPrivacy(f);
  }
}

const camel = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key.replace(/_([a-z])/gu, (_all, letter: string) => letter.toUpperCase()),
      key === 'messages' && Array.isArray(item)
        ? item.map((message) => camel(message as Record<string, unknown>))
        : key === 'reasoning' && typeof item === 'object' && item !== null && !Array.isArray(item)
          ? camel(item as Record<string, unknown>)
          : item,
    ]),
  );
/** Real installed-client sockets; fields stripped by the pinned SDK stay explicit. */
export async function assertRetiredClientSdkRequest(
  fields: Record<string, unknown>,
  strippedPaths: readonly string[] = [],
) {
  for (const base of ['/v1', '/api/v1']) {
    const f = probabilityFixture('openrouter'),
      received: Record<string, unknown>[] = [];
    const server = createNodeRequestServer(async (request) => {
      received.push((await request.clone().json()) as Record<string, unknown>);
      return f.handler(request);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${base}`;
      const input = {
        model: 'chat',
        messages: [{ role: 'user' as const, content: 'fixture' }],
        ...fields,
      };
      const raw = new OpenAI({
        apiKey: 'fixture-proxy-key',
        baseURL: url,
        maxRetries: 0,
        timeout: 3000,
      });
      await assert.rejects(raw.chat.completions.create(input), (error: unknown) => {
        assert.ok(error instanceof OpenAI.APIError);
        assert.equal(error.status, 503);
        return true;
      });
      const compatible = new OpenRouter({
        apiKey: 'fixture-proxy-key',
        serverURL: url,
        retryConfig: { strategy: 'none' },
        timeoutMs: 3000,
      });
      await assert.rejects(
        compatible.chat.send({ chatRequest: camel(input) as typeof input }),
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
      assert.equal(received.length, 2);
      for (const [key, value] of Object.entries(fields))
        if (value !== undefined)
          assert.deepEqual(received[0]?.[key], JSON.parse(JSON.stringify(value)));
      if (fields.messages !== undefined)
        assert.deepEqual(received[1]?.messages, JSON.parse(JSON.stringify(fields.messages)));
      for (const path of strippedPaths) {
        let value: unknown = received[1];
        for (const key of path.split('.'))
          value =
            typeof value === 'object' && value !== null
              ? (value as Record<string, unknown>)[key]
              : undefined;
        assert.equal(value, undefined, `Pinned SDK unexpectedly changed ${path}`);
      }
      assert.equal(f.counts().secrets, 0);
      assert.deepEqual(f.sent, []);
      assert.deepEqual(f.records, []);
      probabilityPrivacy(f);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }
}
