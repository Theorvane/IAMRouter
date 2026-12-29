import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build as esbuild } from 'esbuild';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createI18n } from '../src/management/i18n/index.ts';
import { buildFreeCapacitySegments } from '../src/management/shadcn/lib/provider-usage.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
};

function textOf(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

const SAMPLE_OVERVIEW = {
  scope: 'admin',
  principalId: 'human:owner',
  observedAt: NOW,
  kpis: {
    totalRequests: 1142,
    succeededRequests: 1130,
    failedRequests: 12,
    unknownRequests: 0,
    successRatePct: 98.9,
    errorRatePct: 1.1,
    avgLatencyMs: 420,
    p95LatencyMs: 890,
    totalTokens: 1_841_000,
    promptTokens: 1_200_000,
    completionTokens: 641_000,
    reportedUsageCount: 1142,
    missingUsageCount: 0,
    estimatedCostByCurrency: { USD: '0.42' },
    billedCostByCurrency: { USD: '0.41' },
  },
  quota: {
    mode: 'unlimited',
    configuredPrincipals: 0,
    requestsLimit: null,
    requestsUsed: 1142,
    requestsRemaining: null,
    requestsUtilizationPct: null,
    tokensLimit: null,
    tokensUsed: 1_841_000,
    budgetByCurrency: [],
    blocked: false,
  },
  providerUsage: {
    totalTokens: 1_841_000,
    totalRequests: 1142,
    providers: [
      {
        providerId: 'google',
        displayName: 'Google AI Studio',
        billingTier: 'free',
        isFreeTier: true,
        tokens: 884_000,
        promptTokens: 600_000,
        completionTokens: 284_000,
        requests: 512,
        colorSlot: 1,
      },
      {
        providerId: 'groq',
        displayName: 'Groq',
        billingTier: 'free',
        isFreeTier: true,
        tokens: 497_000,
        promptTokens: 320_000,
        completionTokens: 177_000,
        requests: 340,
        colorSlot: 7,
      },
      {
        providerId: 'openrouter',
        displayName: 'OpenRouter',
        billingTier: 'free',
        isFreeTier: true,
        tokens: 276_000,
        promptTokens: 180_000,
        completionTokens: 96_000,
        requests: 198,
        colorSlot: 3,
      },
      {
        providerId: 'openai',
        displayName: 'OpenAI',
        billingTier: 'payg',
        isFreeTier: false,
        tokens: 184_000,
        promptTokens: 100_000,
        completionTokens: 84_000,
        requests: 92,
        colorSlot: 5,
      },
    ],
    freePool: {
      unit: 'RPD',
      totalCapacity: 2550,
      totalUsed: 1130,
      usedPct: 44,
      providers: [
        {
          providerId: 'groq',
          displayName: 'Groq',
          used: 820,
          limit: 1000,
          remaining: 180,
          unit: 'RPD' as const,
          colorSlot: 7,
        },
        {
          providerId: 'google',
          displayName: 'Google AI Studio',
          used: 260,
          limit: 1500,
          remaining: 1240,
          unit: 'RPD' as const,
          colorSlot: 1,
        },
        {
          providerId: 'openrouter',
          displayName: 'OpenRouter',
          used: 50,
          limit: 50,
          remaining: 0,
          unit: 'RPD' as const,
          colorSlot: 3,
        },
      ],
    },
  },
  providerQuotas: [
    {
      accountId: 'acct-or-free-01',
      providerKind: 'openrouter',
      displayName: 'OpenRouter',
      label: 'OpenRouter Free',
      kind: 'free',
      used: 50,
      remaining: 0,
      limit: 50,
      remainingPct: 0,
      unit: 'RPD',
      resetPolicy: 'midnight_utc',
      resetAtMs: NOW + 12 * 3_600_000,
      cooldownUntilMs: NOW + 42_000,
      status: 'out',
    },
    {
      accountId: 'acct-groq-main',
      providerKind: 'groq',
      displayName: 'Groq',
      label: 'Groq Free Tier',
      kind: 'free',
      used: 820,
      remaining: 180,
      limit: 1000,
      remainingPct: 18,
      unit: 'RPD',
      resetPolicy: 'rolling_24h',
      resetAtMs: NOW + 3 * 3_600_000 + 45 * 60_000,
      cooldownUntilMs: null,
      status: 'warn',
    },
    {
      accountId: 'acct-gemini-01',
      providerKind: 'google',
      displayName: 'Google AI Studio',
      label: 'Gemini AI Studio',
      kind: 'free',
      used: 260,
      remaining: 1240,
      limit: 1500,
      remainingPct: 83,
      unit: 'RPD',
      resetPolicy: 'midnight_pt',
      resetAtMs: NOW + 9 * 3_600_000 + 12 * 60_000,
      cooldownUntilMs: null,
      status: 'ok',
    },
    {
      accountId: 'acct-openai-cap',
      providerKind: 'openai',
      displayName: 'OpenAI',
      label: 'OpenAI Daily Cap',
      kind: 'capped',
      used: 80_000,
      remaining: 420_000,
      limit: 500_000,
      remainingPct: 84,
      unit: 'TPD',
      resetPolicy: 'midnight_utc',
      resetAtMs: NOW + 9 * 3_600_000 + 12 * 60_000,
      cooldownUntilMs: null,
      status: 'ok',
    },
  ],
  topModels: [],
  recentActivity: [],
};

test('built-in Overview hero renders All / Free capacity pool and the quota-limited list with zero inline styles', async () => {
  const root = new FakeNode('div');
  const i18n = createI18n({ navigator: { language: 'en-US' } });
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    now: () => NOW,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    i18n: {
      getLocale: () => i18n.getLocale(),
      setLocale: (loc) => i18n.setLocale(loc),
      t: (key, fallback, vars) => i18n.translateDynamic(key, fallback, vars),
      translateErrorCode: (code) => i18n.translateErrorCode(code),
      subscribe: (fn) => i18n.subscribe(fn),
    },
    async request(path) {
      if (path === '/management/v1/overview') {
        return {
          status: 200,
          ok: true,
          json: async () => SAMPLE_OVERVIEW,
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path.startsWith('/management/v1/usage')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: [], has_more: false, next_cursor: null }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/models') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: [] }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ publication: { revision: 1, generation: 1 } }),
        text: async () => '',
        headers: { get: () => null },
      };
    },
  };

  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
      overview: true,
      providerAccounts: true,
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
  dashboard.open(session);
  await flush();

  // Zero inline style attributes anywhere in the DOM
  assert.equal(
    all(root).some((n) => n.attributes.style !== undefined),
    false,
    'strict CSP forbids inline style attributes',
  );

  // Quota-limited rows in the hero start sorted lowest-remaining first (0% -> 18% -> 83% -> 84%)
  const initialRows = all(root).filter((n) => n.attributes['data-quota-account']);
  assert.deepEqual(
    initialRows.map((n) => n.attributes['data-quota-account']),
    ['acct-or-free-01', 'acct-groq-main', 'acct-gemini-01', 'acct-openai-cap'],
  );

  // "Near limit >=80%" keeps only Groq (82% used)
  const nearFilterBtn = all(root).find((n) => n.attributes['data-ov2-qfilter'] === 'near');
  assert.ok(nearFilterBtn);
  nearFilterBtn.fire('click');
  await flush();
  assert.deepEqual(
    all(root)
      .filter((n) => n.attributes['data-quota-account'])
      .map((n) => n.attributes['data-quota-account']),
    ['acct-groq-main'],
  );

  // "Exhausted · cooldown" keeps the OpenRouter cooldown row
  const exhaustedFilterBtn = all(root).find(
    (n) => n.attributes['data-ov2-qfilter'] === 'exhausted',
  );
  assert.ok(exhaustedFilterBtn);
  exhaustedFilterBtn.fire('click');
  await flush();
  assert.deepEqual(
    all(root)
      .filter((n) => n.attributes['data-quota-account'])
      .map((n) => n.attributes['data-quota-account']),
    ['acct-or-free-01'],
  );

  // Switch the hero to "Free only": 1,130 / 2,550 RPD with proportional SVG segments
  const freeModeBtn = all(root).find((n) => n.attributes['data-ov2-umode'] === 'free');
  assert.ok(freeModeBtn);
  freeModeBtn.fire('click');
  await flush();
  const visible = textOf(root);
  assert.match(visible, /1,130 \/ 2,550 RPD/);
  assert.doesNotMatch(visible, /FreeLLMAPI 가져오기|Import from FreeLLMAPI/i);

  const freeSegRects = all(root).filter(
    (n) => n.tag === 'rect' && (n.attributes.class ?? '').startsWith('ov2-seg ov2-seg-'),
  );
  assert.equal(freeSegRects.length, 3);
  const totalWidth = freeSegRects.reduce((sum, r) => sum + Number(r.attributes.width ?? '0'), 0);
  assert.ok(
    totalWidth >= 430 && totalWidth <= 460,
    `expected ~44% of 1000 width, got ${totalWidth}`,
  );

  // Switch locale to Korean and confirm Korean UI labels
  i18n.setLocale('ko');
  await flush();
  const koText = textOf(root);
  assert.match(koText, /무료만 보기/);
  assert.match(koText, /할당량 제한 공급자 잔여량/);
  assert.match(koText, /쿨다운/);
});

