import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOwnedConfiguration } from '../src/configuration/owned-configuration.ts';
import {
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { saveRoutingSettings } from '../src/management/owned-configuration-client.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const provider = { id: 'openai', kind: 'openai', origin: 'https://api.openai.com' };
const candidate = {
  id: 'one',
  transportProviderId: 'openai',
  providerId: 'openai',
  upstreamModelId: 'one',
  providerSlug: null,
  priority: 0,
};
const route = {
  id: 'custom',
  alias: 'custom',
  sourceAlias: 'approved',
  name: 'Team router',
  strategy: 'priority',
  candidates: [candidate, { ...candidate, id: 'two', upstreamModelId: 'two', priority: 1 }],
  research: {
    enabled: false,
    environment: 'research',
    sharePrompt: false,
    onUndecided: 'weighted',
  },
};
const session: DashboardSession = {
  principalId: 'human:editor',
  authMethod: 'standard',
  capabilities: {
    usage: false,
    audit: false,
    routingConfiguration: true,
    approvedRegistry: true,
    routingWrites: true,
    tokenWrites: false,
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
const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
};
async function harness(
  input = route,
  user = session,
  initialView = 'routing',
  aliases = ['approved', 'other'],
) {
  const root = new FakeNode('div');
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const dashboard = mountManagementDashboard({
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    initialView,
    request: async (path, init) => {
      const body = (init?.body ?? {}) as Record<string, unknown>;
      calls.push({ path, body });
      const configuration = { schemaVersion: 1, providers: [provider], routes: [input] };
      const data =
        body.view === 'settings'
          ? { publication: { revision: 1, generation: 1 }, configuration }
          : body.view === 'approved-registry'
            ? {
                registry: {
                  providers: [provider],
                  mappings: aliases.flatMap((alias) =>
                    input.candidates.map((c) => ({ ...c, alias, verified: true })),
                  ),
                },
              }
            : path.endsWith('/save')
              ? { revision: 2, generation: 2 }
              : body.revision === 2
                ? { configuration }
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
  dashboard.open(user);
  await flush();
  const field = (name: string) => {
    const node = all(root).find((n) => n.attributes['data-field'] === name);
    assert.ok(node, name);
    return node;
  };
  const click = (label: string) => {
    const node = all(root).find((n) => n.tag === 'button' && n.textContent === label);
    assert.ok(node, label);
    node.click();
  };
  const save = async () => {
    click('Save');
    await flush();
    const saved = calls.find((c) => c.path.endsWith('/save'));
    assert.ok(saved);
    return saved.body.configuration as { providers: unknown[]; routes: (typeof route)[] };
  };
  return { root, calls, field, click, save };
}
test('empty-registry creation is disabled and the dedicated approval CTA remains available', async () => {
  const h = await harness(route, session, 'routing', []);
  assert.equal(
    all(h.root).find((node) => node.tag === 'button' && node.textContent === 'New Custom Router')
      ?.disabled,
    true,
  );
  assert.equal(
    all(h.root).find(
      (node) =>
        node.tag === 'button' && node.textContent === 'Register / approve providers and models',
    )?.disabled,
    false,
  );
});
test('Save prunes providers after final-route deletion and after candidate/provider removal', async () => {
  for (const routes of [
    [],
    [
      {
        id: 'one',
        alias: 'one',
        strategy: 'priority' as const,
        candidates: [candidate],
        sharePrompt: false,
      },
    ],
  ]) {
    let sent: { configuration: { providers: { id: string }[] } } | undefined;
    await saveRoutingSettings(
      async (_path, init) => {
        sent = JSON.parse(String(init?.body));
        return Response.json({ revision: 2, generation: 2 });
      },
      { providers: [provider, { ...provider, id: 'removed' }], routes },
      { revision: 1, generation: 1 },
      new AbortController().signal,
    );
    assert.deepEqual(
      sent?.configuration.providers.map((p) => p.id),
      routes.length ? ['openai'] : [],
    );
  }
});
for (const capsWritable of [true, false])
  test(`read-only built-in catalog remains inspectable (write capability ${capsWritable})`, async () => {
    const h = await harness(route, {
      ...session,
      capabilities: { ...session.capabilities, routingWrites: capsWritable },
      permissions: { ...session.permissions!, routingWrite: !capsWritable },
    });
    for (const name of [
      'Jev Router',
      'Priority Router',
      'Weighted Router',
      'Latency Router',
      'Team router',
    ])
      assert.ok(
        all(h.root).some((n) => n.textContent === name),
        name,
      );
    assert.ok(all(h.root).some((n) => n.tag === 'fieldset' && n.disabled));
    assert.equal(
      all(h.root).some((n) => n.tag === 'button' && n.textContent === 'Save'),
      false,
    );
  });
test('built-in edits omit whitespace names and self source references and synchronize the header', async () => {
  const h = await harness();
  h.field('route-name').value = 'Renamed team';
  h.field('route-name').fire('change');
  assert.ok(all(h.root).some((n) => n.textContent === 'Renamed team'));
  h.field('route-name').value = '   ';
  h.field('route-name').fire('change');
  h.field('route-model-id').value = 'approved';
  h.field('route-model-id').fire('change');
  const saved = await h.save();
  assert.equal(saved.routes[0]?.sourceAlias, undefined);
  assert.equal(saved.routes[0]?.name, undefined);
});
test('priority reset ignores stale weighted Jev fallback and catalog source selection survives render', async () => {
  const h = await harness();
  const source = h.field('draft-alias-select');
  source.value = 'other';
  source.fire('change');
  h.click('Reset fallback preset');
  assert.equal(h.field('draft-alias-select').value, 'other');
  const saved = await h.save();
  assert.deepEqual(
    saved.routes[0]?.candidates.map((c) => c.priority),
    [0, 1],
  );
});
test('unapproved source remains an explicit selectable fallback option', async () => {
  const h = await harness({ ...route, sourceAlias: 'revoked' });
  assert.ok(
    all(h.field('route-source-binding')).some(
      (n) => n.tag === 'option' && n.attributes.value === 'revoked',
    ),
  );
});
test('viewer overview avoids private publication reads', async () => {
  const h = await harness(
    route,
    {
      ...session,
      permissions: { ...session.permissions!, routingRead: false, routingWrite: false },
    },
    'overview',
  );
  assert.equal(
    h.calls.some((c) => c.path.includes('routing-configurations')),
    false,
  );
});
test('raw boundary controls and line separators reject before display-name/note trimming', () => {
  for (const value of ['\nTeam', 'Team\r', '\tTeam', 'Team\u2028'])
    for (const field of ['name', 'description']) {
      const input = {
        schemaVersion: 1,
        providers: [{ ...provider, credentialRef: 'synthetic:key' }],
        routes: [
          {
            ...route,
            ...(field === 'name'
              ? { name: value }
              : { candidates: [{ ...candidate, description: value }] }),
          },
        ],
      };
      assert.throws(() => parseOwnedConfiguration(input), `${field}: ${JSON.stringify(value)}`);
    }
});
