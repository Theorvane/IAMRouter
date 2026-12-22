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
test('a viewer entering a private initial routing view never fetches routing configuration', async () => {
  const root = new FakeNode('div');
  const calls: string[] = [];
  const dashboard = mountManagementDashboard({
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    initialView: 'routing',
    request: async (path) => {
      calls.push(path);
      return {
        status: 200,
        ok: true,
        json: async () => ({}),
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
  dashboard.open({
    ...session,
    permissions: { ...session.permissions!, routingRead: false, routingWrite: false },
  });
  await flush();
  assert.equal(
    calls.some((path) => path.includes('routing-configurations')),
    false,
  );
});
for (const empty of [true, false]) {
  test(`built-in catalog is visible and duplication is approval-bound (empty registry: ${empty})`, async () => {
    const root = new FakeNode('div');
    const calls: string[] = [];
    const dashboard = mountManagementDashboard({
      document: {
        createElement: (tag) => new FakeNode(tag),
        createElementNS: (ns, tag) => new FakeNode(tag, ns),
      },
      root,
      initialView: 'routing',
      request: async (path, init) => {
        calls.push(path);
        const body = (init?.body ?? {}) as Record<string, unknown>;
        const data =
          body.view === 'settings'
            ? { publication: { revision: null, generation: 0 }, defaults: { state: 'empty' } }
            : body.view === 'approved-registry'
              ? {
                  registry: {
                    providers: empty ? [] : configuration.providers,
                    mappings: empty
                      ? []
                      : [
                          {
                            alias: 'approved',
                            ...configuration.routes[0]?.candidates[0],
                            verified: true,
                          },
                        ],
                  },
                }
              : { publication: { revision: null, generation: 0 } };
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
    for (const name of ['Jev Router', 'Priority Router', 'Weighted Router', 'Latency Router'])
      assert.ok(
        all(root).some((node) => node.textContent === name),
        name,
      );
    const duplicate = all(root).filter(
      (node) => node.tag === 'button' && node.textContent === 'Duplicate as Custom',
    );
    assert.equal(duplicate.length, 4);
    assert.equal(
      duplicate.every((node) => node.disabled),
      empty,
    );
    assert.ok(all(root).some((node) => node.textContent === 'New Custom Router'));
    if (!empty) {
      duplicate[2]?.click();
      assert.ok(all(root).some((node) => node.attributes['data-field'] === 'route-model-id'));
      all(root)
        .filter((node) => node.tag === 'button' && node.textContent === 'Duplicate as Custom')[0]
        ?.click();
      assert.ok(all(root).some((node) => node.attributes['data-field'] === 'route-jev-enabled'));
    }
    assert.equal(
      calls.some((path) => path.endsWith('/save') || path.endsWith('/publish')),
      false,
    );
  });
}
for (const revisionReadFails of [false, true]) {
  test(`built-in Save preserves legacy fields and refreshes Overview routes (read fails: ${revisionReadFails})`, async () => {
    const root = new FakeNode('div');
    let failRead = revisionReadFails;
    let releaseRead: (() => void) | undefined;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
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
        if (path.endsWith('/read') && body.revision === 5) {
          await readGate;
          return {
            status: failRead ? 503 : 200,
            ok: !failRead,
            json: async () => ({
              configuration: {
                ...configuration,
                routes: configuration.routes.map((route) => ({ ...route, alias: 'route/saved' })),
              },
            }),
            text: async () => '',
            headers: { get: () => null },
          };
        }
        const data = path.endsWith('/read')
          ? body.revision === null
            ? { publication: { revision: 5, generation: 4 } }
            : body.view === 'settings'
              ? { publication: { revision: 4, generation: 3 }, configuration }
              : {
                  registry: {
                    providers: configuration.providers,
                    mappings: [
                      {
                        alias: 'approved',
                        ...configuration.routes[0]?.candidates[0],
                        verified: true,
                      },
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
    const modelId = all(root).find((node) => node.attributes['data-field'] === 'route-model-id');
    assert.ok(modelId);
    modelId.value = 'route/saved';
    modelId.fire('change');
    const save = all(root).find((node) => node.tag === 'button' && node.textContent === 'Save');
    assert.ok(save);
    save.click();
    await flush();
    const call = calls.find((call) => call.path.endsWith('/save'));
    assert.ok(call);
    assert.equal(call.body.expectedRevision, 4);
    assert.equal(call.body.expectedGeneration, 3);
    const saved = call.body.configuration as typeof configuration;
    assert.equal(saved.routes[0]?.alias, 'route/saved');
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
    const overview = all(root).find((node) => node.attributes['data-view'] === 'overview');
    assert.ok(overview);
    overview.click();
    await flush();
    const pendingRoutes = all(root).find((node) => node.attributes['data-ov2'] === 'routes');
    assert.ok(pendingRoutes);
    const pendingText = all(pendingRoutes)
      .map((node) => node.textContent ?? '')
      .join(' ');
    assert.match(pendingText, /Loading routes/u);
    assert.doesNotMatch(pendingText, /route\/work/u);
    assert.ok(releaseRead);
    releaseRead();
    await flush();
    const routes = all(root).find((node) => node.attributes['data-ov2'] === 'routes');
    assert.ok(routes);
    const text = all(routes)
      .map((node) => node.textContent ?? '')
      .join(' ');
    if (!revisionReadFails) assert.match(text, /Published rev 5/u);
    assert.doesNotMatch(text, /route\/work|Loading routes/u);
    assert.match(
      text,
      revisionReadFails ? /Routing configuration is not available/u : /route\/saved/u,
    );
    assert.equal(calls.filter((call) => call.body.revision === 5).length, 1);
    if (revisionReadFails) {
      failRead = false;
      const refresh = all(root).find(
        (node) => node.tag === 'button' && node.textContent === 'Refresh',
      );
      assert.ok(refresh);
      refresh.click();
      await flush();
      const recovered = all(root).find((node) => node.attributes['data-ov2'] === 'routes');
      assert.ok(recovered);
      const recoveredText = all(recovered)
        .map((node) => node.textContent ?? '')
        .join(' ');
      assert.match(recoveredText, /Published rev 5/u);
      assert.match(recoveredText, /route\/saved/u);
      assert.doesNotMatch(recoveredText, /not available|Loading routes/u);
    }
    dashboard.close();
  });
}

for (const staleOutcome of ['ready', 'error'] as const) {
  for (const race of [
    'revision-save',
    'publication-save',
    'publication-refresh',
    'settings-refresh',
    'save-refresh',
    'revision-session',
  ] as const) {
    test(`routing ignores superseded ${race} ${staleOutcome} reads (#1198)`, async () => {
      const root = new FakeNode('div');
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = false;
      let latestRevision = 4;
      let holdEnabled = race !== 'save-refresh' && race !== 'settings-refresh';
      const reply = (data: unknown, status = 200) => ({
        status,
        ok: status === 200,
        json: async () => data,
        text: async () => '',
        headers: { get: () => null },
      });
      const config = (revision: number) => ({
        ...configuration,
        routes: configuration.routes.map((route) => ({
          ...route,
          alias: `route/current-${revision}`,
        })),
      });
      const dashboard = mountManagementDashboard({
        document: {
          createElement: (tag) => new FakeNode(tag),
          createElementNS: (ns, tag) => new FakeNode(tag, ns),
        },
        root,
        initialView: race === 'save-refresh' ? 'routing' : 'overview',
        request: async (path, init) => {
          const body = (init?.body ?? {}) as Record<string, unknown>;
          if (path.endsWith('/save')) {
            latestRevision = 5;
            return reply({ revision: 5, generation: 5 });
          }
          if (!path.endsWith('/routing-configurations/read')) return reply({});
          const revision = typeof body.revision === 'number' ? body.revision : latestRevision;
          const shouldHold =
            holdEnabled &&
            !held &&
            ((race.startsWith('publication') && body.revision === null) ||
              (race.startsWith('revision') && body.revision === 4) ||
              (race === 'settings-refresh' && body.view === 'settings') ||
              (race === 'save-refresh' && body.revision === 5));
          if (shouldHold) {
            held = true;
            await gate;
            if (staleOutcome === 'error') return reply({}, 503);
          }
          return reply({
            publication: { revision, generation: revision },
            configuration: config(revision),
          });
        },
        now: () => 0,
        unauthorized: () => {},
        signOut: () => {},
        download: () => {},
        copy: async () => {},
      });
      const click = (label: string) => {
        const node = all(root).find((n) => n.tag === 'button' && n.textContent === label);
        assert.ok(node, label);
        node.click();
      };
      const navigate = (view: string) => {
        const node = all(root).find((n) => n.attributes['data-view'] === view);
        assert.ok(node, view);
        node.click();
      };
      dashboard.open(session);
      await flush();
      if (race.endsWith('save') || race === 'save-refresh') {
        if (race !== 'save-refresh') {
          navigate('routing');
          await flush();
        }
        holdEnabled = true;
        click('Save');
        await flush();
        navigate('overview');
        await flush();
      }
      if (race === 'settings-refresh') {
        holdEnabled = true;
        navigate('routing');
        await flush();
        navigate('overview');
      }
      assert.equal(held, true, 'the older read must be pending');
      if (race.endsWith('refresh')) {
        latestRevision = race === 'save-refresh' ? 6 : 5;
        click('Refresh');
        await flush();
      }
      if (race === 'revision-session') {
        latestRevision = 5;
        dashboard.close();
        dashboard.open(session);
        await flush();
      }
      const routesText = () => {
        const routes = all(root).find((n) => n.attributes['data-ov2'] === 'routes');
        assert.ok(routes);
        return all(routes)
          .map((n) => n.textContent ?? '')
          .join(' ');
      };
      const expectedRevision = race === 'save-refresh' ? 6 : 5;
      assert.match(routesText(), new RegExp(`Published rev ${expectedRevision}`, 'u'));
      assert.match(routesText(), new RegExp(`route/current-${expectedRevision}`, 'u'));
      release();
      await flush();
      assert.match(routesText(), new RegExp(`Published rev ${expectedRevision}`, 'u'));
      assert.match(routesText(), new RegExp(`route/current-${expectedRevision}`, 'u'));
      assert.doesNotMatch(routesText(), /route\/current-4|Loading routes|not available/u);
      dashboard.close();
    });
  }
}
