import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type DashboardAccountIssue,
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createI18n } from '../src/management/i18n/index.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('capability-gated dashboard preserves a panel across renders and disposes it on navigation/session close', async () => {
  const root = new FakeNode('div');
  const mounted: string[] = [];
  const disposed: string[] = [];
  const issueCallbacks: boolean[] = [];
  const chats: { canSend: boolean; enabled: boolean; canOpenIam: boolean }[] = [];
  let refreshed = 0;
  let openRouting: (() => void) | undefined;
  let locale: 'en' | 'ko' = 'en';
  let changeLocale: () => void = () => {};
  const dashboard = mountManagementDashboard({
    root,
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    initialView: 'models',
    request: async () => ({
      status: 200,
      ok: true,
      json: async () => ({ data: [] }),
      text: async () => '',
      headers: { get: () => null },
    }),
    mountSelfService: (node, mode, canWrite, options) => {
      assert.equal(canWrite, true);
      issueCallbacks.push(options.onAccountIssues !== undefined);
      openRouting = options.openRouting;
      mounted.push(mode);
      node.textContent = `self-service-${mode}`;
      return {
        dispose: () => {
          disposed.push(mode);
        },
      };
    },
    mountPlayground: (node, options) => {
      chats.push({
        canSend: options.canSend,
        enabled: options.enabled,
        canOpenIam: options.canOpen('iam'),
      });
      node.textContent = 'chat';
      return {
        refresh: () => {
          refreshed++;
        },
        dispose: () => {
          disposed.push('playground');
        },
      };
    },
    i18n: {
      getLocale: () => locale,
      setLocale: () => {},
      t: (_key, fallback) => fallback,
      translateErrorCode: () => undefined,
      subscribe: (listener) => {
        changeLocale = () => listener(locale);
        return () => {};
      },
    },
    now: () => 0,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  });
  const session: DashboardSession = {
    principalId: 'human:editor',
    authMethod: 'standard',
    capabilities: {
      usage: false,
      audit: false,
      routingConfiguration: true,
      approvedRegistry: true,
      tokenWrites: false,
      routingWrites: true,
      selfServiceModels: true,
      livePlayground: true,
    },
    permissions: {
      isAdmin: false,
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
  };
  dashboard.open(session);
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(mounted, ['models']);
  assert.deepEqual(issueCallbacks, [true]);
  // The Models page can lead on to Routing through the console's own navigation.
  assert.ok(openRouting);
  openRouting();
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(mounted, ['models', 'routing']);
  assert.deepEqual(issueCallbacks, [true, false]);
  assert.deepEqual(disposed, ['models']);
  assert.ok(
    all(root).some(
      (node) => node.tag === 'summary' && node.textContent === 'Other routing and Jev settings',
    ),
  );
  const playground = all(root).find((node) => node.attributes['data-view'] === 'playground');
  assert.ok(playground);
  playground.click();
  assert.deepEqual(chats, [{ canSend: true, enabled: true, canOpenIam: false }]);
  const chat = all(root).find((node) => node.textContent === 'chat');
  // Background loads and locale changes repaint the page around the chat, never the chat itself.
  playground.click();
  locale = 'ko';
  changeLocale();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    all(root).find((node) => node.textContent === 'chat'),
    chat,
  );
  assert.equal(chats.length, 1);
  assert.equal(refreshed, 1);
  const routing = all(root).find((node) => node.attributes['data-view'] === 'routing');
  assert.ok(routing);
  routing.click();
  assert.deepEqual(disposed, ['models', 'routing', 'playground']);
  playground.click();
  dashboard.close();
  assert.deepEqual(disposed, ['models', 'routing', 'playground', 'routing', 'playground']);
  dashboard.open({
    ...session,
    capabilities: { ...session.capabilities, selfServiceModels: false },
  });
  assert.deepEqual(mounted, ['models', 'routing', 'routing']);
  all(root)
    .find((node) => node.attributes['data-view'] === 'playground')
    ?.click();
  assert.equal(chats.at(-1)?.enabled, false);
  dashboard.close();
});

