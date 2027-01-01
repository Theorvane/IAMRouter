import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { build as esbuild } from 'esbuild';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { runPrivateManagementService as runManagementService } from '../src/gateway/private-management-service.ts';
import { readManagementPassword } from '../src/identity/management-operator-input.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';

test('private socket construction requires an explicit commit guard', () => {
  assert.throws(() =>
    createBuiltinManagementServer(
      'https://management.synthetic.test',
      async () => new Response(),
      undefined as never,
    ),
  );
});

test('socket rechecks response authority immediately before committing private bytes and cookies', async () => {
  const server = createBuiltinManagementServer(
    'https://management.synthetic.test',
    async () =>
      new Response('private synthetic bytes', {
        headers: { 'set-cookie': 'synthetic=never-release' },
      }),
    () => false,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    const result = await new Promise<{ status: number; cookie: unknown; body: string }>(
      (resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: address.port,
            path: '/management/auth/session',
            headers: { host: 'management.synthetic.test' },
          },
          (res) => {
            let body = '';
            res.on('data', (chunk) => {
              body += String(chunk);
            });
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, cookie: res.headers['set-cookie'], body }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      },
    );
    assert.equal(result.status, 503);
    assert.equal(result.cookie, undefined);
    assert.doesNotMatch(result.body, /private synthetic bytes/u);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});

test('new launcher builtin never invokes OIDC and explicit OIDC is Bearer API without fallback', async () => {
  for (const mode of [undefined, 'builtin', 'oidc', 'invalid']) {
    const calls: string[] = [];
    await runManagementService({
      env: { ...(mode === undefined ? {} : { IAMROUTER_MANAGEMENT_AUTH_MODE: mode }) },
      signals: new EventEmitter(),
      report: (x) => {
        calls.push(x);
      },
      exit: (code) => {
        calls.push(`exit:${code}`);
      },
      builtin: async () => {
        calls.push('builtin');
      },
      oidc: async () => {
        calls.push('oidc');
        throw new Error('synthetic unavailable');
      },
    });
    if (mode === undefined || mode === 'builtin') assert.deepEqual(calls, ['builtin']);
    else if (mode === 'oidc')
      assert.deepEqual(calls, [
        'Management authentication: Bearer API',
        'oidc',
        'Management startup unavailable',
        'exit:1',
      ]);
    else assert.deepEqual(calls, ['Management configuration invalid', 'exit:1']);
  }
});

test('actual builtin process starts without issuer/Keycloak and owns clean shutdown', async () => {
  const signals = new EventEmitter();
  const events = new EventEmitter();
  let closed = 0;
  const queries: string[] = [];
  const env: NodeJS.ProcessEnv = {
    IAMROUTER_MANAGEMENT_BOOTSTRAP_MODULE: '/trusted/synthetic-bootstrap.ts',
    IAMROUTER_MANAGEMENT_PORT: '49179',
  };
  Object.defineProperty(env, 'IAMROUTER_SSO_ISSUER', {
    get() {
      throw new Error('Issuer must not be read');
    },
  });
  const client: PostgresConnection = {
    query: async (sql) => {
      queries.push(sql);
      return { rows: [] };
    },
    transaction: async () => {
      throw new Error('No provisioning');
    },
    close: async () => {
      closed++;
    },
  };
  const listening = once(events, 'listening');
  const exits: number[] = [];
  const done = runManagementService({
    env,
    signals,
    report: (message) => {
      if (message === 'Gateway listening') events.emit('listening');
      else events.emit('error', new Error(message));
    },
    exit: (code) => {
      exits.push(code);
    },
    loadModule: async () => ({
      createBuiltinManagementPorts: () => ({
        origin: 'https://management.synthetic.test',
        openConnection: () => client,
      }),
    }),
  });
  await listening;
  signals.emit('SIGTERM');
  await done;
  assert.equal(closed, 1);
  assert.deepEqual(exits, [0]);
  assert.equal(queries.length, 2);
  assert.ok(queries.every((sql) => sql.startsWith('SELECT')));
});

