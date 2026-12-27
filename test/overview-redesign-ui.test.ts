import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build as esbuild } from 'esbuild';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { en } from '../src/management/i18n/en.ts';
import { createI18n } from '../src/management/i18n/index.ts';
import { ko } from '../src/management/i18n/ko.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

function textOf(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const HOUR = 3_600_000;

const quotaRow = (r: Record<string, unknown>) => ({
  providerKind: 'groq',
  displayName: 'Groq',
  kind: 'free',
  unit: 'RPD',
  resetPolicy: 'midnight_utc',
  resetAtMs: NOW + 9 * HOUR,
  cooldownUntilMs: null,
  ...r,
});

const OVERVIEW = {
  scope: 'admin',
  principalId: 'human:owner',
  observedAt: NOW,
  kpis: {
    totalRequests: 9000,
    succeededRequests: 8900,
    failedRequests: 100,
    unknownRequests: 0,
    successRatePct: 98.9,
    errorRatePct: 1.1,
    avgLatencyMs: 420,
    p95LatencyMs: 890,
    totalTokens: 1_000_000,
    promptTokens: 600_000,
    completionTokens: 400_000,
    reportedUsageCount: 9000,
    missingUsageCount: 0,
    estimatedCostByCurrency: {},
    billedCostByCurrency: {},
    window24h: {
      requests: 4820,
      attempts: 4834,
      succeeded: 4790,
      failed: 44,
      successRatePct: 99.2,
      avgLatencyMs: 340,
      fallbackAttempts: 14,
      truncated: false,
    },
  },
  quota: {
    mode: 'unlimited',
    configuredPrincipals: 0,
    requestsLimit: null,
    requestsUsed: 9000,
    requestsRemaining: null,
    requestsUtilizationPct: null,
    tokensLimit: null,
    tokensUsed: 1_000_000,
    budgetByCurrency: [],
    blocked: false,
  },
  providerUsage: {
    totalTokens: 1_000_000,
    totalRequests: 9000,
    providers: [
      ['groq', 'Groq', 310_000, true, 7],
      ['openrouter', 'OpenRouter', 240_000, false, 3],
      ['google', 'Gemini Free', 180_000, true, 1],
      ['cerebras', 'Cerebras', 160_000, true, 2],
      ['mistral', 'Mistral', 60_000, true, 4],
      ['nvidia', 'NVIDIA NIM', 50_000, true, 6],
    ].map(([providerId, displayName, tokens, isFreeTier, colorSlot]) => ({
      providerId,
      displayName,
      billingTier: isFreeTier ? 'free' : 'payg',
      isFreeTier,
      tokens,
      promptTokens: 0,
      completionTokens: 0,
      requests: 100,
      colorSlot,
    })),
    freePool: {
      unit: 'RPD',
      totalCapacity: 2550,
      totalUsed: 1130,
      usedPct: 44,
      otherUnitCount: 0,
      providers: [
        {
          providerId: 'groq',
          displayName: 'Groq',
          used: 820,
          limit: 1000,
          remaining: 180,
          unit: 'RPD',
          colorSlot: 7,
        },
        {
          providerId: 'google',
          displayName: 'Gemini Free',
          used: 260,
          limit: 1500,
          remaining: 1240,
          unit: 'RPD',
          colorSlot: 1,
        },
        {
          providerId: 'openrouter',
          displayName: 'OpenRouter',
          used: 50,
          limit: 50,
          remaining: 0,
          unit: 'RPD',
          colorSlot: 3,
        },
      ],
    },
  },
  providerQuotas: [
    quotaRow({
      accountId: 'acct-or',
      providerKind: 'openrouter',
      label: 'OpenRouter Free',
      used: 50,
      limit: 50,
      remaining: 0,
      remainingPct: 0,
      status: 'out',
    }),
    quotaRow({
      accountId: 'acct-groq',
      label: 'Groq Free Tier',
      used: 820,
      limit: 1000,
      remaining: 180,
      remainingPct: 18,
      status: 'warn',
    }),
    quotaRow({
      accountId: 'acct-gemini',
      providerKind: 'google',
      label: 'Gemini AI Studio',
      used: 260,
      limit: 1500,
      remaining: 1240,
      remainingPct: 83,
      status: 'ok',
    }),
    quotaRow({
      accountId: 'acct-cool',
      providerKind: 'cerebras',
      label: 'Cerebras Free',
      used: 10,
      limit: 1000,
      remaining: 990,
      remainingPct: 99,
      status: 'out',
      cooldownUntilMs: NOW + 60_000,
    }),
  ],
  topModels: [
    {
      modelAlias: 'auto',
      requests: 10,
      succeeded: 9,
      failed: 1,
      totalTokens: 100,
      avgLatencyMs: 300,
    },
  ],
  recentActivity: [
    {
      requestId: 'req-1',
      occurredAt: NOW - 2 * 60_000,
      modelAlias: 'auto:coding',
      outcome: 'failed',
      latencyMs: 120,
      totalTokens: null,
      estimatedCost: null,
      principalId: 'human:someone',
    },
    {
      requestId: 'req-2',
      occurredAt: NOW - 3 * 60_000,
      modelAlias: 'auto',
      outcome: 'succeeded',
      latencyMs: 90,
      totalTokens: 10,
      estimatedCost: null,
      principalId: 'human:someone',
    },
  ],
};

const SELF_OVERVIEW = {
  ...OVERVIEW,
  scope: 'self',
  principalId: 'human:member',
  providerQuotas: [],
  recentActivity: [
    {
      requestId: 'req-9',
      occurredAt: NOW - 60_000,
      modelAlias: 'auto',
      outcome: 'failed',
      latencyMs: 50,
      totalTokens: null,
      estimatedCost: null,
    },
  ],
};

const PROVIDER_ACCOUNTS = [
  { accountId: 'a1', providerKind: 'groq', enabled: true, billingTier: 'free', quotaLimit: 1000 },
  { accountId: 'a2', providerKind: 'google', enabled: true, billingTier: 'free', quotaLimit: 1500 },
  { accountId: 'a3', providerKind: 'openai', enabled: true, billingTier: 'payg', quotaLimit: null },
  {
    accountId: 'a4',
    providerKind: 'mistral',
    enabled: false,
    billingTier: 'free',
    quotaLimit: 100,
  },
];

const ROUTING_CONFIGURATION = {
  providers: [],
  routes: [
    {
      id: 'r-auto',
      alias: 'auto',
      strategy: 'jev-research',
      sharePrompt: false,
      candidates: [
        {
          id: 'c2',
          transportProviderId: 'cerebras',
          providerId: 'cerebras',
          upstreamModelId: 'm',
          providerSlug: null,
          priority: 20,
        },
        {
          id: 'c1',
          transportProviderId: 'groq',
          providerId: 'groq',
          upstreamModelId: 'm',
          providerSlug: null,
          priority: 10,
        },
      ],
    },
    {
      id: 'r-coding',
      alias: 'auto:coding',
      strategy: 'priority',
      sharePrompt: false,
      candidates: [
        {
          id: 'c3',
          transportProviderId: 'openrouter',
          providerId: 'openrouter',
          upstreamModelId: 'm',
          providerSlug: null,
          priority: 0,
        },
      ],
    },
  ],
};

function json(body: unknown, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => '',
    headers: { get: () => null },
  };
}

