import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import test from 'node:test';
import { build as esbuild } from 'esbuild';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import {
  parseShadcnPreviewCliOptions,
  startShadcnManagementPreview,
} from '../scripts/preview-management-shadcn.ts';
import { createManagementBrowserHandler } from '../src/management/browser-http.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import { createSelfServicePanelRequest } from '../src/management/self-service-request.ts';
import {
  buildProviderUsageSummary,
  STACKED_BAR_VIEWBOX_WIDTH,
} from '../src/management/shadcn/lib/provider-usage.ts';
import { loadRoutingViewState } from '../src/management/shadcn/lib/routing-loader.ts';
import { createSingleFlightGuard } from '../src/management/shadcn/lib/single-flight.ts';
import { issueManagementToken } from '../src/management/token-issue-client.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import type { UsageRecord } from '../src/usage/record-usage.ts';

const EXPECTED_CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; img-src 'self'";
const SCRIPT_PATH = 'scripts/preview-management-shadcn.ts';

function cleanEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PORT;
  delete env.HOST;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

async function allocateFreeLoopbackPort(): Promise<number> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once('error', rejectPort);
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        if (!address || typeof address === 'string') {
          probe.close(() => rejectPort(new Error('Failed to allocate loopback port')));
          return;
        }
        const chosen = address.port;
        probe.close((error) => (error ? rejectPort(error) : resolvePort(chosen)));
      });
    });
    if (port !== 18778) return port;
  }
  throw new Error('Could not allocate non-default loopback port');
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveStop) => {
    const killTimer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 3000);
    child.once('exit', () => {
      clearTimeout(killTimer);
      resolveStop();
    });
    child.kill('SIGTERM');
  });
}