test('actual builtin process rejects malformed bootstrapSignup ports before opening DB or listening', async () => {
  const signals = new EventEmitter();
  const reports: string[] = [];
  const exits: number[] = [];
  let opened = 0;
  await runManagementService({
    env: {
      IAMROUTER_MANAGEMENT_BOOTSTRAP_MODULE: '/trusted/synthetic-bootstrap.ts',
      IAMROUTER_MANAGEMENT_PORT: '49181',
    },
    signals,
    report: (message) => {
      reports.push(message);
    },
    exit: (code) => {
      exits.push(code);
    },
    loadModule: async () => ({
      createBuiltinManagementPorts: () => ({
        origin: 'https://management.synthetic.test',
        openConnection: () => {
          opened++;
          return {
            query: async () => ({ rows: [] }),
            transaction: async () => {
              throw new Error('No provisioning');
            },
            close: async () => {},
          };
        },
        bootstrapSignup: {
          tokenSha256: new Uint8Array(32), // all-zero invalid digest
          openBootstrapConnection: () => {
            throw new Error('Never opened');
          },
        },
      }),
    }),
  });
  assert.equal(opened, 0);
  assert.deepEqual(exits, [1]);
  assert.deepEqual(reports, ['Gateway startup unavailable']);
});

test('missing durable startup schema closes owned connection and external binding opens nothing', async () => {
  let opened = 0,
    closed = 0;
  const ports = {
    origin: 'https://management.synthetic.test',
    host: '127.0.0.1',
    port: 0,
    now: Date.now,
    openConnection: () => {
      opened++;
      return {
        query: async () => {
          throw new Error('synthetic missing schema');
        },
        transaction: async () => {
          throw new Error();
        },
        close: async () => {
          closed++;
        },
      };
    },
  };
  await assert.rejects(
    startBuiltinManagementRuntime(ports),
    /Private management startup unavailable/u,
  );
  assert.equal(opened, 1);
  assert.equal(closed, 1);
  await assert.rejects(startBuiltinManagementRuntime({ ...ports, host: '0.0.0.0' }));
  assert.equal(opened, 1);
  // Malformed bootstrapSignup port fails closed before opening runtime connection
  await assert.rejects(
    startBuiltinManagementRuntime({
      ...ports,
      bootstrapSignup: {
        tokenSha256: new Uint8Array(16),
        openBootstrapConnection: ports.openConnection,
      },
    }),
  );
  assert.equal(opened, 1);
});

