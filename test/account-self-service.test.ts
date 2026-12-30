import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { CompactSign, exportJWK, generateKeyPair, type JWTHeaderParameters } from 'jose';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import { startShadcnManagementPreview } from '../scripts/preview-management-shadcn.ts';
import {
  type BuiltinManagementSsoConfiguration,
  createBuiltinManagementHandler,
} from '../src/gateway/builtin-management-http.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import {
  bootstrapFirstOwner,
  createBuiltinManagementStore,
} from '../src/identity/postgres-builtin-management.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createIamManagementStore } from '../src/management/iam-store.ts';
import { POLICY_DOCUMENT_VERSION } from '../src/policy/policy-document.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const origin = 'https://management.synthetic.test';
const issuerOrigin = 'https://issuer.synthetic.test';
const issuer = `${issuerOrigin}/realms/management`;
const authorizationEndpoint = `${issuer}/protocol/openid-connect/auth`;
const tokenEndpoint = `${issuer}/protocol/openid-connect/token`;
const audience = 'urn:iamrouter:management';
const clientId = 'iamrouter-management-ui';
const ssoSubject = 'synthetic-sso-only-user';

const adminPassword = 'synthetic-admin-password-12345';
const alicePassword = 'synthetic-alice-password-12345';
const bobPassword = 'synthetic-bob-password-1234567';
const delegatePassword = 'synthetic-delegate-pw-12345678';

async function createFixture(options?: {
  readonly wireIamWrites?: boolean;
  readonly onTransactionCommit?: (sqlSeen: readonly string[]) => Promise<void>;
}) {
  const db = new PGlite();
  await applyPgliteTestMigrations(db);
  let clock = 1_750_000_000_000;
  let mono = 100_000;

  const conn = {
    query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
    transaction: async <T>(
      callback: (tx: {
        exec: (sql: string) => Promise<unknown>;
        query: (sql: string, params: readonly unknown[]) => Promise<{ rows: readonly unknown[] }>;
      }) => Promise<T>,
    ) => {
      const seen: string[] = [];
      const result = await db.transaction((tx) =>
        callback({
          exec: (sql) => {
            seen.push(sql);
            return tx.exec(sql);
          },
          query: (sql, params) => {
            seen.push(sql);
            return tx.query(sql, [...params]);
          },
        }),
      );
      if (options?.onTransactionCommit) await options.onTransactionCommit(seen);
      return result;
    },
  };

  // Bootstrap initial owner (AdministratorAccess + admins group)
  const enrolled = await bootstrapFirstOwner(
    conn,
    'owner',
    await hashManagementPassword(adminPassword),
    'boot-1',
  );
  assert.equal(enrolled.status, 'enrolled');

  // Create regular users (alice, bob), an SSO-only human (ssoonly), and a service account
  await db.exec(`
    INSERT INTO iam_principals (principal_id, kind, active) VALUES
      ('human:alice', 'human', true),
      ('human:bob', 'human', true),
      ('human:ssoonly', 'human', true),
      ('human:delegate', 'human', true),
      ('service:worker', 'service', true);
    INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES
      ('human:alice', 'SelfService'),
      ('human:bob', 'SelfService'),
      ('human:ssoonly', 'SelfService');
    INSERT INTO iam_sso_identity_bindings (issuer, subject, principal_id)
      VALUES ('${issuer}', '${ssoSubject}', 'human:ssoonly');
  `);

  const store = createBuiltinManagementStore(conn);
  await store.enroll('alice', 'human:alice', await hashManagementPassword(alicePassword), 'en-a');
  await store.enroll('bob', 'human:bob', await hashManagementPassword(bobPassword), 'en-b');
  await store.enroll(
    'delegate',
    'human:delegate',
    await hashManagementPassword(delegatePassword),
    'en-d',
  );

  // Set up SSO keys & fake exchange for testing SSO-only accounts
  const { privateKey, publicKey } = await generateKeyPair('RS256', {
    extractable: true,
    modulusLength: 2048,
  });
  const exported = await exportJWK(publicKey);
  assert.equal(exported.kty, 'RSA');
  assert.ok(typeof exported.n === 'string' && typeof exported.e === 'string');
  const jwks = {
    keys: [
      {
        kty: 'RSA' as const,
        kid: 'sso-key-1',
        n: exported.n,
        e: exported.e,
        alg: 'RS256' as const,
        use: 'sig' as const,
        key_ops: ['verify' as const],
      },
    ],
  };

  let lastNonce = '';
  let exchangeSeq = 0;

  async function signJwt(payload: Record<string, unknown>, header: Record<string, unknown>) {
    return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader(header as JWTHeaderParameters)
      .sign(privateKey);
  }

  const ssoConfig: BuiltinManagementSsoConfiguration = {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    clientSecret: () => 'synthetic-sso-secret-value-1234',
    audience,
    jwks,
    exchangeCode: async () => {
      exchangeSeq++;
      const nowSec = Math.floor(clock / 1000);
      const access = await signJwt(
        {
          iss: issuer,
          sub: ssoSubject,
          aud: audience,
          iat: nowSec - 1,
          exp: nowSec + 240,
          client_id: clientId,
          jti: `jti-${exchangeSeq}`,
          auth_time: nowSec - 1,
        },
        { alg: 'RS256', typ: 'at+jwt', kid: 'sso-key-1' },
      );
      const atHash = createHash('sha256')
        .update(access)
        .digest()
        .subarray(0, 16)
        .toString('base64url');
      const id = await signJwt(
        {
          iss: issuer,
          sub: ssoSubject,
          aud: clientId,
          azp: clientId,
          iat: nowSec - 1,
          exp: nowSec + 240,
          auth_time: nowSec - 1,
          nonce: lastNonce,
          at_hash: atHash,
        },
        { alg: 'RS256', typ: 'JWT', kid: 'sso-key-1' },
      );
      return Response.json({ token_type: 'Bearer', access_token: access, id_token: id });
    },
  };

  const wireIamWrites = options?.wireIamWrites ?? true;
  const handle = createBuiltinManagementHandler({
    client: conn,
    connection: conn,
    origin,
    now: () => clock,
    monotonic: () => mono,
    sso: ssoConfig,
    ...(wireIamWrites ? { iamWrites: { connection: conn } } : {}),
  });

  async function request(
    path: string,
    opts: {
      method?: 'GET' | 'POST';
      cookie?: string;
      csrf?: string;
      body?: unknown;
      originOverride?: string;
      secFetchSite?: string;
      omitManagementHeader?: boolean;
    } = {},
  ) {
    const method = opts.method ?? 'GET';
    const headers = new Headers({
      host: new URL(origin).host,
      'sec-fetch-site': opts.secFetchSite ?? 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      accept: 'application/json',
    });
    if (!opts.omitManagementHeader) headers.set('x-iamrouter-management', '1');
    if (opts.cookie) headers.set('cookie', opts.cookie);
    if (opts.csrf) headers.set('x-csrf-token', opts.csrf);
    if (method === 'POST') {
      headers.set('origin', opts.originOverride ?? origin);
      headers.set('content-type', 'application/json');
    }
    return handle(
      new Request(`${origin}${path}`, {
        method,
        headers,
        ...(method === 'POST' ? { body: JSON.stringify(opts.body ?? {}) } : {}),
      }),
    );
  }

  async function login(account: string, password: string) {
    const boot = await request('/management/auth/bootstrap');
    const bootCookie = boot.headers.get('set-cookie')?.split(';')[0] ?? '';
    const bootBody = (await boot.json()) as { csrf: string };
    const res = await request('/management/auth/login', {
      method: 'POST',
      cookie: bootCookie,
      body: { account, password, csrf: bootBody.csrf },
    });
    if (res.status !== 200) return { status: res.status, cookie: '', csrf: '', principalId: '' };
    const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const body = (await res.json()) as { principalId: string; csrf: string };
    return { status: 200, cookie, csrf: body.csrf, principalId: body.principalId };
  }

  async function loginSso() {
    const boot = await request('/management/auth/bootstrap');
    const bootCookie = boot.headers.get('set-cookie')?.split(';')[0] ?? '';
    const bootBody = (await boot.json()) as { csrf: string };
    const start = await handle(
      new Request(`${origin}/management/auth/sso/login`, {
        method: 'POST',
        headers: {
          host: new URL(origin).host,
          origin,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'sec-fetch-user': '?1',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: bootCookie,
        },
        body: new URLSearchParams({ csrf: bootBody.csrf }).toString(),
      }),
    );
    assert.equal(start.status, 303);
    const location = new URL(start.headers.get('location') ?? '');
    lastNonce = location.searchParams.get('nonce') ?? '';
    const state = location.searchParams.get('state') ?? '';
    const loginCookie = start.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const cb = await handle(
      new Request(`${origin}/management/auth/sso/callback`, {
        method: 'POST',
        headers: {
          host: new URL(origin).host,
          origin: issuerOrigin,
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: loginCookie,
        },
        body: new URLSearchParams({ iss: issuer, state, code: 'synthetic-code' }).toString(),
      }),
    );
    assert.equal(cb.status, 303);
    const sessionCookie =
      cb.headers
        .getSetCookie()
        .find((c) => c.startsWith('__Host-og-management='))
        ?.split(';')[0] ?? '';
    const sessRes = await request('/management/auth/session', { cookie: sessionCookie });
    assert.equal(sessRes.status, 200);
    const sessBody = (await sessRes.json()) as { principalId: string; csrf: string };
    return { cookie: sessionCookie, csrf: sessBody.csrf, principalId: sessBody.principalId };
  }

  return {
    db,
    conn,
    handle,
    request,
    login,
    loginSso,
    advance: (ms: number) => {
      clock += ms;
      mono += ms;
    },
  };
}