test('shadcn UsageQuotaHeroCard and ProvidersView SSR cleanly in en/ko with zero inline style attributes', async () => {
  // Verify free capacity segment math directly
  const segs = buildFreeCapacitySegments(SAMPLE_OVERVIEW.providerUsage.freePool.providers, 2550);
  assert.equal(segs.length, 3);
  const sumWidths = segs.reduce((sum, s) => sum + s.width, 0);
  assert.ok(sumWidths >= 435 && sumWidths <= 455, `expected ~44% width of 1000, got ${sumWidths}`);

  const ssrBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PreferencesProvider } from './src/management/shadcn/lib/preferences.tsx';
        import { UsageQuotaHeroCard } from './src/management/shadcn/components/UsageQuotaHeroCard.tsx';
        import { ProvidersView } from './src/management/shadcn/views/ProvidersView.tsx';

        export function renderAll(locale: 'en' | 'ko', overview: any) {
          const noop = async () => new Response('{}', { status: 200 });
          const html = renderToStaticMarkup(
            React.createElement(
              PreferencesProvider,
              { initialLocale: locale, initialTheme: 'dark' },
              React.createElement(
                'div',
                null,
                React.createElement(UsageQuotaHeroCard, {
                  overview,
                  nowMs: overview.observedAt,
                }),
                React.createElement(ProvidersView, {
                  request: noop,
                  providerAccountsEnabled: true,
                  onUnauthenticated: () => {},
                  initialAccounts: [
                    {
                      accountId: 'acct-groq-01',
                      providerKind: 'groq',
                      label: 'Groq Primary',
                      origin: 'https://api.groq.com',
                      enabled: true,
                      authMechanism: 'api_key',
                      billingTier: 'free',
                      quotaUnit: 'RPD',
                      quotaLimit: 1000,
                      quotaResetPolicy: 'rolling_24h',
                      cooldownUntilMs: null,
                      credentialConfigured: true,
                      credentialKeyVersion: 'wk-1',
                      credentialUpdatedAtMs: overview.observedAt,
                      updatedAtMs: overview.observedAt,
                    },
                    {
                      accountId: 'custom-vllm-01',
                      providerKind: 'custom',
                      label: 'My vLLM',
                      origin: 'https://vllm.example.com',
                      enabled: true,
                      authMechanism: 'keyless_or_api_key',
                      billingTier: 'payg',
                      quotaUnit: null,
                      quotaLimit: null,
                      quotaResetPolicy: null,
                      cooldownUntilMs: null,
                      credentialConfigured: false,
                      credentialKeyVersion: null,
                      credentialUpdatedAtMs: null,
                      updatedAtMs: overview.observedAt,
                    },
                  ],
                }),
              ),
            ),
          );
          return html;
        }
      `,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });

  const code = ssrBuild.outputFiles[0]?.text ?? '';
  const modObj: { exports: { renderAll?: (locale: 'en' | 'ko', overview: unknown) => string } } = {
    exports: {},
  };
  new Function('exports', 'module', 'require', 'process', 'Buffer', code)(
    modObj.exports,
    modObj,
    createRequire(import.meta.url),
    process,
    Buffer,
  );
  const renderAll = modObj.exports.renderAll;
  assert.ok(renderAll);

  const enHtml = renderAll('en', SAMPLE_OVERVIEW);
  assert.doesNotMatch(enHtml, /\bstyle=/iu, 'strict CSP: zero inline style= attributes');
  assert.match(enHtml, /Token usage &amp; free quota/u);
  assert.match(enHtml, /All usage/u);
  assert.match(enHtml, /Free only/u);
  assert.match(enHtml, /Quota-limited providers \(4\)/u);
  assert.match(enHtml, /OpenRouter Free/u);
  assert.match(enHtml, /Cooldown/u);
  assert.match(enHtml, /Groq Free Tier/u);
  assert.match(enHtml, /Warning · 18% left/u);
  assert.match(enHtml, /Gemini AI Studio/u);
  assert.match(enHtml, /83% left/u);
  assert.match(enHtml, /OpenAI Daily Cap/u);
  // List-first /providers UX: shows toolbar CTAs, filter pills, rows, and zero 42-card catalog wall on main surface
  assert.match(enHtml, /\+ Add Provider/u);
  assert.doesNotMatch(enHtml, /\+ Custom Provider|Custom \(/u);
  assert.match(enHtml, /Groq Primary/u);
  assert.match(enHtml, /Encrypted · wk-1/u);
  assert.match(enHtml, /My vLLM/u);
  assert.match(enHtml, /Unavailable/u);
  assert.match(enHtml, /Settings/u);
  assert.doesNotMatch(enHtml, /Native provider catalog/u);
  assert.doesNotMatch(
    enHtml,
    /Codex Account/u,
    '42-card catalog wall must not clutter initial /providers surface',
  );
  assert.doesNotMatch(enHtml, /FreeLLMAPI 가져오기|Import from FreeLLMAPI/iu);

  const koHtml = renderAll('ko', SAMPLE_OVERVIEW);
  assert.doesNotMatch(koHtml, /\bstyle=/iu, 'strict CSP: zero inline style= attributes in Korean');
  assert.match(koHtml, /전체 사용량/u);
  assert.match(koHtml, /무료만 보기/u);
  assert.match(koHtml, /할당량 제한 공급자 잔여량/u);
  assert.match(koHtml, /쿨다운/u);
  assert.match(koHtml, /주의/u);
  assert.match(koHtml, /\+ 공급자 추가/u);
  assert.doesNotMatch(koHtml, /\+ 커스텀 공급자|커스텀 \(/u);
  assert.match(koHtml, /암호화됨 · wk-1/u);
  assert.match(koHtml, /사용 불가/u);
  assert.match(koHtml, /설정/u);
  assert.doesNotMatch(koHtml, /네이티브 공급자 카탈로그/u);
  assert.doesNotMatch(koHtml, /FreeLLMAPI 가져오기|Import from FreeLLMAPI/iu);
  // P3: WCAG AA contrast pill classes in both themes
  assert.match(enHtml, /text-red-700 dark:bg-red-500\/15 dark:text-red-400/u);
  assert.match(enHtml, /text-amber-700 dark:bg-amber-500\/15 dark:text-amber-400/u);
  assert.match(enHtml, /text-emerald-700 dark:bg-emerald-500\/15 dark:text-emerald-400/u);

  // P3: Exhausted (remaining === 0, no cooldown) renders distinct Exhausted / 소진됨 badge
  const exhaustedOverview = {
    ...SAMPLE_OVERVIEW,
    providerQuotas: [
      {
        ...SAMPLE_OVERVIEW.providerQuotas[0],
        accountId: 'acct-exhausted-01',
        label: 'Groq Exhausted',
        remaining: 0,
        remainingPct: 0,
        cooldownUntilMs: null,
        status: 'out',
      },
    ],
  };
  const exEnHtml = renderAll('en', exhaustedOverview);
  const exKoHtml = renderAll('ko', exhaustedOverview);
  assert.match(exEnHtml, /Exhausted/u);
  assert.match(exKoHtml, /소진/u);
});

test('review 6405761728 P2/P3 built-in dashboard regressions: v6 stacked bar with real usage rows, Exhausted badge, full catalog, quota validation, Cloudflare rotation, keyless draft preservation', async () => {
  const root = new FakeNode('div');
  const writes: unknown[] = [];

  const overviewWithExhausted = {
    ...SAMPLE_OVERVIEW,
    providerUsage: {
      ...SAMPLE_OVERVIEW.providerUsage,
      freePool: {
        ...SAMPLE_OVERVIEW.providerUsage.freePool,
        otherUnitCount: 2,
      },
    },
    providerQuotas: [
      ...SAMPLE_OVERVIEW.providerQuotas,
      {
        accountId: 'acct-exhausted-only',
        providerKind: 'cerebras',
        displayName: 'Cerebras Inference',
        label: 'Cerebras Exhausted',
        kind: 'free',
        used: 1000,
        remaining: 0,
        limit: 1000,
        remainingPct: 0,
        unit: 'RPD',
        resetPolicy: 'midnight_utc',
        resetAtMs: NOW + 7_200_000,
        cooldownUntilMs: null,
        status: 'out',
      },
    ],
  };

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    now: () => NOW,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    async request(path, init) {
      if (path === '/management/v1/overview') {
        return {
          status: 200,
          ok: true,
          json: async () => overviewWithExhausted,
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path.startsWith('/management/v1/usage')) {
        // Non-empty usage rows: P2-3 ensures All usage still renders finalized v6 stacked bar!
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [
              {
                requestId: 'r1',
                attemptId: 'a1',
                modelAlias: 'gemini/flash',
                actualInferenceProviderId: 'google',
                outcome: 'succeeded',
                occurredAt: NOW - 10_000,
                usage: { status: 'reported', totalTokens: 88400 },
              },
            ],
            has_more: false,
            next_cursor: null,
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/providers/catalog') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: PROVIDER_CATALOG }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/provider-accounts') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [
              {
                accountId: 'acct-cf-01',
                providerKind: 'cloudflare',
                label: 'Cloudflare Edge',
                origin: 'https://api.cloudflare.com',
                enabled: true,
                authMechanism: 'account_id_token',
                billingTier: 'free',
                quotaUnit: 'NEURONS_DAY',
                quotaLimit: 10000,
                quotaResetPolicy: 'midnight_utc',
                cooldownUntilMs: null,
                credentialConfigured: true,
                credentialKeyVersion: 'wk-1',
                credentialUpdatedAtMs: NOW,
                updatedAtMs: NOW,
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/provider-accounts/write') {
        writes.push(init?.body);
        return {
          status: 200,
          ok: true,
          json: async () => ({ account: { credentialKeyVersion: 'wk-2' } }),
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
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open({
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
      overview: true,
      providerAccounts: true,
    },
  });
  await flush();

  // P2-3: All usage mode with non-empty usageRows renders the hero stacked bar + legend + Free/Paid pills
  assert.ok(
    all(root).some((n) => n.attributes.class === 'ov2-track'),
    'expected hero ov2-track even when /management/v1/usage returns real rows',
  );
  assert.ok(
    all(root).some((n) => n.attributes.class === 'ov2-legend'),
    'expected hero ov2-legend in All usage mode',
  );
  const overviewText = textOf(root);
  assert.match(overviewText, /Free/u);
  assert.match(overviewText, /Paid/u);
  // P3: Exhausted vs Cooldown distinction
  assert.match(overviewText, /Exhausted/u);
  assert.match(overviewText, /Cooldown/u);

  // Switch to Free only mode and verify otherUnitCount note appears
  const freeModeBtn = all(root).find((n) => n.attributes['data-ov2-umode'] === 'free');
  assert.ok(freeModeBtn);
  freeModeBtn.fire('click');
  await flush();
  assert.match(textOf(root), /2 more free accounts use other quota units/u);

  // Switch to Providers view
  const provNav = all(root).find((n) => n.attributes['data-view'] === 'providers');
  assert.ok(provNav);
  provNav.fire('click');
  await flush();

  // List-first: 0 catalog cards on initial /providers load; opening + Add Provider modal renders all 42 without truncation
  assert.equal(
    all(root).filter((n) => (n.attributes['data-action'] ?? '').startsWith('pa-catalog-connect:'))
      .length,
    0,
    'main /providers surface must not show the 42-card catalog wall',
  );

  // P2-5: Cloudflare rotate form shows Account ID input, rejects empty Account ID, and sends accountIdentifier
  const rotateBtn = all(root).find((n) => n.attributes['data-action'] === 'pa-rotate:acct-cf-01');
  assert.ok(rotateBtn);
  rotateBtn.fire('click');
  await flush();
  const rotateIdentInput = all(root).find(
    (n) => n.attributes['data-field'] === 'pa-rotate-account-identifier',
  );
  const rotateSecretInput = all(root).find(
    (n) => n.attributes['data-field'] === 'pa-rotate-secret',
  );
  const rotateForm = all(root).find((n) => n.attributes['data-form'] === 'pa-rotate');
  assert.ok(rotateIdentInput && rotateSecretInput && rotateForm);
  rotateSecretInput.value = ':only-token';
  rotateForm.fire('submit');
  await flush();
  assert.equal(writes.length, 0, 'Cloudflare rotation must reject :only-token without Account ID');
  rotateIdentInput.value = 'cfacct1234567890';
  rotateSecretInput.value = 'synthetic-cf-new-token';
  rotateForm.fire('submit');
  await flush();
  assert.deepEqual(writes[0], {
    action: 'rotate-credential',
    accountId: 'acct-cf-01',
    accountIdentifier: 'cfacct1234567890',
    credential: 'synthetic-cf-new-token',
  });

  // Open + Add Provider modal and verify supported catalog providers render without truncation
  const openCatModalBtn = all(root).find((n) => n.attributes['data-action'] === 'pa-open-catalog');
  assert.ok(openCatModalBtn);
  openCatModalBtn.fire('click');
  await flush();
  const catalogConnectBtns = all(root).filter((n) =>
    (n.attributes['data-action'] ?? '').startsWith('pa-catalog-connect:'),
  );
  assert.equal(catalogConnectBtns.length, PROVIDER_CATALOG.length);
  assert.equal(catalogConnectBtns.length, 12);
  assert.equal(
    all(root).some((n) => n.attributes['data-action'] === 'pa-catalog-connect:kilo'),
    false,
  );

  // Selecting a supported provider prefills its pinned origin and has no keyless/custom flow.
  const groqBtn = all(root).find((n) => n.attributes['data-action'] === 'pa-catalog-connect:groq');
  assert.ok(groqBtn);
  groqBtn.fire('click');
  await flush();
  const labelInput = all(root).find((n) => n.attributes['data-field'] === 'pa-label');
  const quotaInput = all(root).find((n) => n.attributes['data-field'] === 'pa-quota-limit');
  const keylessBox = all(root).find((n) => n.attributes['data-field'] === 'pa-keyless');
  const createForm = all(root).find((n) => n.attributes['data-form'] === 'pa-create');
  assert.ok(labelInput && quotaInput && createForm);
  assert.equal(keylessBox, undefined);
  assert.equal(
    all(root).find((n) => n.attributes['data-field'] === 'pa-origin')?.value,
    'https://api.groq.com',
  );
  labelInput.value = 'My Groq Label';
  labelInput.fire('input');
  assert.equal(labelInput.value, 'My Groq Label');
  const secretInput = all(root).find((n) => n.attributes['data-field'] === 'pa-credential');
  assert.ok(secretInput);

  // P2-4: Invalid quota limit ("0") shows validation error and aborts submit
  secretInput.value = 'synthetic-groq-key';
  quotaInput.value = '0';
  quotaInput.fire('input');
  createForm.fire('submit');
  await flush();
  assert.equal(writes.length, 1, 'invalid quota limit must abort create submission');
  assert.match(textOf(root), /positive whole number/i);

  // P2-4: Blank quota limit on create sends explicit quotaLimit: null
  const quotaInputAfter = all(root).find((n) => n.attributes['data-field'] === 'pa-quota-limit');
  const secretInputAfter = all(root).find((n) => n.attributes['data-field'] === 'pa-credential');
  const createFormAfter = all(root).find((n) => n.attributes['data-form'] === 'pa-create');
  assert.ok(quotaInputAfter && secretInputAfter && createFormAfter);
  quotaInputAfter.value = '';
  quotaInputAfter.fire('input');
  secretInputAfter.value = 'synthetic-groq-key';
  createFormAfter.fire('submit');
  await flush();
  assert.equal(writes.length, 2);
  const blankQuotaPayload = writes[1] as Record<string, unknown>;
  assert.equal(blankQuotaPayload.quotaLimit, null);
  assert.equal(blankQuotaPayload.quotaUnit, null);
  assert.equal(blankQuotaPayload.quotaResetPolicy, null);
  assert.equal(blankQuotaPayload.providerKind, 'groq');
  assert.equal(blankQuotaPayload.origin, 'https://api.groq.com');
});
