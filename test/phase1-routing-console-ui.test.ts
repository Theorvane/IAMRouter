import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createI18n } from '../src/management/i18n/index.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

function textOf(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

function byText(root: FakeNode, tag: string, label: string): FakeNode {
  const found = all(root).find((node) => node.tag === tag && node.textContent === label);
  assert.ok(found, `missing <${tag}> "${label}"`);
  return found;
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('built-in settings loads selected routes without revisions and explicitly saves before Dry-Run Playground', async () => {
  const root = new FakeNode('div');
  const calls: { path: string; body: unknown }[] = [];
  let resetCalled = false;
  let savedConfig: Record<string, unknown> | undefined;

  const sampleConfig = {
    schemaVersion: 1,
    providers: [
      { id: 'openai-primary', kind: 'openai', origin: 'https://api.openai.com' },
      { id: 'anthropic-backup', kind: 'anthropic', origin: 'https://api.anthropic.com' },
    ],
    routes: [
      {
        id: 'route-auto',
        alias: 'auto:coding',
        strategy: 'administrator-priority',
        candidates: [
          {
            id: 'cand-oa',
            transportProviderId: 'openai-primary',
            providerId: 'openai-primary',
            upstreamModelId: 'gpt-4o',
            providerSlug: null,
            priority: 1,
            weight: 2,
          },
          {
            id: 'cand-an',
            transportProviderId: 'anthropic-backup',
            providerId: 'anthropic-backup',
            upstreamModelId: 'claude-sonnet',
            providerSlug: null,
            priority: 2,
            weight: 1,
          },
        ],
        research: { enabled: false, environment: 'research', sharePrompt: false },
      },
    ],
  };

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path, init) {
      calls.push({ path, body: init?.body });
      if (path === '/management/v1/models') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: [] }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path.startsWith('/management/v1/usage')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: [] }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/overview') {
        return {
          status: 200,
          ok: true,
          json: async () => ({}),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/routing-configurations/read') {
        const b = (init?.body ?? {}) as Record<string, unknown>;
        if (b.view === 'revisions') {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              revisions: [{ revision: 1, createdAtMs: 1000 }],
              nextCursor: null,
            }),
            text: async () => '',
            headers: { get: () => null },
          };
        }
        if (b.view === 'approved-registry') {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              registry: {
                version: 'reg-v1',
                providers: sampleConfig.providers,
                mappings: sampleConfig.routes[0]?.candidates.map((c) => ({
                  alias: 'auto:coding',
                  transportProviderId: c.transportProviderId,
                  providerId: c.providerId,
                  upstreamModelId: c.upstreamModelId,
                  providerSlug: c.providerSlug,
                  verified: true,
                })),
              },
            }),
            text: async () => '',
            headers: { get: () => null },
          };
        }
        if (b.revision === null) {
          return {
            status: 200,
            ok: true,
            json: async () => ({ publication: { revision: 1, generation: 1 } }),
            text: async () => '',
            headers: { get: () => null },
          };
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({
            publication: { revision: 1, generation: 1 },
            configuration: sampleConfig,
            provenance: null,
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/routing-configurations/save') {
        savedConfig = (init?.body as { configuration?: Record<string, unknown> })?.configuration;
        return {
          status: 201,
          ok: true,
          json: async () => ({ revision: 2, generation: 2 }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/routing/state') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            now: 10000,
            targets: [
              {
                targetKey: 'cand-oa',
                circuit: resetCalled ? 'closed' : 'open',
                blockedUntilMs: resetCalled ? null : 40000,
                reason: resetCalled ? null : 'rate-limit',
                strikes: resetCalled ? 0 : 1,
                consecutiveFailures: resetCalled ? 0 : 1,
                latencyEmaMs: 320,
                samples: 5,
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/routing/state/reset') {
        resetCalled = true;
        return {
          status: 200,
          ok: true,
          json: async () => ({
            now: 10010,
            targets: [
              {
                targetKey: 'cand-oa',
                circuit: 'closed',
                blockedUntilMs: null,
                reason: null,
                strikes: 0,
                consecutiveFailures: 0,
                latencyEmaMs: 320,
                samples: 5,
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/routing/dry-run') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            requestId: 'dry-ui-1',
            alias: 'auto:coding',
            routeId: 'route-auto',
            routeVersion: 'draft',
            strategy: 'weighted',
            maxAttempts: 2,
            totalTimeoutMs: 45000,
            routeAllowed: true,
            stages: [],
            attemptsPlanned: [
              {
                candidateId: 'cand-oa',
                stage: 1,
                providerId: 'openai-primary',
                upstreamModelId: 'gpt-4o',
                weight: 2,
              },
              {
                candidateId: 'cand-an',
                stage: 2,
                providerId: 'anthropic-backup',
                upstreamModelId: 'claude-sonnet',
                weight: 1,
              },
            ],
            excluded: [
              {
                candidateId: 'cand-disabled',
                stage: 3,
                providerId: 'google',
                upstreamModelId: 'gemini',
                reason: 'cooldown',
              },
            ],
            jev: {
              outcome: 'low-confidence',
              choice: null,
              options: [
                { candidateId: 'cand-oa', probability: 0.55 },
                { candidateId: 'cand-an', probability: 0.45 },
              ],
              fallbackStrategy: 'priority',
            },
            trace: {
              requestId: 'dry-ui-1',
              occurredAtMs: 10020,
              principalId: 'human:owner',
              modelAlias: 'auto:coding',
              routeVersion: 'draft',
              mode: 'dry-run',
              strategy: 'weighted',
              outcome: 'succeeded',
              totalDurationMs: 620,
              attempts: [
                {
                  attemptNumber: 1,
                  stage: 1,
                  candidateId: 'cand-oa',
                  providerId: 'openai-primary',
                  upstreamModelId: 'gpt-4o',
                  status: 'failed',
                  httpStatus: 429,
                  errorClass: 'rate-limit',
                  disposition: 'failover',
                  fallbackReason: 'rate-limit',
                  latencyMs: 140,
                  possiblyBilled: false,
                },
                {
                  attemptNumber: 2,
                  stage: 2,
                  candidateId: 'cand-an',
                  providerId: 'anthropic-backup',
                  upstreamModelId: 'claude-sonnet',
                  status: 'succeeded',
                  httpStatus: 200,
                  latencyMs: 480,
                  possiblyBilled: true,
                },
              ],
              finalCandidateId: 'cand-an',
            },
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path.startsWith('/management/v1/routing/traces')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            data: [
              {
                requestId: 'live-tr-1',
                modelAlias: 'auto:coding',
                strategy: 'priority',
                outcome: 'succeeded',
                totalDurationMs: 410,
                attempts: [{ attemptNumber: 1 }],
                finalCandidateId: 'cand-oa',
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 404,
        ok: false,
        json: async () => ({}),
        text: async () => '',
        headers: { get: () => null },
      };
    },
    now: () => 10000,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    initialView: 'routing',
  };

  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    permissions: {
      isAdmin: true,
      iamRead: false,
      iamWrite: false,
      usageReadAll: false,
      usageReadSelf: false,
      tokenManage: false,
      tokenManageSelf: false,
      routingRead: true,
      routingWrite: true,
      auditRead: false,
    },
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: true,
      tokenWrites: false,
      routingWrites: true,
      routingDryRun: true,
      routingState: true,
      routingTraces: true,
    },
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open(session);
  await flush();

  assert.doesNotMatch(
    textOf(root),
    /Publication|Saved revisions|Generation|Review publication|Load published/,
  );
  assert.equal(
    calls.some((call) => call.path.endsWith('/save')),
    false,
    'Opening settings preserves live configuration',
  );
  assert.ok(calls.some((call) => (call.body as { view?: string })?.view === 'settings'));
  assert.equal(
    calls.some((call) => (call.body as { view?: string })?.view === 'revisions'),
    false,
  );
  assert.match(textOf(root), /Stage 1 \(prio 1\)/);
  assert.match(textOf(root), /Stage 2 \(prio 2\)/);
  const weightedBtn = all(root).find((n) => n.attributes['data-strategy'] === 'weighted');
  assert.ok(weightedBtn, 'Weighted strategy button must exist');
  weightedBtn.click();
  await flush();
  byText(root, 'button', 'Save').click();
  await flush();
  assert.ok(savedConfig);
  const savedRoutes = savedConfig?.routes as { strategy: string }[];
  assert.equal(savedRoutes?.[0]?.strategy, 'weighted');

  // 3. Navigate to Playground, run dry-run, verify waterfall & trace rendering (and NO FreeLLMAPI import UI)
  const playgroundNav = all(root).find((n) => n.attributes['data-view'] === 'playground');
  assert.ok(playgroundNav, 'Playground nav button must exist');
  playgroundNav.click();
  await flush();
  byText(root, 'button', 'Run dry-run plan').click();
  await flush();
  const fullText = textOf(root);
  assert.match(fullText, /Step-by-step routing plan & trace waterfall/);
  assert.match(fullText, /HTTP 429 · failover \(rate-limit\)/);
  assert.match(fullText, /HTTP 200 · OK/);
  assert.match(fullText, /Jev Choice: low-confidence/);
  assert.match(fullText, /live-tr-1/);
  assert.equal(/freellmapi/i.test(fullText), false, 'Must not include FreeLLMAPI import UI');
});

test('shadcn workspace bundle includes v4 Routes & Fallback Chains editor and Test / Dry-Run Playground with zero FreeLLMAPI import UI', async () => {
  const assets = await buildManagementShadcnAssets(process.cwd());
  assert.ok(assets.javascript.includes('routing.settings.title'));
  assert.ok(assets.javascript.includes('/management/v1/routing-configurations/'));
  assert.ok(assets.javascript.includes('expectedGeneration'));
  assert.match(assets.javascript, /Test \/ Dry-Run Playground/);
  assert.match(assets.javascript, /Cooldown & Circuit Breaker Status/);
  assert.match(assets.javascript, /\/management\/v1\/routing\/dry-run/);
  assert.ok(assets.javascript.includes('routing.settings.jevFallback'));
  assert.match(assets.javascript, /\/management\/v1\/routing\/traces/);
  assert.doesNotMatch(assets.javascript, /freellmapi/i);
  assert.doesNotMatch(assets.javascript, /sessionStorage|process\.env|['"]node:/);
  assert.doesNotMatch(
    assets.javascript,
    /localStorage\.(?:setItem|getItem)\s*\(\s*['"][^'"]*(?:token|csrf|secret|password|session|cookie|auth|key)/iu,
  );
  // Localized Korean Routes & Playground labels are bundled without external fetches
  assert.match(assets.javascript, /라우트 및 폴백 체인/);
  assert.match(assets.javascript, /테스트 \/ 드라이런 플레이그라운드/);
});

test('review regression (P2 #5): shadcn PlaygroundView avoids inline styles for strict CSP, renders activeTrace, aborts loadContext on unmount without selectedAlias dependency, and App resets full state on 401', async () => {
  const playgroundSrc = await readFile(
    new URL('../src/management/shadcn/views/PlaygroundView.tsx', import.meta.url),
    'utf8',
  );
  const appSrc = await readFile(
    new URL('../src/management/shadcn/App.tsx', import.meta.url),
    'utf8',
  );

  // Strict CSP: zero inline React style={{ ... }} props in PlaygroundView
  assert.doesNotMatch(playgroundSrc, /style\s*=\s*\{\{/);
  assert.match(playgroundSrc, /<svg[\s\S]*viewBox="0 0 100/);

  // Waterfall renders activeTrace (selected live trace OR dry-run trace), not hardcoded result.trace
  assert.match(playgroundSrc, /activeTrace\.attempts\.map/);
  assert.match(playgroundSrc, /activeTrace\.totalDurationMs/);
  assert.doesNotMatch(playgroundSrc, /result\.trace\.attempts/);

  // loadContext does not re-trigger on selectedAlias and aborts on unmount
  assert.doesNotMatch(playgroundSrc, /\[request,\s*onUnauthenticated,\s*selectedAlias\]/);
  assert.match(playgroundSrc, /controller\.abort\(\)/);

  // App.tsx handleUnauthenticated resets csrfRef, playgroundDraft, canWriteRouting, and canWriteIam
  const unauthMatch = appSrc.match(
    /const handleUnauthenticated = useCallback\(\(\) => \{[\s\S]*?\}, \[providerDiscovery\]\);/,
  );
  assert.ok(unauthMatch, 'handleUnauthenticated callback must exist');
  assert.match(unauthMatch[0], /csrfRef\.current\s*=\s*''/);
  assert.match(unauthMatch[0], /setPlaygroundDraft\(null\)/);
  assert.match(unauthMatch[0], /setCanWriteRouting\(false\)/);
  assert.match(unauthMatch[0], /setCanWriteIam\(false\)/);
});

test('built-in v4 Routing & Playground views localize into Korean and switch live with i18n controller', async () => {
  const root = new FakeNode('div');
  const i18n = createI18n({ initialLocale: 'ko' });
  const okJson = (payload: unknown) => ({
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => '',
    headers: { get: () => null },
  });
  const env: DashboardEnv = {
    document: {
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (ns: string, tag: string) => new FakeNode(tag, ns),
    },
    root,
    initialView: 'routing',
    i18n: {
      getLocale: () => i18n.getLocale(),
      setLocale: (loc) => i18n.setLocale(loc),
      t: (key, fallback, vars) => i18n.translateDynamic(key, fallback, vars),
      translateErrorCode: (code) => i18n.translateErrorCode(code),
      subscribe: (fn) => i18n.subscribe(fn),
    },
    request: async (path) => {
      if (path === '/management/v1/routing-configurations/publication') {
        return okJson({ revision: 1, generation: 1 });
      }
      if (path === '/management/v1/routing-configurations/read') {
        return okJson({
          configuration: {
            schemaVersion: 1,
            providers: [{ id: 'openai-p', kind: 'openai', origin: 'https://api.openai.com' }],
            routes: [
              {
                id: 'route-auto',
                alias: 'auto',
                strategy: 'priority',
                candidates: [
                  {
                    id: 'c1',
                    transportProviderId: 'openai-p',
                    providerId: 'openai',
                    upstreamModelId: 'gpt-4o',
                    providerSlug: null,
                    priority: 1,
                    weight: 100,
                  },
                ],
                research: { enabled: false, sharePrompt: false },
              },
            ],
          },
        });
      }
      if (path === '/management/v1/routing-configurations/list') {
        return okJson({ revisions: [] });
      }
      if (path === '/management/v1/routing/state') {
        return okJson({
          targets: [
            {
              targetKey: 'c1',
              circuit: 'open',
              reason: 'rate-limit',
              latencyEmaMs: 120,
              samples: 3,
            },
          ],
        });
      }
      if (path.startsWith('/management/v1/routing/traces')) {
        return okJson({ data: [] });
      }
      return okJson({ data: [] });
    },
    now: () => 10000,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  };

  const session: DashboardSession = {
    principalId: 'human:admin',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: true,
      routingWrites: true,
      routingDryRun: true,
      routingState: true,
      routingTraces: true,
      iam: true,
      iamWrites: true,
      providerAccounts: false,
      overview: true,
    },
  };

  const dash = mountManagementDashboard(env);
  dash.open(session);
  await flush();

  const koRouting = textOf(root);
  assert.match(koRouting, /라우팅 및 폴백/);
  assert.doesNotMatch(koRouting, /리비전 조회|게시 검토/);
  assert.match(koRouting, /플레이그라운드/);

  // Navigate to Playground in Korean
  const playNav = all(root).find((n) => n.attributes['data-view'] === 'playground');
  assert.ok(playNav, 'Playground nav item should exist');
  playNav.click();
  await flush();

  const koPlayground = textOf(root);
  assert.match(koPlayground, /드라이런 시나리오/);
  assert.match(koPlayground, /드라이런 계획 실행/);
  assert.match(koPlayground, /단계별 라우팅 계획 및 트레이스 워터폴/);

  // Switch live to English and verify immediate re-render on Playground
  i18n.setLocale('en');
  const enPlayground = textOf(root);
  assert.match(enPlayground, /Dry-run scenario/);
  assert.match(enPlayground, /Run dry-run plan/);
  assert.match(enPlayground, /Step-by-step routing plan & trace waterfall/);

  dash.close();
});
