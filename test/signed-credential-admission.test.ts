import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  createSignedCredentialAdmission,
  digestSignedCredentialRequest,
} from '../src/gateway/signed-credential-admission.ts';
import type { MigrationConnection } from '../src/storage/postgres-migrations.ts';

const binding = {
  principalId: 'dummy-principal',
  requestId: 'dummy-request',
  proxyCredentialId: 'dummy-proxy',
  reservationId: 'dummy-reservation',
  attemptId: 'dummy-attempt',
  fencingToken: 'dummy-fence',
  destinationDigest: 'a'.repeat(64),
  routeDigest: 'b'.repeat(64),
  policyDigest: 'c'.repeat(64),
  credentialRef: 'dummy-envelope',
  credentialVersion: 'v1',
};
const wire = Buffer.from('{"model":"dummy","messages":[]}');
const signal = () => new AbortController().signal;

async function fixture() {
  const db = new PGlite();
  await db.exec(await readFile('contracts/sql/signed-credential-admission.sql', 'utf8'));
  const connection: MigrationConnection = {
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
  const keys = await generateKeyPair('EdDSA');
  const publicKey = { ...(await exportJWK(keys.publicKey)), kid: 'dummy-key' };
  const profile = {
    issuer: 'urn:dummy:independent-issuer',
    audience: 'urn:dummy:gateway',
    publicKey,
    maxLifetimeSeconds: 30,
    maxRequestBytes: 4096,
  };
  let time = 1000;
  let contacts = 0;
  let failProtected = false;
  const make = (conn = connection, config: unknown = profile) =>
    createSignedCredentialAdmission({
      connection: conn,
      profile: config,
      now: () => time,
      withCredential: async (captured, bytes) => {
        contacts++;
        assert.deepEqual(captured, binding);
        assert.deepEqual(Buffer.from(bytes), wire);
        const consumed = await db.query('SELECT nonce FROM signed_request_nonces');
        assert.ok(consumed.rows.length > 0, 'commit precedes dummy decryption/provider boundary');
        if (failProtected) throw new Error('dummy downstream failure');
        return 'dummy-result';
      },
    });
  async function token(
    jti = 'dummy-nonce',
    overrides: Record<string, unknown> = {},
    issuer = profile.issuer,
    audience = profile.audience,
    kid = 'dummy-key',
  ) {
    return new SignJWT({
      sub: binding.principalId,
      jti,
      iat: 1000,
      nbf: 1000,
      exp: 1020,
      bindingDigest: digestSignedCredentialRequest(binding, wire),
      ...overrides,
    })
      .setIssuer(issuer)
      .setAudience(audience)
      .setProtectedHeader({ alg: 'EdDSA', typ: 'opengranter-credential-admission+jwt', kid })
      .sign(keys.privateKey);
  }
  return {
    db,
    connection,
    profile,
    make,
    token,
    contacts: () => contacts,
    advance: (value: number) => {
      time = value;
    },
    failProtected: () => {
      failProtected = true;
    },
  };
}

test('signed admission commits once before protected operation; replay across instances denies', async () => {
  const f = await fixture();
  try {
    const input = { token: await f.token(), request: wire };
    assert.equal(await f.make().execute(input, binding, signal()), 'dummy-result');
    await assert.rejects(
      f.make().execute(input, binding, signal()),
      /Signed credential admission unavailable/,
    );
    assert.equal(f.contacts(), 1);
  } finally {
    await f.db.close();
  }
});

test('concurrent signed delivery permits exactly one protected operation', async () => {
  const f = await fixture();
  try {
    const input = { token: await f.token(), request: wire };
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => f.make().execute(input, binding, signal())),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(f.contacts(), 1);
  } finally {
    await f.db.close();
  }
});

test('caller mutation during verification cannot change the bound protected operation', async () => {
  const f = await fixture();
  try {
    const request = Buffer.from(wire);
    const context = { ...binding };
    const pending = f.make().execute({ token: await f.token(), request }, context, signal());
    request.fill(0);
    context.credentialRef = 'changed';
    assert.equal(await pending, 'dummy-result');
    assert.equal(f.contacts(), 1);
  } finally {
    await f.db.close();
  }
});