function mount(opts: {
  self: boolean;
  locale?: 'en' | 'ko';
  overview?: unknown;
  initialView?: 'models';
  routingWrite?: boolean;
  routingRead?: (body: unknown) => ReturnType<typeof json>;
}) {
  const root = new FakeNode('div');
  const i18n = createI18n({ navigator: { language: opts.locale === 'ko' ? 'ko-KR' : 'en-US' } });
  const requested: string[] = [];
  const env: DashboardEnv = {
    ...(opts.initialView ? { initialView: opts.initialView } : {}),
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
    async request(path, init) {
      requested.push(path);
      if (path === '/management/v1/overview')
        return json(opts.overview ?? (opts.self ? SELF_OVERVIEW : OVERVIEW));
      if (path === '/management/v1/routing-configurations/read' && opts.routingRead)
        return opts.routingRead(init?.body);
      if (path.startsWith('/management/v1/usage'))
        return json({ object: 'list', data: [], has_more: false, next_cursor: null });
      if (path === '/management/v1/models') return json({ object: 'list', data: [] });
      if (path === '/management/v1/provider-accounts') return json({ data: PROVIDER_ACCOUNTS });
      if (path === '/management/v1/routing-configurations/read')
        return json({
          publication: { revision: 3, generation: 3 },
          configuration: ROUTING_CONFIGURATION,
        });
      return json({});
    },
  };
  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = opts.self
    ? {
        principalId: 'human:member',
        authMethod: 'standard',
        capabilities: {
          usage: true,
          audit: false,
          routingConfiguration: false,
          approvedRegistry: false,
          tokenWrites: false,
          routingWrites: false,
          overview: true,
          providerAccounts: true,
        },
        permissions: {
          isAdmin: false,
          iamRead: false,
          iamWrite: false,
          usageReadAll: false,
          usageReadSelf: true,
          tokenManage: false,
          tokenManageSelf: true,
          routingRead: false,
          routingWrite: false,
          auditRead: false,
        },
      }
    : {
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
          jevChoice: true,
        },
        jevChoice: { configured: true, origin: 'https://jev.example.test' },
        permissions: {
          isAdmin: true,
          iamRead: true,
          iamWrite: true,
          usageReadAll: true,
          usageReadSelf: true,
          tokenManage: true,
          tokenManageSelf: true,
          routingRead: true,
          routingWrite: opts.routingWrite ?? true,
          auditRead: true,
        },
      };
  dashboard.open(session);
  return { root, i18n, requested };
}

