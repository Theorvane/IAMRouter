/** Explicit disposable native-browser regression; never connect to a real service/store. */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { type Server, request as upstreamRequest } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import { CompactSign, exportJWK, generateKeyPair, type JWTHeaderParameters } from 'jose';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import type { MigrationTransaction } from '../src/storage/postgres-migrations.ts';

async function until<T>(read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await read();
    if (accept(value)) return value;
    await delay(50);
  }
  throw new Error('Native browser condition timed out');
}

class Cdp {
  private id = 0;
  private pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private socket: WebSocket;
  readonly consoleErrors: string[] = [];
  readonly pageExceptions: string[] = [];
  allowExpected404 = false;

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', (event) => {
      const data = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: Record<string, unknown>;
        error?: unknown;
      };
      if (data.id === undefined) {
        if (data.method === 'Runtime.consoleAPICalled') {
          const type = String(data.params?.type ?? '');
          if (type === 'error') {
            const args = Array.isArray(data.params?.args) ? data.params.args : [];
            const text = args
              .map((arg) => {
                const row = arg as { value?: unknown; description?: string };
                return row.description ?? String(row.value ?? '');
              })
              .join(' ');
            this.consoleErrors.push(text);
          }
        } else if (data.method === 'Runtime.exceptionThrown') {
          const details = data.params?.exceptionDetails as { text?: string } | undefined;
          this.pageExceptions.push(details?.text ?? 'Uncaught exception');
        } else if (data.method === 'Log.entryAdded') {
          const entry = data.params?.entry as { level?: string; text?: string } | undefined;
          if (entry?.level === 'error') {
            const text = entry.text ?? 'Browser log error';
            // Expected unauthenticated 401/403 API checks (and explicit negative 404 probes) produce resource logs in Chrome.
            const ignored =
              text.includes('status of 401') ||
              text.includes('status of 403') ||
              (this.allowExpected404 && text.includes('status of 404'));
            if (!ignored) this.consoleErrors.push(text);
          }
        }
        return;
      }
      const callback = this.pending.get(data.id);
      if (!callback) return;
      clearTimeout(callback.timer);
      this.pending.delete(data.id);
      if (data.error) callback.reject(new Error('CDP command failed'));
      else callback.resolve(data.result ?? {});
    });
  }

  static async connect(url: string) {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error('CDP connection timeout'));
      }, 15000);
      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('CDP connection unavailable'));
        },
        { once: true },
      );
    });
    return new Cdp(socket);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP command timeout'));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression: string): Promise<unknown> {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error('Native browser evaluation failed');
    return (result.result as { value?: unknown } | undefined)?.value;
  }

  async screenshot(path: string): Promise<void> {
    const result = await this.send('Page.captureScreenshot', { format: 'png' });
    const data = result.data;
    assert.equal(typeof data, 'string', 'Screenshot capture must return base64 PNG data');
    await writeFile(path, Buffer.from(data as string, 'base64'));
  }

  close() {
    for (const callback of this.pending.values()) {
      clearTimeout(callback.timer);
      callback.reject(new Error('CDP closed'));
    }
    this.pending.clear();
    this.socket.close();
  }
}

interface ObservedRequest {
  readonly path: string;
  readonly destination: string | undefined;
  readonly status: number;
  readonly exactOrigin: boolean;
  readonly origin: string | undefined;
}

async function migratePGlite(db: PGlite) {
  for (const file of [
    '004_iam_snapshots.sql',
    '005_model_catalog.sql',
    '006_optional_managed_jev.sql',
    '010_model_discovery_metadata.sql',
    '011_sso_identity_bindings.sql',
    '018_builtin_management.sql',
  ])
    await db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
}

