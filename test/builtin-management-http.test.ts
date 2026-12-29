import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import type { MigrationTransaction } from '../src/storage/postgres-migrations.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

const origin = 'https://management.synthetic.test';
const password = 'isolated synthetic account password';

test('asynchronous PostgreSQL commit mode cannot release login authority', async () => {
  const f = await fixture();
  try {
    const control = await f.bootstrap();
    await f.db.exec('SET synchronous_commit=off');
    const result = await f.request('/management/auth/login', 'POST', control.cookie, {
      account: 'synthetic.user',
      password,
      csrf: control.csrf,
    });
    assert.equal(result.status, 503);
    assert.equal(result.headers.has('set-cookie'), false);
  } finally {
    await f.db.close();
  }
});

test('concurrent logout prevents a private read held at its durable audit boundary from releasing data', async () => {
  let resume = () => {};
  let entered = () => {};
  const held = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const f = await fixture(async (operation) => {
    if (operation === 'principal') {
      entered();
      await held;
    }
  });
  try {
    const logged = await f.login();
    const reading = f.request('/management/v1/me', 'GET', logged.cookie);
    await reached;
    assert.equal(
      (await f.request('/management/auth/logout', 'POST', logged.cookie, { csrf: logged.csrf }))
        .status,
      200,
    );
    resume();
    assert.equal((await reading).status, 401);
  } finally {
    resume();
    await f.db.close();
  }
});