const byAttr = (root: FakeNode, name: string, value?: string) =>
  all(root).filter((n) =>
    value === undefined ? n.attributes[name] !== undefined : n.attributes[name] === value,
  );

for (const outcome of ['success', 'publication-error', 'revision-error', 'unavailable'] as const) {
  test(`Models to Overview settles routing without duplicate reads: ${outcome}`, async () => {
    let reads = 0;
    const { root, requested } = mount({
      self: outcome === 'unavailable',
      initialView: 'models',
      routingWrite: false,
      routingRead: (body) => {
        reads++;
        const revision = (body as { revision?: number | null }).revision;
        if (outcome === 'publication-error' || (outcome === 'revision-error' && revision === 3))
          return json({}, 503);
        return json({
          publication: { revision: 3, generation: 3 },
          configuration: ROUTING_CONFIGURATION,
        });
      },
    });
    await flush();
    assert.equal(reads, 0);
    const overview = byAttr(root, 'data-view', 'overview')[0];
    assert.ok(overview);
    overview.click();
    overview.click();
    await flush();
    const kpi = byAttr(root, 'data-ov2-kpi', 'routing')[0];
    const routes = byAttr(root, 'data-ov2', 'routes')[0];
    assert.ok(kpi && routes);
    assert.doesNotMatch(textOf(kpi), /Loading/u);
    assert.doesNotMatch(textOf(routes), /Loading routes/u);
    if (outcome === 'success') {
      assert.match(textOf(routes), /Published rev 3/u);
      assert.match(textOf(routes), /auto:coding/u);
    } else {
      assert.match(textOf(kpi), /Routing configuration is not readable/u);
      assert.match(textOf(routes), /Routing configuration is not available for this session/u);
    }
    assert.equal(reads, outcome === 'unavailable' ? 0 : outcome === 'publication-error' ? 1 : 2);
    if (outcome === 'unavailable')
      assert.equal(requested.includes('/management/v1/routing-configurations/read'), false);
  });
}

