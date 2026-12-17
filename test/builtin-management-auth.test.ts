import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseBootstrapSignupConfig } from '../src/gateway/builtin-management-bootstrap-config.ts';
import { managementAuthMode } from '../src/gateway/private-management-service.ts';
import {
  hashManagementPassword,
  validManagementPassword,
  verifyManagementPassword,
} from '../src/identity/builtin-management-password.ts';

test('targeted management mode defaults to builtin with no issuer configuration', () => {
  assert.equal(managementAuthMode({}), 'builtin');
  assert.equal(managementAuthMode({ IAMROUTER_MANAGEMENT_AUTH_MODE: 'oidc' }), 'oidc');
  assert.throws(() => managementAuthMode({ IAMROUTER_MANAGEMENT_AUTH_MODE: 'OIDC' }));
  assert.throws(() => managementAuthMode({ IAMROUTER_MANAGEMENT_AUTH_MODE: '' }));
});

test('scrypt work has a fixed two-operation concurrency bound without a queue', async () => {
  const work = await Promise.allSettled(
    Array.from({ length: 3 }, () => hashManagementPassword('synthetic concurrent password')),
  );
  assert.equal(work.filter((value) => value.status === 'fulfilled').length, 2);
  assert.equal(work.filter((value) => value.status === 'rejected').length, 1);
});

test('versioned salted scrypt verifies exact passwords and rejects malformed records', async () => {
  const password = 'synthetic password for isolated tests';
  const first = await hashManagementPassword(password);
  const second = await hashManagementPassword(password);
  assert.notEqual(first, second);
  assert.equal(await verifyManagementPassword(password, first), true);
  assert.equal(await verifyManagementPassword(`${password} `, first), false);
  assert.equal(await verifyManagementPassword(password, 'scrypt$unbounded$record'), false);
  await assert.rejects(hashManagementPassword('short'));
  await assert.rejects(hashManagementPassword('x'.repeat(1025)));
});

test('management password boundary enforces 12..1024 UTF-8 bytes without NUL or trimming', async () => {
  const elevenBytes = 'a'.repeat(11);
  const twelveBytes = 'exact12bytes';
  const twelveBytesWithNewline = `${'a'.repeat(11)}\n`;
  const twelveBytesWithNul = `${'a'.repeat(11)}\0`;
  const elevenUtf8Bytes = `${'é'.repeat(5)}a`;
  const twelveUtf8Bytes = 'é'.repeat(6);

  assert.equal(validManagementPassword(elevenBytes), false);
  assert.equal(validManagementPassword(elevenUtf8Bytes), false);
  assert.equal(validManagementPassword(twelveBytesWithNul), false);
  assert.equal(validManagementPassword('x'.repeat(1025)), false);

  assert.equal(validManagementPassword(twelveBytes), true);
  assert.equal(validManagementPassword(twelveBytesWithNewline), true);
  assert.equal(validManagementPassword(twelveUtf8Bytes), true);
  assert.equal(validManagementPassword('x'.repeat(1024)), true);

  await assert.rejects(hashManagementPassword(elevenBytes));
  await assert.rejects(hashManagementPassword(elevenUtf8Bytes));
  await assert.rejects(hashManagementPassword(twelveBytesWithNul));
  assert.equal(await verifyManagementPassword(elevenBytes), false);

  const hash12 = await hashManagementPassword(twelveBytes);
  assert.match(hash12, /^scrypt-v1\$32768\$8\$3\$[0-9a-f]{64}\$[0-9a-f]{128}$/u);
  assert.equal(await verifyManagementPassword(twelveBytes, hash12), true);
  assert.equal(await verifyManagementPassword(elevenBytes, hash12), false);
  assert.equal(await verifyManagementPassword(`${twelveBytes} `, hash12), false);

  const hashUtf8 = await hashManagementPassword(twelveUtf8Bytes);
  assert.equal(await verifyManagementPassword(twelveUtf8Bytes, hashUtf8), true);

  const hashNewline = await hashManagementPassword(twelveBytesWithNewline);
  assert.equal(await verifyManagementPassword(twelveBytesWithNewline, hashNewline), true);
  assert.equal(await verifyManagementPassword('a'.repeat(11), hashNewline), false);
});

