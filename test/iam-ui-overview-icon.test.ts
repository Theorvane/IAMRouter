import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { bootstrapFirstOwner } from '../src/identity/postgres-builtin-management.ts';
import { createManagementBrowserHandler } from '../src/management/browser-http.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { IAMROUTER_ICON_SVG } from '../src/management/iamrouter-icon.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

function content(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

const flush = async () => {
  for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve));
};

test('Option A canonical SVG icon matches assets/iamrouter-icon.svg and is served as favicon and login emblem', async () => {
  const fileSvg = await readFile(new URL('../assets/iamrouter-icon.svg', import.meta.url), 'utf8');
  assert.equal(fileSvg, IAMROUTER_ICON_SVG);
  assert.match(fileSvg, /#0F172A/u);
  assert.match(fileSvg, /#FFFFFF/u);
  assert.match(fileSvg, /#38BDF8/u);
  assert.match(fileSvg, /viewBox="0 0 64 64"/u);

  const origin = 'https://management.synthetic.test';
  const htmlRes = managementBrowserResponse(
    new Request(`${origin}/management`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    origin,
  );
  assert.ok(htmlRes);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/u);
  assert.match(html, /#38BDF8/u);

  const favRes = managementBrowserResponse(
    new Request(`${origin}/favicon.svg`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'image',
      },
    }),
    origin,
  );
  assert.ok(favRes);
  assert.equal(favRes.status, 200);
  assert.equal(favRes.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(await favRes.text(), IAMROUTER_ICON_SVG);

  const browserHandler = createManagementBrowserHandler({
    javascript: 'export {};',
    application: async () => new Response('not found', { status: 404 }),
  });
  const browserFav = await browserHandler(new Request('http://127.0.0.1/favicon.svg'));
  assert.equal(browserFav.status, 200);
  assert.equal(browserFav.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(await browserFav.text(), IAMROUTER_ICON_SVG);
});

test('Admin dashboard shows /iam (Users, Groups, Roles, Policies, Simulator) and Global Total Available Limit & Usage', async () => {
  const root = new FakeNode('div');
  const routes: Record<string, { status: number; body: unknown }> = {
    '/management/v1/models': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/usage': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/routing-configurations/read': {
      status: 200,
      body: { publication: { revision: 1, generation: 1 } },
    },
    '/management/v1/overview': {
      status: 200,
      body: {
        scope: 'admin',
        principalId: 'human:owner',
        observedAt: 1000,
        kpis: {
          totalRequests: 42,
          succeededRequests: 40,
          failedRequests: 2,
          unknownRequests: 0,
          successRatePct: 95.2,
          errorRatePct: 4.8,
          avgLatencyMs: 520,
          p95LatencyMs: 1180,
          totalTokens: 125000,
          promptTokens: 80000,
          completionTokens: 45000,
          reportedUsageCount: 42,
          missingUsageCount: 0,
          estimatedCostByCurrency: { USD: '1.25' },
          billedCostByCurrency: {},
        },
        quota: {
          mode: 'configured',
          configuredPrincipals: 3,
          requestsLimit: 2000,
          requestsUsed: 42,
          requestsRemaining: 1958,
          requestsUtilizationPct: 2.1,
          tokensLimit: null,
          tokensUsed: 125000,
          budgetByCurrency: [
            {
              currency: 'USD',
              limit: '100',
              used: '1.25',
              remaining: '98.75',
              utilizationPct: 1.3,
            },
          ],
          blocked: false,
        },
        topModels: [
          {
            modelAlias: 'auto:coding',
            requests: 30,
            succeeded: 29,
            failed: 1,
            totalTokens: 90000,
            avgLatencyMs: 600,
          },
        ],
        recentActivity: [
          {
            requestId: 'req-1',
            occurredAt: Date.UTC(2026, 11, 17, 12, 0),
            principalId: 'human:alice',
            modelAlias: 'auto:coding',
            outcome: 'succeeded',
            latencyMs: 480,
            totalTokens: 2000,
            estimatedCost: null,
          },
        ],
      },
    },
    '/management/v1/iam/users': {
      status: 200,
      body: {
        object: 'list',
        data: [
          {
            principalId: 'human:owner',
            kind: 'human',
            active: true,
            groups: ['admins'],
            directPolicyIds: ['AdministratorAccess'],
            inlinePolicies: [],
            isAdmin: true,
          },
        ],
      },
    },
    '/management/v1/iam/groups': {
      status: 200,
      body: {
        object: 'list',
        data: [
          {
            groupId: 'admins',
            description: 'Admins',
            members: ['human:owner'],
            policyIds: ['AdministratorAccess'],
          },
        ],
      },
    },
    '/management/v1/iam/roles': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/iam/policies': {
      status: 200,
      body: {
        object: 'list',
        data: [
          {
            policyId: 'DevLimits',
            kind: 'custom',
            description: 'Budget cap',
            version: 'v1',
            defaultVersion: 1,
            document: {
              Version: '2026-12-17',
              Statement: [
                {
                  Sid: 'StopAtBudget',
                  Effect: 'Deny',
                  Action: 'route:Invoke',
                  Resource: 'arn:iamrouter::route/*',
                  Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 } },
                },
              ],
            },
            versions: [
              {
                versionNumber: 1,
                versionLabel: 'v1',
                createdBy: 'human:owner',
                createdAtMs: 1000,
                document: {},
              },
            ],
            attachedTo: { users: [], groups: ['developers'], roles: [] },
          },
        ],
      },
    },
    '/management/v1/iam/simulate': {
      status: 200,
      body: {
        principalId: 'human:owner',
        principalKind: 'human',
        principalActive: true,
        action: 'route:Invoke',
        resource: 'arn:iamrouter::route/auto',
        effect: 'Deny',
        reason: 'explicit-deny',
        policyVersions: [{ id: 'DevLimits', version: 'v1' }],
        decidingStatement: {
          source: 'group:developers',
          policyId: 'DevLimits',
          policyVersion: 'v1',
          statementIndex: 0,
          sid: 'StopAtBudget',
          effect: 'Deny',
          match: 'matched',
        },
        statements: [
          {
            source: 'group:developers',
            policyId: 'DevLimits',
            policyVersion: 'v1',
            statementIndex: 0,
            sid: 'StopAtBudget',
            effect: 'Deny',
            match: 'matched',
          },
        ],
      },
    },
  };

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path) {
      const key = Object.keys(routes).find((r) => path === r || path.startsWith(`${r}?`));
      const reply = key ? routes[key] : { status: 404, body: {} };
      return {
        status: reply?.status ?? 404,
        ok: (reply?.status ?? 404) < 300,
        json: async () => reply?.body,
        text: async () => JSON.stringify(reply?.body ?? {}),
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 17),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  };

  const dashboard = mountManagementDashboard(env);
  const adminSession: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: true,
      routingWrites: false,
      iam: true,
      iamWrites: true,
      overview: true,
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

  dashboard.open(adminSession);
  await flush();

  const ovText = content(root);
  assert.match(ovText, /Total Available Limit & Usage \(Global Aggregate\)/);
  assert.match(ovText, /42 \/ 2,000 req/);
  assert.match(ovText, /Remaining: 1,958 requests/);
  assert.match(ovText, /95\.2% ok/);
  assert.match(ovText, /1,180 ms/);
  assert.match(ovText, /auto:coding/);
  assert.equal(ovText.includes('FreeLLMAPI'), false);

  // Navigate to /iam and verify IAM tabs & Policy Simulator
  const iamNav = all(root).find((n) => n.attributes['data-view'] === 'iam');
  assert.ok(iamNav);
  assert.equal(iamNav.attributes.hidden, undefined);
  iamNav.fire('click');
  await flush();
  assert.match(content(root), /IAM Administration/);
  assert.match(content(root), /human:owner/);

  // Open Policy Simulator subtab and run simulation
  const simTab = all(root).find((n) => n.attributes['data-iam-tab'] === 'simulator');
  assert.ok(simTab);
  simTab.fire('click');
  await flush();
  const simForm = all(root).find(
    (n) => n.tag === 'form' && content(n).includes('Run policy simulation'),
  );
  assert.ok(simForm);
  simForm.fire('submit');
  await flush();
  const simText = content(root);
  assert.match(simText, /EXPLICIT DENY/);
  assert.match(simText, /DevLimits/);
  assert.match(simText, /StopAtBudget/);
});