test('actual loopback HTTP exercises bootstrap/login/read/logout with isolated store and no issuer', async () => {
  const f = await fixture();
  const server = createBuiltinManagementServer(origin, f.handle, f.handle.canCommit);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  async function wire(path: string, cookie = '', body?: unknown) {
    const text = body === undefined ? undefined : JSON.stringify(body);
    return new Promise<{ status: number; cookie: string; body: Record<string, unknown> }>(
      (resolve, reject) => {
        const req = nodeRequest(
          {
            host: '127.0.0.1',
            port,
            path,
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              host: new URL(origin).host,
              'sec-fetch-site': 'same-origin',
              'sec-fetch-mode': 'same-origin',
              'sec-fetch-dest': 'empty',
              'x-iamrouter-management': '1',
              accept: 'application/json',
              cookie,
              ...(text === undefined
                ? {}
                : {
                    origin,
                    'content-type': 'application/json',
                    'content-length': Buffer.byteLength(text),
                  }),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                cookie: res.headers['set-cookie']?.[0]?.split(';')[0] ?? '',
                body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
              }),
            );
          },
        );
        req.on('error', reject);
        req.end(text);
      },
    );
  }
  try {
    const control = await wire('/management/auth/bootstrap');
    assert.equal(control.status, 200);
    const logged = await wire('/management/auth/login', control.cookie, {
      account: 'synthetic.user',
      password,
      csrf: control.body.csrf,
    });
    assert.equal(logged.status, 200);
    assert.deepEqual((await wire('/management/v1/me', logged.cookie)).body, {
      principalId: 'synthetic-human',
    });
    assert.equal(
      (await wire('/management/auth/logout', logged.cookie, { csrf: logged.body.csrf })).status,
      200,
    );
    assert.equal((await wire('/management/v1/me', logged.cookie)).status, 401);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await f.db.close();
  }
});
async function fixture(auditHook?: (operation: unknown) => Promise<void>) {
  const db = new PGlite();
  for (const file of [
    '004_iam_snapshots.sql',
    '005_model_catalog.sql',
    '006_optional_managed_jev.sql',
    '010_model_discovery_metadata.sql',
    '018_builtin_management.sql',
  ])
    await db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  await db.exec("INSERT INTO iam_principals VALUES ('synthetic-human','human',true)");
  const client = {
    query: async (sql: string, params: readonly unknown[]) => {
      const result = await db.query(sql, [...params]);
      if (sql.startsWith('INSERT INTO management_auth_audit')) await auditHook?.(params[1]);
      return result;
    },
  };
  await createBuiltinManagementStore(client).enroll(
    'synthetic.user',
    'synthetic-human',
    await hashManagementPassword(password),
    'setup',
  );
  let now = 100000;
  let mono = 100000;
  const handle = createBuiltinManagementHandler({
    client,
    origin,
    now: () => now,
    monotonic: () => mono,
  });
  const request = (
    path: string,
    method = 'GET',
    cookie = '',
    body?: unknown,
    extra: Record<string, string> = {},
  ) =>
    handle(
      new Request(`${origin}${path}`, {
        method,
        headers: {
          host: new URL(origin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          ...(method === 'POST' ? { 'content-type': 'application/json', origin } : {}),
          ...(cookie ? { cookie } : {}),
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  async function bootstrap() {
    const response = await request('/management/auth/bootstrap');
    assert.equal(response.status, 200);
    return {
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: ((await response.json()) as { csrf: string }).csrf,
    };
  }
  async function login() {
    const control = await bootstrap();
    const response = await request('/management/auth/login', 'POST', control.cookie, {
      account: 'synthetic.user',
      password,
      csrf: control.csrf,
    });
    assert.equal(response.status, 200);
    return {
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: ((await response.json()) as { csrf: string }).csrf,
    };
  }
  return {
    db,
    request,
    bootstrap,
    login,
    handle,
    advance: (ms: number) => {
      now += ms;
      mono += ms;
    },
    wall: (value: number) => {
      now = value;
    },
  };
}

test('issuer-free browser auth rotates session and preserves fresh identity, logout and expiry', async () => {
  const f = await fixture();
  try {
    const control = await f.bootstrap();
    const response = await f.request('/management/auth/login', 'POST', control.cookie, {
      account: 'synthetic.user',
      password,
      csrf: control.csrf,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie') ?? '', /Secure; HttpOnly; SameSite=Strict/u);
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.notEqual(cookie, control.cookie);
    const csrf = ((await response.json()) as { csrf: string }).csrf;
    assert.equal((await f.request('/management/auth/session', 'GET', control.cookie)).status, 401);
    assert.deepEqual(await (await f.request('/management/v1/me', 'GET', cookie)).json(), {
      principalId: 'synthetic-human',
    });
    assert.equal(
      (await f.request('/management/auth/logout', 'POST', cookie, { csrf: 'wrong' })).status,
      403,
    );
    assert.equal(
      (await f.request('/management/auth/logout', 'POST', cookie, { csrf })).status,
      200,
    );
    assert.equal((await f.request('/management/v1/me', 'GET', cookie)).status, 401);
    const logged = await f.login();
    f.advance(15 * 60 * 1000);
    assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 401);
    const changed = await f.login();
    await f.db.exec("UPDATE management_credentials SET revision='changed'");
    assert.equal((await f.request('/management/v1/me', 'GET', changed.cookie)).status, 401);
    const disabled = await f.login();
    await f.db.exec('UPDATE iam_principals SET active=false');
    assert.equal((await f.request('/management/v1/me', 'GET', disabled.cookie)).status, 401);
  } finally {
    await f.db.close();
  }
});

test('model catalog re-evaluates model/provider IAM including explicit Deny without re-login', async () => {
  const f = await fixture();
  try {
    await f.db.exec(`INSERT INTO catalog_models(alias,created_at_seconds,enabled) VALUES ('synthetic-chat',1,true);
      INSERT INTO catalog_routes(route_id,alias,kind,version,candidates) VALUES ('synthetic-route','synthetic-chat','managed','v1','[{"id":"synthetic-candidate","kind":"managed","upstreamModelId":"private-upstream","providerId":"openai"}]');
      UPDATE catalog_models SET active_route_id='synthetic-route';`);
    const logged = await f.login();
    const models = () => f.request('/management/v1/models', 'GET', logged.cookie);
    assert.deepEqual(await (await models()).json(), { object: 'list', data: [] });
    await f.db.exec(`INSERT INTO iam_policies VALUES ('synthetic-allow','v1','[{"effect":"Allow","actions":["llm:InvokeModel","llm:UseProvider"],"resources":["model:*","provider:*"]}]');
      INSERT INTO iam_principal_policies VALUES ('synthetic-human','synthetic-allow');`);
    const allowed = await models();
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), {
      object: 'list',
      data: [{ id: 'synthetic-chat', object: 'model', created: 1, owned_by: 'iamrouter' }],
    });
    await f.db.exec(
      `UPDATE iam_policies SET version='v2',statements=statements || '[{"effect":"Deny","actions":["llm:UseProvider"],"resources":["provider:openai"]}]'::jsonb;`,
    );
    assert.deepEqual(await (await models()).json(), { object: 'list', data: [] });
    const audit = await f.db.query('SELECT * FROM management_auth_audit');
    assert.ok(audit.rows.length >= 5);
    const decisions = await f.db.query<{ policy_versions: unknown }>(
      "SELECT policy_versions FROM management_auth_audit WHERE operation='models' ORDER BY event_id DESC LIMIT 1",
    );
    assert.deepEqual(decisions.rows[0]?.policy_versions, [
      { id: 'synthetic-allow', version: 'v2' },
    ]);
    assert.doesNotMatch(
      JSON.stringify(audit.rows),
      /private-upstream|scrypt|password|csrf|__Host-/u,
    );
  } finally {
    await f.db.close();
  }
});

test('absolute expiry remains bounded despite activity, and restart rejects all prior sessions', async () => {
  const f = await fixture();
  try {
    const logged = await f.login();
    for (let i = 0; i < 34; i++) {
      f.advance(14 * 60000);
      assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 200);
    }
    f.advance(4 * 60000);
    assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 401);
    const current = await f.login();
    const restarted = createBuiltinManagementHandler({
      client: { query: (sql, params) => f.db.query(sql, [...params]) },
      origin,
    });
    const result = await restarted(
      new Request(`${origin}/management/v1/me`, {
        headers: {
          host: new URL(origin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          cookie: current.cookie,
        },
      }),
    );
    assert.equal(result.status, 401);
  } finally {
    await f.db.close();
  }
});

test('changing password material invalidates an existing session even if revision is not rotated', async () => {
  const f = await fixture();
  try {
    const logged = await f.login();
    await f.db.query('UPDATE management_credentials SET password_record=$1', [
      await hashManagementPassword('replacement synthetic password'),
    ]);
    assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 401);
  } finally {
    await f.db.close();
  }
});

test('bootstrap capacity is bounded and controls expire rather than evict authenticated sessions', async () => {
  const f = await fixture();
  try {
    const logged = await f.login();
    for (let i = 0; i < 1023; i++) await f.bootstrap();
    assert.equal((await f.request('/management/auth/bootstrap')).status, 429);
    assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 200);
    f.advance(5 * 60000);
    assert.equal((await f.request('/management/auth/bootstrap')).status, 200);
  } finally {
    await f.db.close();
  }
});

test('origin/provenance denial and one-use login prevent cross-origin authentication', async () => {
  const f = await fixture();
  try {
    for (const headers of [
      { origin: 'null' },
      { origin: 'https://evil.synthetic.test' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-dest': '' },
      { 'sec-fetch-dest': 'document' },
      { 'sec-fetch-dest': 'Empty' },
      { 'sec-fetch-dest': 'empty, empty' },
      { 'x-iamrouter-management': '' },
      { host: 'evil.synthetic.test' },
    ])
      assert.equal(
        (await f.request('/management/auth/bootstrap', 'GET', '', undefined, headers)).status,
        403,
      );
    const missingHeaders = new Headers({
      host: new URL(origin).host,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    });
    assert.equal(
      (
        await f.handle(
          new Request(`${origin}/management/auth/bootstrap`, { headers: missingHeaders }),
        )
      ).status,
      403,
    );
    const control = await f.bootstrap();
    assert.equal(
      (
        await f.request('/management/auth/login', 'POST', control.cookie, {
          account: 'synthetic.user',
          password: 'incorrect synthetic password',
          csrf: control.csrf,
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await f.request('/management/auth/login', 'POST', control.cookie, {
          account: 'synthetic.user',
          password,
          csrf: control.csrf,
        })
      ).status,
      401,
    );
    assert.equal((await f.request('/management/signup', 'POST', '', {})).status, 404);
  } finally {
    await f.db.close();
  }
});

test('durable audit absence blocks login/private reads and logout still destroys authority', async () => {
  const f = await fixture();
  try {
    const logged = await f.login();
    await f.db.exec('ALTER TABLE management_auth_audit RENAME TO hidden_audit');
    assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 503);
    assert.equal(
      (await f.request('/management/auth/logout', 'POST', logged.cookie, { csrf: logged.csrf }))
        .status,
      503,
    );
    await f.db.exec('ALTER TABLE hidden_audit RENAME TO management_auth_audit');
    assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 401);
    const control = await f.bootstrap();
    await f.db.exec('DROP TABLE management_auth_audit');
    const denied = await f.request('/management/auth/login', 'POST', control.cookie, {
      account: 'synthetic.user',
      password,
      csrf: control.csrf,
    });
    assert.equal(denied.status, 503);
    assert.equal(denied.headers.has('set-cookie'), false);
  } finally {
    await f.db.close();
  }
});

test('bounded per-account throttle and backward clock deny access', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 5; i++) {
      const control = await f.bootstrap();
      assert.equal(
        (
          await f.request('/management/auth/login', 'POST', control.cookie, {
            account: 'synthetic.user',
            password: 'incorrect synthetic password',
            csrf: control.csrf,
          })
        ).status,
        401,
      );
    }
    const control = await f.bootstrap();
    assert.equal(
      (
        await f.request('/management/auth/login', 'POST', control.cookie, {
          account: 'synthetic.user',
          password,
          csrf: control.csrf,
        })
      ).status,
      429,
    );
    f.advance(60000);
    const logged = await f.login();
    f.wall(0);
    assert.equal((await f.request('/management/v1/me', 'GET', logged.cookie)).status, 401);
  } finally {
    await f.db.close();
  }
});

