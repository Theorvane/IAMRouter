import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  closeCustodiedManagementResources,
  listenCustodiedManagement,
} from '../src/gateway/custodied-management-lifetime.ts';

test('pending management listen is settled and closed before custody release; replacement binds', async () => {
  const server = createServer();
  let port = 0;
  server.once('listening', () => {
    port = (server.address() as AddressInfo).port;
  });
  const listening = new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const order: string[] = [];
  try {
    await closeCustodiedManagementResources({
      server,
      listening,
      closeReader: async () => {
        order.push('reader');
      },
      closeCustody: async () => {
        order.push('custody');
      },
    });
    await listening;
    assert.equal(server.listening, false, 'late listener must be closed');
    assert.deepEqual(order, ['reader', 'custody']);
    const replacement = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        replacement.once('error', reject);
        replacement.listen(port, '127.0.0.1', resolve);
      });
    } finally {
      await new Promise<void>((resolve) => replacement.close(() => resolve()));
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('reader close rejection still ends custody after listener closure; replacement binds', async () => {
  const server = createServer();
  const listening = new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  await listening;
  const port = (server.address() as AddressInfo).port;
  let ended = 0;
  try {
    await assert.rejects(
      closeCustodiedManagementResources({
        server,
        listening,
        closeReader: async () => {
          throw new Error('synthetic close fault');
        },
        closeCustody: async () => {
          assert.equal(server.listening, false);
          ended++;
        },
      }),
      /synthetic close fault/,
    );
    assert.equal(ended, 1, 'custody must not be skipped on reader failure');
    const replacement = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        replacement.once('error', reject);
        replacement.listen(port, '127.0.0.1', resolve);
      });
    } finally {
      await new Promise<void>((resolve) => replacement.close(() => resolve()));
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('management listen cancelled before scheduling opens no listener', async () => {
  const server = createServer();
  let live = true;
  const listening = listenCustodiedManagement(server, 0, () => live);
  live = false;
  await assert.rejects(listening, /Custodied management unavailable/);
  await closeCustodiedManagementResources({
    server,
    listening,
    closeReader: async () => {},
    closeCustody: async () => {},
  });
  assert.equal(server.listening, false);
  assert.equal(server.address(), null);
});