test('Regular User dashboard hides /iam and shows rich personal Overview statistics & self-service quota', async () => {
  const root = new FakeNode('div');
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path) {
      if (path === '/management/v1/overview') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            scope: 'self',
            principalId: 'human:alice',
            observedAt: 1000,
            kpis: {
              totalRequests: 12,
              succeededRequests: 11,
              failedRequests: 1,
              unknownRequests: 0,
              successRatePct: 91.7,
              errorRatePct: 8.3,
              avgLatencyMs: 390,
              p95LatencyMs: 740,
              totalTokens: 18400,
              promptTokens: 12000,
              completionTokens: 6400,
              reportedUsageCount: 12,
              missingUsageCount: 0,
              estimatedCostByCurrency: { USD: '0.14' },
              billedCostByCurrency: {},
            },
            quota: {
              mode: 'configured',
              configuredPrincipals: 1,
              requestsLimit: 200,
              requestsUsed: 12,
              requestsRemaining: 188,
              requestsUtilizationPct: 6,
              tokensLimit: null,
              tokensUsed: 18400,
              budgetByCurrency: [
                {
                  currency: 'USD',
                  limit: '5',
                  used: '0.14',
                  remaining: '4.86',
                  utilizationPct: 2.8,
                },
              ],
              blocked: false,
            },
            topModels: [
              {
                modelAlias: 'gpt-mini',
                requests: 12,
                succeeded: 11,
                failed: 1,
                totalTokens: 18400,
                avgLatencyMs: 390,
              },
            ],
            recentActivity: [
              {
                requestId: 'req-alice-1',
                occurredAt: Date.UTC(2026, 11, 17, 13, 0),
                modelAlias: 'gpt-mini',
                outcome: 'succeeded',
                latencyMs: 350,
                totalTokens: 1500,
                estimatedCost: null,
              },
            ],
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
    download: () => {},
    copy: async () => {},
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open({
    principalId: 'human:alice',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: false,
      routingConfiguration: false,
      approvedRegistry: false,
      tokenWrites: true,
      routingWrites: false,
      iam: true,
      iamWrites: true,
      overview: true,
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
  });
  await flush();

  // /iam, /routing, /providers must be hidden for Regular User!
  const iamNav = all(root).find((n) => n.attributes['data-view'] === 'iam');
  assert.equal(iamNav?.attributes.hidden, 'hidden');
  const routingNav = all(root).find((n) => n.attributes['data-view'] === 'routing');
  assert.equal(routingNav?.attributes.hidden, 'hidden');

  const text = content(root);
  assert.match(text, /Total Available Limit & Usage \(Personal\)/);
  assert.match(text, /12 \/ 200 req/);
  assert.match(text, /Remaining: 188 requests/);
  assert.match(text, /My total requests/);
  assert.match(text, /91\.7% ok/);
  assert.match(text, /390 ms avg/);
  assert.match(text, /P95: 740 ms/);
  assert.match(text, /Input 12,000 · Output 6,400/);
  assert.match(text, /My top models & routes/);
  assert.match(text, /gpt-mini/);
  assert.match(text, /My recent request activity/);
});