async function launchTlsStack(
  cert: Buffer,
  key: Buffer,
  createHandler: (origin: string) => ReturnType<typeof createBuiltinManagementHandler>,
  ssoIssuerOrigin?: string,
) {
  let upstreamPort = 0;
  let origin = '';
  const observed: ObservedRequest[] = [];
  const tls = createTlsServer({ key, cert });
  tls.on('request', (incoming, outgoing) => {
    const upstream = upstreamRequest(
      {
        hostname: '127.0.0.1',
        port: upstreamPort,
        path: incoming.url,
        method: incoming.method,
        headers: incoming.headers,
      },
      (response) => {
        if (incoming.url?.startsWith('/management'))
          observed.push({
            path: incoming.url,
            destination: incoming.headers['sec-fetch-dest'] as string | undefined,
            status: response.statusCode ?? 0,
            exactOrigin: incoming.headers.origin === origin,
            origin: incoming.headers.origin as string | undefined,
          });
        outgoing.writeHead(response.statusCode ?? 503, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on('error', () => {
      outgoing.writeHead(503);
      outgoing.end();
    });
    incoming.pipe(upstream);
  });
  tls.listen(0, '127.0.0.1');
  await once(tls, 'listening');
  const address = tls.address();
  assert.ok(address && typeof address === 'object');
  origin = `https://127.0.0.1:${address.port}`;

  const handle = createHandler(origin);
  const browserOptions = ssoIssuerOrigin ? { ssoIssuerOrigin } : undefined;
  const application: Server = createBuiltinManagementServer(
    origin,
    async (request) =>
      managementBrowserResponse(request, origin, browserOptions) ?? (await handle(request)),
    handle.canCommit,
  );
  application.listen(0, '127.0.0.1');
  await once(application, 'listening');
  const bound = application.address();
  assert.ok(bound && typeof bound === 'object');
  upstreamPort = bound.port;

  return {
    origin,
    observed,
    close: async () => {
      for (const server of [application, tls])
        if (server.listening) {
          server.closeAllConnections();
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          );
        }
    },
  };
}

const executable = process.env.CHROMIUM_PATH;
if (!executable) throw new Error('Set CHROMIUM_PATH to a local native Chromium executable');
const screenshotDir = process.env.SCREENSHOT_DIR;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
const ssoScreenshotDir = process.env.SSO_SCREENSHOT_DIR ?? screenshotDir;
if (ssoScreenshotDir) await mkdir(ssoScreenshotDir, { recursive: true });

const directory = await mkdtemp(join(tmpdir(), 'og-builtin-native-'));
const defaultDb = new PGlite();
const bootstrapDb = new PGlite();
const ssoDb = new PGlite();
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let defaultStack: Awaited<ReturnType<typeof launchTlsStack>> | undefined;
let bootstrapStack: Awaited<ReturnType<typeof launchTlsStack>> | undefined;
let ssoStack: Awaited<ReturnType<typeof launchTlsStack>> | undefined;
const issuerTls = createTlsServer();

try {
  const certPath = join(directory, 'synthetic-cert.pem');
  const keyPath = join(directory, 'synthetic-key.pem');
  const generated = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-sha256',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      keyPath,
      '-out',
      certPath,
    ],
    { stdio: 'ignore' },
  );
  assert.equal(generated.status, 0, 'Disposable loopback certificate generation must succeed');
  const cert = await readFile(certPath);
  const key = await readFile(keyPath);

  // Stack 1: Default disabled-by-default mode (100% identical to #1130)
  await migratePGlite(defaultDb);
  await defaultDb.exec("INSERT INTO iam_principals VALUES ('synthetic-native-human','human',true)");
  const defaultClient = {
    query: (sql: string, params: readonly unknown[]) => defaultDb.query(sql, [...params]),
  };
  const defaultPassword = 'synthetic native browser password';
  await createBuiltinManagementStore(defaultClient).enroll(
    'synthetic.native',
    'synthetic-native-human',
    await hashManagementPassword(defaultPassword),
    'native-fixture',
  );
  defaultStack = await launchTlsStack(cert, key, (origin) =>
    createBuiltinManagementHandler({ client: defaultClient, origin }),
  );

  // Stack 2: Temporary enabled 0-account bootstrap mode (THE-180)
  await migratePGlite(bootstrapDb);
  const bootstrapClient = {
    query: (sql: string, params: readonly unknown[]) => bootstrapDb.query(sql, [...params]),
  };
  const bootstrapToken = 'synthetic-chrome-bootstrap-token-32-bytes-minimum-01';
  const openBootstrapConnection = (): PostgresConnection => ({
    query: (sql, params) => bootstrapDb.query(sql, [...params]),
    transaction: <T>(callback: (tx: MigrationTransaction) => Promise<T>) =>
      bootstrapDb.transaction((tx) =>
        callback({
          query: (sql: string, params: readonly unknown[] = []) => tx.query(sql, [...params]),
          exec: (sql: string) => tx.query(sql),
        }),
      ),
    close: async () => {},
  });
  bootstrapStack = await launchTlsStack(cert, key, (origin) =>
    createBuiltinManagementHandler({
      client: bootstrapClient,
      origin,
      bootstrapSignup: {
        tokenSha256: createHash('sha256').update(bootstrapToken, 'utf8').digest(),
        openBootstrapConnection,
      },
    }),
  );

  // Stack 3: Phase 2 Configured OIDC/PKCE/form_post SSO mode (THE-178)
  await migratePGlite(ssoDb);
  await ssoDb.exec("INSERT INTO iam_principals VALUES ('synthetic-sso-human','human',true)");
  const ssoClient = {
    query: (sql: string, params: readonly unknown[]) => ssoDb.query(sql, [...params]),
  };
  const { privateKey: ssoPrivateKey, publicKey: ssoPublicKey } = await generateKeyPair('RS256', {
    extractable: true,
    modulusLength: 2048,
  });
  const exportedSsoKey = await exportJWK(ssoPublicKey);
  assert.equal(exportedSsoKey.kty, 'RSA');
  assert.ok(typeof exportedSsoKey.n === 'string' && typeof exportedSsoKey.e === 'string');
  const ssoJwks = {
    keys: [
      {
        kty: 'RSA',
        kid: 'synthetic-sso-key-1',
        n: exportedSsoKey.n,
        e: exportedSsoKey.e,
        alg: 'RS256',
        use: 'sig',
        key_ops: ['verify'],
      },
    ],
  };
  const ssoClientId = 'iamrouter-native-sso-client';
  const ssoClientSecret = 'synthetic-native-sso-client-secret';
  const ssoAudience = 'urn:iamrouter:management';
  const ssoSubject = 'synthetic-native-sso-sub';
  const issuedCodes = new Map<
    string,
    { nonce: string; challenge: string; redirectUri: string; authTime: number }
  >();

  let issuerOrigin = '';
  let ssoIssuer = '';
  issuerTls.setSecureContext({ key, cert });
  issuerTls.on('request', (incoming, outgoing) => {
    const reqUrl = new URL(incoming.url ?? '/', issuerOrigin);
    if (
      incoming.method === 'GET' &&
      reqUrl.pathname === '/realms/synthetic/protocol/openid-connect/auth'
    ) {
      const state = reqUrl.searchParams.get('state') ?? '';
      const nonce = reqUrl.searchParams.get('nonce') ?? '';
      const challenge = reqUrl.searchParams.get('code_challenge') ?? '';
      const redirectUri = reqUrl.searchParams.get('redirect_uri') ?? '';
      assert.equal(reqUrl.searchParams.get('response_type'), 'code');
      assert.equal(reqUrl.searchParams.get('response_mode'), 'form_post');
      assert.equal(reqUrl.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(reqUrl.searchParams.get('client_id'), ssoClientId);
      const code = `synthetic-code-${issuedCodes.size + 1}`;
      issuedCodes.set(code, {
        nonce,
        challenge,
        redirectUri,
        authTime: Math.floor(Date.now() / 1000),
      });
      const esc = (v: string) =>
        v.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
      const formPostHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Synthetic OIDC Issuer</title></head><body><form id="oidc-form-post" method="post" action="${esc(redirectUri)}"><input type="hidden" name="iss" value="${esc(ssoIssuer)}"><input type="hidden" name="state" value="${esc(state)}"><input type="hidden" name="code" value="${esc(code)}"><noscript><button type="submit">Continue</button></noscript></form><script>document.getElementById('oidc-form-post').submit();</script></body></html>`;
      outgoing.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      outgoing.end(formPostHtml);
      return;
    }
    if (
      incoming.method === 'POST' &&
      reqUrl.pathname === '/realms/synthetic/protocol/openid-connect/token'
    ) {
      const chunks: Buffer[] = [];
      incoming.on('data', (c) => chunks.push(Buffer.from(c)));
      incoming.on('end', async () => {
        try {
          const expectedAuth = `Basic ${Buffer.from(`${encodeURIComponent(ssoClientId)}:${encodeURIComponent(ssoClientSecret)}`).toString('base64')}`;
          assert.equal(incoming.headers.authorization, expectedAuth);
          const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
          const code = form.get('code') ?? '';
          const verifier = form.get('code_verifier') ?? '';
          const grant = issuedCodes.get(code);
          assert.ok(grant, 'Authorization code must exist');
          issuedCodes.delete(code);
          assert.equal(form.get('redirect_uri'), grant.redirectUri);
          assert.equal(
            createHash('sha256').update(verifier).digest('base64url'),
            grant.challenge,
            'PKCE S256 verifier must match challenge',
          );
          const nowSec = Math.floor(Date.now() / 1000);
          const sign = (payload: Record<string, unknown>, header: JWTHeaderParameters) =>
            new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
              .setProtectedHeader(header)
              .sign(ssoPrivateKey);
          const accessToken = await sign(
            {
              iss: ssoIssuer,
              sub: ssoSubject,
              aud: ssoAudience,
              iat: nowSec,
              exp: nowSec + 240,
              client_id: ssoClientId,
              jti: `native-jti-${nowSec}`,
              auth_time: grant.authTime,
            },
            { alg: 'RS256', typ: 'at+jwt', kid: 'synthetic-sso-key-1' },
          );
          const atHash = createHash('sha256')
            .update(accessToken)
            .digest()
            .subarray(0, 16)
            .toString('base64url');
          const idToken = await sign(
            {
              iss: ssoIssuer,
              sub: ssoSubject,
              aud: ssoClientId,
              azp: ssoClientId,
              iat: nowSec,
              exp: nowSec + 240,
              auth_time: grant.authTime,
              nonce: grant.nonce,
              at_hash: atHash,
            },
            { alg: 'RS256', typ: 'JWT', kid: 'synthetic-sso-key-1' },
          );
          outgoing.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          outgoing.end(
            JSON.stringify({
              token_type: 'Bearer',
              access_token: accessToken,
              id_token: idToken,
              refresh_token: 'synthetic-refresh-token-discarded',
            }),
          );
        } catch {
          outgoing.writeHead(400, { 'content-type': 'application/json' });
          outgoing.end('{"error":"invalid_grant"}');
        }
      });
      return;
    }
    outgoing.writeHead(404);
    outgoing.end();
  });
  issuerTls.listen(0, '127.0.0.1');
  await once(issuerTls, 'listening');
  const issuerAddr = issuerTls.address();
  assert.ok(issuerAddr && typeof issuerAddr === 'object');
  issuerOrigin = `https://127.0.0.1:${issuerAddr.port}`;
  ssoIssuer = `${issuerOrigin}/realms/synthetic`;

  await ssoDb.exec(`
    INSERT INTO iam_sso_identity_bindings(issuer, subject, principal_id)
      VALUES ('${ssoIssuer}', '${ssoSubject}', 'synthetic-sso-human');
    INSERT INTO catalog_models(alias, created_at_seconds, enabled) VALUES ('synthetic-sso-chat', 2, true);
    INSERT INTO catalog_routes(route_id, alias, kind, version, candidates)
      VALUES ('synthetic-sso-route', 'synthetic-sso-chat', 'managed', 'v1', '[{"id":"sso-c1","kind":"managed","upstreamModelId":"private-upstream","providerId":"openai"}]');
    UPDATE catalog_models SET active_route_id = 'synthetic-sso-route' WHERE alias = 'synthetic-sso-chat';
    INSERT INTO iam_policies VALUES ('synthetic-sso-allow', 'v1', '[{"effect":"Allow","actions":["llm:InvokeModel","llm:UseProvider"],"resources":["model:synthetic-sso-chat","provider:openai"]}]');
    INSERT INTO iam_principal_policies VALUES ('synthetic-sso-human', 'synthetic-sso-allow');
  `);

  ssoStack = await launchTlsStack(
    cert,
    key,
    (origin) =>
      createBuiltinManagementHandler({
        client: ssoClient,
        origin,
        sso: {
          issuer: ssoIssuer,
          authorizationEndpoint: `${ssoIssuer}/protocol/openid-connect/auth`,
          tokenEndpoint: `${ssoIssuer}/protocol/openid-connect/token`,
          clientId: ssoClientId,
          clientSecret: () => ssoClientSecret,
          audience: ssoAudience,
          jwks: ssoJwks,
          displayLabel: 'Synthetic Corporate IdP',
          tls: {
            ca: cert,
            pinnedAddress: { address: '127.0.0.1', family: 4 },
          },
        },
      }),
    issuerOrigin,
  );

  browser = spawn(
    executable,
    [
      '--headless=new',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--ignore-certificate-errors',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${directory}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  let failed = false;
  browser.once('error', () => {
    failed = true;
  });
  const portText = await until(
    async () => {
      if (failed || browser?.exitCode !== null || browser?.signalCode !== null)
        throw new Error('Native browser launch failed');
      return readFile(join(directory, 'DevToolsActivePort'), 'utf8').catch(() => '');
    },
    (value) => value.includes('\n'),
  );
  const debugPort = Number(portText.split('\n')[0]);
  assert.ok(Number.isInteger(debugPort) && debugPort > 0);
  const version = (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()) as {
    Browser: string;
  };
  const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as {
    type: string;
    webSocketDebuggerUrl: string;
  }[];
  const target = targets.find((value) => value.type === 'page');
  assert.ok(target);
  cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__ogCspViolations = [];
      document.addEventListener('securitypolicyviolation', (event) => {
        window.__ogCspViolations.push({
          violatedDirective: event.violatedDirective,
          effectiveDirective: event.effectiveDirective,
          blockedURI: event.blockedURI,
        });
      });
    `,
  });

  const active = cdp;
  const waitCondition = (expr: string) =>
    until(
      async () => Boolean(await active.evaluate(expr)),
      (value) => value === true,
    );

  // =========================================================================
  // PART 1: Default disabled mode verification (100% identical to #1130)
  // =========================================================================
  await cdp.send('Page.navigate', { url: `${defaultStack.origin}/management` });
  await waitCondition(
    "document.querySelector('#login-view') && !document.querySelector('#login-view').classList.contains('is-hidden') && document.querySelector('#auth-tabs')?.getAttribute('data-active') === 'standard' && document.querySelector('#sso-status-badge')?.textContent === 'Not configured'",
  );
  await until(
    async () =>
      defaultStack?.observed.some(
        (r) => r.path === '/management/auth/bootstrap' && r.status === 200,
      ) ?? false,
    (ok) => ok,
  );
  await delay(500);

  // Bootstrap signup UI must be completely hidden when disabled by default
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#bootstrap-banner').classList.contains('is-hidden')",
    ),
    true,
  );
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#bootstrap-signup-form').classList.contains('is-hidden')",
    ),
    true,
  );
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#standard-login-form').classList.contains('is-hidden')",
    ),
    false,
  );

  // POST /management/auth/signup fails closed with 404 when disabled
  cdp.allowExpected404 = true;
  assert.equal(
    await cdp.evaluate(
      "fetch('/management/auth/signup',{method:'POST',mode:'same-origin',credentials:'same-origin',headers:{'x-iamrouter-management':'1',accept:'application/json','content-type':'application/json'},body:JSON.stringify({account:'owner.nope',password:'synthetic disabled password',bootstrapToken:'synthetic-token-0123456789012345678901',csrf:'x'})}).then(r=>r.status)",
    ),
    404,
  );
  cdp.allowExpected404 = false;

  // Verify Standard login -> session -> models -> SSO seam 403 -> logout in default mode
  await cdp.evaluate("document.querySelector('#tab-sso').click()");
  await waitCondition(
    "document.querySelector('#auth-tabs').getAttribute('data-active') === 'sso' && !document.querySelector('#panel-sso').classList.contains('is-hidden')",
  );
  assert.equal(await cdp.evaluate("document.querySelector('#sso-continue-btn').disabled"), true);
  await cdp.evaluate("document.querySelector('#tab-standard').click()");
  await waitCondition(
    "document.querySelector('#auth-tabs').getAttribute('data-active') === 'standard'",
  );
  await cdp.evaluate(
    `document.querySelector('#account-input').value='synthetic.native';document.querySelector('#password-input').value=${JSON.stringify(defaultPassword)};document.querySelector('#signin-btn').click()`,
  );
  await waitCondition(
    "!document.querySelector('#session-view').classList.contains('is-hidden') && document.querySelector('#principal-name').textContent === 'synthetic-native-human'",
  );
  for (const ssoPath of [
    '/management/auth/sso/login',
    '/management/auth/sso/callback',
    '/management/auth/sso/cancel',
  ]) {
    assert.equal(
      await cdp.evaluate(
        `fetch(${JSON.stringify(ssoPath)},{mode:'same-origin',credentials:'same-origin',headers:{'x-iamrouter-management':'1',accept:'application/json'}}).then(r=>r.status)`,
      ),
      403,
    );
  }
  await cdp.evaluate("document.querySelector('#signout-btn').click()");
  await waitCondition(
    "document.querySelector('#session-view').classList.contains('is-hidden') && !document.querySelector('#login-view').classList.contains('is-hidden')",
  );
  const defaultCspViolations = (await cdp.evaluate('window.__ogCspViolations')) as unknown[];
  assert.deepEqual(defaultCspViolations, [], 'Zero CSP violations allowed in default mode');

  // =========================================================================
  // PART 2: Temporary enabled 0-account bootstrap mode (THE-180)
  // =========================================================================
  await cdp.send('Page.navigate', { url: `${bootstrapStack.origin}/management` });
  await waitCondition(
    "document.querySelector('#login-view') && !document.querySelector('#login-view').classList.contains('is-hidden') && !document.querySelector('#bootstrap-banner').classList.contains('is-hidden')",
  );
  await delay(700);
  assert.equal(
    await cdp.evaluate("document.querySelector('#open-signup-btn').textContent.trim()"),
    'Initial Owner Setup',
  );
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#bootstrap-signup-form').classList.contains('is-hidden')",
    ),
    true,
  );
  if (screenshotDir) {
    await cdp.screenshot(join(screenshotDir, '01-bootstrap-enabled-toggle.png'));
  }

  // Open the one-time setup form
  await cdp.evaluate("document.querySelector('#open-signup-btn').click()");
  await waitCondition(
    "!document.querySelector('#bootstrap-signup-form').classList.contains('is-hidden') && document.querySelector('#standard-login-form').classList.contains('is-hidden')",
  );
  await delay(300);

  // Verify password visibility toggles work
  assert.equal(
    await cdp.evaluate("document.querySelector('#signup-password-input').type"),
    'password',
  );
  await cdp.evaluate("document.querySelector('#signup-pw-toggle').click()");
  assert.equal(await cdp.evaluate("document.querySelector('#signup-password-input').type"), 'text');
  await cdp.evaluate("document.querySelector('#signup-pw-toggle').click()");
  assert.equal(
    await cdp.evaluate("document.querySelector('#signup-password-input').type"),
    'password',
  );

  if (screenshotDir) {
    await cdp.screenshot(join(screenshotDir, '02-bootstrap-signup-form.png'));
  }

  // Submit wrong token first and confirm error feedback + sensitive inputs cleared in finally
  const ownerPassword = 'synthetic owner bootstrap password 2026';
  await cdp.evaluate(`
    document.querySelector('#signup-account-input').value = 'owner.bootstrap';
    document.querySelector('#signup-password-input').value = ${JSON.stringify(ownerPassword)};
    document.querySelector('#signup-confirm-input').value = ${JSON.stringify(ownerPassword)};
    document.querySelector('#signup-token-input').value = 'wrong-synthetic-bootstrap-token-value-123456';
    document.querySelector('#signup-submit-btn').click();
  `);
  await waitCondition(
    "!document.querySelector('#signup-status').classList.contains('is-empty') && document.querySelector('#signup-status').textContent.includes('Initial owner setup failed')",
  );
  assert.equal(await cdp.evaluate("document.querySelector('#signup-password-input').value"), '');
  assert.equal(await cdp.evaluate("document.querySelector('#signup-confirm-input').value"), '');
  assert.equal(await cdp.evaluate("document.querySelector('#signup-token-input').value"), '');

  // Submit valid first-owner signup
  await cdp.evaluate(`
    document.querySelector('#signup-account-input').value = 'owner.bootstrap';
    document.querySelector('#signup-password-input').value = ${JSON.stringify(ownerPassword)};
    document.querySelector('#signup-confirm-input').value = ${JSON.stringify(ownerPassword)};
    document.querySelector('#signup-token-input').value = ${JSON.stringify(bootstrapToken)};
    document.querySelector('#signup-submit-btn').click();
  `);
  await waitCondition(
    "document.querySelector('#bootstrap-signup-form').classList.contains('is-hidden') && document.querySelector('#bootstrap-banner').classList.contains('is-hidden') && !document.querySelector('#standard-login-form').classList.contains('is-hidden') && document.querySelector('#standard-status').textContent.includes('Bootstrap signup is now disabled')",
  );
  await delay(300);

  // Account prefilled, password empty, signup permanently disabled
  assert.equal(
    await cdp.evaluate("document.querySelector('#account-input').value"),
    'owner.bootstrap',
  );
  assert.equal(await cdp.evaluate("document.querySelector('#password-input').value"), '');
  assert.equal(
    await cdp.evaluate(
      "fetch('/management/auth/bootstrap',{mode:'same-origin',credentials:'same-origin',headers:{'x-iamrouter-management':'1',accept:'application/json'}}).then(r=>r.json()).then(d=>d.signup.enabled)",
    ),
    false,
  );
  assert.equal(
    await cdp.evaluate(
      "fetch('/management/auth/signup',{method:'POST',mode:'same-origin',credentials:'same-origin',headers:{'x-iamrouter-management':'1',accept:'application/json','content-type':'application/json'},body:JSON.stringify({account:'owner.second',password:'another synthetic password 123',bootstrapToken:'synthetic-token-0123456789012345678901',csrf:'x'})}).then(r=>r.status)",
    ),
    403,
  );

  if (screenshotDir) {
    await cdp.screenshot(join(screenshotDir, '03-post-signup-disabled-login.png'));
  }

  // Grant a permitted model for the newly enrolled owner and sign in via Standard login
  await bootstrapDb.exec(`
    INSERT INTO catalog_models(alias, created_at_seconds, enabled) VALUES ('synthetic-owner-chat', 1, true);
    INSERT INTO catalog_routes(route_id, alias, kind, version, candidates)
      VALUES ('synthetic-owner-route', 'synthetic-owner-chat', 'managed', 'v1', '[{"id":"synthetic-candidate","kind":"managed","upstreamModelId":"private-upstream","providerId":"openai"}]');
    UPDATE catalog_models SET active_route_id = 'synthetic-owner-route' WHERE alias = 'synthetic-owner-chat';
    INSERT INTO iam_policies VALUES ('synthetic-owner-allow', 'v1', '[{"effect":"Allow","actions":["llm:InvokeModel","llm:UseProvider"],"resources":["model:*","provider:*"]}]');
    INSERT INTO iam_principal_policies VALUES ('human:owner.bootstrap', 'synthetic-owner-allow');
  `);

  await cdp.evaluate(`
    document.querySelector('#password-input').value = ${JSON.stringify(ownerPassword)};
    document.querySelector('#signin-btn').click();
  `);
  await waitCondition(
    "!document.querySelector('#session-view').classList.contains('is-hidden') && document.querySelector('#principal-name').textContent === 'human:owner.bootstrap'",
  );
  // Overview is now the default landing page. Verify the same enrolled model
  // through the authenticated catalog boundary instead of assuming a Models landing.
  assert.equal(
    await cdp.evaluate(
      `fetch('/management/v1/models',{mode:'same-origin',credentials:'same-origin',headers:{'x-iamrouter-management':'1',accept:'application/json'}}).then(r=>r.json()).then(body=>body.data.some(model=>model.id==='synthetic-owner-chat'))`,
    ),
    true,
  );
  await delay(500);
  // Unified dashboard: ten sections (Account in #1174, Playground in #1180, Settings in #1181); runtimes without usage/routing/provider custody ports state that honestly.
  assert.equal(await cdp.evaluate("document.querySelectorAll('.console-nav-btn').length"), 10);
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#console-content').textContent.includes('Provider accounts are not available.')",
    ),
    true,
  );
  // Navigate to Providers & Keys in real Chrome and verify honest unwired custody state + hash preservation.
  await cdp.evaluate('document.querySelector(\'.console-nav-btn[data-view="providers"]\').click()');
  await waitCondition(
    "document.querySelector('#console-content').textContent.includes('Encrypted credential custody is not wired')",
  );
  assert.equal(await cdp.evaluate('window.location.hash'), '#providers');
  assert.equal(await cdp.evaluate('window.location.pathname'), '/management');

  if (screenshotDir) {
    await cdp.screenshot(join(screenshotDir, '04-signed-in-owner-session.png'));
  }

  // Sign out and confirm bootstrap UI remains permanently hidden
  await cdp.evaluate("document.querySelector('#signout-btn').click()");
  await waitCondition(
    "document.querySelector('#session-view').classList.contains('is-hidden') && !document.querySelector('#login-view').classList.contains('is-hidden')",
  );
  await delay(250);
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#bootstrap-banner').classList.contains('is-hidden')",
    ),
    true,
  );
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#bootstrap-signup-form').classList.contains('is-hidden')",
    ),
    true,
  );

  const bootstrapCspViolations = (await cdp.evaluate('window.__ogCspViolations')) as unknown[];
  assert.deepEqual(bootstrapCspViolations, [], 'Zero CSP violations allowed in bootstrap mode');

  // Verify static CSS/JS provenance and native fetch destinations across bootstrap flow
  const cssReqs = bootstrapStack.observed.filter((v) => v.path === '/management.css');
  assert.ok(
    cssReqs.length > 0 && cssReqs.every((v) => v.destination === 'style' && v.status === 200),
  );
  const jsReqs = bootstrapStack.observed.filter((v) => v.path === '/management.js');
  assert.ok(
    jsReqs.length > 0 && jsReqs.every((v) => v.destination === 'script' && v.status === 200),
  );
  const signupReqs = bootstrapStack.observed.filter((v) => v.path === '/management/auth/signup');
  assert.ok(signupReqs.some((v) => v.status === 201 && v.exactOrigin && v.destination === 'empty'));
  assert.ok(signupReqs.some((v) => v.status === 401 && v.exactOrigin && v.destination === 'empty'));
  assert.ok(signupReqs.some((v) => v.status === 403 && v.exactOrigin && v.destination === 'empty'));

  // =========================================================================
  // PART 3: Phase 2 Configured OIDC/PKCE/form_post SSO mode (THE-178)
  // =========================================================================
  await cdp.send('Page.navigate', { url: `${ssoStack.origin}/management` });
  await waitCondition(
    "document.querySelector('#login-view') && !document.querySelector('#login-view').classList.contains('is-hidden') && document.querySelector('#sso-status-badge')?.textContent.trim().includes('Configured') && document.querySelector('#sso-csrf-input')?.value.length > 0",
  );
  await cdp.evaluate("document.querySelector('#tab-sso').click()");
  await waitCondition(
    "document.querySelector('#auth-tabs').getAttribute('data-active') === 'sso' && !document.querySelector('#panel-sso').classList.contains('is-hidden')",
  );
  await delay(600);
  assert.equal(
    await cdp.evaluate("document.querySelector('#sso-tab-dot').classList.contains('is-ready')"),
    true,
  );
  assert.equal(
    await cdp.evaluate(
      "document.querySelector('#sso-status-badge').classList.contains('badge-pass')",
    ),
    true,
  );
  assert.equal(
    await cdp.evaluate("document.querySelector('#sso-provider-title').textContent.trim()"),
    'Synthetic Corporate IdP',
  );
  assert.equal(
    await cdp.evaluate("document.querySelector('#sso-provider-sub').textContent.trim()"),
    'Status: Ready',
  );
  assert.equal(
    await cdp.evaluate("document.querySelector('#sso-state-label').textContent.trim()"),
    'STATE: READY',
  );
  assert.equal(await cdp.evaluate("document.querySelector('#sso-continue-btn').disabled"), false);
  assert.equal(
    await cdp.evaluate("document.querySelector('#sso-continue-btn').textContent.trim()"),
    'Continue with SSO',
  );

  if (ssoScreenshotDir) {
    await cdp.screenshot(join(ssoScreenshotDir, '01-sso-configured-ready.png'));
  }

  // Simulate a stale/expired cached CSRF (>5 min page-idle) before clicking Continue with SSO:
  // panelSso submit must refresh /management/auth/bootstrap first and complete native form POST -> 303 -> callback -> AUTH: SSO.
  const bootstrapCountBeforeClick = ssoStack.observed.filter(
    (r) => r.path === '/management/auth/bootstrap' && r.status === 200,
  ).length;
  await cdp.evaluate(
    "document.querySelector('#sso-csrf-input').value = 'stale-expired-csrf-sentinel'",
  );
  await cdp.evaluate("document.querySelector('#sso-continue-btn').click()");
  await waitCondition(
    `location.origin === ${JSON.stringify(ssoStack.origin)} && document.querySelector('#session-view') && !document.querySelector('#session-view').classList.contains('is-hidden') && document.querySelector('#principal-name')?.textContent.trim() === 'synthetic-sso-human' && document.querySelector('#principal-method')?.textContent.trim() === 'AUTH: SSO'`,
  );
  assert.ok(
    ssoStack.observed.filter((r) => r.path === '/management/auth/bootstrap' && r.status === 200)
      .length > bootstrapCountBeforeClick,
    'SSO submit must refresh /management/auth/bootstrap before native form submission',
  );
  assert.equal(
    await cdp.evaluate(
      `fetch('/management/v1/models',{mode:'same-origin',credentials:'same-origin',headers:{'x-iamrouter-management':'1',accept:'application/json'}}).then(r=>r.json()).then(body=>body.data.some(model=>model.id==='synthetic-sso-chat'))`,
    ),
    true,
  );
  await delay(600);

  if (ssoScreenshotDir) {
    await cdp.screenshot(join(ssoScreenshotDir, '02-sso-signed-in-session.png'));
  }

  // Sign out of SSO session and verify return to signed-out login screen.
  await cdp.evaluate("document.querySelector('#signout-btn').click()");
  await waitCondition(
    "document.querySelector('#session-view').classList.contains('is-hidden') && !document.querySelector('#login-view').classList.contains('is-hidden')",
  );
  assert.equal(
    await cdp.evaluate(
      "fetch('/management/auth/session',{mode:'same-origin',credentials:'same-origin',headers:{'x-iamrouter-management':'1',accept:'application/json'}}).then(r=>r.status)",
    ),
    401,
  );

  const ssoCspViolations = (await cdp.evaluate('window.__ogCspViolations')) as unknown[];
  assert.deepEqual(ssoCspViolations, [], 'Zero CSP violations allowed in configured SSO mode');
  assert.deepEqual(cdp.consoleErrors, [], 'Zero browser console errors allowed');
  assert.deepEqual(cdp.pageExceptions, [], 'Zero uncaught page exceptions allowed');

  assert.ok(
    ssoStack.observed.some(
      (r) =>
        r.path === '/management/auth/sso/login' && r.status === 303 && r.destination === 'document',
    ),
    'Native form POST to /management/auth/sso/login must succeed with 303',
  );
  assert.ok(
    ssoStack.observed.some(
      (r) =>
        r.path === '/management/auth/sso/callback' &&
        r.status === 303 &&
        r.destination === 'document' &&
        r.origin === issuerOrigin,
    ),
    'OIDC form_post callback must carry exact issuer origin and succeed with 303',
  );

  console.log(
    JSON.stringify({
      result: 'PASS',
      browser: version.Browser,
      defaultModeVerified: true,
      bootstrapModeVerified: true,
      ssoModeVerified: true,
      cspViolations: 0,
      consoleErrors: cdp.consoleErrors.length,
      pageExceptions: cdp.pageExceptions.length,
      screenshots: [
        ...(screenshotDir
          ? [
              join(screenshotDir, '01-bootstrap-enabled-toggle.png'),
              join(screenshotDir, '02-bootstrap-signup-form.png'),
              join(screenshotDir, '03-post-signup-disabled-login.png'),
              join(screenshotDir, '04-signed-in-owner-session.png'),
            ]
          : []),
        ...(ssoScreenshotDir
          ? [
              join(ssoScreenshotDir, '01-sso-configured-ready.png'),
              join(ssoScreenshotDir, '02-sso-signed-in-session.png'),
            ]
          : []),
      ],
      scope:
        'isolated synthetic loopback TLS; default disabled mode + temporary 0-account bootstrap mode (#1131) + configured RSA-2048 OIDC/PKCE/form_post SSO mode (THE-178 Phase 2); native Fetch Metadata; zero CSP/console/page errors; no real services or credentials',
    }),
  );
} catch (error) {
  console.log(
    JSON.stringify({
      result: 'FAIL',
      consoleErrors: cdp?.consoleErrors ?? [],
      pageExceptions: cdp?.pageExceptions ?? [],
    }),
  );
  throw error;
} finally {
  cdp?.close();
  if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
    const exited = once(browser, 'exit');
    browser.kill('SIGTERM');
    const timer = setTimeout(() => browser?.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(timer);
  }
  await defaultStack?.close();
  await bootstrapStack?.close();
  await ssoStack?.close();
  if (issuerTls.listening) {
    issuerTls.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      issuerTls.close((error) => (error ? reject(error) : resolve())),
    );
  }
  await defaultDb.close();
  await bootstrapDb.close();
  await ssoDb.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