test('browser document uses same-origin script and stylesheet with strict CSP, zero inline styles, and zero innerHTML', async () => {
  const origin = 'https://management.synthetic.test';
  const expectedCsp =
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self'";
  const html = managementBrowserResponse(
    new Request(`${origin}/management`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'none',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    origin,
  );
  assert.equal(html?.status, 200);
  assert.equal(html?.headers.get('referrer-policy'), 'strict-origin');
  assert.equal(html?.headers.get('content-security-policy'), expectedCsp);
  assert.equal(html?.headers.get('content-type'), 'text/html; charset=utf-8');
  const htmlSource = (await html?.text()) ?? '';
  assert.match(htmlSource, /<link rel="stylesheet" href="\/management\.css">/u);
  assert.match(htmlSource, /<script src="\/management\.js" defer><\/script>/u);
  assert.doesNotMatch(htmlSource, /\sstyle=/iu);
  assert.doesNotMatch(htmlSource, /<style\b/iu);
  assert.doesNotMatch(
    htmlSource,
    /toggle-sso-config|quick-session-toggle|request-access-link|OIDC_ISSUER_URL|OIDC_CLIENT_ID|gpt-4\.1-mini|claude-3\.7-sonnet|llama-3\.3-70b-instruct|op-admin@internal|https?:\/\//iu,
  );
  assert.match(htmlSource, /id="standard-status-badge"[^>]*>[\s\S]*Enabled/u);
  assert.match(htmlSource, /id="bootstrap-banner"[^>]*class="[^"]*\bis-hidden\b/u);
  assert.match(htmlSource, /id="bootstrap-signup-form"[^>]*class="[^"]*\bis-hidden\b/u);
  assert.match(htmlSource, /placeholder="At least 12 UTF-8 bytes"/u);
  assert.match(htmlSource, /<span class="field-hint">12-1024 UTF-8 bytes<\/span>/u);
  assert.doesNotMatch(htmlSource, /At least 15 UTF-8 bytes|15-1024 UTF-8 bytes/u);
  assert.doesNotMatch(htmlSource, />\s*Passed\s*</u);

  const css = managementBrowserResponse(
    new Request(`${origin}/management.css`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'style',
      },
    }),
    origin,
  );
  assert.equal(css?.status, 200);
  assert.equal(css?.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal(css?.headers.get('cache-control'), 'no-store');
  assert.equal(css?.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(css?.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(css?.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(css?.headers.get('content-security-policy'), expectedCsp);
  const cssSource = (await css?.text()) ?? '';
  // Canonical neutral light canvas with Signal Orange highlights (#1246).
  assert.match(cssSource, /--bg-canvas:\s*var\(--tv-bg\);/u);
  assert.match(cssSource, /--ds-brand:\s*var\(--tv-accent\);/u);
  assert.match(cssSource, /--radius-card:\s*12px;/u);
  assert.match(cssSource, /\.canvas-glows/u);
  assert.match(cssSource, /\.form-panel/u);
  assert.match(cssSource, /\.tabs\[data-active="sso"\]/u);
  assert.match(cssSource, /\.status-bar/u);
  assert.match(cssSource, /prefers-reduced-motion:\s*reduce/u);
  assert.doesNotMatch(cssSource, /@import|url\(/iu);

  const cssWithExactOrigin = managementBrowserResponse(
    new Request(`${origin}/management.css`, {
      headers: {
        host: new URL(origin).host,
        origin,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'style',
      },
    }),
    origin,
  );
  assert.equal(cssWithExactOrigin?.status, 200);

  const js = managementBrowserResponse(
    new Request(`${origin}/management.js`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'script',
      },
    }),
    origin,
  );
  assert.equal(js?.status, 200);
  const source = (await js?.text()) ?? '';
  assert.match(source, /mode:'same-origin'/u);
  assert.match(source, /'x-iamrouter-management':'1'/u);
  assert.match(source, /\/management\/auth\/bootstrap/u);
  assert.match(source, /\/management\/auth\/signup/u);
  assert.match(source, /\/management\/v1\/me/u);
  assert.match(source, /\/management\/v1\/models/u);
  assert.match(source, /passwordBytes < 12 \|\| passwordBytes > 1024/u);
  assert.match(source, /Password must be 12 to 1024 UTF-8 bytes\./u);
  assert.doesNotMatch(source, /passwordBytes < 15|Password must be 15 to 1024 UTF-8 bytes\./u);
  assert.doesNotMatch(
    source,
    /innerHTML|outerHTML|insertAdjacentHTML|sessionStorage|issuer|keycloak/iu,
  );
  // localStorage is permitted strictly for non-secret UI preferences (locale/theme), never tokens/secrets.
  assert.doesNotMatch(
    source,
    /localStorage\.(?:setItem|getItem)\s*\(\s*['"][^'"]*(?:token|csrf|secret|password|session|cookie|auth|key)/iu,
  );
  // Unified dashboard: shipped inside the same three assets, parseable, no style or eval sinks.
  assert.doesNotThrow(() => new Function(source));
  assert.match(source, /mountManagementDashboard/u);
  assert.match(source, /'x-csrf-token':csrf/u);
  assert.match(source, /\/management\/v1\/routing-configurations\/read/u);
  assert.doesNotMatch(source, /\.style\b|setAttribute\('style'|eval\(|document\.write/u);
  assert.doesNotMatch(htmlSource, /\son[a-z]+=/iu);
  assert.doesNotMatch(htmlSource, /All Systems Operational/u);
  assert.doesNotMatch(htmlSource, /id="status-bar"|id="footer-session"/u);
  assert.match(cssSource, /\.console-shell/u);
  assert.match(cssSource, /\.seg-1, \.swatch-1/u);
  for (const asset of [htmlSource, cssSource, source])
    assert.ok(Buffer.byteLength(asset) < 1024 * 1024);
});

test('management.css enforces strict same-origin style provenance and denies mismatches', async () => {
  const origin = 'https://management.synthetic.test';
  const validHeaders = {
    host: new URL(origin).host,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'no-cors',
    'sec-fetch-dest': 'style',
  };
  for (const headers of [
    { ...validHeaders, 'sec-fetch-dest': 'script' },
    { ...validHeaders, 'sec-fetch-dest': 'document' },
    { ...validHeaders, 'sec-fetch-dest': 'empty' },
    { ...validHeaders, 'sec-fetch-site': 'cross-site' },
    { ...validHeaders, 'sec-fetch-site': 'same-site' },
    { ...validHeaders, 'sec-fetch-site': 'none' },
    { ...validHeaders, 'sec-fetch-mode': 'cors' },
    { ...validHeaders, 'sec-fetch-mode': 'navigate' },
    { ...validHeaders, host: 'evil.synthetic.test' },
    { ...validHeaders, authorization: 'Bearer synthetic-token' },
    { ...validHeaders, origin: 'https://evil.synthetic.test' },
    { ...validHeaders, origin: 'null' },
  ]) {
    const denied = managementBrowserResponse(
      new Request(`${origin}/management.css`, { headers }),
      origin,
    );
    assert.equal(denied?.status, 403);
    assert.equal(await denied?.text(), '');
  }
  assert.equal(
    managementBrowserResponse(
      new Request(`${origin}/management.css?v=1`, { headers: validHeaders }),
      origin,
    )?.status,
    403,
  );
  assert.equal(
    managementBrowserResponse(
      new Request(`${origin}/management.css`, { method: 'POST', headers: validHeaders }),
      origin,
    )?.status,
    403,
  );
  assert.equal(
    managementBrowserResponse(
      new Request(`${origin}/management.css`, { method: 'HEAD', headers: validHeaders }),
      origin,
    )?.status,
    403,
  );
});

test('deferred management-guardrails asset is ordered before management.js, same-origin only and bounded', async () => {
  const origin = 'https://management.synthetic.test';
  const expectedCsp =
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self'";
  const html = managementBrowserResponse(
    new Request(`${origin}/management`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'none',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    origin,
  );
  const htmlSource = (await html?.text()) ?? '';
  const guardrailsOrder = htmlSource.indexOf(
    '<script src="/management-guardrails.js" defer></script>',
  );
  const mainOrder = htmlSource.indexOf('<script src="/management.js" defer></script>');
  assert.ok(guardrailsOrder >= 0, 'deferred guardrails classic script tag is required');
  assert.ok(mainOrder > guardrailsOrder, 'guardrails asset must load before /management.js');

  const validHeaders = {
    host: new URL(origin).host,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'no-cors',
    'sec-fetch-dest': 'script',
  };
  const asset = managementBrowserResponse(
    new Request(`${origin}/management-guardrails.js`, { headers: validHeaders }),
    origin,
  );
  assert.equal(asset?.status, 200);
  assert.equal(asset?.headers.get('content-type'), 'application/javascript; charset=utf-8');
  assert.equal(asset?.headers.get('cache-control'), 'no-store');
  assert.equal(asset?.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(asset?.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(asset?.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(asset?.headers.get('content-security-policy'), expectedCsp);
  const source = (await asset?.text()) ?? '';
  assert.match(source, /^var IAMRouterGuardrails=/u);
  assert.match(source, /mountRoutingGuardrailsPanel/u);
  assert.match(source, /Routing guardrails/u);
  assert.match(source, /라우팅 보호 규칙/u);
  assert.doesNotMatch(source, /import\s*\(|from\s*["']|fetch\s*\(|innerHTML|eval\(/u);
  const bytes = Buffer.byteLength(source);
  assert.ok(bytes <= 32_768, `standalone asset must stay <= 32768 bytes, got ${bytes}`);
  const built = await esbuild({
    stdin: {
      contents: await readFile(
        new URL('../src/management/routing-guardrails.ts', import.meta.url),
        'utf8',
      ),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'IAMRouterGuardrails',
    target: 'es2022',
    minify: true,
    charset: 'utf8',
  });
  assert.equal(source, built.outputFiles[0]?.text ?? '', 'served asset must match source build');

  const main = managementBrowserResponse(
    new Request(`${origin}/management.js`, { headers: validHeaders }),
    origin,
  );
  const mainSource = (await main?.text()) ?? '';
  const mainBytes = Buffer.byteLength(mainSource);
  assert.ok(mainBytes <= 1_047_783, `/management.js glue budget exceeded: ${mainBytes}`);
  assert.ok(mainBytes < 1_048_576, `/management.js must stay strictly below 1 MiB: ${mainBytes}`);
  assert.match(mainSource, /routingWrite:p\?\.guardrailsWrite===true/u);
  assert.doesNotMatch(mainSource, /routingWrite:p\?\.routingWrite===true/u);

  for (const headers of [
    { ...validHeaders, 'sec-fetch-dest': 'style' },
    { ...validHeaders, 'sec-fetch-dest': 'document' },
    { ...validHeaders, 'sec-fetch-dest': 'empty' },
    { ...validHeaders, 'sec-fetch-site': 'cross-site' },
    { ...validHeaders, 'sec-fetch-site': 'same-site' },
    { ...validHeaders, 'sec-fetch-site': 'none' },
    { ...validHeaders, 'sec-fetch-mode': 'cors' },
    { ...validHeaders, 'sec-fetch-mode': 'navigate' },
    { ...validHeaders, host: 'evil.synthetic.test' },
    { ...validHeaders, authorization: 'Bearer synthetic-token' },
    { ...validHeaders, origin: 'https://evil.synthetic.test' },
    { ...validHeaders, origin: 'null' },
  ]) {
    const denied = managementBrowserResponse(
      new Request(`${origin}/management-guardrails.js`, { headers }),
      origin,
    );
    assert.equal(denied?.status, 403);
    assert.equal(await denied?.text(), '');
  }
  for (const request of [
    new Request(`${origin}/management-guardrails.js?v=1`, { headers: validHeaders }),
    new Request(`${origin}/management-guardrails.js`, { method: 'POST', headers: validHeaders }),
    new Request(`${origin}/management-guardrails.js`, { method: 'HEAD', headers: validHeaders }),
  ]) {
    const denied = managementBrowserResponse(request, origin);
    assert.equal(denied?.status, 403);
    assert.equal(await denied?.text(), '');
  }
  assert.equal(
    managementBrowserResponse(
      new Request(`${origin}/management-guardrails.js`, { headers: validHeaders }),
      origin,
      { ssoIssuerOrigin: 'https://issuer.synthetic.test' },
    )?.status,
    200,
  );
  assert.equal(
    managementBrowserResponse(
      new Request(`${origin}/management-guardrails.js`, { headers: validHeaders }),
      origin,
      { ssoIssuerOrigin: 'https://issuer.synthetic.test' },
    )?.headers.get('content-security-policy'),
    expectedCsp,
  );
});

test('operator password input is bounded, exact UTF-8 and rejects interactive input', async () => {
  assert.equal(
    await readManagementPassword(Readable.from([Buffer.from('synthetic private password')]), false),
    'synthetic private password',
  );
  assert.equal(
    await readManagementPassword(Readable.from([Buffer.from('exact12bytes')]), false),
    'exact12bytes',
  );
  assert.equal(
    await readManagementPassword(Readable.from([Buffer.from(`${'a'.repeat(11)}\n`)]), false),
    `${'a'.repeat(11)}\n`,
  );
  await assert.rejects(readManagementPassword(Readable.from([Buffer.from('a'.repeat(11))]), false));
  await assert.rejects(
    readManagementPassword(Readable.from([Buffer.from(`${'a'.repeat(11)}\0`)]), false),
  );
  await assert.rejects(readManagementPassword(Readable.from(['synthetic private password']), true));
  await assert.rejects(readManagementPassword(Readable.from(['x'.repeat(1025)]), false));
  await assert.rejects(readManagementPassword(Readable.from([Buffer.from([0xff, 0xff])]), false));
});

test('separate socket boundary uses trusted origin and rejects noncanonical targets and duplicate authority', async () => {
  let calls = 0;
  const server = createBuiltinManagementServer(
    'https://management.synthetic.test',
    async (req) => {
      calls++;
      assert.equal(new URL(req.url).origin, 'https://management.synthetic.test');
      return Response.json({ ok: true });
    },
    () => true,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  async function get(
    path: string,
    headers: Record<string, string | string[]> = { host: 'management.synthetic.test' },
  ) {
    return new Promise<number>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path, headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });
  }
  try {
    assert.equal(await get('/management/v1/me'), 200);
    assert.equal(await get('/management.css'), 200);
    assert.equal(await get('/management-theme.js'), 200);
    // 10th allowlisted path: /management/auth/signup accepts POST with bounded Content-Length
    const signupStatus = await new Promise<number>((resolve, reject) => {
      const payload = '{"account":"owner"}';
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/management/auth/signup',
          method: 'POST',
          headers: {
            host: 'management.synthetic.test',
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(payload)),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(payload);
    });
    assert.equal(signupStatus, 200);
    for (const path of [
      '/management/v1/me?',
      '/management/v1/me#x',
      '/management/%76%31/me',
      '//management/v1/me',
      'http://evil.test/management/v1/me',
      '/management/auth/sso/login',
      '/management/auth/sso/callback',
      '/management/auth/sso/cancel',
    ])
      assert.equal(await get(path), 403);
    assert.equal(await get('/management/v1/me', { host: 'evil.test' }), 403);
    assert.equal(
      await get('/management/v1/me', {
        host: 'management.synthetic.test',
        'sec-fetch-dest': ['empty', 'empty'],
      }),
      403,
    );
    assert.equal(calls, 4);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});