test('bootstrap signup config is disabled by default and fails closed on invalid or partial env', async () => {
  assert.equal(parseBootstrapSignupConfig({}), undefined);
  assert.equal(
    parseBootstrapSignupConfig({ IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '' }),
    undefined,
  );

  const validToken = 'synthetic-bootstrap-token-32-bytes-minimum-01';
  const baseDb = {
    IAMROUTER_MANAGEMENT_BOOTSTRAP_PGUSER: 'og_bootstrap_writer',
    IAMROUTER_MANAGEMENT_BOOTSTRAP_PGPASSWORD: 'synthetic-writer-password',
  };

  for (const invalidFlag of ['0', 'true', 'yes', ' 1', '2']) {
    assert.throws(() =>
      parseBootstrapSignupConfig({
        IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: invalidFlag,
        IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: validToken,
        ...baseDb,
      }),
    );
  }

  // Missing token, weak token, whitespace token, oversized token, missing DB writer config
  assert.throws(() =>
    parseBootstrapSignupConfig({ IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1', ...baseDb }),
  );
  assert.throws(() =>
    parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: 'too-short-token-31-bytes-012345',
      ...baseDb,
    }),
  );
  assert.throws(() =>
    parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: ' '.repeat(40),
      ...baseDb,
    }),
  );
  assert.throws(() =>
    parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: `${validToken} with space`,
      ...baseDb,
    }),
  );
  assert.throws(() =>
    parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: 'a'.repeat(257),
      ...baseDb,
    }),
  );
  assert.throws(() =>
    parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: validToken,
    }),
  );
  assert.throws(() =>
    parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: validToken,
      IAMROUTER_MANAGEMENT_BOOTSTRAP_PGUSER: 'og_bootstrap_writer',
    }),
  );
  assert.throws(() =>
    parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: validToken,
      ...baseDb,
      IAMROUTER_MANAGEMENT_BOOTSTRAP_PGPORT: 'not-a-port',
    }),
  );

  const inline = parseBootstrapSignupConfig({
    IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
    IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: validToken,
    ...baseDb,
    PGHOST: '127.0.0.1',
    PGPORT: '5432',
    PGDATABASE: 'iamrouter_test',
  });
  assert.ok(inline);
  assert.deepEqual(
    Buffer.from(inline.tokenSha256),
    createHash('sha256').update(validToken, 'utf8').digest(),
  );
  assert.equal(inline.pgConfig.user, 'og_bootstrap_writer');
  assert.equal(inline.pgConfig.password, 'synthetic-writer-password');
  assert.equal(inline.pgConfig.host, '127.0.0.1');
  assert.equal(inline.pgConfig.port, 5432);
  assert.equal(inline.pgConfig.database, 'iamrouter_test');
  assert.doesNotMatch(JSON.stringify(inline), new RegExp(validToken, 'u'));

  // File-based token validation: missing, world-readable, whitespace-only, multi-line, mutually exclusive, and valid 0600
  const dir = await mkdtemp(join(tmpdir(), 'og-bootstrap-token-'));
  try {
    const missing = join(dir, 'missing-token');
    assert.throws(() =>
      parseBootstrapSignupConfig({
        IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
        IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN_FILE: missing,
        ...baseDb,
      }),
    );

    const tokenFile = join(dir, 'token.txt');
    await writeFile(tokenFile, `${validToken}\n`, { mode: 0o600 });
    await chmod(tokenFile, 0o644);
    assert.throws(() =>
      parseBootstrapSignupConfig({
        IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
        IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN_FILE: tokenFile,
        ...baseDb,
      }),
    );

    await chmod(tokenFile, 0o600);
    // Mutually exclusive with inline token
    assert.throws(() =>
      parseBootstrapSignupConfig({
        IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
        IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: validToken,
        IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN_FILE: tokenFile,
        ...baseDb,
      }),
    );

    const parsedFile = parseBootstrapSignupConfig({
      IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
      IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN_FILE: tokenFile,
      ...baseDb,
    });
    assert.ok(parsedFile);
    assert.deepEqual(
      Buffer.from(parsedFile.tokenSha256),
      createHash('sha256').update(validToken, 'utf8').digest(),
    );

    // Whitespace-only and multi-line files must fail closed
    await writeFile(tokenFile, '   \n\t\n', { mode: 0o600 });
    assert.throws(() =>
      parseBootstrapSignupConfig({
        IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
        IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN_FILE: tokenFile,
        ...baseDb,
      }),
    );
    await writeFile(tokenFile, `${validToken}\nsecond-line\n`, { mode: 0o600 });
    assert.throws(() =>
      parseBootstrapSignupConfig({
        IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
        IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN_FILE: tokenFile,
        ...baseDb,
      }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
