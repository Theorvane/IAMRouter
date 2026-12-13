import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claimOfflineTarget } from '../src/gateway/offline-supervision-state.ts';

async function enrollFreshFixture(directory: string) {
  await writeFile(
    join(directory, 'operation.json'),
    JSON.stringify({
      version: 1,
      identity: 'a'.repeat(32),
      operation: 'deploy',
      supervisorPid: process.pid,
      phase: 'idle',
    }),
    { mode: 0o600 },
  );
}

test('durable target gate refuses racing entrants and crash recovery with old identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-supervision-'));
  try {
    await enrollFreshFixture(directory);
    const first = await claimOfflineTarget(directory, 'deploy');
    await first.record('running');
    const record = JSON.parse(await readFile(join(directory, 'operation.json'), 'utf8'));
    assert.match(record.identity, /^[a-f0-9]{32}$/);
    await assert.rejects(claimOfflineTarget(directory, 'rollback'));
    await first.record('blocked');
    await assert.rejects(claimOfflineTarget(directory, 'migrate'));
    // Even an administrator removing only the local gate cannot admit an old journal.
    await rm(join(directory, 'active'), { recursive: true });
    await assert.rejects(claimOfflineTarget(directory, 'deploy'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('only confirmed idle state releases the gate; malformed state denies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-supervision-'));
  try {
    await enrollFreshFixture(directory);
    const first = await claimOfflineTarget(directory, 'migrate');
    await assert.rejects(first.release());
    await first.record('idle');
    await first.release();
    const next = await claimOfflineTarget(directory, 'rollback');
    assert.notEqual(first.identity, next.identity);
    await next.record('idle');
    await next.release();
    await writeFile(join(directory, 'operation.json'), '{}');
    await assert.rejects(claimOfflineTarget(directory, 'deploy'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('an idle-looking journal without the complete versioned identity cannot admit replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-supervision-'));
  try {
    await writeFile(
      join(directory, 'operation.json'),
      JSON.stringify({ phase: 'idle', identity: 'a'.repeat(32) }),
    );
    await assert.rejects(claimOfflineTarget(directory, 'deploy'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('an empty or lost state directory is unknown ownership and must deny', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'og-supervision-'));
  try {
    await assert.rejects(claimOfflineTarget(directory, 'deploy'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
