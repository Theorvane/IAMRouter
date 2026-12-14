import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
for (const fault of ['nonce', 'completion', 'denial', 'audit-rollback']) {
  test(`standalone runner withholds success for incorrect ${fault} evidence`, async () => {
    await assert.rejects(
      exec(
        process.execPath,
        [
          '--experimental-strip-types',
          '--import',
          './test/fixtures/offline-broker-evidence-fault.ts',
          'scripts/run-offline-broker-fixture.ts',
        ],
        {
          cwd: new URL('..', import.meta.url),
          timeout: 180000,
          maxBuffer: 16384,
          env: {
            PATH: process.env.PATH,
            NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
            OPENGRANTER_OFFLINE_EVIDENCE_FAULT: fault,
          },
        },
      ),
      (error: unknown) => {
        const failure = error as { code?: unknown; stdout?: unknown; stderr?: unknown };
        assert.equal(failure.code, 1);
        assert.equal(failure.stdout, '');
        assert.equal(failure.stderr, 'Offline fixture unavailable\n');
        return true;
      },
    );
  });
}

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
