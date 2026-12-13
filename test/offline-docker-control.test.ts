import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { offlineDockerControl } from '../src/gateway/offline-docker-control.ts';

test('daemon transport handles success and excludes daemon errors and malformed bodies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-daemon-'));
  const socket = join(directory, 'daemon.sock');
  const server = createServer((incoming, response) => {
    if (incoming.url === '/success') response.end('{"StatusCode":0}');
    else if (incoming.url === '/malformed') response.end('sensitive fixture diagnostic');
    else response.writeHead(403).end('sensitive fixture diagnostic');
  });
  try {
    await new Promise<void>((done) => server.listen(socket, done));
    const docker = offlineDockerControl(socket);
    assert.deepEqual(await docker('POST', '/success'), { StatusCode: 0 });
    for (const path of ['/denied', '/malformed'])
      await assert.rejects(docker('POST', path), { message: 'Offline operation unavailable' });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('withdrawal can cancel an indefinitely waiting daemon operation', {
  timeout: 500,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-daemon-'));
  const socket = join(directory, 'daemon.sock');
  const server = createServer(() => {});
  try {
    await new Promise<void>((done) => server.listen(socket, done));
    const cancellation = new AbortController();
    const pending = offlineDockerControl(socket)(
      'POST',
      '/wait',
      undefined,
      true,
      cancellation.signal,
    );
    cancellation.abort();
    await assert.rejects(pending, { message: 'Offline operation unavailable' });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
