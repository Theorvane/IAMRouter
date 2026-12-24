import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

test('capability-gated dashboard preserves a panel across renders and disposes it on navigation/session close', async () => {
  const root = new FakeNode('div');
  const mounted: string[] = [];
  const disposed: string[] = [];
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
  // The Models page can lead on to Routing through the console's own navigation.
  assert.ok(openRouting);
  openRouting();
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(mounted, ['models', 'routing']);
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