test('self-service password change verifies current password, enforces 12-byte policy, rotates current session, revokes other sessions, and audits durably', async () => {
  const f = await createFixture();
  try {
    const alice1 = await f.login('alice', alicePassword);
    assert.equal(alice1.status, 200);
    f.advance(1000);
    const alice2 = await f.login('alice', alicePassword);
    assert.equal(alice2.status, 200);
    const bob = await f.login('bob', bobPassword);
    assert.equal(bob.status, 200);

    // Capabilities reflect passwordChange and accountSessions
    const sessInfo = (await (
      await f.request('/management/auth/session', { cookie: alice1.cookie })
    ).json()) as { capabilities: { accountSessions: boolean; passwordChange: boolean } };
    assert.equal(sessInfo.capabilities.accountSessions, true);
    assert.equal(sessInfo.capabilities.passwordChange, true);

    // CSRF and cross-origin guards deny password change
    assert.equal(
      (
        await f.request('/management/v1/account/password', {
          method: 'POST',
          cookie: alice1.cookie,
          body: { currentPassword: alicePassword, newPassword: 'new-valid-password-12345' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.request('/management/v1/account/password', {
          method: 'POST',
          cookie: alice1.cookie,
          csrf: alice1.csrf,
          originOverride: 'https://evil.synthetic.test',
          body: { currentPassword: alicePassword, newPassword: 'new-valid-password-12345' },
        })
      ).status,
      403,
    );

    // Policy violations: empty, <12 bytes, >1024 bytes, NUL byte, identical password
    for (const badNew of [
      '',
      'short-11byt',
      'a'.repeat(1025),
      'valid-pass-\0-12345',
      alicePassword,
    ]) {
      const badRes = await f.request('/management/v1/account/password', {
        method: 'POST',
        cookie: alice1.cookie,
        csrf: alice1.csrf,
        body: { currentPassword: alicePassword, newPassword: badNew },
      });
      assert.equal(badRes.status, 400, `Expected 400 for invalid new password`);
      const errBody = (await badRes.json()) as { error: string; message?: string };
      assert.ok(errBody.error);
      assert.equal(JSON.stringify(errBody).includes(alicePassword), false);
    }

    // Wrong current password returns 403 without killing current session and records audit denial
    const wrongRes = await f.request('/management/v1/account/password', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: {
        currentPassword: 'wrong-current-password-1234',
        newPassword: 'new-valid-password-12345',
      },
    });
    assert.equal(wrongRes.status, 403);
    const wrongBody = (await wrongRes.json()) as { error: string };
    assert.equal(wrongBody.error, 'invalid_current_password');
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice1.cookie })).status,
      200,
    );

    // SSO-only user cannot change local password
    const ssoUser = await f.loginSso();
    const ssoPwRes = await f.request('/management/v1/account/password', {
      method: 'POST',
      cookie: ssoUser.cookie,
      csrf: ssoUser.csrf,
      body: {
        currentPassword: 'any-password-123456',
        newPassword: 'new-valid-password-12345',
      },
    });
    assert.equal(ssoPwRes.status, 400);
    const ssoPwBody = (await ssoPwRes.json()) as { error: string };
    assert.match(ssoPwBody.error, /sso/i);

    // Valid password change rotates current session, revokes alice2, leaves bob intact
    const nextPassword = 'alice-rotated-password-98765';
    const okRes = await f.request('/management/v1/account/password', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: { currentPassword: alicePassword, newPassword: nextPassword },
    });
    assert.equal(okRes.status, 200);
    const rotatedCookie = okRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(rotatedCookie.startsWith('__Host-og-management='));
    assert.notEqual(rotatedCookie, alice1.cookie);
    const okBody = (await okRes.json()) as {
      changed: boolean;
      csrf: string;
      sessionId: string;
      revokedOtherSessions: number;
    };
    assert.equal(okBody.changed, true);
    assert.ok(okBody.csrf && okBody.csrf !== alice1.csrf);
    assert.equal(okBody.revokedOtherSessions, 1);

    // Old cookie (alice1) and other session (alice2) are both invalidated
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice1.cookie })).status,
      401,
    );
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice2.cookie })).status,
      401,
    );
    // Rotated session works seamlessly and bob's session is unaffected
    assert.equal(
      (await f.request('/management/auth/session', { cookie: rotatedCookie })).status,
      200,
    );
    assert.equal((await f.request('/management/auth/session', { cookie: bob.cookie })).status, 200);

    // Old password fails login, new password succeeds
    assert.equal((await f.login('alice', alicePassword)).status, 401);
    assert.equal((await f.login('alice', nextPassword)).status, 200);

    // Durable audit recorded without leaking passwords or hashes
    const auditRows = await f.db.query<{
      operation: string;
      outcome: string;
      summary: Record<string, unknown>;
    }>(
      `SELECT operation, outcome, summary FROM iam_management_audit
       WHERE actor_id = 'human:alice' AND operation = 'account:password-change'
       ORDER BY event_id`,
    );
    assert.ok(auditRows.rows.some((r) => r.outcome === 'denied'));
    assert.ok(auditRows.rows.some((r) => r.outcome === 'allowed'));
    const auditText = JSON.stringify(auditRows.rows);
    assert.equal(auditText.includes(alicePassword), false);
    assert.equal(auditText.includes(nextPassword), false);
    assert.equal(auditText.includes('scrypt-v1'), false);

    // Durable audit failure (synchronous_commit=off) rolls back password update atomically
    await f.db.exec('SET synchronous_commit = off');
    const failAuditRes = await f.request('/management/v1/account/password', {
      method: 'POST',
      cookie: rotatedCookie,
      csrf: okBody.csrf,
      body: { currentPassword: nextPassword, newPassword: 'should-rollback-password-1234' },
    });
    assert.equal(failAuditRes.status, 503);
    await f.db.exec('SET synchronous_commit = on');
    f.advance(61_000);
    assert.equal((await f.login('alice', 'should-rollback-password-1234')).status, 401);
    assert.equal((await f.login('alice', nextPassword)).status, 200);
  } finally {
    await f.db.close();
  }
});

