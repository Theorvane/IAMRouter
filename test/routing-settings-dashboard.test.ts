import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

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
const configuration = {
  schemaVersion: 1,
  providers: [{ id: 'openai', kind: 'openai', origin: 'https://api.openai.com' }],
  routes: [
    {
      id: 'stable',
      alias: 'route/work',
      sourceAlias: 'approved',
      strategy: 'priority',
      policy: { firstTokenTimeoutMs: 2345 },
      candidates: [
        {
          id: 'target',
          transportProviderId: 'openai',
          providerId: 'openai',
          upstreamModelId: 'synthetic',
          providerSlug: null,
          priority: 0,
        },
      ],
      research: { enabled: false, environment: 'research', sharePrompt: false },
    },
  ],
};
const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
};
test('built-in settings preserves legacy timeouts and source binding while Save uses the current concurrency token', async () => {
  const root = new FakeNode('div');
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const dashboard = mountManagementDashboard({
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    initialView: 'routing',
    request: async (path, init) => {
      const body = (init?.body ?? {}) as Record<string, unknown>;
      calls.push({ path, body });
      const data = path.endsWith('/read')
        ? body.view === 'settings'
          ? { publication: { revision: 4, generation: 3 }, configuration }
          : {
              registry: {
                providers: configuration.providers,
                mappings: [
                  { alias: 'approved', ...configuration.routes[0]?.candidates[0], verified: true },
                ],
              },
            }
        : path.endsWith('/save')
          ? { revision: 5, generation: 4 }
          : {};
      return {
        status: 200,
        ok: true,
        json: async () => data,
        text: async () => '',
        headers: { get: () => null },
      };
    },
    now: () => 0,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  });
  dashboard.open(session);
  await flush();
  assert.equal(
    calls.some((call) => call.path.endsWith('/save')),
    false,
  );
  const save = all(root).find((node) => node.tag === 'button' && node.textContent === 'Save');
  assert.ok(save);
  save.click();
  await flush();
  const call = calls.find((call) => call.path.endsWith('/save'));
  assert.ok(call);
  assert.equal(call.body.expectedRevision, 4);
  assert.equal(call.body.expectedGeneration, 3);
  const saved = call.body.configuration as typeof configuration;
  assert.equal(saved.routes[0]?.sourceAlias, 'approved');
  assert.equal(saved.routes[0]?.policy.firstTokenTimeoutMs, 2345);
  assert.equal(
    calls.some(
      (call) =>
        call.path.endsWith('/publish') ||
        call.path.endsWith('/create') ||
        call.body.view === 'revisions',
    ),
    false,
  );
  dashboard.close();
});