test('session-scoped Models account issue snapshot clears on locale, logout, permission change, and account mutation', async () => {
  const root = new FakeNode('div');
  const i18n = createI18n({ initialLocale: 'en' });
  let accounts: Record<string, unknown>[] = [
    {
      accountId: 'groq-main',
      providerKind: 'groq',
      label: 'Groq',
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
      credentialUpdatedAtMs: 0,
      updatedAtMs: 0,
    },
  ];
  const callbacks: ((issues: readonly DashboardAccountIssue[]) => void)[] = [];
  const env: DashboardEnv = {
    root,
    document: {
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    },
    initialView: 'models',
    request: async (path: string, init?: { body?: unknown }) => {
      if (path === '/management/v1/providers/catalog')
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: PROVIDER_CATALOG }),
          text: async () => '',
          headers: { get: () => null },
        };
      if (path === '/management/v1/provider-accounts')
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: accounts }),
          text: async () => '',
          headers: { get: () => null },
        };
      if (path === '/management/v1/provider-accounts/write') {
        const body = (init?.body ?? {}) as Record<string, unknown>;
        if (body.action === 'set-enabled')
          accounts = accounts.map((acct) =>
            acct.accountId === body.accountId ? { ...acct, enabled: body.enabled === true } : acct,
          );
        return {
          status: 200,
          ok: true,
          json: async () => ({ account: { accountId: body.accountId } }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ data: [] }),
        text: async () => '',
        headers: { get: () => null },
      };
    },
    mountSelfService: (node, _mode, _canWrite, options) => {
      if (options.onAccountIssues) callbacks.push(options.onAccountIssues);
      node.textContent = 'models-panel';
      return { dispose: () => {} };
    },
    i18n: {
      getLocale: () => i18n.getLocale(),
      setLocale: (locale: 'en' | 'ko') => i18n.setLocale(locale),
      t: (key: string, fallback: string, vars?: Record<string, string | number>) =>
        i18n.translateDynamic(key, fallback, vars),
      translateErrorCode: (code: string | undefined) => i18n.translateErrorCode(code),
      subscribe: (listener: (locale: 'en' | 'ko') => void) => i18n.subscribe(listener),
    },
    now: () => 0,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  };
  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: false,
      audit: false,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: true,
      providerAccounts: true,
      selfServiceModels: true,
    },
    permissions: {
      isAdmin: false,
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
  };
  const text = () =>
    all(root)
      .map((node) => node.textContent ?? '')
      .join(' ');
  const nav = (view: string) =>
    all(root)
      .find((node) => node.attributes['data-view'] === view)
      ?.fire('click');
  const emit = (issues: readonly DashboardAccountIssue[]) => {
    callbacks.at(-1)?.(issues);
  };
  const issues = [
    { accountId: 'groq-main', code: 'discovery_unauthorized', title: 'Key rejected' },
  ];

  dashboard.open(session);
  await flush();
  emit(issues);
  nav('providers');
  await flush();
  assert.ok(text().includes('Last checked in Models'));
  assert.ok(text().includes('Key rejected 1'));

  // Locale changes clear the localized title snapshot.
  i18n.setLocale('ko');
  await flush();
  assert.ok(!text().includes('Last checked in Models'));
  assert.ok(text().includes('계정 문제를 확인하려면 모델을 여세요'));
  i18n.setLocale('en');
  await flush();

  // Replace snapshot after a new Models visit, then clear it on account mutation.
  nav('models');
  await flush();
  emit(issues);
  nav('providers');
  await flush();
  assert.ok(text().includes('Key rejected 1'));
  all(root)
    .find((node) => node.attributes['data-action'] === 'pa-toggle:groq-main')
    ?.fire('click');
  await flush();
  assert.ok(!text().includes('Last checked in Models'));
  assert.ok(text().includes('Open Models to check account issues'));

  // Logout clears; reopening starts cold.
  emit(issues);
  dashboard.close();
  dashboard.open(session);
  nav('providers');
  await flush();
  assert.ok(!text().includes('Last checked in Models'));
  assert.ok(text().includes('Open Models to check account issues'));

  // Permission change (Models capability removed) shows neither stale snapshot nor hint.
  emit(issues);
  dashboard.open({
    ...session,
    capabilities: { ...session.capabilities, selfServiceModels: false },
  });
  nav('providers');
  await flush();
  assert.ok(!text().includes('Last checked in Models'));
  assert.ok(!text().includes('Open Models to check account issues'));
  dashboard.close();
});