test('active sessions listing and revocation enforce self-scoping, cross-user denial, CSRF, and durable audit', async () => {
  const f = await createFixture();
  try {
    const alice1 = await f.login('alice', alicePassword);
    f.advance(1000);
    const alice2 = await f.login('alice', alicePassword);
    f.advance(1000);
    const alice3 = await f.login('alice', alicePassword);
    f.advance(1000);
    const bob1 = await f.login('bob', bobPassword);

    // Alice sees only her 3 sessions, never bob's, with opaque masked IDs
    const listRes = await f.request('/management/v1/account/sessions', { cookie: alice1.cookie });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      object: string;
      data: {
        sessionId: string;
        maskedId: string;
        authMethod: string;
        createdAt: number;
        lastSeenAt: number;
        expiresAt: number;
        isCurrent: boolean;
      }[];
    };
    assert.equal(listBody.object, 'list');
    assert.equal(listBody.data.length, 3);
    assert.equal(listBody.data.filter((s) => s.isCurrent).length, 1);
    const currentSession = listBody.data.find((s) => s.isCurrent);
    const otherSessions = listBody.data.filter((s) => !s.isCurrent);
    assert.ok(currentSession && otherSessions.length === 2);
    assert.match(currentSession.maskedId, /^sess_/);
    // Session list never leaks cookie or CSRF
    const listText = JSON.stringify(listBody);
    assert.equal(listText.includes(alice1.csrf), false);
    assert.equal(listText.includes(alice1.cookie.split('=')[1] ?? 'nope'), false);

    // Bob's session ID
    const bobList = (await (
      await f.request('/management/v1/account/sessions', { cookie: bob1.cookie })
    ).json()) as { data: { sessionId: string }[] };
    const bobSessionId = bobList.data[0]?.sessionId ?? '';
    assert.ok(bobSessionId);

    // Cross-user session revocation returns uniform 404 (no existence/liveness oracle)
    // identical to a nonexistent session ID, leaves Bob's session active, and audits cross_user internally.
    const missingRes = await f.request('/management/v1/account/sessions/revoke', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: { scope: 'single', sessionId: 'sess_deadbeefdeadbeefdeadbeef' },
    });
    const missingBody = await missingRes.json();
    const crossRes = await f.request('/management/v1/account/sessions/revoke', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: { scope: 'single', sessionId: bobSessionId },
    });
    const crossBody = await crossRes.json();
    assert.equal(missingRes.status, 404);
    assert.equal(crossRes.status, 404);
    assert.deepEqual(crossBody, missingBody);
    assert.equal(
      (await f.request('/management/auth/session', { cookie: bob1.cookie })).status,
      200,
    );

    // Missing CSRF is denied (403)
    assert.equal(
      (
        await f.request('/management/v1/account/sessions/revoke', {
          method: 'POST',
          cookie: alice1.cookie,
          body: { scope: 'others' },
        })
      ).status,
      403,
    );

    // Refuses revoking current session via revoke endpoint (400)
    assert.equal(
      (
        await f.request('/management/v1/account/sessions/revoke', {
          method: 'POST',
          cookie: alice1.cookie,
          csrf: alice1.csrf,
          body: { scope: 'single', sessionId: currentSession.sessionId },
        })
      ).status,
      400,
    );

    // Revoke single other session
    const targetOther = otherSessions[0];
    assert.ok(targetOther);
    const singleRes = await f.request('/management/v1/account/sessions/revoke', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: { scope: 'single', sessionId: targetOther.sessionId },
    });
    assert.equal(singleRes.status, 200);
    const singleBody = (await singleRes.json()) as { revokedCount: number };
    assert.equal(singleBody.revokedCount, 1);

    const afterSingle = (await (
      await f.request('/management/v1/account/sessions', { cookie: alice1.cookie })
    ).json()) as { data: { sessionId: string }[] };
    assert.equal(afterSingle.data.length, 2);

    // Sign out all other sessions revokes remaining other session, keeps current and bob
    const othersRes = await f.request('/management/v1/account/sessions/revoke', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: { scope: 'others' },
    });
    assert.equal(othersRes.status, 200);
    const othersBody = (await othersRes.json()) as { revokedCount: number };
    assert.equal(othersBody.revokedCount, 1);

    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice1.cookie })).status,
      200,
    );
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice2.cookie })).status,
      401,
    );
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice3.cookie })).status,
      401,
    );
    assert.equal(
      (await f.request('/management/auth/session', { cookie: bob1.cookie })).status,
      200,
    );

    // Durable audit rows written for cross-user denial, current-session invalid attempt, and allowed revocations
    const auditRows = await f.db.query<{
      operation: string;
      outcome: string;
      summary: Record<string, unknown>;
    }>(
      `SELECT operation, outcome, summary FROM iam_management_audit
       WHERE actor_id = 'human:alice' AND operation = 'account:session-revoke'
       ORDER BY event_id`,
    );
    assert.ok(
      auditRows.rows.some((r) => r.outcome === 'denied' && r.summary?.reason === 'cross_user'),
    );
    assert.ok(
      auditRows.rows.some(
        (r) => r.outcome === 'invalid' && r.summary?.reason === 'cannot_revoke_current_session',
      ),
    );
    assert.equal(auditRows.rows.filter((r) => r.outcome === 'allowed').length, 2);

    // P3 #1: cannot_revoke_current_session and password validation 400 branches fail closed under synchronous_commit=off
    await f.db.exec('SET synchronous_commit = off');
    assert.equal(
      (
        await f.request('/management/v1/account/sessions/revoke', {
          method: 'POST',
          cookie: alice1.cookie,
          csrf: alice1.csrf,
          body: { scope: 'single', sessionId: currentSession.sessionId },
        })
      ).status,
      503,
    );
    assert.equal(
      (
        await f.request('/management/v1/account/password', {
          method: 'POST',
          cookie: alice1.cookie,
          csrf: alice1.csrf,
          body: { currentPassword: alicePassword, newPassword: 'short' },
        })
      ).status,
      503,
    );
    await f.db.exec('SET synchronous_commit = on');
  } finally {
    await f.db.close();
  }
});