test('built-in Overview: deduplicated 4-KPI strip, single hero card, and operational pulse (admin)', async () => {
  const { root, requested } = mount({ self: false });
  await flush();

  // Strict CSP: no inline styles anywhere
  assert.equal(
    all(root).some((n) => n.attributes.style !== undefined),
    false,
  );

  // Exactly one usage surface: the hero card. No legacy duplicate blocks.
  assert.equal(byAttr(root, 'data-ov2', 'hero').length, 1);
  assert.equal(byAttr(root, 'data-overview-umode').length, 0, 'legacy usage toggle removed');
  assert.equal(byAttr(root, 'data-quota-sort').length, 0, 'legacy sort control removed');
  assert.equal(byAttr(root, 'data-quota-filter').length, 0, 'legacy free filter removed');
  assert.equal(
    all(root).some((n) => (n.attributes.class ?? '').includes('dash-quota-grid')),
    false,
  );
  assert.equal(
    all(root).some((n) => (n.attributes.class ?? '').split(' ').includes('dash-kpis')),
    false,
  );
  const text = textOf(root);
  assert.doesNotMatch(text, /Token Usage by Provider/u);
  assert.doesNotMatch(text, /Top models & routes/u);
  assert.doesNotMatch(text, /Remaining Quota \(Quota-Limited Providers\)/u);
  assert.equal((text.match(/Token usage & free quota/gu) ?? []).length, 1);

  // Row 1: four KPI tiles, numbers + pills only (no bar charts inside)
  const kpis = byAttr(root, 'data-ov2-kpi');
  assert.deepEqual(
    kpis.map((k) => k.attributes['data-ov2-kpi']),
    ['providers', 'requests24h', 'freeQuota', 'routing'],
  );
  for (const k of kpis)
    assert.equal(
      all(k).some((n) => n.tag === 'svg'),
      false,
    );
  const kpiText = kpis.map((k) => textOf(k));
  assert.match(kpiText[0] ?? '', /3 \/ 4/u);
  assert.match(kpiText[0] ?? '', /Free quota 2 · Unlimited 1/u);
  assert.match(kpiText[1] ?? '', /4,820/u);
  assert.match(kpiText[1] ?? '', /99\.2% ok/u);
  assert.match(kpiText[1] ?? '', /Avg 340 ms · 14 fallback attempts/u);
  assert.match(kpiText[2] ?? '', /55\.7%/u);
  assert.match(kpiText[2] ?? '', /1,420 RPD left/u);
  assert.match(kpiText[2] ?? '', /1,130 of 2,550 RPD used/u);
  assert.match(kpiText[3] ?? '', /Live/u);
  assert.match(kpiText[3] ?? '', /2 active routes · jev\.example\.test/u);
  assert.ok(requested.includes('/management/v1/provider-accounts'));

  // Row 2: hero all-usage mode — top 4 + others, divider, quota list
  const hero = byAttr(root, 'data-ov2', 'hero')[0];
  assert.ok(hero);
  assert.match(textOf(hero), /1M tokens/u);
  assert.match(textOf(hero), /Top 4 providers \+ 2 others/u);
  assert.match(textOf(hero), /Others \(2\)/u);
  assert.equal(byAttr(hero, 'data-ov2', 'hero-divider').length, 1);
  const allRects = all(hero).filter(
    (n) => n.tag === 'rect' && (n.attributes.class ?? '').includes('ov2-seg'),
  );
  assert.equal(allRects.length, 5);

  // Quota-limited list with filter pills
  const pills = byAttr(hero, 'data-ov2-qfilter');
  assert.deepEqual(
    pills.map((p) => [p.attributes['data-ov2-qfilter'], p.attributes['aria-pressed']]),
    [
      ['all', 'true'],
      ['near', 'false'],
      ['exhausted', 'false'],
    ],
  );
  assert.match(textOf(hero), /All \(4\)/u);
  assert.match(textOf(hero), /Near limit ≥80% \(1\)/u);
  assert.match(textOf(hero), /Exhausted · cooldown \(2\)/u);
  const rowIds = () =>
    byAttr(root, 'data-quota-account').map((n) => n.attributes['data-quota-account']);
  assert.deepEqual(rowIds(), ['acct-or', 'acct-groq', 'acct-gemini', 'acct-cool']);
  assert.match(textOf(hero), /820 \/ 1,000 RPD/u);
  assert.match(textOf(hero), /Warning · 18% left/u);

  byAttr(root, 'data-ov2-qfilter', 'near')[0]?.fire('click');
  await flush();
  assert.deepEqual(rowIds(), ['acct-groq']);
  byAttr(root, 'data-ov2-qfilter', 'exhausted')[0]?.fire('click');
  await flush();
  assert.deepEqual(rowIds(), ['acct-or', 'acct-cool']);
  assert.equal(
    byAttr(root, 'data-ov2-qfilter', 'exhausted')[0]?.attributes['aria-pressed'],
    'true',
  );

  // Toggle Free only: used free tokens scaled against total free capacity
  byAttr(root, 'data-ov2-umode', 'free')[0]?.fire('click');
  await flush();
  const heroFree = byAttr(root, 'data-ov2', 'hero')[0];
  assert.ok(heroFree);
  assert.equal(byAttr(root, 'data-ov2-umode', 'free')[0]?.attributes['aria-pressed'], 'true');
  assert.match(textOf(heroFree), /1,130 \/ 2,550 RPD/u);
  assert.match(textOf(heroFree), /44\.3% of free capacity used \(55\.7% left\)/u);
  assert.match(textOf(heroFree), /Remaining 1,420 \(55\.7%\)/u);
  const freeRects = all(heroFree).filter(
    (n) => n.tag === 'rect' && (n.attributes.class ?? '').includes('ov2-seg'),
  );
  const freeWidth = freeRects.reduce((sum, r) => sum + Number(r.attributes.width ?? 0), 0);
  assert.ok(freeWidth > 430 && freeWidth < 450, `free bar ~44% wide, got ${freeWidth}`);
  // Filter selection survives the mode switch
  assert.deepEqual(rowIds(), ['acct-or', 'acct-cool']);

  // Row 3: pulse cards
  const routes = byAttr(root, 'data-ov2', 'routes')[0];
  const events = byAttr(root, 'data-ov2', 'events')[0];
  assert.ok(routes && events);
  assert.match(textOf(routes), /auto · Jev Choice/u);
  assert.match(textOf(routes), /groq → cerebras/u);
  assert.match(textOf(routes), /auto:coding · Priority/u);
  assert.match(textOf(routes), /Manage routing/u);
  assert.match(textOf(events), /Cerebras Free is in cooldown/u);
  assert.match(textOf(events), /OpenRouter Free quota exhausted/u);
  assert.match(textOf(events), /auto:coding request failed/u);
  assert.match(textOf(events), /2m ago/u);
  assert.doesNotMatch(textOf(events), /human:someone/u);

  assert.equal(
    all(root).some((n) => n.attributes.style !== undefined),
    false,
  );
});