test('IAM mutation rolls back atomically when durable audit cannot commit (synchronous_commit=off)', async () => {
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
    const conn = {
      query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
      transaction: <T>(
        callback: (tx: {
          exec: (sql: string) => Promise<unknown>;
          query: (sql: string, params: readonly unknown[]) => Promise<{ rows: readonly unknown[] }>;
        }) => Promise<T>,
      ) =>
        db.transaction((tx) =>
          callback({
            exec: (sql) => tx.exec(sql),
            query: (sql, params) => tx.query(sql, [...params]),
          }),
        ),
    };
    const pw = 'synthetic-durable-audit-password-1234';
    const hash = await hashManagementPassword(pw);
    assert.equal(
      (await bootstrapFirstOwner(conn, 'owner', hash, 'boot-durable')).status,
      'enrolled',
    );
    const origin = 'https://management.synthetic.test';
    const handle = createBuiltinManagementHandler({
      client: conn,
      connection: conn,
      origin,
      now: () => 1_700_000_000_000,
      iamWrites: { connection: conn },
    });
    const req = async (
      path: string,
      method: 'GET' | 'POST',
      cookie?: string,
      csrf?: string,
      body?: unknown,
    ) => {
      const headers = new Headers({
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-dest': 'empty',
        'x-iamrouter-management': '1',
        accept: 'application/json',
      });
      if (cookie) headers.set('cookie', cookie);
      if (csrf) headers.set('x-csrf-token', csrf);
      if (method === 'POST') {
        headers.set('origin', origin);
        headers.set('content-type', 'application/json');
      }
      return handle(
        new Request(`${origin}${path}`, {
          method,
          headers,
          ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
        }),
      );
    };
    const boot = await req('/management/auth/bootstrap', 'GET');
    const bootCookie = boot.headers.get('set-cookie')?.split(';')[0] ?? '';
    const bootBody = (await boot.json()) as { csrf: string };
    const login = await req('/management/auth/login', 'POST', bootCookie, undefined, {
      account: 'owner',
      password: pw,
      csrf: bootBody.csrf,
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const { csrf } = (await login.json()) as { csrf: string };

    await db.exec('SET synchronous_commit = off');
    const res = await req('/management/v1/iam/groups/write', 'POST', cookie, csrf, {
      action: 'create',
      groupId: 'should-rollback',
    });
    assert.equal(res.status, 503);
    const groups = await db.query("SELECT * FROM iam_groups WHERE group_id = 'should-rollback'");
    assert.equal(groups.rows.length, 0);
  } finally {
    await db.close();
  }
});

test('P3 UI regressions: JSON editor preserves textarea instance on input, reset clears simulator state, and shadcn App defaults isAdmin=false', async () => {
  const root = new FakeNode('div');
  const routes: Record<string, { status: number; body: unknown }> = {
    '/management/v1/models': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/usage': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/routing-configurations/read': {
      status: 200,
      body: { publication: { revision: 1, generation: 1 } },
    },
    '/management/v1/overview': {
      status: 200,
      body: {
        scope: 'admin',
        principalId: 'human:owner',
        observedAt: 1000,
        kpis: {
          totalRequests: 0,
          succeededRequests: 0,
          failedRequests: 0,
          unknownRequests: 0,
          successRatePct: null,
          errorRatePct: null,
          avgLatencyMs: null,
          p95LatencyMs: null,
          totalTokens: 0,
          promptTokens: 0,
          completionTokens: 0,
          reportedUsageCount: 0,
          missingUsageCount: 0,
          estimatedCostByCurrency: {},
          billedCostByCurrency: {},
        },
        quota: {
          mode: 'unlimited',
          configuredPrincipals: 0,
          requestsLimit: null,
          requestsUsed: 0,
          requestsRemaining: null,
          requestsUtilizationPct: null,
          tokensLimit: null,
          tokensUsed: 0,
          budgetByCurrency: [],
          blocked: false,
        },
        topModels: [],
        recentActivity: [],
      },
    },
    '/management/v1/proxy-tokens/list': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/iam/users': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/iam/groups': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/iam/roles': { status: 200, body: { object: 'list', data: [] } },
    '/management/v1/iam/policies': {
      status: 200,
      body: {
        object: 'list',
        data: [
          {
            policyId: 'DevLimits',
            kind: 'custom',
            description: 'Budget cap',
            version: 'v1',
            defaultVersion: 1,
            document: {
              Version: '2026-12-17',
              Statement: [
                {
                  Sid: 'AllowAuto',
                  Effect: 'Allow',
                  Action: 'route:Invoke',
                  Resource: 'arn:iamrouter::route/auto',
                },
              ],
            },
            versions: [
              {
                versionNumber: 1,
                versionLabel: 'v1',
                createdBy: 'human:owner',
                createdAtMs: 1000,
                document: {},
              },
            ],
            attachedTo: { users: [], groups: [], roles: [] },
          },
        ],
      },
    },
  };
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path) {
      const key = Object.keys(routes).find((r) => path === r || path.startsWith(`${r}?`));
      const reply = key ? routes[key] : { status: 404, body: {} };
      return {
        status: reply?.status ?? 404,
        ok: (reply?.status ?? 404) < 300,
        json: async () => reply?.body,
        text: async () => JSON.stringify(reply?.body ?? {}),
        headers: { get: () => null },
      };
    },
    unauthorized: () => {},
    signOut: async () => {},
    now: () => 1_700_000_000_000,
    download: () => {},
    copy: async () => {},
  };
  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: true,
      tokenWrites: true,
      routingWrites: true,
      providerAccounts: false,
      iam: true,
      iamWrites: true,
      overview: true,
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

  // Capability-aware boundary labels show live enabled state instead of stale "not available" text
  const ovText = content(root);
  assert.match(ovText, /Quota & usage overview: enabled/);
  assert.match(ovText, /Proxy-token inventory: enabled/);
  assert.match(ovText, /IAM management: enabled/);

  // Navigate to IAM -> Policies -> JSON Editor
  const iamNav = all(root).find((n) => n.attributes['data-view'] === 'iam');
  assert.ok(iamNav);
  iamNav.click();
  await flush();

  const policiesTab = all(root).find(
    (n) => n.tag === 'button' && (n.textContent ?? '').includes('Policies'),
  );
  assert.ok(policiesTab);
  policiesTab.click();
  await flush();

  const policyBtn = all(root).find(
    (n) => n.tag === 'button' && (n.textContent ?? '').includes('DevLimits'),
  );
  if (policyBtn) {
    policyBtn.click();
    await flush();
  }

  const jsonModeBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'JSON Editor');
  assert.ok(jsonModeBtn);
  jsonModeBtn.click();
  await flush();

  const textareaBefore = all(root).find(
    (n) => n.tag === 'textarea' && n.attributes['aria-label'] === 'Policy JSON editor',
  );
  assert.ok(textareaBefore);

  // Trigger live invalid JSON input and verify the exact same textarea DOM node stays mounted (no focus loss)
  textareaBefore.value = '{ invalid json';
  textareaBefore.fire('input');
  const textareaAfter = all(root).find(
    (n) => n.tag === 'textarea' && n.attributes['aria-label'] === 'Policy JSON editor',
  );
  assert.equal(textareaAfter, textareaBefore);
  assert.match(content(root), /Invalid JSON syntax/);
  assert.match(content(root), /1 validation error\(s\)/);

  // Close/reset clears simulator state cleanly
  dashboard.close();
  dashboard.open(session);
  await flush();
  const iamNav2 = all(root).find((n) => n.attributes['data-view'] === 'iam');
  assert.ok(iamNav2);
  iamNav2.click();
  await flush();
  const simTab = all(root).find(
    (n) => n.tag === 'button' && (n.textContent ?? '').includes('Policy Simulator'),
  );
  assert.ok(simTab);
  simTab.click();
  await flush();
  assert.doesNotMatch(content(root), /StopAtBudget/);

  // Verify shadcn App.tsx initializes isAdmin fail-closed to false
  const appSource = await readFile(
    new URL('../src/management/shadcn/App.tsx', import.meta.url),
    'utf8',
  );
  assert.match(appSource, /useState<boolean>\(false\)/);
  assert.doesNotMatch(appSource, /useState<boolean>\(true\)/);
});