test('admin password reset enforces iam:Write, blocks delegated non-admin escalation against admins, revokes target sessions, and audits durably', async () => {
  const f = await createFixture();
  try {
    const admin = await f.login('owner', adminPassword);
    const alice1 = await f.login('alice', alicePassword);
    const alice2 = await f.login('alice', alicePassword);

    // GET /management/v1/iam/users exposes hasLocalPassword accurately
    const usersList = (await (
      await f.request('/management/v1/iam/users', { cookie: admin.cookie })
    ).json()) as {
      data: { principalId: string; hasLocalPassword: boolean }[];
    };
    assert.equal(
      usersList.data.find((u) => u.principalId === 'human:alice')?.hasLocalPassword,
      true,
    );
    assert.equal(
      usersList.data.find((u) => u.principalId === 'human:ssoonly')?.hasLocalPassword,
      false,
    );
    assert.equal(
      usersList.data.find((u) => u.principalId === 'service:worker')?.hasLocalPassword,
      false,
    );

    // Regular user denied from resetting anyone's password
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: alice1.cookie,
          csrf: alice1.csrf,
          body: {
            action: 'reset-password',
            principalId: 'human:bob',
            newPassword: 'unauthorized-reset-12345',
          },
        })
      ).status,
      403,
    );

    // Delegated non-admin writer with iam:Write on arn:iamrouter::user/* CANNOT reset an admin's password!
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'put-inline-policy',
            principalId: 'human:delegate',
            name: 'scoped-user-writer',
            document: {
              Version: POLICY_DOCUMENT_VERSION,
              Statement: [
                {
                  Sid: 'AllowUserWritesOnly',
                  Effect: 'Allow',
                  Action: 'iam:Write',
                  Resource: 'arn:iamrouter::user/*',
                },
              ],
            },
          },
        })
      ).status,
      200,
    );
    const delegate = await f.login('delegate', delegatePassword);
    const escalateRes = await f.request('/management/v1/iam/users/write', {
      method: 'POST',
      cookie: delegate.cookie,
      csrf: delegate.csrf,
      body: {
        action: 'reset-password',
        principalId: 'human:owner',
        newPassword: 'hijacked-admin-password-1234',
      },
    });
    assert.equal(escalateRes.status, 403);
    // Admin session & password remain intact
    assert.equal(
      (await f.request('/management/auth/session', { cookie: admin.cookie })).status,
      200,
    );
    assert.equal((await f.login('owner', adminPassword)).status, 200);

    // Validation: short password, service account, SSO-only user rejected with 400
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: { action: 'reset-password', principalId: 'human:alice', newPassword: 'short' },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'reset-password',
            principalId: 'service:worker',
            newPassword: 'valid-password-for-service-1234',
          },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'reset-password',
            principalId: 'human:ssoonly',
            newPassword: 'valid-password-for-ssoonly-1234',
          },
        })
      ).status,
      400,
    );

    // Admin resets alice's password -> succeeds, revokes ALL of alice's sessions, writes durable audit without password
    const resetPassword = 'admin-reset-alice-password-999';
    const resetRes = await f.request('/management/v1/iam/users/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'reset-password',
        principalId: 'human:alice',
        newPassword: resetPassword,
      },
    });
    assert.equal(resetRes.status, 200);
    const resetBody = (await resetRes.json()) as {
      principalId: string;
      action: string;
      revokedSessions: number;
    };
    assert.equal(resetBody.principalId, 'human:alice');
    assert.equal(resetBody.action, 'reset-password');
    assert.equal(resetBody.revokedSessions, 2);

    // Both of alice's sessions are immediately invalidated
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice1.cookie })).status,
      401,
    );
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice2.cookie })).status,
      401,
    );
    // Admin session stays active
    assert.equal(
      (await f.request('/management/auth/session', { cookie: admin.cookie })).status,
      200,
    );
    // Old password fails, new password succeeds
    assert.equal((await f.login('alice', alicePassword)).status, 401);
    assert.equal((await f.login('alice', resetPassword)).status, 200);

    // Audit never contains plaintext password or hash
    const auditRows = await f.db.query<{
      actor_id: string;
      operation: string;
      target_id: string;
      outcome: string;
      summary: Record<string, unknown>;
    }>(
      `SELECT actor_id, operation, target_id, outcome, summary FROM iam_management_audit
       WHERE operation = 'iam:user:reset-password'
       ORDER BY event_id`,
    );
    assert.ok(
      auditRows.rows.some(
        (r) =>
          r.actor_id === 'human:delegate' &&
          r.target_id === 'human:owner' &&
          r.outcome === 'denied',
      ),
    );
    assert.ok(
      auditRows.rows.some(
        (r) =>
          r.actor_id === 'human:owner' && r.target_id === 'human:alice' && r.outcome === 'allowed',
      ),
    );
    const serialized = JSON.stringify(auditRows.rows);
    assert.equal(serialized.includes(resetPassword), false);
    assert.equal(serialized.includes('scrypt-v1'), false);

    // Durable audit failure (synchronous_commit=off) rolls back admin reset atomically
    await f.db.exec('SET synchronous_commit = off');
    const rollbackRes = await f.request('/management/v1/iam/users/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'reset-password',
        principalId: 'human:alice',
        newPassword: 'admin-rollback-password-12345',
      },
    });
    assert.equal(rollbackRes.status, 503);
    await f.db.exec('SET synchronous_commit = on');
    f.advance(61_000);
    assert.equal((await f.login('alice', 'admin-rollback-password-12345')).status, 401);
    assert.equal((await f.login('alice', resetPassword)).status, 200);

    // P1: Delegated non-admin writer with iam:Write on arn:iamrouter::user/* (without arn:iamrouter::iam/settings)
    // MUST be denied (403) from resetting ANY password — including conditional admins, group/policy/role writers,
    // iam:AssumeRole holders, routing/audit/usage-all operators, and regular users.
    const store = createBuiltinManagementStore(f.conn);
    await f.db.exec(`
      INSERT INTO iam_principals (principal_id, kind, active) VALUES
        ('human:condadmin', 'human', true),
        ('human:groupwriter', 'human', true),
        ('human:roleassumer', 'human', true),
        ('human:routingop', 'human', true);
    `);
    for (const [acct, pid] of [
      ['condadmin', 'human:condadmin'],
      ['groupwriter', 'human:groupwriter'],
      ['roleassumer', 'human:roleassumer'],
      ['routingop', 'human:routingop'],
    ] as const) {
      await store.enroll(
        acct,
        pid,
        await hashManagementPassword(`pw-${acct}-1234567890`),
        `en-${acct}`,
      );
    }
    const privilegedTargets: readonly {
      readonly pid: string;
      readonly name: string;
      readonly statement: Record<string, unknown>;
    }[] = [
      {
        pid: 'human:condadmin',
        name: 'conditional-admin',
        statement: {
          Sid: 'CondAdmin',
          Effect: 'Allow',
          Action: '*',
          Resource: '*',
          Condition: { IpAddress: { 'iam:SourceIp': '10.0.0.0/8' } },
        },
      },
      {
        pid: 'human:groupwriter',
        name: 'group-writer',
        statement: {
          Sid: 'WriteGroups',
          Effect: 'Allow',
          Action: 'iam:Write',
          Resource: 'arn:iamrouter::group/*',
        },
      },
      {
        pid: 'human:roleassumer',
        name: 'role-assumer',
        statement: {
          Sid: 'AssumeAdmin',
          Effect: 'Allow',
          Action: 'iam:AssumeRole',
          Resource: 'arn:iamrouter::role/*',
        },
      },
      {
        pid: 'human:routingop',
        name: 'routing-operator',
        statement: {
          Sid: 'RoutingAndAudit',
          Effect: 'Allow',
          Action: ['routing:WriteConfiguration', 'audit:Read', 'usage:ReadAll'],
          Resource: '*',
        },
      },
    ];
    for (const target of privilegedTargets) {
      assert.equal(
        (
          await f.request('/management/v1/iam/users/write', {
            method: 'POST',
            cookie: admin.cookie,
            csrf: admin.csrf,
            body: {
              action: 'put-inline-policy',
              principalId: target.pid,
              name: target.name,
              document: { Version: POLICY_DOCUMENT_VERSION, Statement: [target.statement] },
            },
          })
        ).status,
        200,
      );
    }
    for (const targetPid of [
      'human:condadmin',
      'human:groupwriter',
      'human:roleassumer',
      'human:routingop',
      'human:bob',
    ]) {
      const deniedReset = await f.request('/management/v1/iam/users/write', {
        method: 'POST',
        cookie: delegate.cookie,
        csrf: delegate.csrf,
        body: {
          action: 'reset-password',
          principalId: targetPid,
          newPassword: 'delegated-escalation-attempt-123',
        },
      });
      assert.equal(deniedReset.status, 403, `Delegated writer must not reset ${targetPid}`);
    }

    // Admin resetting own password via /iam succeeds (200), clears cookie, and invalidates own session
    const selfReset = await f.request('/management/v1/iam/users/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'reset-password',
        principalId: 'human:owner',
        newPassword: 'owner-self-reset-password-1234',
      },
    });
    assert.equal(selfReset.status, 200);
    assert.match(selfReset.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal(
      (await f.request('/management/auth/session', { cookie: admin.cookie })).status,
      401,
    );
  } finally {
    await f.db.close();
  }
});