test('bootstrap reports non-secret auth method capabilities while preserving csrf', async () => {
  const f = await fixture();
  try {
    const response = await f.request('/management/auth/bootstrap');
    assert.equal(response.status, 200);
    const payload = (await response.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(payload).sort(), ['csrf', 'methods', 'signup']);
    assert.equal(typeof payload.csrf, 'string');
    assert.ok((payload.csrf as string).length >= 32);
    assert.deepEqual(payload.methods, {
      standard: { enabled: true },
      sso: { enabled: false },
    });
    assert.deepEqual(payload.signup, { enabled: false });
    assert.doesNotMatch(JSON.stringify(payload), /issuer|client_id|secret|keycloak|http/iu);

    // Disabled by default: POST /management/auth/signup fails closed with zero cookie/session mutation or DB writes
    const beforeAudit = (await f.db.query('SELECT count(*)::int AS c FROM management_auth_audit'))
      .rows[0] as { c: number };
    const beforeCreds = (await f.db.query('SELECT count(*)::int AS c FROM management_credentials'))
      .rows[0] as { c: number };
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    const denied = await f.request('/management/auth/signup', 'POST', cookie, {
      account: 'owner.new',
      password: 'synthetic owner password 123',
      bootstrapToken: 'synthetic-bootstrap-token-32-bytes-minimum-01',
      csrf: payload.csrf,
    });
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get('cache-control'), 'no-store');
    assert.equal(denied.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(denied.headers.has('set-cookie'), false);
    assert.deepEqual(await denied.json(), { error: 'not_found' });
    assert.deepEqual(
      (await f.db.query('SELECT count(*)::int AS c FROM management_auth_audit')).rows[0],
      beforeAudit,
    );
    assert.deepEqual(
      (await f.db.query('SELECT count(*)::int AS c FROM management_credentials')).rows[0],
      beforeCreds,
    );
  } finally {
    await f.db.close();
  }
});