test('built-in Overview keeps self-scoped members isolated (no provider accounts, no quota rows, no principal ids)', async () => {
  const { root, requested } = mount({ self: true });
  await flush();
  assert.equal(requested.includes('/management/v1/provider-accounts'), false);
  assert.equal(byAttr(root, 'data-quota-account').length, 0);
  const text = textOf(root);
  assert.match(text, /Admin only/u);
  assert.match(text, /Per-provider quota rows are visible to administrators only\./u);
  assert.match(text, /Personal usage only/u);
  assert.doesNotMatch(text, /human:someone/u);
  assert.doesNotMatch(text, /Manage routing/u, 'routing link hidden without routing read');
  assert.equal(byAttr(root, 'data-ov2', 'hero').length, 1);
  assert.equal(
    all(root).some((n) => n.attributes.style !== undefined),
    false,
  );
});

test('built-in Overview renders Korean labels from the approved mockup', async () => {
  const { root } = mount({ self: false, locale: 'ko' });
  await flush();
  const text = textOf(root);
  for (const label of [
    '활성 공급자',
    '24시간 요청',
    '무료 잔여 할당량',
    '라우팅 · Jev Choice',
    '토큰 사용량 및 무료 할당량',
    '전체 사용량',
    '무료만 보기',
    '할당량 제한 공급자 잔여량 (4개)',
    '임박 ≥80% (1)',
    '소진·쿨다운 (2)',
    '활성 라우트 및 폴백 상태',
    '최근 이벤트 및 알림',
    '라우팅 관리 →',
  ]) {
    assert.ok(text.includes(label), `missing Korean label: ${label}`);
  }
});

