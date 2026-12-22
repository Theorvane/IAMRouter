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
    mountSelfService: (node, mode, canWrite) => {
      assert.equal(canWrite, true);
      mounted.push(mode);
      node.textContent = `self-service-${mode}`;
      return {
        dispose: () => {
          disposed.push(mode);
        },
      };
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
  const routing = all(root).find((node) => node.attributes['data-view'] === 'routing');
  assert.ok(routing);
  routing.click();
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
  assert.ok(
    all(root).some(
      (node) => node.textContent === 'Run live inference or inspect separate dry-run simulations.',
    ),
  );
  dashboard.close();
  assert.deepEqual(disposed, ['models', 'routing', 'playground']);
  dashboard.open({
    ...session,
    capabilities: { ...session.capabilities, selfServiceModels: false },
  });
  assert.deepEqual(mounted, ['models', 'routing', 'playground']);
  dashboard.close();
});
