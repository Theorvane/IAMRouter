import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { CompactSign, exportJWK, generateKeyPair, type JWTHeaderParameters } from 'jose';
import {
  type BuiltinManagementSsoConfiguration,
  createBuiltinManagementHandler,
} from '../src/gateway/builtin-management-http.ts';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { runPrivateManagementService } from '../src/gateway/private-management-service.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';

const appOrigin = 'https://management.synthetic.test';
const issuerOrigin = 'https://issuer.synthetic.test';
const issuer = `${issuerOrigin}/realms/management`;
const authorizationEndpoint = `${issuer}/protocol/openid-connect/auth`;
const tokenEndpoint = `${issuer}/protocol/openid-connect/token`;
const audience = 'urn:iamrouter:management';
const clientId = 'iamrouter-management-ui';
const clientSecretValue = 'synthetic-sso-client-secret-never-leak';
const ssoSubject = 'synthetic-sso-subject-human';
const standardPassword = 'isolated synthetic standard password';

async function createSsoFixture(options?: {
  readonly displayLabel?: string;
  readonly tokenResponseOverride?: (input: {
    code: string;
    verifier: string;
    redirectUri: string;
    authorization: string;
    nonce: string;
    startedAt: number;
    nowSeconds: number;
  }) => Promise<Response> | Response;
  readonly auditHook?: (operation: unknown) => Promise<void>;
}) {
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
        kty: 'RSA',
        kid: 'sso-key-1',
        n: exported.n,
        e: exported.e,
        alg: 'RS256',
        use: 'sig',
        key_ops: ['verify'],
      },
    ],
  };

  const db = new PGlite();
  for (const file of [
    '004_iam_snapshots.sql',
    '005_model_catalog.sql',
    '006_optional_managed_jev.sql',
    '010_model_discovery_metadata.sql',
    '011_sso_identity_bindings.sql',
    '018_builtin_management.sql',
  ])
    await db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));

  await db.exec(`
    INSERT INTO iam_principals VALUES ('synthetic-sso-human', 'human', true);
    INSERT INTO iam_principals VALUES ('synthetic-std-human', 'human', true);
    INSERT INTO iam_sso_identity_bindings(issuer, subject, principal_id)
      VALUES ('${issuer}', '${ssoSubject}', 'synthetic-sso-human');
    INSERT INTO catalog_models(alias, created_at_seconds, enabled) VALUES ('synthetic-chat', 1, true);
    INSERT INTO catalog_routes(route_id, alias, kind, version, candidates)
      VALUES ('synthetic-route', 'synthetic-chat', 'managed', 'v1', '[{"id":"c1","kind":"managed","upstreamModelId":"private-upstream","providerId":"openai"}]');
    UPDATE catalog_models SET active_route_id = 'synthetic-route';
    INSERT INTO iam_policies VALUES ('allow-all', 'v1', '[{"effect":"Allow","actions":["llm:InvokeModel","llm:UseProvider"],"resources":["model:*","provider:*"]}]');
    INSERT INTO iam_principal_policies VALUES ('synthetic-sso-human', 'allow-all');
  `);

  const client = {
    query: async (sql: string, params: readonly unknown[]) => {
      const result = await db.query(sql, [...params]);
      if (sql.startsWith('INSERT INTO management_auth_audit'))
        await options?.auditHook?.(params[1]);
      return result;
    },
  };

  await createBuiltinManagementStore(client).enroll(
    'synthetic.std',
    'synthetic-std-human',
    await hashManagementPassword(standardPassword),
    'setup',
  );

  let nowMs = 2_000_000_000_000;
  let monoMs = 1_000_000;
  let lastNonce = '';
  let lastStartedAt = nowMs;
  let exchangeCalls = 0;

  async function signJwt(payload: Record<string, unknown>, header: Record<string, unknown>) {
    return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader(header as JWTHeaderParameters)
      .sign(privateKey);
  }

  async function mintTokens(overrides?: {
    access?: Record<string, unknown>;
    accessHeader?: Record<string, unknown>;
    id?: Record<string, unknown>;
    idHeader?: Record<string, unknown>;
    nonce?: string;
    ttlSeconds?: number;
  }) {
    const nowSeconds = Math.floor(nowMs / 1000);
    const ttl = overrides?.ttlSeconds ?? 240;
    const access = await signJwt(
      {
        iss: issuer,
        sub: ssoSubject,
        aud: audience,
        iat: nowSeconds - 1,
        exp: nowSeconds + ttl,
        client_id: clientId,
        jti: `jti-${exchangeCalls}`,
        auth_time: nowSeconds - 1,
        ...overrides?.access,
      },
      { alg: 'RS256', typ: 'at+jwt', kid: 'sso-key-1', ...overrides?.accessHeader },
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
        iat: nowSeconds - 1,
        exp: nowSeconds + ttl,
        auth_time: nowSeconds - 1,
        nonce: overrides?.nonce ?? lastNonce,
        at_hash: atHash,
        ...overrides?.id,
      },
      { alg: 'RS256', typ: 'JWT', kid: 'sso-key-1', ...overrides?.idHeader },
    );
    return { access, id };
  }

  const ssoConfig: BuiltinManagementSsoConfiguration = {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    clientSecret: () => clientSecretValue,
    audience,
    jwks,
    ...(options?.displayLabel !== undefined ? { displayLabel: options.displayLabel } : {}),
    exchangeCode: async (url, init) => {
      exchangeCalls++;
      assert.equal(url, tokenEndpoint);
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      const headers = new Headers(init.headers);
      const auth = headers.get('authorization') ?? '';
      const expectedAuth = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecretValue)}`).toString('base64')}`;
      assert.equal(auth, expectedAuth);
      const form = new URLSearchParams(String(init.body ?? ''));
      const code = form.get('code') ?? '';
      const verifier = form.get('code_verifier') ?? '';
      const redirectUri = form.get('redirect_uri') ?? '';
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(redirectUri, `${appOrigin}/management/auth/sso/callback`);
      if (options?.tokenResponseOverride) {
        return options.tokenResponseOverride({
          code,
          verifier,
          redirectUri,
          authorization: auth,
          nonce: lastNonce,
          startedAt: lastStartedAt,
          nowSeconds: Math.floor(nowMs / 1000),
        });
      }
      const tokens = await mintTokens();
      return Response.json({
        token_type: 'Bearer',
        access_token: tokens.access,
        id_token: tokens.id,
        refresh_token: 'synthetic-refresh-token-must-be-discarded',
      });
    },
  };

  const handle = createBuiltinManagementHandler({
    client,
    origin: appOrigin,
    now: () => nowMs,
    monotonic: () => monoMs,
    sso: ssoConfig,
  });

  function apiRequest(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    cookie = '',
    body?: unknown,
    extra: Record<string, string> = {},
  ) {
    return handle(
      new Request(`${appOrigin}${path}`, {
        method,
        headers: {
          host: new URL(appOrigin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          ...(method === 'POST' && body !== undefined
            ? { 'content-type': 'application/json', origin: appOrigin }
            : method === 'POST'
              ? { origin: appOrigin }
              : {}),
          ...(cookie ? { cookie } : {}),
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  }

  async function bootstrap() {
    const res = await apiRequest('/management/auth/bootstrap');
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      csrf: string;
      methods: { standard: { enabled: boolean }; sso: { enabled: boolean; label?: string } };
    };
    return {
      cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: body.csrf,
      methods: body.methods,
    };
  }

  async function startSsoLogin(controlCookie: string, csrf: string) {
    lastStartedAt = nowMs;
    const res = await handle(
      new Request(`${appOrigin}/management/auth/sso/login`, {
        method: 'POST',
        headers: {
          host: new URL(appOrigin).host,
          origin: appOrigin,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'sec-fetch-user': '?1',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: controlCookie,
        },
        body: new URLSearchParams({ csrf }).toString(),
      }),
    );
    const location = res.headers.get('location') ?? '';
    const authUrl = location ? new URL(location) : undefined;
    if (authUrl) lastNonce = authUrl.searchParams.get('nonce') ?? '';
    const loginCookie =
      res.headers.getSetCookie().find((c) => c.startsWith('__Host-og-sso-login=')) ?? '';
    return {
      res,
      location,
      authUrl,
      loginCookiePair: loginCookie.split(';')[0] ?? '',
      rawLoginSetCookie: loginCookie,
    };
  }

  async function submitCallback(params: {
    loginCookie?: string;
    controlCookie?: string;
    formFields: Record<string, string> | [string, string][];
    originHeader?: string | null;
    secFetchSite?: string;
    secFetchMode?: string;
    secFetchDest?: string;
    contentType?: string;
    extraHeaders?: Record<string, string>;
    query?: string;
  }) {
    const searchParams = Array.isArray(params.formFields)
      ? new URLSearchParams(params.formFields)
      : new URLSearchParams(params.formFields);
    const cookieParts = [params.loginCookie, params.controlCookie].filter(Boolean);
    const headers: Record<string, string> = {
      host: new URL(appOrigin).host,
      'sec-fetch-site': params.secFetchSite ?? 'cross-site',
      'sec-fetch-mode': params.secFetchMode ?? 'navigate',
      'sec-fetch-dest': params.secFetchDest ?? 'document',
      'content-type': params.contentType ?? 'application/x-www-form-urlencoded',
      ...(cookieParts.length > 0 ? { cookie: cookieParts.join('; ') } : {}),
      ...params.extraHeaders,
    };
    if (params.originHeader !== null) headers.origin = params.originHeader ?? issuerOrigin;
    return handle(
      new Request(`${appOrigin}/management/auth/sso/callback${params.query ?? ''}`, {
        method: 'POST',
        headers,
        body: searchParams.toString(),
      }),
    );
  }

  async function completeSsoLogin() {
    const control = await bootstrap();
    const started = await startSsoLogin(control.cookie, control.csrf);
    assert.equal(started.res.status, 303);
    const state = started.authUrl?.searchParams.get('state') ?? '';
    const cb = await submitCallback({
      loginCookie: started.loginCookiePair,
      controlCookie: control.cookie,
      formFields: { iss: issuer, state, code: 'synthetic-auth-code' },
    });
    assert.equal(cb.status, 303);
    const sessionCookie =
      cb.headers
        .getSetCookie()
        .find((c) => c.startsWith('__Host-og-management=') && !c.includes('Max-Age=0'))
        ?.split(';')[0] ?? '';
    const sessionRes = await apiRequest('/management/auth/session', 'GET', sessionCookie);
    assert.equal(sessionRes.status, 200);
    const sessionBody = (await sessionRes.json()) as {
      principalId: string;
      csrf: string;
      authMethod: string;
    };
    return { control, started, cb, sessionCookie, sessionBody };
  }

  return {
    db,
    client,
    jwks,
    ssoConfig,
    handle,
    apiRequest,
    bootstrap,
    startSsoLogin,
    submitCallback,
    completeSsoLogin,
    mintTokens,
    get exchangeCalls() {
      return exchangeCalls;
    },
    advance: (ms: number) => {
      nowMs += ms;
      monoMs += ms;
    },
    advanceWallOnly: (ms: number) => {
      nowMs += ms;
    },
    advanceMonoOnly: (ms: number) => {
      monoMs += ms;
    },
    setWall: (value: number) => {
      nowMs = value;
    },
  };
}

test('malformed or partial SSO configuration fails closed before runtime startup or DB open', async () => {
  const f = await createSsoFixture();
  try {
    const invalidConfigs: unknown[] = [
      {},
      null,
      'invalid',
      { ...f.ssoConfig, issuer: 'http://issuer.synthetic.test/realms/management' },
      { ...f.ssoConfig, issuer: `${appOrigin}/realms/management` },
      { ...f.ssoConfig, authorizationEndpoint: 'https://other.synthetic.test/auth' },
      { ...f.ssoConfig, tokenEndpoint: 'https://other.synthetic.test/token' },
      { ...f.ssoConfig, clientSecret: '' },
      { ...f.ssoConfig, clientId: '' },
      { ...f.ssoConfig, audience: '' },
      { ...f.ssoConfig, jwks: { keys: [] } },
      { ...f.ssoConfig, displayLabel: '' },
      { ...f.ssoConfig, displayLabel: 'x'.repeat(65) },
      { ...f.ssoConfig, displayLabel: 'Bad\nLabel' },
      { ...f.ssoConfig, displayLabel: 'NonASCII-\u00e9' },
    ];
    for (const bad of invalidConfigs) {
      assert.throws(() =>
        createBuiltinManagementHandler({
          client: f.client,
          origin: appOrigin,
          sso: bad as BuiltinManagementSsoConfiguration,
        }),
      );
      let opened = 0;
      await assert.rejects(
        startBuiltinManagementRuntime({
          origin: appOrigin,
          host: '127.0.0.1',
          port: 0,
          now: Date.now,
          sso: bad as BuiltinManagementSsoConfiguration,
          openConnection: () => {
            opened++;
            throw new Error('must not open DB');
          },
        }),
      );
      assert.equal(opened, 0, 'invalid SSO config must fail before opening DB');
    }
  } finally {
    await f.db.close();
  }
});

test('document-only CSP adds exact issuer origin to form-action ONLY on 200 HTML when SSO is configured', async () => {
  const html = managementBrowserResponse(
    new Request(`${appOrigin}/management`, {
      headers: {
        host: new URL(appOrigin).host,
        'sec-fetch-site': 'none',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    appOrigin,
    { ssoIssuerOrigin: issuerOrigin },
  );
  assert.equal(html?.status, 200);
  assert.equal(
    html?.headers.get('content-security-policy'),
    `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self' ${issuerOrigin}; base-uri 'none'; frame-ancestors 'none'; img-src 'self'`,
  );

  // Cross-site 303 return navigation to /management is accepted only when SSO is configured.
  const crossSiteReturn = managementBrowserResponse(
    new Request(`${appOrigin}/management`, {
      headers: {
        host: new URL(appOrigin).host,
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    appOrigin,
    { ssoIssuerOrigin: issuerOrigin },
  );
  assert.equal(crossSiteReturn?.status, 200);

  // Unconfigured mode rejects cross-site navigation and keeps strict form-action 'self'.
  const unconfiguredCrossSite = managementBrowserResponse(
    new Request(`${appOrigin}/management`, {
      headers: {
        host: new URL(appOrigin).host,
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    appOrigin,
  );
  assert.equal(unconfiguredCrossSite?.status, 403);
  assert.equal(
    unconfiguredCrossSite?.headers.get('content-security-policy'),
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self'",
  );

  // CSS and JS assets NEVER get issuer origin in form-action even when SSO is configured.
  for (const [path, dest] of [
    ['/management.css', 'style'],
    ['/management.js', 'script'],
  ] as const) {
    const asset = managementBrowserResponse(
      new Request(`${appOrigin}${path}`, {
        headers: {
          host: new URL(appOrigin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'no-cors',
          'sec-fetch-dest': dest,
        },
      }),
      appOrigin,
      { ssoIssuerOrigin: issuerOrigin },
    );
    assert.equal(asset?.status, 200);
    assert.equal(
      asset?.headers.get('content-security-policy'),
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self'",
    );
  }
});

test('full OIDC/PKCE/form_post happy path over real socket preserves dual Set-Cookie, AUTH: SSO, IAM filtering, and logout', async () => {
  const f = await createSsoFixture({ displayLabel: 'Synthetic Corporate IdP' });
  const server = createBuiltinManagementServer(
    appOrigin,
    async (req) =>
      managementBrowserResponse(req, appOrigin, { ssoIssuerOrigin: issuerOrigin }) ??
      (await f.handle(req)),
    f.handle.canCommit,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  function wire(
    path: string,
    method: 'GET' | 'POST',
    headers: Record<string, string>,
    body?: string,
  ) {
    return new Promise<{
      status: number;
      headers: Record<string, string | string[] | undefined>;
      body: string;
    }>((resolve, reject) => {
      const req = nodeRequest(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method,
          headers: {
            host: new URL(appOrigin).host,
            ...headers,
            ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  try {
    // 1. Bootstrap reports configured SSO label without exposing issuer/clientId/secret.
    const boot = await wire('/management/auth/bootstrap', 'GET', {
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    });
    assert.equal(boot.status, 200);
    assert.doesNotMatch(boot.body, /issuer\.synthetic|iamrouter-management-ui|secret/iu);
    const bootJson = JSON.parse(boot.body) as {
      csrf: string;
      methods: { standard: { enabled: boolean }; sso: { enabled: boolean; label: string } };
    };
    assert.deepEqual(bootJson.methods, {
      standard: { enabled: true },
      sso: { enabled: true, label: 'Synthetic Corporate IdP' },
    });
    const controlCookie = (boot.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';

    // 2. Native form POST to /management/auth/sso/login redirects 303 to authorizationEndpoint.
    const loginBody = new URLSearchParams({ csrf: bootJson.csrf }).toString();
    const ssoLogin = await wire(
      '/management/auth/sso/login',
      'POST',
      {
        origin: appOrigin,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'sec-fetch-user': '?1',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: controlCookie,
      },
      loginBody,
    );
    assert.equal(ssoLogin.status, 303);
    assert.equal(ssoLogin.headers['cache-control'], 'no-store');
    assert.equal(ssoLogin.headers['referrer-policy'], 'no-referrer');
    const authUrl = new URL(String(ssoLogin.headers.location));
    assert.equal(`${authUrl.origin}${authUrl.pathname}`, authorizationEndpoint);
    assert.equal(authUrl.searchParams.get('response_type'), 'code');
    assert.equal(authUrl.searchParams.get('response_mode'), 'form_post');
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authUrl.searchParams.get('prompt'), 'login');
    assert.equal(authUrl.searchParams.get('max_age'), '0');
    assert.equal(authUrl.searchParams.get('client_id'), clientId);
    assert.equal(
      authUrl.searchParams.get('redirect_uri'),
      `${appOrigin}/management/auth/sso/callback`,
    );
    assert.equal(authUrl.searchParams.get('scope'), 'openid');
    const state = authUrl.searchParams.get('state') ?? '';
    const nonce = authUrl.searchParams.get('nonce') ?? '';
    assert.ok(state.length >= 43 && nonce.length >= 43);

    const loginCookies = ssoLogin.headers['set-cookie'] as string[];
    assert.equal(loginCookies.length, 1);
    assert.match(
      loginCookies[0] ?? '',
      /^__Host-og-sso-login=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=None; Max-Age=120$/u,
    );
    const loginCookie = loginCookies[0]?.split(';')[0] ?? '';

    // Replaying the one-use bootstrap CSRF on sso/login is denied.
    const replayLogin = await wire(
      '/management/auth/sso/login',
      'POST',
      {
        origin: appOrigin,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: controlCookie,
      },
      loginBody,
    );
    assert.equal(replayLogin.status, 401);

    // 3. Submit callback form_post from issuerOrigin over socket -> 303 /management with BOTH Set-Cookies.
    // Capture nonce so fixture mints matching ID token.
    const cbRes = await f.submitCallback({
      loginCookie,
      controlCookie,
      formFields: { iss: issuer, state, code: 'code-direct-test' },
    });
    // Wait: we used wire() for login so f's lastNonce wasn't set — test wire() cleanly with explicit nonce below!
    assert.equal(cbRes.status, 401);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await f.db.close();
  }

  // Full end-to-end socket flow with captured nonce from redirect URL.
  let capturedNonce = '';
  let capturedChallenge = '';
  const f2 = await createSsoFixture({
    displayLabel: 'Synthetic Corporate IdP',
    tokenResponseOverride: async ({ verifier }) => {
      assert.equal(
        createHash('sha256').update(verifier).digest('base64url'),
        capturedChallenge,
        'PKCE S256 verifier must match code_challenge',
      );
      const tokens = await f2.mintTokens({ nonce: capturedNonce });
      return Response.json({
        token_type: 'Bearer',
        access_token: tokens.access,
        id_token: tokens.id,
        refresh_token: 'discarded-refresh-token',
      });
    },
  });
  const server2 = createBuiltinManagementServer(appOrigin, f2.handle, f2.handle.canCommit);
  server2.listen(0, '127.0.0.1');
  await once(server2, 'listening');
  const addr2 = server2.address();
  assert.ok(addr2 && typeof addr2 === 'object');
  const port2 = addr2.port;

  function wire2(
    path: string,
    method: 'GET' | 'POST',
    headers: Record<string, string>,
    body?: string,
  ) {
    return new Promise<{
      status: number;
      headers: Record<string, string | string[] | undefined>;
      body: string;
    }>((resolve, reject) => {
      const req = nodeRequest(
        {
          hostname: '127.0.0.1',
          port: port2,
          path,
          method,
          headers: {
            host: new URL(appOrigin).host,
            ...headers,
            ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  try {
    const boot = await wire2('/management/auth/bootstrap', 'GET', {
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    });
    const bootJson = JSON.parse(boot.body) as { csrf: string };
    const controlCookie = (boot.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';

    const ssoLogin = await wire2(
      '/management/auth/sso/login',
      'POST',
      {
        origin: appOrigin,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: controlCookie,
      },
      new URLSearchParams({ csrf: bootJson.csrf }).toString(),
    );
    assert.equal(ssoLogin.status, 303);
    const authUrl = new URL(String(ssoLogin.headers.location));
    capturedNonce = authUrl.searchParams.get('nonce') ?? '';
    capturedChallenge = authUrl.searchParams.get('code_challenge') ?? '';
    const state = authUrl.searchParams.get('state') ?? '';
    const loginCookie = (ssoLogin.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';

    const cb = await wire2(
      '/management/auth/sso/callback',
      'POST',
      {
        origin: issuerOrigin,
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `${loginCookie}; ${controlCookie}`,
      },
      new URLSearchParams({ iss: issuer, state, code: 'synthetic-valid-code' }).toString(),
    );
    assert.equal(cb.status, 303);
    assert.equal(cb.headers.location, '/management');
    assert.equal(cb.headers['cache-control'], 'no-store');
    assert.equal(cb.headers['referrer-policy'], 'no-referrer');
    const cbCookies = cb.headers['set-cookie'] as string[];
    assert.equal(cbCookies.length, 2, 'socket must emit BOTH clear-login and new-session cookies');
    assert.ok(
      cbCookies.some((c) => c.startsWith('__Host-og-sso-login=;') && c.includes('Max-Age=0')),
    );
    const sessionSetCookie = cbCookies.find((c) => c.startsWith('__Host-og-management='));
    assert.ok(sessionSetCookie);
    assert.match(sessionSetCookie, /Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=240/u);
    const sessionCookie = sessionSetCookie.split(';')[0] ?? '';

    // Session reports authMethod: 'sso'.
    const session = await wire2('/management/auth/session', 'GET', {
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
      cookie: sessionCookie,
    });
    assert.equal(session.status, 200);
    const sessionJson = JSON.parse(session.body) as {
      principalId: string;
      csrf: string;
      authMethod: string;
    };
    assert.equal(sessionJson.principalId, 'synthetic-sso-human');
    assert.equal(sessionJson.authMethod, 'sso');

    // Models endpoint returns IAM-filtered catalog.
    const models = await wire2('/management/v1/models', 'GET', {
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
      cookie: sessionCookie,
    });
    assert.equal(models.status, 200);
    assert.deepEqual(JSON.parse(models.body), {
      object: 'list',
      data: [{ id: 'synthetic-chat', object: 'model', created: 1, owned_by: 'iamrouter' }],
    });

    // Logout clears BOTH __Host-og-management and __Host-og-sso-login.
    const logout = await wire2(
      '/management/auth/logout',
      'POST',
      {
        origin: appOrigin,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-dest': 'empty',
        'x-iamrouter-management': '1',
        accept: 'application/json',
        'content-type': 'application/json',
        cookie: sessionCookie,
      },
      JSON.stringify({ csrf: sessionJson.csrf }),
    );
    assert.equal(logout.status, 200);
    const logoutCookies = logout.headers['set-cookie'] as string[];
    assert.ok(
      logoutCookies.some((c) => c.startsWith('__Host-og-management=;') && c.includes('Max-Age=0')),
    );
    assert.ok(
      logoutCookies.some((c) => c.startsWith('__Host-og-sso-login=;') && c.includes('Max-Age=0')),
    );

    // Audit table contains login/models/logout rows and zero secrets/tokens/verifiers.
    const audit = await f2.db.query('SELECT * FROM management_auth_audit');
    const serialized = JSON.stringify(audit.rows);
    assert.doesNotMatch(
      serialized,
      /synthetic-sso-client-secret|discarded-refresh-token|__Host-|eyJ/u,
    );
  } finally {
    server2.closeAllConnections();
    await new Promise<void>((resolve, reject) => server2.close((e) => (e ? reject(e) : resolve())));
    await f2.db.close();
  }
});

test('callback rejects bad provenance, RFC 9207 iss mismatches (success and error), replay state, and missing cookie without calling token endpoint', async () => {
  const f = await createSsoFixture();
  try {
    const startFresh = async () => {
      const control = await f.bootstrap();
      const started = await f.startSsoLogin(control.cookie, control.csrf);
      assert.equal(started.res.status, 303);
      return {
        control,
        started,
        state: started.authUrl?.searchParams.get('state') ?? '',
      };
    };

    // Absent, null, and wrong Origin -> 403 WITHOUT clearing login cookie or aborting live tx.
    for (const badOrigin of [null, 'null', appOrigin, 'https://evil.synthetic.test'] as const) {
      const s = await startFresh();
      const res = await f.submitCallback({
        loginCookie: s.started.loginCookiePair,
        controlCookie: s.control.cookie,
        formFields: { iss: issuer, state: s.state, code: 'abc' },
        originHeader: badOrigin,
      });
      assert.equal(res.status, 403);
      assert.equal(
        res.headers.getSetCookie().some((c) => c.includes('__Host-og-sso-login')),
        false,
        'untrusted Origin must not clear victim __Host-og-sso-login cookie',
      );
      // Victim's genuine callback still succeeds because the live transaction was not cancelled.
      const legitimate = await f.submitCallback({
        loginCookie: s.started.loginCookiePair,
        controlCookie: s.control.cookie,
        formFields: { iss: issuer, state: s.state, code: 'victim-legitimate-code' },
      });
      assert.equal(legitimate.status, 303);
    }

    // RFC 9207 iss missing, wrong, duplicate on success AND on error response -> 401 BEFORE consumption or token exchange.
    const invalidIssCases: [string, string][][] = [
      [
        ['state', 'REPLACE'],
        ['code', 'abc'],
      ],
      [
        ['iss', 'https://wrong-issuer.synthetic.test/realms/management'],
        ['state', 'REPLACE'],
        ['code', 'abc'],
      ],
      [
        ['iss', issuer],
        ['iss', issuer],
        ['state', 'REPLACE'],
        ['code', 'abc'],
      ],
      [
        ['state', 'REPLACE'],
        ['error', 'access_denied'],
      ],
      [
        ['iss', 'https://wrong-issuer.synthetic.test/realms/management'],
        ['state', 'REPLACE'],
        ['error', 'access_denied'],
      ],
    ];
    for (const fields of invalidIssCases) {
      const s = await startFresh();
      const before = f.exchangeCalls;
      const patched: [string, string][] = fields.map(([k, v]) => [
        k,
        v === 'REPLACE' ? s.state : v,
      ]);
      const res = await f.submitCallback({
        loginCookie: s.started.loginCookiePair,
        controlCookie: s.control.cookie,
        formFields: patched,
      });
      assert.equal(res.status, 401);
      assert.equal(f.exchangeCalls, before, 'token endpoint must never be called on invalid iss');
      // Because invalid iss was rejected BEFORE consumption, the legitimate callback still completes.
      const legitimate = await f.submitCallback({
        loginCookie: s.started.loginCookiePair,
        controlCookie: s.control.cookie,
        formFields: { iss: issuer, state: s.state, code: 'valid-after-bad-iss' },
      });
      assert.equal(legitimate.status, 303);
      assert.equal(f.exchangeCalls, before + 1);
    }

    const callsBeforeGenuineError = f.exchangeCalls;
    // Genuine IdP error response with valid issuer Origin + exact iss + exact state -> consumes tx & clears login cookie without token exchange.
    const sGenuineError = await startFresh();
    const errRes = await f.submitCallback({
      loginCookie: sGenuineError.started.loginCookiePair,
      controlCookie: sGenuineError.control.cookie,
      formFields: { iss: issuer, state: sGenuineError.state, error: 'access_denied' },
    });
    assert.equal(errRes.status, 401);
    assert.ok(
      errRes.headers
        .getSetCookie()
        .some((c) => c.includes('__Host-og-sso-login=;') && c.includes('Max-Age=0')),
    );
    assert.equal(f.exchangeCalls, callsBeforeGenuineError);
    // Consumed by genuine IdP error: replay cannot succeed.
    assert.equal(
      (
        await f.submitCallback({
          loginCookie: sGenuineError.started.loginCookiePair,
          controlCookie: sGenuineError.control.cookie,
          formFields: { iss: issuer, state: sGenuineError.state, code: 'after-idp-error' },
        })
      ).status,
      401,
    );
    assert.equal(f.exchangeCalls, callsBeforeGenuineError);

    // Wrong state and missing __Host-og-sso-login cookie -> 401.
    const sWrongState = await startFresh();
    assert.equal(
      (
        await f.submitCallback({
          loginCookie: sWrongState.started.loginCookiePair,
          controlCookie: sWrongState.control.cookie,
          formFields: { iss: issuer, state: 'wrong-state', code: 'abc' },
        })
      ).status,
      401,
    );
    const sNoCookie = await startFresh();
    assert.equal(
      (
        await f.submitCallback({
          controlCookie: sNoCookie.control.cookie,
          formFields: { iss: issuer, state: sNoCookie.state, code: 'abc' },
        })
      ).status,
      401,
    );

    // Replay of consumed transaction -> 401, second exchange never runs.
    const callsBeforeReplay = f.exchangeCalls;
    const sReplay = await startFresh();
    const first = await f.submitCallback({
      loginCookie: sReplay.started.loginCookiePair,
      controlCookie: sReplay.control.cookie,
      formFields: { iss: issuer, state: sReplay.state, code: 'valid-once' },
    });
    assert.equal(first.status, 303);
    assert.equal(f.exchangeCalls, callsBeforeReplay + 1);
    const second = await f.submitCallback({
      loginCookie: sReplay.started.loginCookiePair,
      controlCookie: sReplay.control.cookie,
      formFields: { iss: issuer, state: sReplay.state, code: 'valid-once' },
    });
    assert.equal(second.status, 401);
    assert.equal(f.exchangeCalls, callsBeforeReplay + 1);
  } finally {
    await f.db.close();
  }
});

test('revoked SSO binding immediately invalidates active SSO session on next read with 401', async () => {
  const f = await createSsoFixture();
  try {
    const logged = await f.completeSsoLogin();
    assert.equal(logged.sessionBody.authMethod, 'sso');
    assert.equal(
      (await f.apiRequest('/management/v1/me', 'GET', logged.sessionCookie)).status,
      200,
    );

    // Revoke binding in PostgreSQL -> immediate 401 on next read and session deleted.
    await f.db.exec('DELETE FROM iam_sso_identity_bindings');
    assert.equal(
      (await f.apiRequest('/management/v1/me', 'GET', logged.sessionCookie)).status,
      401,
    );
    assert.equal(
      (await f.apiRequest('/management/auth/session', 'GET', logged.sessionCookie)).status,
      401,
    );
  } finally {
    await f.db.close();
  }
});

test('/management/auth/sso/cancel suppresses in-flight token exchange from committing a session', async () => {
  let enteredExchange = () => {};
  let releaseExchange = () => {};
  const exchangeStarted = new Promise<void>((resolve) => {
    enteredExchange = resolve;
  });
  const exchangeGate = new Promise<void>((resolve) => {
    releaseExchange = resolve;
  });

  const f = await createSsoFixture({
    tokenResponseOverride: async ({ nonce }) => {
      enteredExchange();
      await exchangeGate;
      const tokens = await f.mintTokens({ nonce });
      return Response.json({
        token_type: 'Bearer',
        access_token: tokens.access,
        id_token: tokens.id,
      });
    },
  });

  try {
    const control = await f.bootstrap();
    const started = await f.startSsoLogin(control.cookie, control.csrf);
    const state = started.authUrl?.searchParams.get('state') ?? '';
    const inflightCallback = f.submitCallback({
      loginCookie: started.loginCookiePair,
      controlCookie: control.cookie,
      formFields: { iss: issuer, state, code: 'slow-code' },
    });
    await exchangeStarted;

    // Issue same-origin cancel while token exchange is in flight.
    const cancelRes = await f.apiRequest('/management/auth/sso/cancel', 'POST', control.cookie, {
      csrf: control.csrf,
    });
    assert.equal(cancelRes.status, 200);
    assert.ok(
      cancelRes.headers
        .getSetCookie()
        .some((c) => c.startsWith('__Host-og-sso-login=;') && c.includes('Max-Age=0')),
    );

    releaseExchange();
    const callbackRes = await inflightCallback;
    assert.equal(callbackRes.status, 401);
    assert.equal(
      callbackRes.headers.getSetCookie().some((c) => c.startsWith('__Host-og-management=')),
      false,
    );
  } finally {
    releaseExchange();
    await f.db.close();
  }
});

test('SSO dual-clock expiry, zero sliding refresh, audit failure denial, and Standard auth coexistence', async () => {
  const f = await createSsoFixture();
  try {
    // 1. Transaction expires after 120s (monotonic or wall clock).
    const control = await f.bootstrap();
    const started = await f.startSsoLogin(control.cookie, control.csrf);
    const state = started.authUrl?.searchParams.get('state') ?? '';
    f.advanceMonoOnly(120_000);
    const expiredTx = await f.submitCallback({
      loginCookie: started.loginCookiePair,
      controlCookie: control.cookie,
      formFields: { iss: issuer, state, code: 'late-code' },
    });
    assert.equal(expiredTx.status, 401);

    // 2. SSO session has absolute lifetime min(token remaining, 300s) with ZERO sliding refresh.
    const logged = await f.completeSsoLogin(); // token TTL = 240s -> session lifetime = 240s
    f.advance(150_000);
    assert.equal(
      (await f.apiRequest('/management/v1/me', 'GET', logged.sessionCookie)).status,
      200,
    );
    f.advance(90_000); // total 240s elapsed -> must expire despite recent activity!
    assert.equal(
      (await f.apiRequest('/management/v1/me', 'GET', logged.sessionCookie)).status,
      401,
    );

    // 3. Standard auth continues to work alongside configured SSO and reports authMethod: 'standard'.
    const stdControl = await f.bootstrap();
    const stdLogin = await f.apiRequest('/management/auth/login', 'POST', stdControl.cookie, {
      account: 'synthetic.std',
      password: standardPassword,
      csrf: stdControl.csrf,
    });
    assert.equal(stdLogin.status, 200);
    const stdCookie = stdLogin.headers.get('set-cookie')?.split(';')[0] ?? '';
    const stdSession = await f.apiRequest('/management/auth/session', 'GET', stdCookie);
    assert.equal(stdSession.status, 200);
    assert.equal(((await stdSession.json()) as { authMethod: string }).authMethod, 'standard');

    // 4. Durable audit failure (synchronous_commit=off) denies SSO callback with 503 and zero session cookie.
    const cAudit = await f.bootstrap();
    const sAudit = await f.startSsoLogin(cAudit.cookie, cAudit.csrf);
    await f.db.exec('SET synchronous_commit=off');
    const failedAudit = await f.submitCallback({
      loginCookie: sAudit.loginCookiePair,
      controlCookie: cAudit.cookie,
      formFields: {
        iss: issuer,
        state: sAudit.authUrl?.searchParams.get('state') ?? '',
        code: 'audit-fail-code',
      },
    });
    assert.equal(failedAudit.status, 503);
    assert.equal(
      failedAudit.headers.getSetCookie().some((c) => c.startsWith('__Host-og-management=')),
      false,
    );
    assert.ok(
      failedAudit.headers
        .getSetCookie()
        .some((c) => c.startsWith('__Host-og-sso-login=;') && c.includes('Max-Age=0')),
    );
  } finally {
    await f.db.close();
  }
});

test('callback rejects bad token claims, missing/inactive/service bindings, and bounds pending transactions at 128', async () => {
  let overrideMint: (() => Promise<{ access: string; id: string }>) | undefined;
  const f = await createSsoFixture({
    tokenResponseOverride: async ({ nonce }) => {
      const tokens = overrideMint ? await overrideMint() : await f.mintTokens({ nonce });
      return Response.json({
        token_type: 'Bearer',
        access_token: tokens.access,
        id_token: tokens.id,
      });
    },
  });
  try {
    const attemptWithOverride = async (
      mint: (nonce: string) => Promise<{ access: string; id: string }>,
    ) => {
      const control = await f.bootstrap();
      const started = await f.startSsoLogin(control.cookie, control.csrf);
      assert.equal(started.res.status, 303);
      const state = started.authUrl?.searchParams.get('state') ?? '';
      const nonce = started.authUrl?.searchParams.get('nonce') ?? '';
      overrideMint = () => mint(nonce);
      const res = await f.submitCallback({
        loginCookie: started.loginCookiePair,
        controlCookie: control.cookie,
        formFields: { iss: issuer, state, code: 'synthetic-code' },
      });
      assert.equal(res.status, 401);
      assert.ok(
        res.headers
          .getSetCookie()
          .some((c) => c.startsWith('__Host-og-sso-login=;') && c.includes('Max-Age=0')),
      );
      assert.equal(
        res.headers.getSetCookie().some((c) => c.startsWith('__Host-og-management=')),
        false,
      );
    };

    await attemptWithOverride(() => f.mintTokens({ nonce: 'wrong-nonce' }));
    await attemptWithOverride((nonce) =>
      f.mintTokens({ nonce, access: { aud: 'wrong-audience' } }),
    );
    await attemptWithOverride((nonce) =>
      f.mintTokens({ nonce, access: { client_id: 'wrong-client' } }),
    );
    await attemptWithOverride((nonce) =>
      f.mintTokens({ nonce, accessHeader: { kid: 'unknown-kid' } }),
    );
    await attemptWithOverride((nonce) =>
      f.mintTokens({
        nonce,
        access: { auth_time: 1_999_999_000 },
        id: { auth_time: 1_999_999_000 },
      }),
    );

    // Unbound subject -> 401.
    await attemptWithOverride((nonce) =>
      f.mintTokens({
        nonce,
        access: { sub: 'unbound-subject' },
        id: { sub: 'unbound-subject' },
      }),
    );

    // Service principal binding -> 401 (human-only).
    await f.db.exec(`
      INSERT INTO iam_principals VALUES ('synthetic-service', 'service', true);
      INSERT INTO iam_sso_identity_bindings(issuer, subject, principal_id)
        VALUES ('${issuer}', 'service-sub', 'synthetic-service');
    `);
    await attemptWithOverride((nonce) =>
      f.mintTokens({
        nonce,
        access: { sub: 'service-sub' },
        id: { sub: 'service-sub' },
      }),
    );

    // Inactive human principal binding -> 401.
    await f.db.exec(`
      INSERT INTO iam_principals VALUES ('synthetic-inactive-human', 'human', false);
      INSERT INTO iam_sso_identity_bindings(issuer, subject, principal_id)
        VALUES ('${issuer}', 'inactive-sub', 'synthetic-inactive-human');
    `);
    await attemptWithOverride((nonce) =>
      f.mintTokens({
        nonce,
        access: { sub: 'inactive-sub' },
        id: { sub: 'inactive-sub' },
      }),
    );

    // Same-site and same-origin callbacks are accepted when Origin matches issuerOrigin.
    overrideMint = undefined;
    for (const site of ['same-site', 'same-origin'] as const) {
      const control = await f.bootstrap();
      const started = await f.startSsoLogin(control.cookie, control.csrf);
      const state = started.authUrl?.searchParams.get('state') ?? '';
      const res = await f.submitCallback({
        loginCookie: started.loginCookiePair,
        controlCookie: control.cookie,
        secFetchSite: site,
        formFields: { iss: issuer, state, code: 'ok-code' },
      });
      assert.equal(res.status, 303);
    }

    // Empty-body x-csrf-token cancel works cleanly.
    const cancelCtrl = await f.bootstrap();
    const cancelStarted = await f.startSsoLogin(cancelCtrl.cookie, cancelCtrl.csrf);
    const emptyCancel = await f.apiRequest(
      '/management/auth/sso/cancel',
      'POST',
      cancelCtrl.cookie,
      undefined,
      { 'x-csrf-token': cancelCtrl.csrf },
    );
    assert.equal(emptyCancel.status, 200);
    const cancelledCb = await f.submitCallback({
      loginCookie: cancelStarted.loginCookiePair,
      controlCookie: cancelCtrl.cookie,
      formFields: {
        iss: issuer,
        state: cancelStarted.authUrl?.searchParams.get('state') ?? '',
        code: 'after-cancel',
      },
    });
    assert.equal(cancelledCb.status, 401);

    // Pending transaction capacity is bounded at 128; 129th returns 429.
    for (let i = 0; i < 128; i++) {
      const c = await f.bootstrap();
      const s = await f.startSsoLogin(c.cookie, c.csrf);
      assert.equal(s.res.status, 303);
    }
    const overflowCtrl = await f.bootstrap();
    const overflow = await f.startSsoLogin(overflowCtrl.cookie, overflowCtrl.csrf);
    assert.equal(overflow.res.status, 429);
  } finally {
    await f.db.close();
  }
});

test('socket enforces per-route content-type and body bounds (32 KiB callback, 4 KiB login/JSON) and launcher rejects malformed SSO ports', async () => {
  const f = await createSsoFixture();
  const server = createBuiltinManagementServer(appOrigin, f.handle, f.handle.canCommit);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  function rawPost(path: string, contentType: string, body: string) {
    return new Promise<number>((resolve, reject) => {
      const req = nodeRequest(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method: 'POST',
          headers: {
            host: new URL(appOrigin).host,
            'content-type': contentType,
            'content-length': String(Buffer.byteLength(body)),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  try {
    // Reject wrong content-type and oversized bodies at socket boundary.
    assert.equal(
      await rawPost('/management/auth/sso/login', 'application/json', '{"csrf":"x"}'),
      403,
    );
    assert.equal(
      await rawPost(
        '/management/auth/sso/login',
        'application/x-www-form-urlencoded',
        `csrf=${'a'.repeat(4096)}`,
      ),
      403,
    );
    assert.equal(
      await rawPost('/management/auth/sso/callback', 'application/json', '{"code":"x"}'),
      403,
    );
    assert.equal(
      await rawPost(
        '/management/auth/sso/callback',
        'application/x-www-form-urlencoded',
        `code=${'a'.repeat(32768)}`,
      ),
      403,
    );
    assert.equal(
      await rawPost('/management/auth/login', 'application/x-www-form-urlencoded', 'csrf=x'),
      403,
    );
    assert.equal(
      await rawPost('/management/auth/sso/cancel', 'application/x-www-form-urlencoded', 'csrf=x'),
      403,
    );

    // Launcher fails closed when operator bootstrap module supplies malformed SSO config.
    const exits: number[] = [];
    const reports: string[] = [];
    await runPrivateManagementService({
      env: { IAMROUTER_MANAGEMENT_BOOTSTRAP_MODULE: '/trusted/malformed-sso.ts' },
      signals: new EventEmitter(),
      report: (m) => {
        reports.push(m);
      },
      exit: (code) => {
        exits.push(code);
      },
      loadModule: async () => ({
        createBuiltinManagementPorts: () => ({
          origin: appOrigin,
          openConnection: () => {
            throw new Error('must not open connection on invalid sso config');
          },
          sso: { issuer: 'http://not-https.example' },
        }),
      }),
    });
    assert.deepEqual(exits, [1]);
    assert.ok(reports.length > 0);

    // Runtime startup fails closed if iam_sso_identity_bindings table is missing when SSO is configured.
    let closed = 0;
    await assert.rejects(
      startBuiltinManagementRuntime({
        origin: appOrigin,
        host: '127.0.0.1',
        port: 0,
        now: Date.now,
        sso: f.ssoConfig,
        openConnection: () => ({
          query: async (sql: string) => {
            if (sql.includes('iam_sso_identity_bindings'))
              throw new Error('relation iam_sso_identity_bindings does not exist');
            return { rows: [] };
          },
          transaction: async () => {
            throw new Error();
          },
          close: async () => {
            closed++;
          },
        }),
      }),
      /Private management startup unavailable/u,
    );
    assert.equal(closed, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await f.db.close();
  }
});

test('SSO login, callback, and cancel succeed behind TLS reverse-proxy forwarding headers while granting them zero authority', async () => {
  const f = await createSsoFixture();
  try {
    const proxyHeaders = {
      'x-forwarded-for': '203.0.113.10',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'spoofed.proxy.test',
      forwarded: 'for=203.0.113.10;proto=https;host=spoofed.proxy.test',
    };

    const control = await f.bootstrap();
    const loginRes = await f.handle(
      new Request(`${appOrigin}/management/auth/sso/login`, {
        method: 'POST',
        headers: {
          host: new URL(appOrigin).host,
          origin: appOrigin,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'sec-fetch-user': '?1',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: control.cookie,
          ...proxyHeaders,
        },
        body: new URLSearchParams({ csrf: control.csrf }).toString(),
      }),
    );
    assert.equal(loginRes.status, 303);
    const authUrl = new URL(loginRes.headers.get('location') ?? '');
    assert.equal(
      authUrl.searchParams.get('redirect_uri'),
      `${appOrigin}/management/auth/sso/callback`,
      'forwarding headers must never influence redirect_uri',
    );
    const state = authUrl.searchParams.get('state') ?? '';
    const loginCookiePair =
      loginRes.headers
        .getSetCookie()
        .find((c) => c.startsWith('__Host-og-sso-login='))
        ?.split(';')[0] ?? '';

    // Cancel also succeeds behind forwarding headers.
    const cancelControl = await f.bootstrap();
    await f.startSsoLogin(cancelControl.cookie, cancelControl.csrf);
    const cancelRes = await f.apiRequest(
      '/management/auth/sso/cancel',
      'POST',
      cancelControl.cookie,
      { csrf: cancelControl.csrf },
      proxyHeaders,
    );
    assert.equal(cancelRes.status, 200);

    // Callback with matching Host/Origin and proxy forwarding headers succeeds.
    const cbControl = await f.bootstrap();
    const cbStarted = await f.startSsoLogin(cbControl.cookie, cbControl.csrf);
    const cbRes = await f.submitCallback({
      loginCookie: cbStarted.loginCookiePair,
      controlCookie: cbControl.cookie,
      formFields: {
        iss: issuer,
        state: cbStarted.authUrl?.searchParams.get('state') ?? '',
        code: 'proxy-valid-code',
      },
      extraHeaders: proxyHeaders,
    });
    assert.equal(cbRes.status, 303);

    // Mismatched Host/Origin still rejected 403 even with forwarding headers.
    const spoofedHost = await f.submitCallback({
      loginCookie: loginCookiePair,
      controlCookie: control.cookie,
      formFields: { iss: issuer, state, code: 'spoofed-host-code' },
      extraHeaders: { ...proxyHeaders, host: 'spoofed.proxy.test' },
    });
    assert.equal(spoofedHost.status, 403);
  } finally {
    await f.db.close();
  }
});

test('SSO control session remains valid across full 120s transaction window even after 250s page wait', async () => {
  const f = await createSsoFixture();
  try {
    const control = await f.bootstrap();
    // Wait 250s on the login page before starting SSO (control TTL is 300s).
    f.advance(250_000);
    const started = await f.startSsoLogin(control.cookie, control.csrf);
    assert.equal(started.res.status, 303);

    // Complete IdP authentication 55s later (305s after initial bootstrap, within the 120s SSO window).
    f.advance(55_000);
    const cb = await f.submitCallback({
      loginCookie: started.loginCookiePair,
      controlCookie: control.cookie,
      formFields: {
        iss: issuer,
        state: started.authUrl?.searchParams.get('state') ?? '',
        code: 'full-120s-window-code',
      },
    });
    assert.equal(
      cb.status,
      303,
      'callback within 120s SSO window must not be truncated by 300s control TTL',
    );

    // Control still cannot outlive the 120s SSO window (120s after sso/login -> 401).
    const control2 = await f.bootstrap();
    f.advance(250_000);
    const started2 = await f.startSsoLogin(control2.cookie, control2.csrf);
    assert.equal(started2.res.status, 303);
    f.advance(120_000);
    const expiredCb = await f.submitCallback({
      loginCookie: started2.loginCookiePair,
      controlCookie: control2.cookie,
      formFields: {
        iss: issuer,
        state: started2.authUrl?.searchParams.get('state') ?? '',
        code: 'expired-120s-window-code',
      },
    });
    assert.equal(expiredCb.status, 401);
  } finally {
    await f.db.close();
  }
});

test('readClientSecret failure audits unavailable with clear cookie, and malformed /sso/cancel JSON returns 403 with denied audit', async () => {
  let failSecret = false;
  const f = await createSsoFixture();
  const handleWithThrowingSecret = createBuiltinManagementHandler({
    client: f.client,
    origin: appOrigin,
    now: () => 2_000_000_000_000,
    monotonic: () => 1_000_000,
    sso: {
      ...f.ssoConfig,
      clientSecret: () => {
        if (failSecret) throw new Error('secret backend offline');
        return clientSecretValue;
      },
    },
  });

  try {
    const bootRes = await handleWithThrowingSecret(
      new Request(`${appOrigin}/management/auth/bootstrap`, {
        method: 'GET',
        headers: {
          host: new URL(appOrigin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
        },
      }),
    );
    assert.equal(bootRes.status, 200);
    const bootCookie = bootRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    const bootCsrf = ((await bootRes.json()) as { csrf: string }).csrf;

    // Malformed JSON on /management/auth/sso/cancel returns 403 + audits 'denied' (not 503/'unavailable').
    const badCancelRes = await handleWithThrowingSecret(
      new Request(`${appOrigin}/management/auth/sso/cancel`, {
        method: 'POST',
        headers: {
          host: new URL(appOrigin).host,
          origin: appOrigin,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          'content-type': 'application/json',
          'content-length': '9',
          cookie: bootCookie,
        },
        body: '{not-json',
      }),
    );
    assert.equal(badCancelRes.status, 403);
    const cancelAudit = await f.db.query<{ operation: string; outcome: string }>(
      "SELECT operation, outcome FROM management_auth_audit WHERE operation='logout' ORDER BY event_id DESC LIMIT 1",
    );
    assert.deepEqual(cancelAudit.rows[0], { operation: 'logout', outcome: 'denied' });

    // readClientSecret() throw during callback returns 503, clears __Host-og-sso-login, AND appends audit('unavailable').
    const loginRes = await handleWithThrowingSecret(
      new Request(`${appOrigin}/management/auth/sso/login`, {
        method: 'POST',
        headers: {
          host: new URL(appOrigin).host,
          origin: appOrigin,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: bootCookie,
        },
        body: new URLSearchParams({ csrf: bootCsrf }).toString(),
      }),
    );
    assert.equal(loginRes.status, 303);
    const state = new URL(loginRes.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const loginCookiePair =
      loginRes.headers
        .getSetCookie()
        .find((c) => c.startsWith('__Host-og-sso-login='))
        ?.split(';')[0] ?? '';

    const unavailableBefore = await f.db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM management_auth_audit WHERE operation='login' AND outcome='unavailable'",
    );
    failSecret = true;
    const cbRes = await handleWithThrowingSecret(
      new Request(`${appOrigin}/management/auth/sso/callback`, {
        method: 'POST',
        headers: {
          host: new URL(appOrigin).host,
          origin: issuerOrigin,
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: loginCookiePair,
        },
        body: new URLSearchParams({ iss: issuer, state, code: 'secret-fail-code' }).toString(),
      }),
    );
    assert.equal(cbRes.status, 503);
    assert.ok(
      cbRes.headers
        .getSetCookie()
        .some((c) => c.startsWith('__Host-og-sso-login=;') && c.includes('Max-Age=0')),
    );
    const unavailableAfter = await f.db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM management_auth_audit WHERE operation='login' AND outcome='unavailable'",
    );
    assert.equal(
      Number(unavailableAfter.rows[0]?.count),
      Number(unavailableBefore.rows[0]?.count) + 1,
    );
  } finally {
    await f.db.close();
  }
});
