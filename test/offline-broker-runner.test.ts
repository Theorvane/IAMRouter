import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
test('standalone offline broker runner emits bounded per-case evidence and cleans its private state', async () => {
  const result = await exec(
    process.execPath,
    ['--experimental-strip-types', 'scripts/run-offline-broker-fixture.ts'],
    {
      cwd: new URL('..', import.meta.url),
      timeout: 180000,
      maxBuffer: 16384,
      env: { PATH: process.env.PATH, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' },
    },
  );
  assert.equal(result.stderr, '');
  assert.ok(Buffer.byteLength(result.stdout) < 16384);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.version, 'offline-broker-fixture-v1');
  assert.equal(evidence.scope, 'single-process-pglite-fixed-fake');
  assert.equal(evidence.teardown.privateStateRemoved, true);
  assert.equal(evidence.productionEnabled, false);
  assert.equal(evidence.cases.length, 8);
  for (const row of evidence.cases) assert.equal(row.passed, true, row.id);
  assert.equal(
    evidence.cases.find((row: { id: string }) => row.id === 'exact-and-replay').contacts,
    1,
  );
  assert.equal(
    evidence.cases.find((row: { id: string }) => row.id === 'missing-intent').contacts,
    0,
  );
  assert.equal(
    evidence.nativeGates.every((row: { status: string }) => row.status === 'NOT_RUN'),
    true,
  );
  assert.equal(evidence.nativeGates.length, 17);
  assert.doesNotMatch(
    result.stdout,
    /synthetic prompt|dummy-provider-key|eyJ|privateKey|requestDigest|policyDigest|BEGIN PRIVATE/,
  );
});
