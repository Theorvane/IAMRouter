import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSyntheticFileTransport } from '../src/routing/synthetic-health-transport.ts';

test('fixed synthetic file transport reads bounded metadata and honors cancellation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-offline-'));
  const path = join(directory, 'current.json');
  try {
    const read = createSyntheticFileTransport({ syntheticOnly: true, path });
    const controller = new AbortController();
    const context = { signal: controller.signal, deadline: performance.now() + 1000 };
    await writeFile(path, JSON.stringify({ payload: 'synthetic', signature: 'synthetic' }));
    assert.deepEqual(await read(context), { payload: 'synthetic', signature: 'synthetic' });
    const pending = read(context);
    controller.abort();
    await assert.rejects(pending, /Synthetic source unavailable/);
    await assert.rejects(read(context), /Synthetic source unavailable/);
    const fresh = () => ({
      signal: new AbortController().signal,
      deadline: performance.now() + 1000,
    });
    await assert.rejects(read({ ...fresh(), deadline: 0 }));
    await writeFile(path, 'x'.repeat(32769));
    await assert.rejects(read(fresh()));
    await rm(path);
    await symlink(join(directory, 'other'), path);
    await writeFile(join(directory, 'other'), '{}');
    await assert.rejects(read(fresh()));
    await rm(path);
    await assert.rejects(read(fresh()));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