test('createManagementBrowserHandler serves custom compiled stylesheet under exact strict CSP', async () => {
  const customCss = ':root { --background: oklch(0.985 0 0); }\n';
  const handler = createManagementBrowserHandler({
    javascript: 'export {};',
    stylesheet: customCss,
    application: async () => new Response('not found', { status: 404 }),
  });
  const res = await handler(new Request('http://127.0.0.1/management/app.css'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-security-policy'), EXPECTED_CSP);
  assert.equal(res.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal(await res.text(), customCss);
});

test('buildManagementShadcnAssets compiles Tailwind v4 shadcn/ui CSS and React 19 browser bundle cleanly', async () => {
  const assets = await buildManagementShadcnAssets(process.cwd());
  assert.match(assets.stylesheet, /--background:/);
  assert.match(assets.stylesheet, /--card:/);
  assert.match(assets.stylesheet, /--primary:/);
  assert.match(assets.stylesheet, /--ring:/);
  assert.doesNotMatch(assets.stylesheet, /url\(\s*['"]?https?:|@import\s+url\s*\(/i);
  assert.match(assets.stylesheetSha256, /^[0-9a-f]{64}$/u);

  assert.match(assets.javascript, /IAMRouter/);
  assert.match(assets.javascript, /Runtime readiness: unknown/);
  assert.doesNotMatch(assets.javascript, /sessionStorage|process\.env|['"]node:/);
  assert.doesNotMatch(
    assets.javascript,
    /localStorage\.(?:setItem|getItem)\s*\(\s*['"][^'"]*(?:token|csrf|secret|password|session|cookie|auth|key)/iu,
  );
  assert.match(assets.javascriptSha256, /^[0-9a-f]{64}$/u);
});

test('startShadcnManagementPreview enforces strict CSP, synthetic read-only data, and RFC 9110 405/Allow', async () => {
  const preview = await startShadcnManagementPreview(0);
  try {
    const base = preview.url;
    const htmlRes = await fetch(`${base}/management/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('content-security-policy'), EXPECTED_CSP);
    const html = await htmlRes.text();
    assert.doesNotMatch(html, /<style/i);
    assert.match(html, /\/management\/app\.css/);

    const cssRes = await fetch(`${base}/management/app.css`);
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get('content-security-policy'), EXPECTED_CSP);
    assert.match(await cssRes.text(), /--background:/);

    const jsRes = await fetch(`${base}/management/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(await jsRes.text(), /PREVIEW · SAMPLE DATA · INFERENCE DISABLED/);

    const headModels = await fetch(`${base}/management/v1/models`, { method: 'HEAD' });
    assert.equal(headModels.status, 200);

    for (const [method, path] of [
      ['DELETE', '/management/v1/models'],
      ['POST', '/management/v1/principal'],
      ['PUT', '/management/v1/usage'],
      ['DELETE', '/management/v1/audit'],
    ] as const) {
      const res = await fetch(`${base}${path}`, { method });
      assert.equal(res.status, 405, `Expected 405 for ${method} ${path}`);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
    }

    const readGet = await fetch(`${base}/management/v1/routing-configurations/read`, {
      method: 'GET',
    });
    assert.equal(readGet.status, 405);
    assert.equal(readGet.headers.get('allow'), 'POST');

    for (const [method, path, body] of [
      ['POST', '/v1/chat/completions', '{}'],
      ['POST', '/management/v1/proxy-tokens', '{}'],
      ['POST', '/management/v1/proxy-tokens/revoke', '{}'],
      ['POST', '/management/v1/routing-configurations/create', '{}'],
      ['POST', '/management/v1/routing-configurations/publish', '{}'],
      ['POST', '/management/v1/routing-configurations/approved-registry', '{}'],
      ['POST', '/management/v1/routing-configurations/read', '{"view":"approved-registry"}'],
      ['GET', '/management/v1/usage?format=csv', undefined],
    ] as const) {
      const init: RequestInit =
        body !== undefined
          ? { method, headers: { 'content-type': 'application/json' }, body }
          : { method };
      const res = await fetch(`${base}${path}`, init);
      assert.equal(res.status, 405, `Expected 405 for ${method} ${path}`);
      assert.equal(res.headers.get('allow'), '');
    }

    const missing = await fetch(`${base}/management/v1/unknown-route`);
    assert.equal(missing.status, 404);
  } finally {
    await preview.close();
  }
});

test('parseShadcnPreviewCliOptions and CLI honor PORT/HOST precedence and strict loopback-only bind', async () => {
  assert.deepEqual(parseShadcnPreviewCliOptions([], {}), { host: '127.0.0.1', port: 18778 });
  assert.deepEqual(parseShadcnPreviewCliOptions([], { PORT: '41088', HOST: 'localhost' }), {
    host: '127.0.0.1',
    port: 41088,
  });
  assert.deepEqual(
    parseShadcnPreviewCliOptions(['--port=41099', '--host=::1'], {
      PORT: '41088',
      HOST: '127.0.0.1',
    }),
    { host: '::1', port: 41099 },
  );
  assert.throws(() => parseShadcnPreviewCliOptions([], { PORT: '65536' }), /port/i);
  assert.throws(() => parseShadcnPreviewCliOptions([], { HOST: '0.0.0.0' }), /loopback|host/i);

  const port = await allocateFreeLoopbackPort();
  const child = spawn(process.execPath, ['--experimental-strip-types', SCRIPT_PATH], {
    cwd: process.cwd(),
    env: cleanEnv({ PORT: String(port), HOST: '127.0.0.1' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  try {
    const url = await new Promise<string>((resolveUrl, rejectUrl) => {
      const timer = setTimeout(
        () => rejectUrl(new Error(`Timeout stdout=${stdout} stderr=${stderr}`)),
        20000,
      );
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        const m = stdout.match(/Read-only shadcn management preview:\s+(http:\/\/\S+)/u);
        if (m?.[1]) {
          clearTimeout(timer);
          resolveUrl(m[1]);
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        rejectUrl(new Error(`Exited early code=${code} stderr=${stderr}`));
      });
    });
    const parsed = new URL(url);
    assert.equal(parsed.hostname, '127.0.0.1');
    assert.equal(Number(parsed.port), port);
    const res = await fetch(`${parsed.origin}/management/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-security-policy'), EXPECTED_CSP);
  } finally {
    await stopChild(child);
  }
});

function makeUsageRecord(
  overrides: Partial<UsageRecord> & Pick<UsageRecord, 'requestId' | 'attemptId'>,
): UsageRecord {
  return {
    principalId: 'sample-human-01',
    credentialId: 'cred-sample-001',
    policyVersions: [{ id: 'org-default-policy', version: 'v4' }],
    modelAlias: 'chat/primary',
    routeKind: 'managed',
    upstreamModelId: 'gpt-4.1-mini',
    selectedCandidateId: 'cand-openai-direct',
    actualInferenceProviderId: 'openai',
    occurredAt: 1796090400000,
    latencyMs: 500,
    outcome: 'succeeded',
    possiblyBilled: false,
    possibleDuplicate: false,
    usage: { status: 'reported', promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    estimatedCost: null,
    upstreamBilledCost: null,
    ...overrides,
  };
}

test('buildProviderUsageSummary aggregates tokens by provider and computes contiguous SVG stacked segments', () => {
  const summary = buildProviderUsageSummary([
    makeUsageRecord({
      requestId: 'r1',
      attemptId: 'a1',
      actualInferenceProviderId: 'openai',
      usage: { status: 'reported', promptTokens: 1200, completionTokens: 400, totalTokens: 1600 },
    }),
    makeUsageRecord({
      requestId: 'r2',
      attemptId: 'a2',
      actualInferenceProviderId: 'anthropic',
      modelAlias: 'code/reasoning',
      upstreamModelId: 'claude-sonnet-4',
      usage: { status: 'reported', promptTokens: 2000, completionTokens: 1000, totalTokens: 3000 },
    }),
    makeUsageRecord({
      requestId: 'r3',
      attemptId: 'a3',
      actualInferenceProviderId: 'openai',
      usage: { status: 'partial', promptTokens: 400, completionTokens: null, totalTokens: 400 },
    }),
    makeUsageRecord({
      requestId: 'r4',
      attemptId: 'a4',
      actualInferenceProviderId: null,
      outcome: 'unknown',
      usage: { status: 'missing', promptTokens: null, completionTokens: null, totalTokens: null },
    }),
  ]);

  assert.equal(summary.totalTokens, 5000);
  assert.equal(summary.reportedRecords, 3);
  assert.equal(summary.excludedMissingRecords, 1);
  assert.equal(summary.segments.length, 2);

  // Sorted largest-first: anthropic (3000 = 60%) then openai (2000 = 40%)
  const [first, second] = summary.segments;
  assert.ok(first && second);
  assert.equal(first.providerId, 'anthropic');
  assert.equal(first.totalTokens, 3000);
  assert.equal(first.requestCount, 1);
  assert.equal(first.sharePct, 60);
  assert.equal(first.x, 0);
  assert.equal(first.width, 600);
  assert.match(first.fillClass, /^fill-/);
  assert.match(first.swatchClass, /^bg-/);

  assert.equal(second.providerId, 'openai');
  assert.equal(second.totalTokens, 2000);
  assert.equal(second.requestCount, 2);
  assert.equal(second.sharePct, 40);
  assert.equal(second.x, 600);
  assert.equal(second.width, 400);
  assert.equal(second.x + second.width, STACKED_BAR_VIEWBOX_WIDTH);

  // Empty and missing-only pages return zero segments honestly
  const empty = buildProviderUsageSummary([
    makeUsageRecord({
      requestId: 'r5',
      attemptId: 'a5',
      actualInferenceProviderId: null,
      usage: { status: 'missing', promptTokens: null, completionTokens: null, totalTokens: null },
    }),
  ]);
  assert.equal(empty.totalTokens, 0);
  assert.equal(empty.segments.length, 0);
  assert.equal(empty.excludedMissingRecords, 1);
});

const SAMPLE_ROUTING_CONFIG = {
  schemaVersion: 1,
  providers: [{ id: 'openai-direct', kind: 'openai', origin: 'https://api.openai.com' }],
  routes: [
    {
      id: 'route-chat-primary',
      alias: 'chat/primary',
      strategy: 'administrator-priority',
      candidates: [
        {
          id: 'cand-openai-direct',
          transportProviderId: 'openai-direct',
          providerId: 'openai-direct',
          upstreamModelId: 'gpt-4.1-mini',
          providerSlug: null,
          priority: 0,
        },
      ],
      research: { enabled: false, environment: 'research', sharePrompt: false },
    },
  ],
};

test('loadRoutingViewState fails closed on 401 at publication, revision detail, and revision list requests', async () => {
  for (const expireOn of ['publication', 'revision', 'revisions'] as const) {
    let phase: 'initial' | 'refresh' = 'initial';
    const refreshBodies: Array<Record<string, unknown>> = [];

    const request = async (_path: string, init: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (phase === 'refresh') refreshBodies.push(body);

      if (body.view === 'revisions') {
        if (phase === 'refresh' && expireOn === 'revisions') {
          return new Response(null, { status: 401 });
        }
        return Response.json({
          revisions: [{ revision: 2, createdAtMs: 1796080000000 }],
          nextCursor: null,
        });
      }
      if (body.revision === null) {
        if (phase === 'refresh' && expireOn === 'publication') {
          return new Response(null, { status: 401 });
        }
        return Response.json({ publication: { revision: 2, generation: 7 } });
      }
      if (phase === 'refresh' && expireOn === 'revision') {
        return new Response(null, { status: 401 });
      }
      return Response.json({
        publication: { revision: 2, generation: 7 },
        configuration: SAMPLE_ROUTING_CONFIG,
        provenance: null,
      });
    };

    const initial = await loadRoutingViewState(request, null);
    assert.equal(initial.status, 'ready', `initial load ready before ${expireOn} 401`);
    assert.equal(initial.data?.publication.revision, 2);
    assert.equal(initial.revisions.length, 1);

    phase = 'refresh';
    const refreshed = await loadRoutingViewState(request, null);
    assert.equal(refreshed.status, 'unauthenticated', `401 on ${expireOn} must be unauthenticated`);
    assert.equal(refreshed.data, null, `401 on ${expireOn} must not retain private routing data`);
    assert.deepEqual(
      refreshed.revisions,
      [],
      `401 on ${expireOn} must clear retained revision metadata`,
    );

    if (expireOn === 'publication') {
      assert.equal(refreshBodies.length, 1, 'stop immediately after publication 401');
    } else if (expireOn === 'revision') {
      assert.equal(refreshBodies.length, 2, 'stop immediately after revision detail 401');
    } else {
      assert.equal(refreshBodies.length, 3, 'fail closed after revision list 401');
    }
  }
});

test('createSingleFlightGuard prevents duplicate token issuance mutations on repeated confirmation', async () => {
  const guard = createSingleFlightGuard();
  const deferredResponses: Array<(response: Response) => void> = [];
  let mutationCount = 0;

  const request = async (path: string, init: RequestInit): Promise<Response> => {
    assert.equal(path, '/management/v1/proxy-tokens');
    assert.equal(init.method, 'POST');
    mutationCount += 1;
    return await new Promise<Response>((resolve) => {
      deferredResponses.push(resolve);
    });
  };

  let observedResult: Awaited<ReturnType<typeof issueManagementToken>> | null = null;
  const confirm = () =>
    guard.run(async () => {
      observedResult = await issueManagementToken(request, 'human-admin-01', 1798761600000);
      return observedResult;
    });

  // Repeated synchronous confirmations while the first issuance is still pending.
  const firstRun = confirm();
  assert.equal(guard.isPending(), true, 'guard must synchronously mark pending on first click');
  const secondRun = confirm();

  assert.equal(mutationCount, 1, 'repeated confirmation must send exactly one issuance request');
  assert.equal(deferredResponses.length, 1);
  assert.equal(await secondRun, undefined, 'duplicate confirmation must be dropped immediately');

  deferredResponses[0]?.(
    Response.json({ credentialId: 'cred-first', token: 'og_tok_first_secret' }, { status: 201 }),
  );
  const settled = await firstRun;
  assert.equal(guard.isPending(), false, 'guard must reset after completion');
  assert.deepEqual(settled, {
    state: 'ready',
    credentialId: 'cred-first',
    token: 'og_tok_first_secret',
  });
  assert.deepEqual(observedResult, settled);
  assert.equal(mutationCount, 1, 'total mutations must remain 1');
});

test('TokensView localization parity, reviewed edits and both one-time mutations stay wired', async () => {
  const source = await readFile('src/management/shadcn/views/TokensView.tsx', 'utf8');
  for (const key of [
    'tokens.ttl1d',
    'tokens.ttl7d',
    'tokens.ttl30d',
    'tokens.ttl90d',
    'tokens.ttlCustom',
    'tokens.ttlNever',
    'tokens.neverWarning',
    'tokens.neverShort',
    'tokens.expiryMsLabel',
  ])
    assert.ok(source.includes(`'${key}'`), `TokensView missing localized key ${key}`);
  assert.ok(source.includes('parseUtcMilliseconds'));
  assert.equal(
    (source.match(/setReviewed\(null\)/gu) ?? []).length >= 4,
    true,
    'editing principal/lifetime/custom or completing issuance clears the reviewed snapshot',
  );
  assert.match(source, /issueGuardRef\.current\.run/u);
  assert.match(source, /issueManagementToken\(/u);
  assert.match(source, /revokeGuardRef\.current\.run/u);
  assert.match(source, /revokeManagementToken\(/u);
  assert.doesNotMatch(source, /proxy-tokens\/list/u, 'TokensView has no inventory read yet');
});

test('usage page outcomes count attempts and distinct requests separately', async () => {
  const { summarizeUsageOutcomes } = await import('../src/management/usage-page-summary.ts');
  assert.deepEqual(
    summarizeUsageOutcomes([
      makeUsageRecord({ requestId: 'first', attemptId: 'a', outcome: 'failed' }),
      makeUsageRecord({ requestId: 'first', attemptId: 'b', outcome: 'succeeded' }),
      makeUsageRecord({ requestId: 'second', attemptId: 'c', outcome: 'unknown' }),
    ]),
    { requests: 2, succeeded: 1, failed: 1, unknown: 1 },
  );
  assert.deepEqual(summarizeUsageOutcomes([]), {
    requests: 0,
    succeeded: 0,
    failed: 0,
    unknown: 0,
  });
});

test('summarizeUsageAnalytics computes measured outcomes, latency, tokens, and model/provider breakdowns without fabricating zeros', async () => {
  const { summarizeUsageAnalytics } = await import('../src/management/usage-page-summary.ts');
  const analytics = summarizeUsageAnalytics([
    makeUsageRecord({
      requestId: 'req-1',
      attemptId: 'a1',
      modelAlias: 'chat/primary',
      actualInferenceProviderId: 'openai',
      outcome: 'failed',
      latencyMs: 300,
      usage: { status: 'missing', promptTokens: null, completionTokens: null, totalTokens: null },
      estimatedCost: null,
      upstreamBilledCost: null,
    }),
    makeUsageRecord({
      requestId: 'req-1',
      attemptId: 'a2',
      modelAlias: 'chat/primary',
      actualInferenceProviderId: 'anthropic',
      outcome: 'succeeded',
      latencyMs: 900,
      usage: { status: 'reported', promptTokens: 200, completionTokens: 100, totalTokens: 300 },
      estimatedCost: { amountDecimal: '0.02', currency: 'USD', priceVersion: 'v1' },
      upstreamBilledCost: {
        amountDecimal: '0.025',
        currency: 'USD',
        source: 'direct-provider',
      },
    }),
    makeUsageRecord({
      requestId: 'req-2',
      attemptId: 'a3',
      modelAlias: 'code/fast',
      actualInferenceProviderId: 'openai',
      outcome: 'succeeded',
      latencyMs: 150,
      usage: { status: 'reported', promptTokens: 50, completionTokens: 50, totalTokens: 100 },
      estimatedCost: { amountDecimal: '0.01', currency: 'USD', priceVersion: 'v1' },
      upstreamBilledCost: null,
    }),
  ]);

  assert.deepEqual(analytics.outcomes, { requests: 2, succeeded: 2, failed: 1, unknown: 0 });
  assert.deepEqual(analytics.tokens, {
    totalTokens: 400,
    promptTokens: 250,
    completionTokens: 150,
    reported: 2,
    partial: 0,
    missing: 1,
    invalid: 0,
  });
  assert.deepEqual(analytics.latency, { count: 3, minMs: 150, avgMs: 450, maxMs: 900 });
  assert.equal(analytics.estimatedCost, '0.03 USD');
  assert.equal(analytics.reportedCost, '0.025 USD');
  assert.equal(analytics.byModel.length, 2);
  assert.deepEqual(analytics.byModel[0], {
    modelAlias: 'chat/primary',
    requests: 1,
    attempts: 2,
    succeeded: 1,
    failed: 1,
    unknown: 0,
    totalTokens: 300,
    measuredTokenAttempts: 1,
    avgLatencyMs: 600,
    estimatedCost: '0.02 USD',
    reportedCost: '0.025 USD',
  });
  assert.deepEqual(
    analytics.byProvider.map((p) => ({
      id: p.providerId,
      tokens: p.totalTokens,
      measured: p.measuredTokenAttempts,
      attempts: p.attempts,
    })),
    [
      { id: 'anthropic', tokens: 300, measured: 1, attempts: 1 },
      { id: 'openai', tokens: 100, measured: 1, attempts: 2 },
    ],
  );

  // Missing-only group must keep totalTokens: null (distinct from true measured zero)
  const missingOnly = summarizeUsageAnalytics([
    makeUsageRecord({
      requestId: 'req-missing',
      attemptId: 'att-missing',
      modelAlias: 'missing/only',
      actualInferenceProviderId: 'openai',
      outcome: 'failed',
      usage: { status: 'missing', promptTokens: null, completionTokens: null, totalTokens: null },
    }),
    makeUsageRecord({
      requestId: 'req-zero',
      attemptId: 'att-zero',
      modelAlias: 'zero/measured',
      actualInferenceProviderId: 'anthropic',
      outcome: 'succeeded',
      usage: { status: 'reported', promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    }),
  ]);
  const missingModel = missingOnly.byModel.find((m) => m.modelAlias === 'missing/only');
  const zeroModel = missingOnly.byModel.find((m) => m.modelAlias === 'zero/measured');
  assert.equal(missingModel?.totalTokens, null);
  assert.equal(missingModel?.measuredTokenAttempts, 0);
  assert.equal(zeroModel?.totalTokens, 0);
  assert.equal(zeroModel?.measuredTokenAttempts, 1);
  assert.equal(missingOnly.byProvider.find((p) => p.providerId === 'openai')?.totalTokens, null);
  assert.equal(missingOnly.byProvider.find((p) => p.providerId === 'anthropic')?.totalTokens, 0);

  const empty = summarizeUsageAnalytics([]);
  assert.deepEqual(empty.outcomes, { requests: 0, succeeded: 0, failed: 0, unknown: 0 });
  assert.equal(empty.latency, null);
  assert.equal(empty.estimatedCost, 'Unknown');
  assert.equal(empty.reportedCost, 'Unknown');
  assert.deepEqual(empty.byModel, []);
  assert.deepEqual(empty.byProvider, []);
});

test('both built-in and shadcn management console bundles ship model revision CAS conflict handling', async () => {
  const shadcn = await buildManagementShadcnAssets(process.cwd());
  const builtinRes = managementBrowserResponse(
    new Request('https://management.example.com/management.js', {
      headers: {
        host: 'management.example.com',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'script',
      },
    }),
    'https://management.example.com',
  );
  assert.ok(builtinRes);
  assert.equal(builtinRes.status, 200);
  const builtin = await builtinRes.text();
  for (const [label, bundle] of [
    ['shadcn', shadcn.javascript],
    ['builtin', builtin],
  ] as const) {
    assert.match(bundle, /expectedRevision/u, `${label} bundle must send expectedRevision`);
    assert.match(
      bundle,
      /model_revision_conflict/u,
      `${label} bundle must handle model_revision_conflict`,
    );
  }
  const rev1 = '1'.repeat(64);
  const rev2 = '2'.repeat(64);
  let sentBody = '';
  const panelReq = createSelfServicePanelRequest(async (path, init) => {
    assert.equal(path, '/management/v1/registered-models/write');
    sentBody = String(init?.body ?? '');
    return new Response(
      JSON.stringify({
        error: 'conflict',
        reason: 'model_revision_conflict',
        current: { id: 'alpha', enabled: false, revision: rev2 },
      }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    );
  }, new AbortController().signal);
  const res = await panelReq('/management/v1/registered-models/write', {
    method: 'POST',
    body: { action: 'update', expectedRevision: rev1, model: { id: 'alpha', enabled: true } },
  });
  assert.equal(JSON.parse(sentBody).expectedRevision, rev1);
  assert.equal(res.status, 409);
  assert.equal(res.ok, false);
  const body = (await res.json()) as { reason: string; current: { revision: string } };
  assert.equal(body.reason, 'model_revision_conflict');
  assert.equal(body.current.revision, rev2);
});

test('shadcn Providers issue list joins authorized accounts, intersects search/tab filters, and exposes session issue wiring', async () => {
  const built = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'ts',
      contents: `
        export { resolveProviderAccountList } from './src/management/shadcn/views/ProvidersView.tsx';
      `,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });
  const code = built.outputFiles[0]?.text ?? '';
  const modObj: {
    exports: {
      resolveProviderAccountList?: (
        accounts: readonly Record<string, unknown>[],
        filters: Record<string, unknown>,
      ) => {
        accounts: readonly Record<string, unknown>[];
        issuesByAccount: ReadonlyMap<string, { code: string; title: string }>;
        reasons: readonly { code: string; title: string; count: number }[];
        activeIssue: string;
      };
    };
  } = { exports: {} };
  new Function('exports', 'module', 'require', 'process', 'Buffer', code)(
    modObj.exports,
    modObj,
    createRequire(import.meta.url),
    process,
    Buffer,
  );
  const resolveProviderAccountList = modObj.exports.resolveProviderAccountList;
  assert.ok(resolveProviderAccountList);
  const accounts = [
    {
      accountId: 'groq-main',
      providerKind: 'groq',
      label: 'Groq Main',
      origin: 'https://api.groq.com',
      enabled: true,
    },
    {
      accountId: 'google-main',
      providerKind: 'google',
      label: 'Google Main',
      origin: 'https://generativelanguage.googleapis.com',
      enabled: true,
    },
    {
      accountId: 'off-main',
      providerKind: 'custom',
      label: 'Off Main',
      origin: 'https://off.example.com',
      enabled: false,
    },
  ];
  const catalogByKind = new Map(PROVIDER_CATALOG.map((entry) => [entry.kind, entry] as const));
  const issues = [
    { accountId: 'groq-main', code: 'discovery_unauthorized', title: 'Key rejected' },
    { accountId: 'google-main', code: 'discovery_rate_limited', title: 'Rate limited' },
    { accountId: 'ghost', code: 'discovery_unauthorized', title: 'Ghost issue' },
  ];
  const resolve = (filters: Partial<Record<string, unknown>> = {}) =>
    resolveProviderAccountList(accounts, {
      query: '',
      tab: 'all',
      issue: 'all',
      catalogByKind,
      issues,
      ...filters,
    });

  const all = resolve();
  assert.deepEqual(
    all.reasons.map((reason) => ({
      code: reason.code,
      title: reason.title,
      count: reason.count,
    })),
    [
      { code: 'discovery_unauthorized', title: 'Key rejected', count: 1 },
      { code: 'discovery_rate_limited', title: 'Rate limited', count: 1 },
    ],
  );
  assert.equal(all.issuesByAccount.has('ghost'), false);
  assert.equal(all.activeIssue, 'all');
  assert.equal(all.accounts.length, 3);

  const unauthorized = resolve({ issue: 'discovery_unauthorized' });
  assert.equal(unauthorized.activeIssue, 'discovery_unauthorized');
  assert.deepEqual(
    unauthorized.accounts.map((account) => account.accountId),
    ['groq-main'],
  );

  const searched = resolve({ issue: 'discovery_unauthorized', query: 'Google' });
  assert.deepEqual(searched.accounts, []);
  const disabled = resolve({ issue: 'discovery_unauthorized', tab: 'disabled' });
  assert.deepEqual(disabled.accounts, []);
  const disabledAll = resolve({ tab: 'disabled' });
  assert.deepEqual(
    disabledAll.accounts.map((account) => account.accountId),
    ['off-main'],
  );
  const stale = resolve({ issue: 'discovery_timeout' });
  assert.equal(stale.activeIssue, 'all');
  assert.equal(stale.accounts.length, 3);

  const cleared = resolve({ issues: undefined });
  assert.equal(cleared.issuesByAccount.size, 0);
  assert.deepEqual(cleared.reasons, []);
  assert.equal(cleared.activeIssue, 'all');
  assert.equal(cleared.accounts.length, 3);

  const appSource = await readFile('src/management/shadcn/App.tsx', 'utf8');
  assert.match(appSource, /setAccountIssues\(undefined\)/u);
  assert.match(appSource, /onAccountIssues=\{handleAccountIssues\}/u);
  assert.match(appSource, /onAccountMutation=\{clearAccountIssues\}/u);
  assert.match(appSource, /canOpenModels=/u);
  const panelSource = await readFile('src/management/shadcn/views/SelfServicePanel.tsx', 'utf8');
  assert.match(panelSource, /onAccountIssues/u);
});

test('both management console bundles ship Phase 3 health controls, strict chat routing and preserve account issue snapshot wiring', async () => {
  const shadcn = await buildManagementShadcnAssets(process.cwd());
  const builtinRes = managementBrowserResponse(
    new Request('https://management.example.com/management.js', {
      headers: {
        host: 'management.example.com',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'script',
      },
    }),
    'https://management.example.com',
  );
  assert.ok(builtinRes);
  assert.equal(builtinRes.status, 200);
  const builtin = await builtinRes.text();
  for (const [label, bundle] of [
    ['shadcn', shadcn.javascript],
    ['builtin', builtin],
  ] as const) {
    for (const needle of [
      'registered-models/probe',
      'registered-models/reset-health',
      'Check model health',
      'Reset cooldown',
      'Confirm check',
      'Chat router',
      'non-chat excluded',
      'Model health storage is not active',
    ])
      assert.ok(bundle.includes(needle), `${label} bundle missing ${needle}`);
    for (const removed of [
      'registered-models/chat-opt-in',
      'Chat opt-in',
      'Show unclassified / other',
      'router-purpose',
    ])
      assert.equal(bundle.includes(removed), false, `${label} bundle still has ${removed}`);
    assert.match(bundle, /onAccountIssues/u, `${label} keeps Models account issue snapshot`);
  }
  const panelSource = await readFile('src/management/model-router-panel.ts', 'utf8');
  assert.match(panelSource, /confirmBillingRisk: true/u);
  assert.match(panelSource, /nextFocus = 'probe:cancel'/u);
  const selfServicePanel = await readFile(
    'src/management/shadcn/views/SelfServicePanel.tsx',
    'utf8',
  );
  assert.match(selfServicePanel, /onAccountIssues/u);
  assert.match(selfServicePanel, /mountModelRouterPanel/u);
});
