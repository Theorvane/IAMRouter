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

test('model writes retain 256 KiB while router writes admit an editable 1 MiB envelope', async () => {
  for (const { name, limit } of [
    { name: 'registered-models/write', limit: 262144 },
    { name: 'router-models/save', limit: 1048576 },
  ]) {
    const path = `/management/v1/${name}`;
    assert.deepEqual(await send(path, limit), { status: 200, handled: limit }, name);
    assert.deepEqual(await send(path, limit + 1, 2), { status: 403, handled: 0 }, name);
  }
});