test('missing/invalid signature, profile, binding, time and cancellation deny before consume', async () => {
  const f = await fixture();
  try {
    const signed = await f.token();
    const input = { token: signed, request: wire };
    for (const value of [
      undefined,
      {},
      { ...input, token: `${signed}x` },
      { ...input, request: Buffer.from('changed') },
    ])
      await assert.rejects(f.make().execute(value, binding, signal()));
    for (const key of Object.keys(binding))
      await assert.rejects(
        f
          .make()
          .execute(
            input,
            { ...binding, [key]: key.endsWith('Digest') ? 'f'.repeat(64) : 'other' },
            signal(),
          ),
      );
    for (const config of [
      null,
      {},
      { ...f.profile, publicKey: { ...f.profile.publicKey, d: 'private-material-denied' } },
    ])
      await assert.rejects(f.make(f.connection, config).execute(input, binding, signal()));
    for (const claims of [
      { exp: 999 },
      { iat: 1001, nbf: 1001 },
      { exp: 1040 },
      { sub: 'other' },
      { bindingDigest: 'f'.repeat(64) },
    ])
      await assert.rejects(
        f
          .make()
          .execute({ ...input, token: await f.token('dummy-other', claims) }, binding, signal()),
      );
    for (const token of [
      await f.token('dummy-issuer', {}, 'urn:wrong'),
      await f.token('dummy-audience', {}, f.profile.issuer, 'urn:wrong'),
      await f.token('dummy-kid', {}, f.profile.issuer, f.profile.audience, 'wrong-key'),
    ])
      await assert.rejects(f.make().execute({ ...input, token }, binding, signal()));
    const other = await generateKeyPair('EdDSA');
    await assert.rejects(
      f
        .make(f.connection, {
          ...f.profile,
          publicKey: { ...(await exportJWK(other.publicKey)), kid: 'dummy-key' },
        })
        .execute(input, binding, signal()),
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(f.make().execute(input, binding, controller.signal));
    assert.equal(f.contacts(), 0);
    assert.deepEqual((await f.db.query('SELECT nonce FROM signed_request_nonces')).rows, []);
  } finally {
    await f.db.close();
  }
});

test('missing schema or asynchronous commit denies before protected operation', async () => {
  const f = await fixture();
  try {
    const input = { token: await f.token(), request: wire };
    await f.db.exec("SET synchronous_commit = 'off'");
    await assert.rejects(f.make().execute(input, binding, signal()));
    await f.db.exec("SET synchronous_commit = 'on'; DROP TABLE signed_request_nonces");
    await assert.rejects(f.make().execute(input, binding, signal()));
    assert.equal(f.contacts(), 0);
  } finally {
    await f.db.close();
  }
});

test('missing nonce uniqueness denies rather than silently admitting a replay', async () => {
  const f = await fixture();
  try {
    await f.db.exec('ALTER TABLE signed_request_nonces DROP CONSTRAINT signed_request_nonces_pkey');
    await assert.rejects(
      f.make().execute({ token: await f.token(), request: wire }, binding, signal()),
    );
    assert.equal(f.contacts(), 0);
  } finally {
    await f.db.close();
  }
});

test('commit failure or lost acknowledgment never invokes protected operation', async () => {
  const f = await fixture();
  try {
    const input = { token: await f.token(), request: wire };
    const missing: MigrationConnection = {
      transaction: async () => {
        throw new Error('dummy failure');
      },
    };
    await assert.rejects(f.make(missing).execute(input, binding, signal()));
    const lost: MigrationConnection = {
      transaction: async (callback) => {
        await f.connection.transaction(callback);
        throw new Error('dummy lost ack');
      },
    };
    await assert.rejects(f.make(lost).execute(input, binding, signal()));
    await assert.rejects(f.make().execute(input, binding, signal()));
    assert.equal(f.contacts(), 0);
  } finally {
    await f.db.close();
  }
});

test('postcommit cancellation/expiry and downstream failure keep nonce burned', async () => {
  const f = await fixture();
  try {
    const controller = new AbortController();
    const aborted: MigrationConnection = {
      transaction: async (callback) => {
        const result = await f.connection.transaction(callback);
        controller.abort();
        return result;
      },
    };
    const input = { token: await f.token(), request: wire };
    await assert.rejects(f.make(aborted).execute(input, binding, controller.signal));
    await assert.rejects(f.make().execute(input, binding, signal()));
    const expired: MigrationConnection = {
      transaction: async (callback) => {
        const result = await f.connection.transaction(callback);
        f.advance(1020);
        return result;
      },
    };
    await assert.rejects(
      f
        .make(expired)
        .execute({ ...input, token: await f.token('dummy-expired') }, binding, signal()),
    );
    assert.equal(f.contacts(), 0);
    f.advance(1000);
    f.failProtected();
    const failure = { ...input, token: await f.token('dummy-failure') };
    await assert.rejects(
      f.make().execute(failure, binding, signal()),
      /Signed credential admission unavailable/,
    );
    await assert.rejects(f.make().execute(failure, binding, signal()));
    assert.equal(f.contacts(), 1);
  } finally {
    await f.db.close();
  }
});