test('unconfigured /management/auth/sso/* seam fails closed without cookie, session, or fallback side effects', async () => {
  const f = await fixture();
  try {
    const control = await f.bootstrap();
    for (const path of [
      '/management/auth/sso/login',
      '/management/auth/sso/callback',
      '/management/auth/sso/cancel',
    ]) {
      for (const method of ['GET', 'POST'] as const) {
        const res = await f.request(
          path,
          method,
          control.cookie,
          method === 'POST'
            ? { csrf: control.csrf, code: 'synthetic', state: 'synthetic' }
            : undefined,
        );
        assert.equal(res.status, 404);
        assert.equal(res.headers.get('content-type'), 'application/json');
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.has('set-cookie'), false);
        assert.deepEqual(await res.json(), { error: 'not_found' });
      }
      const queryRes = await f.handle(
        new Request(`${origin}${path}?code=synthetic&state=synthetic`, {
          method: 'GET',
          headers: {
            host: new URL(origin).host,
            cookie: control.cookie,
          },
        }),
      );
      assert.equal(queryRes.status, 404);
      assert.equal(queryRes.headers.has('set-cookie'), false);
      assert.equal(queryRes.headers.get('cache-control'), 'no-store');
      assert.equal(queryRes.headers.get('x-content-type-options'), 'nosniff');
    }
    // Control cookie was not promoted to an authenticated session and no fallback happened.
    assert.equal((await f.request('/management/auth/session', 'GET', control.cookie)).status, 401);
    assert.equal((await f.request('/management/v1/me', 'GET', control.cookie)).status, 401);
  } finally {
    await f.db.close();
  }
});

