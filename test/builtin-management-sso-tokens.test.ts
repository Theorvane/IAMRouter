import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { CompactSign, exportJWK, generateKeyPair, type JWTHeaderParameters } from 'jose';
import { createBuiltinManagementSsoTokenValidator } from '../src/identity/builtin-management-sso-tokens.ts';

async function createSyntheticPair() {
  const { privateKey, publicKey } = await generateKeyPair('RS256', {
    extractable: true,
    modulusLength: 2048,
  });
  const exported = await exportJWK(publicKey);
  assert.equal(exported.kty, 'RSA');
  assert.ok(typeof exported.n === 'string' && typeof exported.e === 'string');
  const nowSeconds = 2_000_000_000;
  const issuer = 'https://issuer.synthetic.test/realms/management';
  const audience = 'urn:iamrouter:management';
  const clientId = 'iamrouter-management-ui';
  const subject = 'synthetic-sso-subject-1';
  const nonce = 'synthetic-one-use-nonce-1234567890';
  const startedAt = (nowSeconds - 5) * 1000;
  const jwks = {
    keys: [
      {
        kty: 'RSA',
        kid: 'key-1',
        n: exported.n,
        e: exported.e,
        alg: 'RS256',
        use: 'sig',
        key_ops: ['verify'],
      },
    ],
  };

  function sign(payload: Record<string, unknown>, header: Record<string, unknown>) {
    return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader(header as JWTHeaderParameters)
      .sign(privateKey);
  }

  async function mint(
    overrides: {
      access?: Record<string, unknown>;
      accessHeader?: Record<string, unknown>;
      id?: Record<string, unknown>;
      idHeader?: Record<string, unknown>;
      withAtHash?: boolean;
    } = {},
  ) {
    const access = await sign(
      {
        iss: issuer,
        sub: subject,
        aud: audience,
        iat: nowSeconds - 2,
        exp: nowSeconds + 240,
        client_id: clientId,
        jti: 'synthetic-jti-1',
        auth_time: nowSeconds - 2,
        ...overrides.access,
      },
      { alg: 'RS256', typ: 'at+jwt', kid: 'key-1', ...overrides.accessHeader },
    );
    const atHash = createHash('sha256')
      .update(access)
      .digest()
      .subarray(0, 16)
      .toString('base64url');
    const id = await sign(
      {
        iss: issuer,
        sub: subject,
        aud: clientId,
        azp: clientId,
        iat: nowSeconds - 2,
        exp: nowSeconds + 240,
        auth_time: nowSeconds - 2,
        nonce,
        ...(overrides.withAtHash ? { at_hash: atHash } : {}),
        ...overrides.id,
      },
      { alg: 'RS256', typ: 'JWT', kid: 'key-1', ...overrides.idHeader },
    );
    return { access, id };
  }

  return {
    nowSeconds,
    issuer,
    audience,
    clientId,
    subject,
    nonce,
    startedAt,
    jwks,
    mint,
    createValidator: (now = () => nowSeconds * 1000) =>
      createBuiltinManagementSsoTokenValidator({
        issuer,
        audience,
        clientId,
        jwks,
        now,
      }),
  };
}

test('SSO token validator accepts valid RS256 access + ID token pair with matching nonce and optional at_hash', async () => {
  const f = await createSyntheticPair();
  const validate = f.createValidator();
  const pair = await f.mint({ withAtHash: true });
  const result = await validate(pair.access, pair.id, f.nonce, f.startedAt);
  assert.deepEqual(result, {
    issuer: f.issuer,
    subject: f.subject,
    expiresAt: (f.nowSeconds + 240) * 1000,
  });

  const withoutAtHash = await f.mint({ withAtHash: false });
  assert.deepEqual(await validate(withoutAtHash.access, withoutAtHash.id, f.nonce, f.startedAt), {
    issuer: f.issuer,
    subject: f.subject,
    expiresAt: (f.nowSeconds + 240) * 1000,
  });
});

test('SSO token validator rejects malformed configuration and extra/oversized JWKS snapshots before runtime', async () => {
  const f = await createSyntheticPair();
  assert.throws(() =>
    createBuiltinManagementSsoTokenValidator({
      issuer: 'http://issuer.synthetic.test',
      audience: f.audience,
      clientId: f.clientId,
      jwks: f.jwks,
      now: () => f.nowSeconds * 1000,
    }),
  );
  assert.throws(() =>
    createBuiltinManagementSsoTokenValidator({
      issuer: f.issuer,
      audience: f.audience,
      clientId: '',
      jwks: f.jwks,
      now: () => f.nowSeconds * 1000,
    }),
  );
  assert.throws(() =>
    createBuiltinManagementSsoTokenValidator({
      issuer: f.issuer,
      audience: f.audience,
      clientId: f.clientId,
      jwks: {
        keys: Array.from({ length: 17 }, (_, i) => ({
          ...f.jwks.keys[0],
          kid: `key-${i}`,
        })),
      },
      now: () => f.nowSeconds * 1000,
    }),
  );
  assert.throws(() =>
    createBuiltinManagementSsoTokenValidator({
      issuer: f.issuer,
      audience: f.audience,
      clientId: f.clientId,
      jwks: { keys: [{ ...f.jwks.keys[0], d: 'private-component-not-allowed' }] },
      now: () => f.nowSeconds * 1000,
    }),
  );
});

test('SSO token validator fails closed on bad nonce, audience, client_id, azp, unknown kid, stale auth_time, long lifetime, expired token, subject mismatch, and bad at_hash', async () => {
  const f = await createSyntheticPair();
  const validate = f.createValidator();

  const cases = [
    await f.mint({ id: { nonce: 'wrong-nonce' } }),
    await f.mint({ access: { aud: [f.audience, 'extra-aud'] } }),
    await f.mint({ access: { aud: 'wrong-audience' } }),
    await f.mint({ id: { aud: [f.clientId, 'other-client'] } }),
    await f.mint({ id: { azp: 'other-client' } }),
    await f.mint({ access: { client_id: 'other-client' } }),
    await f.mint({ accessHeader: { kid: 'unknown-kid' } }),
    await f.mint({ idHeader: { kid: 'unknown-kid' } }),
    await f.mint({
      access: { auth_time: f.nowSeconds - 120 },
      id: { auth_time: f.nowSeconds - 120 },
    }),
    await f.mint({
      access: { auth_time: f.nowSeconds - 2 },
      id: { auth_time: f.nowSeconds - 3 },
    }),
    await f.mint({
      access: { iat: f.nowSeconds - 1, exp: f.nowSeconds + 300 },
    }),
    await f.mint({
      access: { iat: f.nowSeconds - 10, exp: f.nowSeconds },
    }),
    await f.mint({ id: { sub: 'different-subject' } }),
    await f.mint({ id: { at_hash: 'bad-at-hash-value' } }),
    await f.mint({ accessHeader: { typ: 'JWT' } }),
    await f.mint({ idHeader: { typ: 'at+jwt' } }),
  ];

  for (const [index, pair] of cases.entries()) {
    assert.equal(
      await validate(pair.access, pair.id, f.nonce, f.startedAt),
      undefined,
      `negative case #${index} must fail closed`,
    );
  }
});