test('overview.v2 i18n keys have full en/ko parity and the built-in CSS defines neutral light/dark hero tokens', async () => {
  const enKeys = Object.keys(en).filter((k) => k.startsWith('overview.v2.'));
  const koKeys = Object.keys(ko).filter((k) => k.startsWith('overview.v2.'));
  assert.ok(enKeys.length > 60);
  assert.deepEqual([...enKeys].sort(), [...koKeys].sort());
  for (const key of enKeys) {
    const koValue = (ko as Record<string, string>)[key];
    assert.ok(koValue && koValue.trim().length > 0, `empty ko value for ${key}`);
  }
  const css = await readFile('src/management/builtin-management-css.ts', 'utf8');
  for (const token of [
    '.ov2-kpis',
    '.ov2-hero',
    '.ov2-hero-divider',
    '.ov2-qrow',
    '.ov2-pulse',
    '.ov2-seg-1',
    '.ov2-seg-other',
  ]) {
    assert.ok(css.includes(token), `missing CSS rule ${token}`);
  }
  assert.match(css, /--tv-accent:\s*#c8135b/u);
  assert.match(css, /--tv-accent:\s*#ff4d94/u);
});

async function loadShadcnRenderer() {
  const ssrBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PreferencesProvider } from './src/management/shadcn/lib/preferences.tsx';
        import { OverviewKpiStrip } from './src/management/shadcn/components/OverviewKpiStrip.tsx';
        import { UsageQuotaHeroCard } from './src/management/shadcn/components/UsageQuotaHeroCard.tsx';
        import { OverviewPulseCards } from './src/management/shadcn/components/OverviewPulseCards.tsx';
        import { OverviewView } from './src/management/shadcn/views/OverviewView.tsx';

        export function render(locale, theme, props) {
          const wrap = (child) => renderToStaticMarkup(
            React.createElement(PreferencesProvider, { initialLocale: locale, initialTheme: theme }, child),
          );
          return {
            kpis: wrap(React.createElement(OverviewKpiStrip, props.kpis)),
            heroAll: wrap(React.createElement(UsageQuotaHeroCard, { ...props.hero, initialMode: 'all' })),
            heroFree: wrap(React.createElement(UsageQuotaHeroCard, { ...props.hero, initialMode: 'free', initialFilter: 'near' })),
            pulse: wrap(React.createElement(OverviewPulseCards, props.pulse)),
            view: wrap(React.createElement(OverviewView, {
              request: async () => new Response('{}', { status: 200 }),
              onNavigate: () => {},
              onUnauthenticated: () => {},
              isAdmin: props.isAdmin,
              providerAccountsEnabled: props.isAdmin,
              jevChoiceEnabled: true,
              jevChoiceOrigin: 'https://jev.example.test',
              routingVisible: props.isAdmin,
            })),
          };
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
  const mod: { exports: { render?: (...args: unknown[]) => Record<string, string> } } = {
    exports: {},
  };
  new Function('exports', 'module', 'require', 'process', 'Buffer', code)(
    mod.exports,
    mod,
    createRequire(import.meta.url),
    process,
    Buffer,
  );
  assert.ok(mod.exports.render);
  return mod.exports.render;
}

test('shadcn Overview components SSR the deduplicated layout in en/ko and light/dark with zero inline styles', async () => {
  const render = await loadShadcnRenderer();
  const props = (isAdmin: boolean, overview: typeof OVERVIEW | typeof SELF_OVERVIEW) => ({
    isAdmin,
    kpis: {
      overview,
      accounts: isAdmin
        ? { state: 'ready', data: { enabled: 3, total: 4, quotaLimited: 2, unlimited: 1 } }
        : { state: 'restricted' },
      routing: {
        state: 'ready',
        published: true,
        routeCount: 2,
        jevRouteCount: 1,
        jevConfigured: true,
        jevOrigin: 'https://jev.example.test',
      },
    },
    hero: { overview, nowMs: NOW },
    pulse: {
      routes: {
        state: 'ready',
        total: 2,
        rows: [
          { alias: 'auto', strategy: 'jev-research', jev: true, chain: ['groq', 'cerebras'] },
          { alias: 'auto:coding', strategy: 'priority', jev: false, chain: ['openrouter'] },
        ],
      },
      jevConfigured: true,
      overview,
      nowMs: NOW,
      onOpenRouting: isAdmin ? () => {} : undefined,
      onOpenHistory: () => {},
    },
  });

  for (const theme of ['light', 'dark'] as const) {
    const out = render('en', theme, props(true, OVERVIEW));
    for (const [name, html] of Object.entries(out)) {
      assert.doesNotMatch(html, /\sstyle=/iu, `${name}: strict CSP forbids inline style`);
      assert.doesNotMatch(html, /<script/iu, `${name}: no inline scripts`);
    }
    assert.match(out.kpis ?? '', /data-ov2-kpi="providers"/u);
    assert.match(out.kpis ?? '', /data-ov2-kpi="requests24h"/u);
    assert.match(out.kpis ?? '', /data-ov2-kpi="freeQuota"/u);
    assert.match(out.kpis ?? '', /data-ov2-kpi="routing"/u);
    assert.doesNotMatch(out.kpis ?? '', /<svg[^>]*role="img"/u, 'KPI strip has no charts');
    assert.match(out.kpis ?? '', /4,820/u);
    assert.match(out.kpis ?? '', /99\.2% ok/u);
    assert.match(out.kpis ?? '', /55\.7%/u);
    assert.match(out.kpis ?? '', /Live/u);
    assert.match(out.heroAll ?? '', /Token usage &amp; free quota/u);
    assert.match(out.heroAll ?? '', /aria-pressed="true"[^>]*>All usage/u);
    assert.match(out.heroAll ?? '', /data-ov2="hero-divider"/u);
    assert.match(out.heroAll ?? '', /Top 4 providers \+ 2 others/u);
    assert.match(out.heroAll ?? '', /data-ov2-qfilter="all"/u);
    assert.match(out.heroAll ?? '', /Near limit ≥80% \(1\)/u);
    assert.match(out.heroAll ?? '', /Exhausted · cooldown \(2\)/u);
    assert.equal((out.heroAll?.match(/data-quota-account=/gu) ?? []).length, 4);
    assert.match(out.heroFree ?? '', /aria-pressed="true"[^>]*>Free only/u);
    assert.match(out.heroFree ?? '', /1,130 \/ 2,550 RPD/u);
    assert.match(out.heroFree ?? '', /Remaining 1,420 \(55\.7%\)/u);
    assert.equal((out.heroFree?.match(/data-quota-account=/gu) ?? []).length, 1);
    assert.match(out.pulse ?? '', /auto · Jev Choice/u);
    assert.match(out.pulse ?? '', /groq → cerebras/u);
    assert.match(out.pulse ?? '', /Cerebras Free is in cooldown/u);
    assert.doesNotMatch(out.pulse ?? '', /human:someone/u);
    // Composed OverviewView: one hero, no legacy duplicate cards
    assert.equal((out.view?.match(/data-ov2="hero"/gu) ?? []).length, 1);
    assert.doesNotMatch(
      out.view ?? '',
      /data-card="provider-usage-bar"|data-card="remaining-quota"/u,
    );
    assert.doesNotMatch(out.view ?? '', /Token Usage by Provider|Observed usage/u);
  }

  const koOut = render('ko', 'dark', props(true, OVERVIEW));
  for (const label of [
    '활성 공급자',
    '24시간 요청',
    '무료 잔여 할당량',
    '전체 사용량',
    '임박 ≥80% (1)',
    '활성 라우트 및 폴백 상태',
  ]) {
    assert.ok(
      Object.values(koOut).some((html) => html.includes(label)),
      `missing ko label ${label}`,
    );
  }
  const koFree = koOut.heroFree ?? '';
  assert.match(koFree, /무료만 보기/u);

  // Self-scope: no provider accounts, admin-only quota note, personal scope label
  const selfOut = render('en', 'light', props(false, SELF_OVERVIEW));
  assert.match(selfOut.kpis ?? '', /Admin only/u);
  assert.match(
    selfOut.heroAll ?? '',
    /Per-provider quota rows are visible to administrators only\./u,
  );
  assert.match(selfOut.heroAll ?? '', /Personal usage only/u);
  assert.equal((selfOut.heroAll?.match(/data-quota-account=/gu) ?? []).length, 0);
  assert.doesNotMatch(selfOut.pulse ?? '', /Manage routing/u);
});

test('built-in Overview near-limit filter and alerts ignore 75%-used rows that the server marks warn (#1196 review P2)', async () => {
  const overview = {
    ...OVERVIEW,
    providerQuotas: [
      quotaRow({
        accountId: 'acct-75',
        label: 'Mistral Free',
        used: 750,
        limit: 1000,
        remaining: 250,
        remainingPct: 25,
        status: 'warn',
      }),
      quotaRow({
        accountId: 'acct-799',
        label: 'Below Threshold Free',
        used: 799,
        limit: 1000,
        remaining: 201,
        remainingPct: 20.1,
        status: 'warn',
      }),
      quotaRow({
        accountId: 'acct-80',
        label: 'Groq Free Tier',
        used: 800,
        limit: 1000,
        remaining: 200,
        remainingPct: 20,
        status: 'warn',
      }),
    ],
    recentActivity: [],
  };
  const { root } = mount({ self: false, overview });
  await flush();
  const hero = byAttr(root, 'data-ov2', 'hero')[0];
  assert.ok(hero);
  assert.match(textOf(hero), /Near limit ≥80% \(1\)/u);
  assert.equal(
    byAttr(root, 'data-quota-account', 'acct-75')[0]?.attributes['data-ov2-qstate'],
    'ok',
  );
  byAttr(root, 'data-ov2-qfilter', 'near')[0]?.fire('click');
  await flush();
  assert.deepEqual(
    byAttr(root, 'data-quota-account').map((n) => n.attributes['data-quota-account']),
    ['acct-80'],
  );
  const events = byAttr(root, 'data-ov2', 'events')[0];
  assert.ok(events);
  assert.match(textOf(events), /Groq Free Tier reached 80% of its limit/u);
  assert.doesNotMatch(textOf(events), /Mistral Free/u);
});

test('built-in Overview shows routing as unavailable when the published-revision read fails after the publication read (#1196 review P2)', async () => {
  const { root } = mount({
    self: false,
    routingRead: (body) => {
      const revision = (body as { revision?: number | null } | undefined)?.revision ?? null;
      if (revision === null) return json({ publication: { revision: 3, generation: 3 } });
      return json({ error: { code: 'unavailable', message: 'unavailable' } }, 503);
    },
  });
  await flush();
  const kpiNode = byAttr(root, 'data-ov2-kpi', 'routing')[0];
  const routes = byAttr(root, 'data-ov2', 'routes')[0];
  assert.ok(kpiNode && routes);
  assert.doesNotMatch(textOf(kpiNode), /Loading/u);
  assert.match(textOf(kpiNode), /Routing configuration is not readable/u);
  assert.doesNotMatch(textOf(routes), /Loading routes/u);
  assert.match(textOf(routes), /Routing configuration is not available for this session\./u);
});

test('built-in Overview usage bar stays inside the viewBox and keeps the others legend under extreme skew (#1196 review P3)', async () => {
  const providers = [1_000_000_000, 1, 1, 1, 1, 1].map((tokens, i) => ({
    providerId: `p${i}`,
    displayName: `Provider ${i}`,
    billingTier: 'payg',
    isFreeTier: false,
    tokens,
    promptTokens: 0,
    completionTokens: 0,
    requests: 1,
    colorSlot: i + 1,
  }));
  const overview = {
    ...OVERVIEW,
    providerUsage: { ...OVERVIEW.providerUsage, totalTokens: 1_000_000_005, providers },
  };
  const { root } = mount({ self: false, overview });
  await flush();
  const hero = byAttr(root, 'data-ov2', 'hero')[0];
  assert.ok(hero);
  const rects = all(hero).filter(
    (n) => n.tag === 'rect' && (n.attributes.class ?? '').includes('ov2-seg'),
  );
  let cursor = 0;
  for (const r of rects) {
    assert.equal(Number(r.attributes.x), cursor);
    cursor += Number(r.attributes.width);
  }
  assert.ok(cursor <= 1000, `rect widths sum to ${cursor}`);
  assert.match(textOf(hero), /Top 4 providers \+ 2 others/u);
  assert.match(textOf(hero), /Others \(2\)/u);
  assert.equal(all(hero).filter((n) => (n.attributes.class ?? '') === 'ov2-legend-item').length, 5);
});

test('shadcn hero keeps the others legend under extreme skew and counts only >=80% rows as near (#1196 review P2/P3)', async () => {
  const render = await loadShadcnRenderer();
  const providers = [1_000_000_000, 1, 1, 1, 1, 1].map((tokens, i) => ({
    providerId: `p${i}`,
    displayName: `Provider ${i}`,
    billingTier: 'payg',
    isFreeTier: false,
    tokens,
    promptTokens: 0,
    completionTokens: 0,
    requests: 1,
    colorSlot: i + 1,
  }));
  const overview = {
    ...OVERVIEW,
    providerUsage: { ...OVERVIEW.providerUsage, totalTokens: 1_000_000_005, providers },
    providerQuotas: [
      quotaRow({
        accountId: 'acct-75',
        label: 'Mistral Free',
        used: 750,
        limit: 1000,
        remaining: 250,
        remainingPct: 25,
        status: 'warn',
      }),
      quotaRow({
        accountId: 'acct-799',
        label: 'Below Threshold Free',
        used: 799,
        limit: 1000,
        remaining: 201,
        remainingPct: 20.1,
        status: 'warn',
      }),
      quotaRow({
        accountId: 'acct-80',
        label: 'Groq Free Tier',
        used: 800,
        limit: 1000,
        remaining: 200,
        remainingPct: 20,
        status: 'warn',
      }),
    ],
    recentActivity: [],
  };
  const out = render('en', 'light', {
    isAdmin: true,
    kpis: {
      overview,
      accounts: { state: 'restricted' },
      routing: { state: 'unavailable' },
    },
    hero: { overview, nowMs: NOW },
    pulse: {
      routes: { state: 'unavailable' },
      jevConfigured: false,
      overview,
      nowMs: NOW,
      onOpenHistory: () => {},
    },
  });
  const hero = out.heroAll ?? '';
  assert.match(hero, /Top 4 providers \+ 2 others/u);
  assert.match(hero, /Others \(2\)/u);
  let cursor = 0;
  const chart = hero.match(/<svg[^>]*viewBox="0 0 1000 14"[^>]*>(.*?)<\/svg>/u)?.[1];
  assert.ok(chart);
  for (const m of chart.matchAll(/<rect x="(\d+)" y="0" width="(\d+)"/gu)) {
    assert.ok(Number(m[2]) > 0);
    assert.equal(Number(m[1]), cursor);
    cursor += Number(m[2]);
  }
  assert.ok(cursor <= 1000, `bar widths sum to ${cursor}`);
  assert.match(hero, /Near limit ≥80% \(1\)/u);
  assert.match(
    hero,
    /data-quota-account="acct-75"[^>]*data-ov2-qstate="ok"|data-ov2-qstate="ok"[^>]*data-quota-account="acct-75"/u,
  );
  assert.match(out.kpis ?? '', /Routing configuration is not readable/u);
  assert.match(out.pulse ?? '', /Routing configuration is not available for this session/u);
  assert.doesNotMatch(out.pulse ?? '', /Mistral Free/u);
  assert.match(out.pulse ?? '', /Groq Free Tier/u);
});