test('socket bridge admits /management/v1/account/* routes and active session revocation fails closed under synchronous_commit=off', async () => {
  const f = await createFixture();
  const server = createBuiltinManagementServer(origin, f.handle, f.handle.canCommit);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const port = addr.port;

    const alice1 = await f.login('alice', alicePassword);
    const alice2 = await f.login('alice', alicePassword);

    const rawHttp = (
      method: 'GET' | 'POST',
      path: string,
      headers: Record<string, string>,
      body?: string,
    ) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = nodeRequest(
          {
            host: '127.0.0.1',
            port,
            method,
            path,
            headers: {
              host: new URL(origin).host,
              'sec-fetch-site': 'same-origin',
              'sec-fetch-mode': 'same-origin',
              'sec-fetch-dest': 'empty',
              'x-iamrouter-management': '1',
              accept: 'application/json',
              ...(body !== undefined
                ? {
                    origin,
                    'content-type': 'application/json',
                    'content-length': String(Buffer.byteLength(body)),
                  }
                : {}),
              ...headers,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        if (body !== undefined) req.write(body);
        req.end();
      });

    const listRes = await rawHttp('GET', '/management/v1/account/sessions', {
      cookie: alice1.cookie,
    });
    assert.equal(listRes.status, 200);
    const listParsed = JSON.parse(listRes.body) as { data: { sessionId: string }[] };
    assert.equal(listParsed.data.length, 2);

    // Durable audit failure on session revocation fails closed (503) and preserves alice2
    await f.db.exec('SET synchronous_commit = off');
    const failRevoke = await rawHttp(
      'POST',
      '/management/v1/account/sessions/revoke',
      { cookie: alice1.cookie, 'x-csrf-token': alice1.csrf },
      JSON.stringify({ scope: 'others' }),
    );
    assert.equal(failRevoke.status, 503);
    await f.db.exec('SET synchronous_commit = on');
    assert.equal(
      (await f.request('/management/auth/session', { cookie: alice2.cookie })).status,
      200,
    );

    // Password change over socket bridge succeeds
    const pwRes = await rawHttp(
      'POST',
      '/management/v1/account/password',
      { cookie: alice1.cookie, 'x-csrf-token': alice1.csrf },
      JSON.stringify({
        currentPassword: alicePassword,
        newPassword: 'socket-bridge-new-password-123',
      }),
    );
    assert.equal(pwRes.status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await f.db.close();
  }
});

test('built-in dashboard UI wires Account password change, active sessions revocation, and /iam Users admin password reset', async () => {
  const flush = async () => {
    for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve));
  };
  const content = (root: FakeNode): string =>
    all(root)
      .flatMap((node) => [
        node.textContent ?? '',
        ...node.children.filter((c): c is string => typeof c === 'string'),
      ])
      .join(' ');

  const root = new FakeNode('div');
  const calls: { path: string; body: unknown }[] = [];
  const rotatedCsrfs: string[] = [];
  let sessionsData = [
    {
      sessionId: 'sess_111111111111111111111111',
      maskedId: 'sess_1111…1111',
      authMethod: 'standard',
      createdAt: Date.UTC(2026, 11, 17, 10, 0),
      lastSeenAt: Date.UTC(2026, 11, 17, 10, 5),
      expiresAt: Date.UTC(2026, 11, 17, 10, 20),
      isCurrent: true,
    },
    {
      sessionId: 'sess_222222222222222222222222',
      maskedId: 'sess_2222…2222',
      authMethod: 'standard',
      createdAt: Date.UTC(2026, 11, 17, 9, 0),
      lastSeenAt: Date.UTC(2026, 11, 17, 9, 30),
      expiresAt: Date.UTC(2026, 11, 17, 9, 45),
      isCurrent: false,
    },
  ];

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path, init) {
      calls.push({ path, body: init?.body });
      if (path === '/management/v1/account/sessions') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: sessionsData }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/account/sessions/revoke') {
        sessionsData = sessionsData.filter((s) => s.isCurrent);
        return {
          status: 200,
          ok: true,
          json: async () => ({ scope: 'others', revokedCount: 1 }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/account/password') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            changed: true,
            csrf: 'rotated-csrf-token',
            sessionId: 'sess_333333333333333333333333',
            revokedOtherSessions: 1,
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/users') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [
              {
                principalId: 'human:alice',
                kind: 'human',
                active: true,
                groups: [],
                directPolicyIds: ['SelfService'],
                inlinePolicies: [],
                hasLocalPassword: true,
                isAdmin: false,
              },
              {
                principalId: 'human:ssoonly',
                kind: 'human',
                active: true,
                groups: [],
                directPolicyIds: [],
                inlinePolicies: [],
                hasLocalPassword: false,
                isAdmin: false,
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/users/write') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            principalId: 'human:alice',
            action: 'reset-password',
            revokedSessions: 2,
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ object: 'list', data: [] }),
        text: async () => '',
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 17),
    unauthorized: () => {},
    signOut: () => {},
    onSessionRotated: (nextCsrf) => rotatedCsrfs.push(nextCsrf),
    download: () => {},
    copy: async () => {},
  };

  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: false,
      audit: false,
      routingConfiguration: false,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
      iam: true,
      iamWrites: true,
      overview: false,
      accountSessions: true,
      passwordChange: true,
    },
    permissions: {
      isAdmin: true,
      iamRead: true,
      iamWrite: true,
      usageReadAll: true,
      usageReadSelf: true,
      tokenManage: true,
      tokenManageSelf: true,
      routingRead: true,
      routingWrite: true,
      auditRead: true,
    },
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open(session);
  await flush();

  // Open Account view
  const accountNav = all(root).find((n) => n.attributes['data-view'] === 'account');
  assert.ok(accountNav);
  accountNav.fire('click');
  await flush();

  const acctText = content(root);
  assert.match(acctText, /Change password/);
  assert.match(acctText, /Active sessions/);
  assert.match(acctText, /sess_1111…1111/);
  assert.match(acctText, /sess_2222…2222/);

  // Submit password change form
  const curInput = all(root).find((n) => n.attributes['data-field'] === 'account-current-password');
  const newInput = all(root).find((n) => n.attributes['data-field'] === 'account-new-password');
  const confirmInput = all(root).find(
    (n) => n.attributes['data-field'] === 'account-confirm-password',
  );
  assert.ok(curInput && newInput && confirmInput);
  curInput.value = 'old-password-123456';
  newInput.value = 'new-password-987654';
  confirmInput.value = 'new-password-987654';
  const pwForm = all(root).find((n) => n.tag === 'form' && content(n).includes('Update password'));
  assert.ok(pwForm);
  pwForm.fire('submit');
  await flush();

  assert.deepEqual(rotatedCsrfs, ['rotated-csrf-token']);
  assert.match(content(root), /Password updated/);

  // Sign out all other sessions button
  const signOutOthers = all(root).find(
    (n) => n.attributes['data-action'] === 'revoke-other-sessions',
  );
  assert.ok(signOutOthers);
  signOutOthers.fire('click');
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.path === '/management/v1/account/sessions/revoke' &&
        (c.body as { scope?: string })?.scope === 'others',
    ),
  );

  // Navigate to /iam -> Users -> select human:alice -> Reset local password
  const iamNav = all(root).find((n) => n.attributes['data-view'] === 'iam');
  assert.ok(iamNav);
  iamNav.fire('click');
  await flush();
  const aliceBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'human:alice');
  assert.ok(aliceBtn);
  aliceBtn.fire('click');
  await flush();

  const resetPw = all(root).find((n) => n.attributes['data-field'] === 'iam-reset-password');
  const resetConfirm = all(root).find(
    (n) => n.attributes['data-field'] === 'iam-reset-password-confirm',
  );
  assert.ok(resetPw && resetConfirm);
  resetPw.value = 'admin-reset-ui-password-123';
  resetConfirm.value = 'admin-reset-ui-password-123';
  const resetForm = all(root).find(
    (n) => n.tag === 'form' && content(n).includes('Reset password'),
  );
  assert.ok(resetForm);
  resetForm.fire('submit');
  await flush();

  assert.ok(
    calls.some(
      (c) =>
        c.path === '/management/v1/iam/users/write' &&
        (c.body as { action?: string; principalId?: string })?.action === 'reset-password' &&
        (c.body as { principalId?: string })?.principalId === 'human:alice',
    ),
  );
  assert.match(content(root), /Reset local password for human:alice and revoked 2 active session/);

  // Selecting SSO-only user shows no-local-password message instead of reset form
  const ssoOnlyBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'human:ssoonly');
  assert.ok(ssoOnlyBtn);
  ssoOnlyBtn.fire('click');
  await flush();
  assert.match(content(root), /no enabled local management credential/);
});

