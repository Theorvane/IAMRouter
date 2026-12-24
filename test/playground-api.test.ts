import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';

const origin = 'https://management.example.com';

/** Real socket: the bridge rejects a body before any handler sees it. */
async function send(path: string, bytes: number, sentBytes = bytes) {
  let handled = 0;
  const server = createBuiltinManagementServer(
    origin,
    async (request) => {
      handled = (await request.arrayBuffer()).byteLength;
      return Response.json({ ok: true });
    },
    () => true,
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const body = sentBytes === 2 ? '{}' : JSON.stringify({ text: 'x'.repeat(sentBytes - 11) });
  assert.equal(body.length, sentBytes);
  try {
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path,
          method: 'POST',
          headers: {
            host: 'management.example.com',
            'content-type': 'application/json',
            'content-length': bytes,
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
    return { status, handled };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('the Playground accepts a 256 KiB conversation and nothing larger', async () => {
  const path = '/management/v1/playground/test';
  assert.deepEqual(await send(path, 262144), { status: 200, handled: 262144 });
  assert.deepEqual(await send(path, 262145), { status: 403, handled: 0 });
  assert.equal((await send('/management/v1/provider-accounts/discover-models', 32769)).status, 403);
});

test('model writes retain 256 KiB while router writes admit an editable 4 MiB envelope', async () => {
  for (const { name, limit } of [
    { name: 'registered-models/write', limit: 262144 },
    { name: 'router-models/save', limit: 4194304 },
  ]) {
    const path = `/management/v1/${name}`;
    assert.deepEqual(await send(path, limit), { status: 200, handled: limit }, name);
    assert.deepEqual(await send(path, limit + 1, 2), { status: 403, handled: 0 }, name);
  }
});

test('unauthenticated management uploads share a 16 MiB reservation cap and release it on failure', async () => {
  const large = 4 * 1024 * 1024;
  let handled = 0;
  let seen = 0;
  let sawFour = () => {};
  const opened = new Promise<void>((resolve) => {
    sawFour = resolve;
  });
  const server = createBuiltinManagementServer(
    origin,
    async (request) => {
      const size = (await request.arrayBuffer()).byteLength;
      handled++;
      if (size === large) throw new Error('synthetic handler failure');
      return Response.json({ ok: true });
    },
    () => true,
  );
  server.on('request', () => {
    if (++seen === 4) sawFour();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const start = (size: number) => {
    let resolveResponse: (result: { status: number; text: string }) => void = () => {};
    let rejectResponse: (error: Error) => void = () => {};
    const response = new Promise<{ status: number; text: string }>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });
    void response.catch(() => {});
    const request = httpRequest(
      {
        hostname: '127.0.0.1',
        port: address.port,
        path: '/management/v1/routing-configurations/create',
        method: 'POST',
        agent: false,
        headers: {
          host: 'management.example.com',
          'content-type': 'application/json',
          'content-length': size,
        },
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        incoming.on('error', rejectResponse);
        incoming.on('end', () =>
          resolveResponse({
            status: incoming.statusCode ?? 0,
            text: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    request.on('error', rejectResponse);
    request.flushHeaders();
    return { request, response };
  };
  const held = Array.from({ length: 4 }, () => start(large));
  try {
    await opened;
    assert.equal(4 * large, 16 * 1024 * 1024);
    const refused = start(2);
    refused.request.end('{}');
    assert.equal((await refused.response).status, 403);
    assert.equal(handled, 0);
    held[0]!.request.end(Buffer.alloc(large, 32));
    const failed = await held[0]!.response;
    assert.equal(failed.status, 503);
    assert.doesNotMatch(failed.text, /synthetic handler/u);
    const recovered = start(2);
    recovered.request.end('{}');
    assert.equal((await recovered.response).status, 200);
    assert.equal(handled, 2);
  } finally {
    for (const entry of held) entry.request.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.allSettled(held.map((entry) => entry.response));
  }
});