async function bootstrapFixture(options?: { readonly preEnroll?: boolean }) {
  const db = new PGlite();
  for (const file of [
    '004_iam_snapshots.sql',
    '005_model_catalog.sql',
    '006_optional_managed_jev.sql',
    '010_model_discovery_metadata.sql',
    '018_builtin_management.sql',
  ])
    await db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const client = { query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]) };
  if (options?.preEnroll) {
    await db.exec("INSERT INTO iam_principals VALUES ('human:pre.owner','human',true)");
    await createBuiltinManagementStore(client).enroll(
      'pre.owner',
      'human:pre.owner',
      await hashManagementPassword(password),
      'pre-setup',
    );
  }
  const bootstrapToken = 'synthetic-bootstrap-token-32-bytes-minimum-99';
  let writerOpens = 0;
  let writerCloses = 0;
  const openBootstrapConnection = (): PostgresConnection => {
    writerOpens++;
    return {
      query: (sql, params) => db.query(sql, [...params]),
      transaction: <T>(callback: (tx: MigrationTransaction) => Promise<T>) =>
        db.transaction((tx) =>
          callback({
            query: (sql: string, params: readonly unknown[] = []) => tx.query(sql, [...params]),
            exec: (sql: string) => tx.query(sql),
          }),
        ),
      close: async () => {
        writerCloses++;
      },
    };
  };
  let now = 100000;
  let mono = 100000;
  const handle = createBuiltinManagementHandler({
    client,
    origin,
    now: () => now,
    monotonic: () => mono,
    bootstrapSignup: {
      tokenSha256: createHash('sha256').update(bootstrapToken, 'utf8').digest(),
      openBootstrapConnection,
    },
  });
  const request = (
    path: string,
    method = 'GET',
    cookie = '',
    body?: unknown,
    extra: Record<string, string> = {},
  ) =>
    handle(
      new Request(`${origin}${path}`, {
        method,
        headers: {
          host: new URL(origin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          ...(method === 'POST' ? { 'content-type': 'application/json', origin } : {}),
          ...(cookie ? { cookie } : {}),
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const bootstrap = async () => {
    const res = await request('/management/auth/bootstrap');
    assert.equal(res.status, 200);
    const payload = (await res.json()) as {
      csrf: string;
      methods: { standard: { enabled: boolean }; sso: { enabled: boolean } };
      signup: { enabled: boolean };
    };
    return {
      cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '',
      payload,
    };
  };
  return {
    db,
    bootstrapToken,
    handle,
    request,
    bootstrap,
    stats: () => ({ writerOpens, writerCloses }),
    advance: (ms: number) => {
      now += ms;
      mono += ms;
    },
  };
}

test('gated 0-account bootstrap signup enforces provenance, schema, CSRF, password, and atomic auto-disable', async () => {
  const f = await bootstrapFixture();
  try {
    // 0-account precondition: signup.enabled === true and bootstrap writer has NOT been opened yet
    const initial = await f.bootstrap();
    assert.deepEqual(initial.payload.signup, { enabled: true });
    assert.equal(f.stats().writerOpens, 0);

    // Bad provenance fails closed (403)
    for (const headers of [
      { origin: 'https://evil.synthetic.test' },
      { host: 'evil.synthetic.test' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-dest': 'document' },
      { 'x-iamrouter-management': '0' },
    ]) {
      const bad = await f.request(
        '/management/auth/signup',
        'POST',
        initial.cookie,
        {
          account: 'owner.one',
          password: 'synthetic first owner password',
          bootstrapToken: f.bootstrapToken,
          csrf: initial.payload.csrf,
        },
        headers,
      );
      assert.equal(bad.status, 403);
    }

    // Extra JSON fields fail closed (403) and consume control cookie
    const extraField = await f.request('/management/auth/signup', 'POST', initial.cookie, {
      account: 'owner.one',
      password: 'synthetic first owner password',
      bootstrapToken: f.bootstrapToken,
      csrf: initial.payload.csrf,
      role: 'admin',
    });
    assert.equal(extraField.status, 403);

    // Reusing consumed control cookie fails closed (401)
    const replay = await f.request('/management/auth/signup', 'POST', initial.cookie, {
      account: 'owner.one',
      password: 'synthetic first owner password',
      bootstrapToken: f.bootstrapToken,
      csrf: initial.payload.csrf,
    });
    assert.equal(replay.status, 401);

    // Wrong CSRF fails closed (403)
    const cWrongCsrf = await f.bootstrap();
    const wrongCsrf = await f.request('/management/auth/signup', 'POST', cWrongCsrf.cookie, {
      account: 'owner.one',
      password: 'synthetic first owner password',
      bootstrapToken: f.bootstrapToken,
      csrf: 'wrong-csrf-token',
    });
    assert.equal(wrongCsrf.status, 403);

    // Weak/short password fails closed (400) without opening writer
    const cShortPw = await f.bootstrap();
    const shortPw = await f.request('/management/auth/signup', 'POST', cShortPw.cookie, {
      account: 'owner.one',
      password: 'too-short',
      bootstrapToken: f.bootstrapToken,
      csrf: cShortPw.payload.csrf,
    });
    assert.equal(shortPw.status, 400);
    assert.equal(f.stats().writerOpens, 0);

    // Wrong bootstrap token fails closed (401) without opening writer or leaking secret
    const cBadToken = await f.bootstrap();
    const badTokenValue = 'wrong-synthetic-bootstrap-token-value-123456';
    const badToken = await f.request('/management/auth/signup', 'POST', cBadToken.cookie, {
      account: 'owner.one',
      password: 'synthetic first owner password',
      bootstrapToken: badTokenValue,
      csrf: cBadToken.payload.csrf,
    });
    assert.equal(badToken.status, 401);
    assert.doesNotMatch(await badToken.text(), new RegExp(badTokenValue, 'u'));
    assert.equal(f.stats().writerOpens, 0);

    // Atomic 0-account first-owner signup succeeds (201), clears control cookie, closes writer, and auto-disables
    const cValid = await f.bootstrap();
    const ownerPassword = 'synthetic first owner secret password';
    const created = await f.request('/management/auth/signup', 'POST', cValid.cookie, {
      account: 'owner.one',
      password: ownerPassword,
      bootstrapToken: f.bootstrapToken,
      csrf: cValid.payload.csrf,
    });
    assert.equal(created.status, 201);
    assert.match(created.headers.get('set-cookie') ?? '', /Max-Age=0/u);
    assert.deepEqual(await created.json(), { enrolled: true, principalId: 'human:owner.one' });
    assert.equal(f.stats().writerOpens, 1);
    assert.equal(f.stats().writerCloses, 1);

    // Signup immediately disabled on next bootstrap
    const after = await f.bootstrap();
    assert.deepEqual(after.payload.signup, { enabled: false });

    // Second signup attempt fails closed (403) without ever opening writer again
    const second = await f.request('/management/auth/signup', 'POST', after.cookie, {
      account: 'owner.two',
      password: 'another synthetic owner password',
      bootstrapToken: f.bootstrapToken,
      csrf: after.payload.csrf,
    });
    assert.equal(second.status, 403);
    assert.equal(f.stats().writerOpens, 1);

    // Owner immediately signs in via Standard login -> /me -> /models -> logout
    const cLogin = await f.bootstrap();
    const loggedIn = await f.request('/management/auth/login', 'POST', cLogin.cookie, {
      account: 'owner.one',
      password: ownerPassword,
      csrf: cLogin.payload.csrf,
    });
    assert.equal(loggedIn.status, 200);
    const sessionCookie = loggedIn.headers.get('set-cookie')?.split(';')[0] ?? '';
    const sessionBody = (await loggedIn.json()) as { principalId: string; csrf: string };
    assert.equal(sessionBody.principalId, 'human:owner.one');
    assert.deepEqual(await (await f.request('/management/v1/me', 'GET', sessionCookie)).json(), {
      principalId: 'human:owner.one',
    });
    assert.deepEqual(
      await (await f.request('/management/v1/models', 'GET', sessionCookie)).json(),
      { object: 'list', data: [] },
    );
    assert.equal(
      (
        await f.request('/management/auth/logout', 'POST', sessionCookie, {
          csrf: sessionBody.csrf,
        })
      ).status,
      200,
    );

    // Zero secret leakage in audit table
    const audit = await f.db.query('SELECT * FROM management_auth_audit');
    assert.doesNotMatch(
      JSON.stringify(audit.rows),
      new RegExp(`${f.bootstrapToken}|${badTokenValue}|${ownerPassword}|scrypt`, 'u'),
    );
  } finally {
    await f.db.close();
  }
});

test('bootstrap gate auto-closes permanently when credentials already exist or after 5 invalid token attempts', async () => {
  // Pre-existing account closes gate immediately on first bootstrap
  const existing = await bootstrapFixture({ preEnroll: true });
  try {
    const boot = await existing.bootstrap();
    assert.deepEqual(boot.payload.signup, { enabled: false });
    const denied = await existing.request('/management/auth/signup', 'POST', boot.cookie, {
      account: 'owner.second',
      password: 'synthetic second owner password',
      bootstrapToken: existing.bootstrapToken,
      csrf: boot.payload.csrf,
    });
    assert.equal(denied.status, 403);
    assert.equal(existing.stats().writerOpens, 0);
  } finally {
    await existing.db.close();
  }

  // 5 invalid bootstrapToken attempts permanently lock the gate and audit throttled/denied
  const locked = await bootstrapFixture();
  try {
    for (let i = 0; i < 4; i++) {
      const c = await locked.bootstrap();
      assert.equal(c.payload.signup.enabled, true);
      const res = await locked.request('/management/auth/signup', 'POST', c.cookie, {
        account: 'owner.one',
        password: 'synthetic first owner password',
        bootstrapToken: 'invalid-synthetic-token-00000000000000000',
        csrf: c.payload.csrf,
      });
      assert.equal(res.status, 401);
    }
    const c5 = await locked.bootstrap();
    const res5 = await locked.request('/management/auth/signup', 'POST', c5.cookie, {
      account: 'owner.one',
      password: 'synthetic first owner password',
      bootstrapToken: 'invalid-synthetic-token-00000000000000000',
      csrf: c5.payload.csrf,
    });
    assert.equal(res5.status, 429);

    // Gate is now permanently closed even for the valid token
    const cAfter = await locked.bootstrap();
    assert.deepEqual(cAfter.payload.signup, { enabled: false });
    const resAfter = await locked.request('/management/auth/signup', 'POST', cAfter.cookie, {
      account: 'owner.one',
      password: 'synthetic first owner password',
      bootstrapToken: locked.bootstrapToken,
      csrf: cAfter.payload.csrf,
    });
    assert.equal(resAfter.status, 403);
    assert.equal(locked.stats().writerOpens, 0);

    const outcomes = await locked.db.query<{ outcome: string }>(
      "SELECT outcome FROM management_auth_audit WHERE operation='enroll' ORDER BY event_id ASC",
    );
    assert.ok(outcomes.rows.some((r) => r.outcome === 'throttled'));
    assert.ok(outcomes.rows.filter((r) => r.outcome === 'denied').length >= 5);
  } finally {
    await locked.db.close();
  }
});

test('concurrent signup race enrolls at most one owner and synchronous_commit=off fails closed', async () => {
  const asyncFixture = await bootstrapFixture();
  try {
    const c = await asyncFixture.bootstrap();
    await asyncFixture.db.exec('SET synchronous_commit=off');
    const res = await asyncFixture.request('/management/auth/signup', 'POST', c.cookie, {
      account: 'owner.async',
      password: 'synthetic async owner password',
      bootstrapToken: asyncFixture.bootstrapToken,
      csrf: c.payload.csrf,
    });
    assert.equal(res.status, 503);
    assert.equal(res.headers.has('set-cookie'), false);
    assert.equal(
      (await asyncFixture.db.query('SELECT * FROM management_credentials')).rows.length,
      0,
    );
    assert.equal((await asyncFixture.db.query('SELECT * FROM iam_principals')).rows.length, 0);
  } finally {
    await asyncFixture.db.close();
  }

  const raceFixture = await bootstrapFixture();
  try {
    const [c1, c2] = await Promise.all([raceFixture.bootstrap(), raceFixture.bootstrap()]);
    const [r1, r2] = await Promise.all([
      raceFixture.request('/management/auth/signup', 'POST', c1.cookie, {
        account: 'owner.race1',
        password: 'synthetic race owner password 1',
        bootstrapToken: raceFixture.bootstrapToken,
        csrf: c1.payload.csrf,
      }),
      raceFixture.request('/management/auth/signup', 'POST', c2.cookie, {
        account: 'owner.race2',
        password: 'synthetic race owner password 2',
        bootstrapToken: raceFixture.bootstrapToken,
        csrf: c2.payload.csrf,
      }),
    ]);
    assert.deepEqual(
      [r1.status, r2.status].sort((a, b) => a - b),
      [201, 403],
    );
    assert.equal(
      (await raceFixture.db.query('SELECT * FROM management_credentials')).rows.length,
      1,
    );
    assert.deepEqual((await raceFixture.bootstrap()).payload.signup, { enabled: false });
  } finally {
    await raceFixture.db.close();
  }
});

test('bootstrap signup and standard login enforce 12-byte minimum password boundary', async () => {
  const f = await bootstrapFixture();
  try {
    const elevenBytePassword = 'p'.repeat(11);
    const twelveBytePassword = 'exact12bytes';

    // 11-byte password fails closed (400) without opening bootstrap writer or creating credentials
    const c11 = await f.bootstrap();
    const rejected11 = await f.request('/management/auth/signup', 'POST', c11.cookie, {
      account: 'owner.min12',
      password: elevenBytePassword,
      bootstrapToken: f.bootstrapToken,
      csrf: c11.payload.csrf,
    });
    assert.equal(rejected11.status, 400);
    assert.deepEqual(await rejected11.json(), { error: 'invalid_request' });
    assert.equal(f.stats().writerOpens, 0);
    assert.equal((await f.db.query('SELECT * FROM management_credentials')).rows.length, 0);

    // 12-byte password succeeds on bootstrap signup (201)
    const c12 = await f.bootstrap();
    const accepted12 = await f.request('/management/auth/signup', 'POST', c12.cookie, {
      account: 'owner.min12',
      password: twelveBytePassword,
      bootstrapToken: f.bootstrapToken,
      csrf: c12.payload.csrf,
    });
    assert.equal(accepted12.status, 201);
    assert.deepEqual(await accepted12.json(), {
      enrolled: true,
      principalId: 'human:owner.min12',
    });
    assert.equal(f.stats().writerOpens, 1);
    assert.equal(f.stats().writerCloses, 1);

    // Standard login rejects 11-byte password (401) and accepts the enrolled 12-byte password (200)
    const cLoginBad = await f.bootstrap();
    const deniedLogin = await f.request('/management/auth/login', 'POST', cLoginBad.cookie, {
      account: 'owner.min12',
      password: elevenBytePassword,
      csrf: cLoginBad.payload.csrf,
    });
    assert.equal(deniedLogin.status, 401);

    const cLoginGood = await f.bootstrap();
    const allowedLogin = await f.request('/management/auth/login', 'POST', cLoginGood.cookie, {
      account: 'owner.min12',
      password: twelveBytePassword,
      csrf: cLoginGood.payload.csrf,
    });
    assert.equal(allowedLogin.status, 200);
    const sessionCookie = allowedLogin.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.deepEqual(await (await f.request('/management/v1/me', 'GET', sessionCookie)).json(), {
      principalId: 'human:owner.min12',
    });

    // Operator-enrolled account with an exact 12-byte password also authenticates via standard login
    await f.db.exec("INSERT INTO iam_principals VALUES ('human:operator.min12','human',true)");
    await createBuiltinManagementStore({
      query: (sql, params) => f.db.query(sql, [...params]),
    }).enroll(
      'operator.min12',
      'human:operator.min12',
      await hashManagementPassword(twelveBytePassword),
      'req-operator-12',
    );
    const cOpLogin = await f.bootstrap();
    const opLogin = await f.request('/management/auth/login', 'POST', cOpLogin.cookie, {
      account: 'operator.min12',
      password: twelveBytePassword,
      csrf: cOpLogin.payload.csrf,
    });
    assert.equal(opLogin.status, 200);
    const opCookie = opLogin.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.deepEqual(await (await f.request('/management/v1/me', 'GET', opCookie)).json(), {
      principalId: 'human:operator.min12',
    });
  } finally {
    await f.db.close();
  }
});

test('Phase 3 health management routes fail closed when self-service is not wired and never fall through', async () => {
  const f = await fixture();
  try {
    const logged = await f.login();
    for (const [path, body] of [
      [
        '/management/v1/registered-models/reset-health',
        { id: 'x', expectedRevision: 'a'.repeat(64) },
      ],
      [
        '/management/v1/registered-models/chat-opt-in',
        { id: 'x', expectedRevision: 'a'.repeat(64), enabled: true },
      ],
      [
        '/management/v1/registered-models/probe',
        { id: 'x', expectedRevision: 'a'.repeat(64), confirmBillingRisk: true },
      ],
    ] as const) {
      const response = await f.request(path, 'POST', logged.cookie, body, {
        'x-csrf-token': logged.csrf,
      });
      assert.equal(response.status, 404, path);
    }
  } finally {
    await f.db.close();
  }
});

test('removed free-plan action is 400 without mutation and router-models has no freePlan snapshot', async () => {
  for (const legacyTables of [false, true]) {
    const f = await selfServiceFixture();
    try {
      if (legacyTables)
        await f.exec(
          `CREATE TABLE self_service_free_plan(id integer primary key, default_on boolean);
           CREATE TABLE self_service_free_plan_override(account_id text primary key, enabled boolean);
           CREATE TABLE self_service_model_price(account_id text, upstream_model_id text, price_class text);`,
        );
      await f.addAccount({
        accountId: 'active',
        providerKind: 'openai',
        origin: 'https://api.openai.com',
      });
      const runtime = createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
      });
      await f.connection.query(
        "INSERT INTO iam_principals(principal_id,kind,active) VALUES('user:admin','human',true)",
        [],
      );
      await f.connection.query(
        "INSERT INTO iam_policies(policy_id,version,statements) VALUES('admin','v1',$1::jsonb)",
        [JSON.stringify([{ effect: 'Allow', actions: ['*'], resources: ['*'] }])],
      );
      await f.connection.query(
        "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES('user:admin','admin')",
        [],
      );
      await f.connection.query(
        "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('admin','user:admin',$1,'r1',true)",
        [await hashManagementPassword('StrongPass!2026#Review')],
      );
      const origin = 'https://management.example.com';
      const handler = createBuiltinManagementHandler({
        client: f.connection,
        connection: f.connection,
        origin,
        now: () => 1000,
        providerAccounts: f.accounts,
        selfService: { models: f.service, runtime },
      });
      const headers = {
        host: 'management.example.com',
        origin,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-dest': 'empty',
        'x-iamrouter-management': '1',
        accept: 'application/json',
      };
      const bootstrap = await handler(
        new Request(`${origin}/management/auth/bootstrap`, { headers }),
      );
      const boot = (await bootstrap.json()) as { csrf: string };
      const login = await handler(
        new Request(`${origin}/management/auth/login`, {
          method: 'POST',
          headers: {
            ...headers,
            cookie: bootstrap.headers.getSetCookie()[0]?.split(';')[0] ?? '',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            account: 'admin',
            password: 'StrongPass!2026#Review',
            csrf: boot.csrf,
          }),
        }),
      );
      assert.equal(login.status, 200);
      const session = (await login.json()) as { csrf: string };
      const auth = {
        ...headers,
        cookie: login.headers.getSetCookie()[0]?.split(';')[0] ?? '',
        'x-csrf-token': session.csrf,
        'content-type': 'application/json',
      };
      const before = await f.service.listRouters();
      const auditsBefore = await f.connection.query(
        'SELECT operation,resource_id,outcome FROM self_service_management_audit ORDER BY event_id',
        [],
      );
      const listed = await handler(
        new Request(`${origin}/management/v1/router-models`, { headers: auth }),
      );
      assert.equal(listed.status, 200);
      const body = (await listed.json()) as Record<string, unknown>;
      assert.deepEqual(Object.keys(body).sort(), ['generation', 'routers']);
      assert.equal('freePlan' in body, false);
      const rejected = await handler(
        new Request(`${origin}/management/v1/router-models/save`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({
            action: 'free-plan',
            expectedRevision: 0,
            defaultOn: true,
          }),
        }),
      );
      assert.equal(rejected.status, 400);
      const after = await f.service.listRouters();
      assert.deepEqual(after, before);
      const auditsAfter = await f.connection.query(
        'SELECT operation,resource_id,outcome FROM self_service_management_audit ORDER BY event_id',
        [],
      );
      assert.ok(
        auditsAfter.rows.every(
          (row) => !String((row as { operation?: unknown }).operation).startsWith('free-plan'),
        ),
      );
      assert.ok(auditsAfter.rows.length >= auditsBefore.rows.length);
      if (legacyTables) {
        for (const table of [
          'self_service_free_plan',
          'self_service_free_plan_override',
          'self_service_model_price',
        ]) {
          const rows = await f.connection.query(`SELECT * FROM ${table}`, []);
          assert.deepEqual(rows.rows, []);
        }
      }
    } finally {
      await f.close();
    }
  }
});