test('shadcn bundle builds Account password/session and IAM reset UI cleanly and preview server rejects mutations with 405', async () => {
  const assets = await buildManagementShadcnAssets(process.cwd());
  assert.match(assets.javascript, /Change password/);
  assert.match(assets.javascript, /Active sessions/);
  assert.match(assets.javascript, /Sign out all other sessions/);
  assert.match(assets.javascript, /Reset local password for/);
  assert.match(assets.javascript, /currentPrincipalId/);
  assert.match(assets.javascript, /registered-models\/probe/);
  assert.match(assets.javascript, /Check model health/);
  assert.doesNotMatch(assets.javascript, /Show unclassified \/ other/);
  assert.doesNotMatch(assets.javascript, /sessionStorage|process\.env|['"]node:/);
  assert.doesNotMatch(
    assets.javascript,
    /localStorage\.(?:setItem|getItem)\s*\(\s*['"][^'"]*(?:token|csrf|secret|password|session|cookie|auth|key)/iu,
  );
  const iamViewSrc = await readFile(
    new URL('../src/management/shadcn/views/IamView.tsx', import.meta.url),
    'utf8',
  );
  assert.match(
    iamViewSrc,
    /if \(currentPrincipalId && target === currentPrincipalId\) \{\s*onUnauthenticated\(\);/u,
  );

  const preview = await startShadcnManagementPreview(0);
  try {
    for (const path of [
      '/management/v1/account/password',
      '/management/v1/account/sessions/revoke',
      '/management/v1/iam/users/write',
    ]) {
      const res = await fetch(`${preview.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(res.status, 405, `Expected 405 on preview ${path}`);
    }
  } finally {
    await preview.close();
  }
});

test('P2 regressions: password change cannot resurrect a concurrently logged-out session or update an inactive principal, and revoke rejects TOCTOU logout', async () => {
  // 1. Session resurrection race on POST /management/v1/account/password
  let triggerLogoutDuringPwChange: (() => Promise<void>) | undefined;
  let logoutFired = false;
  const f1 = await createFixture({
    onTransactionCommit: async (sqlSeen) => {
      if (
        !logoutFired &&
        triggerLogoutDuringPwChange &&
        sqlSeen.some((s) => s.includes('UPDATE management_credentials'))
      ) {
        logoutFired = true;
        await triggerLogoutDuringPwChange();
      }
    },
  });
  try {
    const alice1 = await f1.login('alice', alicePassword);
    const alice2 = await f1.login('alice', alicePassword);
    assert.equal(alice1.status, 200);
    assert.equal(alice2.status, 200);

    triggerLogoutDuringPwChange = async () => {
      const out = await f1.request('/management/auth/logout', {
        method: 'POST',
        cookie: alice1.cookie,
        body: { csrf: alice1.csrf },
      });
      assert.equal(out.status, 200);
    };

    const raceRes = await f1.request('/management/v1/account/password', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: {
        currentPassword: alicePassword,
        newPassword: 'raced-password-change-123456',
      },
    });
    // Caller logged out concurrently -> MUST NOT resurrect session; returns 401 + cleared cookie and revokes all sessions
    assert.equal(raceRes.status, 401);
    assert.match(raceRes.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal(
      (await f1.request('/management/auth/session', { cookie: alice1.cookie })).status,
      401,
    );
    assert.equal(
      (await f1.request('/management/auth/session', { cookie: alice2.cookie })).status,
      401,
    );
  } finally {
    await f1.db.close();
  }

  // 2. Inactive principal cannot update management_credentials in changeOwnPassword (direct store check)
  const f2 = await createFixture();
  try {
    const store = createBuiltinManagementStore(f2.conn);
    const credBefore = await store.credential('alice');
    assert.ok(credBefore);
    await f2.db.exec("UPDATE iam_principals SET active = false WHERE principal_id = 'human:alice'");
    const iamStore = createIamManagementStore({
      reader: f2.conn,
      writer: f2.conn,
      now: () => 1_750_000_000_000,
    });
    const inactiveResult = await iamStore.changeOwnPassword({
      actor: { id: 'human:alice', statements: [], policyVersions: [] },
      requestId: 'req-inactive-pw',
      account: 'alice',
      expectedPasswordRecord: credBefore.passwordRecord,
      expectedRevision: credBefore.revision,
      nextPasswordRecord: await hashManagementPassword('inactive-should-fail-123456'),
      nextRevision: 'rev-should-not-apply',
      revokedOtherSessions: 0,
    });
    assert.notEqual(inactiveResult.status, 'ok');
    const credAfter = await store.credential('alice');
    assert.equal(credAfter?.revision, credBefore.revision);
  } finally {
    await f2.db.close();
  }

  // 3. Caller-session TOCTOU on POST /management/v1/account/sessions/revoke
  let triggerLogoutDuringRevoke: (() => Promise<void>) | undefined;
  let revokeLogoutFired = false;
  const f3 = await createFixture({
    onTransactionCommit: async (sqlSeen) => {
      if (
        !revokeLogoutFired &&
        triggerLogoutDuringRevoke &&
        sqlSeen.some((s) => s.includes('INSERT INTO iam_management_audit'))
      ) {
        revokeLogoutFired = true;
        await triggerLogoutDuringRevoke();
      }
    },
  });
  try {
    const alice1 = await f3.login('alice', alicePassword);
    const alice2 = await f3.login('alice', alicePassword);
    assert.equal(alice1.status, 200);
    assert.equal(alice2.status, 200);

    triggerLogoutDuringRevoke = async () => {
      const out = await f3.request('/management/auth/logout', {
        method: 'POST',
        cookie: alice1.cookie,
        body: { csrf: alice1.csrf },
      });
      assert.equal(out.status, 200);
    };

    const toctouRes = await f3.request('/management/v1/account/sessions/revoke', {
      method: 'POST',
      cookie: alice1.cookie,
      csrf: alice1.csrf,
      body: { scope: 'others' },
    });
    assert.equal(toctouRes.status, 401);
    // Because caller logged out before revoke could mutate sessions, alice2 MUST remain active
    assert.equal(
      (await f3.request('/management/auth/session', { cookie: alice2.cookie })).status,
      200,
    );
  } finally {
    await f3.db.close();
  }
});
