import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountSelfServicePanel } from '../src/management/self-service-panel.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
};
function fixture(
  mode: 'models' | 'routing' | 'playground',
  status = 200,
  canWrite = true,
  providerKind = 'custom',
) {
  const document = {
    activeElement: null as FakeNode | null,
    body: new FakeNode('body'),
    createElement: (tag: string) => new FocusNode(tag),
  };
  class FocusNode extends FakeNode {
    override focus() {
      document.activeElement = this;
      super.focus();
    }
    override replaceChildren(...nodes: FakeNode[]) {
      if (document.activeElement && all(this).includes(document.activeElement))
        document.activeElement = document.body;
      super.replaceChildren(...nodes);
    }
  }
  const root = new FocusNode('div');
  const calls: { path: string; body: unknown }[] = [];
  let routers: unknown[] = [];
  let generation = 3;
  const model = {
    id: 'model/one',
    accountId: 'account',
    upstreamModelId: 'one',
    enabled: true,
    capabilities: ['text'],
    basePath: '/v1',
    maxInputTokens: 32768,
    maxOutputTokens: 4096,
    liabilityCeilingUsd: '1',
    timeoutMs: 30000,
  };
  let models: unknown[] = [model, { ...model, id: 'model/two', upstreamModelId: 'two' }];
  let readbackFailure = false;
  let catalog: string[] = ['discovered'];
  let discoveryStatus = 200;
  let unauthorized = 0;
  const controller = mountSelfServicePanel({
    root,
    document,
    mode,
    canWrite,
    locale: 'en',
    providerCatalog: PROVIDER_CATALOG,
    unauthorized: () => {
      unauthorized++;
    },
    request: async (path, init) => {
      calls.push({ path, body: structuredClone(init?.body) });
      if (status >= 400 || (readbackFailure && !init))
        return {
          status: status >= 400 ? status : 503,
          ok: false,
          json: async () => {
            throw new Error('Private error body must not be read');
          },
        };
      const body = init?.body as Record<string, unknown> | undefined;
      let data: unknown = {};
      if (path.endsWith('discover-models')) {
        if (discoveryStatus !== 200)
          return {
            status: discoveryStatus,
            ok: false,
            json: async () => ({ secret: 'never render' }),
          };
        data = { object: 'list', data: catalog.map((id) => ({ id })) };
      } else if (path.endsWith('registered-models/write')) {
        if (body?.action === 'create') models = [...models, body.model];
        if (body?.action === 'set-enabled')
          models = models.map((value) => {
            const row = value as typeof model;
            return row.id === body.id ? { ...row, enabled: body.enabled } : row;
          });
        data = { id: 'model/new' };
      } else if (path.endsWith('router-models/save')) {
        assert.equal(body?.expectedGeneration, generation);
        routers = body?.routers as unknown[];
        generation++;
        data = { generation, routers };
      } else if (path.endsWith('router-models')) data = { generation, routers };
      else if (path.endsWith('registered-models')) data = { object: 'list', data: models };
      else if (path.endsWith('provider-accounts'))
        data = { data: [{ accountId: 'account', providerKind, enabled: true }] };
      else if (path.endsWith('playground/test'))
        data = {
          response: { choices: [{ message: { content: 'Live reply' } }] },
          selectedModel: 'model/one',
          selectedProvider: 'account',
          totalLatencyMs: 12,
          billingStatus: 'unverified',
          trace: {
            attempts: [
              { candidateId: 'model/one', status: 'failed', httpStatus: 503, latencyMs: 2 },
              { candidateId: 'model/two', status: 'succeeded', latencyMs: 10 },
            ],
          },
        };
      return { status, ok: status < 400, json: async () => data };
    },
  });
  const button = (text: string) => {
    const node = all(root).find((node) => node.tag === 'button' && node.textContent === text);
    assert.ok(node, `Missing button ${text}`);
    return node;
  };
  const input = (label: string, value: string) => {
    const node = all(root).find((node) => node.attributes['aria-label'] === label);
    assert.ok(node, `Missing input ${label}`);
    node.value = value;
    node.fire('input');
    node.fire('change');
  };
  return {
    root,
    calls,
    button,
    input,
    controller,
    unauthorized: () => unauthorized,
    setStatus: (next: number) => {
      status = next;
    },
    failReadback: () => {
      readbackFailure = true;
    },
    document,
    setModels: (next: unknown[]) => {
      models = next;
    },
    setRouters: (next: unknown[]) => {
      routers = next;
    },
    model,
    setCatalog: (ids: string[], nextStatus = 200) => {
      catalog = ids;
      discoveryStatus = nextStatus;
    },
  };
}
test('Models discovers accounts automatically and persists catalog checkbox selection', async () => {
  const f = fixture('models');
  await flush();
  assert.ok(f.calls.some((call) => call.path.endsWith('discover-models')));
  assert.ok(all(f.root).some((node) => node.textContent?.includes('USD 1 per attempt')));
  assert.equal(
    f.calls.some((call) => call.path.endsWith('/write')),
    false,
  );
  const checkbox = all(f.root).find(
    (node) =>
      node.type === 'checkbox' && node.attributes['aria-label'] === 'Enable discovered on account',
  );
  assert.ok(checkbox, 'discovered model should have an enable checkbox');
  Object.assign(checkbox, { checked: true });
  checkbox.fire('change');
  await flush();
  const write = f.calls.find((call) => call.path.endsWith('/write'));
  assert.ok(write);
  assert.equal((write.body as { action: string }).action, 'create');
  assert.equal(
    (write.body as { model: { upstreamModelId: string } }).model.upstreamModelId,
    'discovered',
  );
});
test('NVIDIA catalog loads with its adapter path and existing checkboxes preserve bounds', async () => {
  const f = fixture('models', 200, true, 'nvidia');
  await flush();
  const list = all(f.root).find(
    (node) => node.tag === 'ul' && node.attributes['aria-label'] === 'Available models',
  );
  assert.ok(list, 'models should form one flat list with provider metadata');
  assert.equal(list.children.length, 3);
  assert.equal(
    all(f.root).some((node) => node.tag === 'h2' && node.textContent?.includes('NVIDIA')),
    false,
  );
  assert.deepEqual(f.calls.find((call) => call.path.endsWith('discover-models'))?.body, {
    accountId: 'account',
    basePath: '/v1',
  });
  const checkbox = all(f.root).find(
    (node) => node.attributes['aria-label'] === 'Enable one on account',
  );
  assert.ok(checkbox);
  Object.assign(checkbox, { checked: false });
  checkbox.fire('change');
  await flush();
  assert.deepEqual(f.calls.find((call) => call.path.endsWith('/write'))?.body, {
    action: 'set-enabled',
    id: 'model/one',
    enabled: false,
  });
  assert.ok(all(f.root).some((node) => node.textContent?.includes('NVIDIA NIM')));
});
test('failed discovery is distinct from empty catalogs and retry retains existing registrations', async () => {
  const f = fixture('models');
  f.setCatalog([], 503);
  await flush();
  assert.ok(all(f.root).some((node) => node.textContent?.includes('Discovery unavailable')));
  assert.ok(all(f.root).some((node) => node.attributes['aria-label'] === 'Enable one on account'));
  assert.equal(
    all(f.root).some((node) => node.textContent?.includes('never render')),
    false,
  );
  f.setCatalog([]);
  f.button('Retry discovery account').click();
  await flush();
  assert.ok(all(f.root).some((node) => node.textContent?.includes('empty catalog')));
  assert.ok(all(f.root).some((node) => node.attributes['aria-label'] === 'Enable one on account'));
  f.setCatalog(['retry-model']);
  f.button('Retry discovery account').click();
  await flush();
  assert.ok(
    all(f.root).some((node) => node.attributes['aria-label'] === 'Enable retry-model on account'),
  );
  assert.equal(
    f.calls.some((call) => call.path.endsWith('/write')),
    false,
  );
});
test('read-only and unsupported adapter accounts do not trigger discovery writes', async () => {
  for (const f of [
    fixture('models', 200, false),
    fixture('models', 200, true, 'anthropic'),
    fixture('models', 200, true, 'codex'),
  ]) {
    await flush();
    assert.equal(
      f.calls.some((call) => call.path.endsWith('discover-models')),
      false,
    );
  }
});
test('discovery requires explicit registration and saves the chosen model bounds', async () => {
  const f = fixture('models');
  await flush();
  f.button('Discover models').click();
  await flush();
  assert.equal(
    f.calls.some((call) => call.path.endsWith('/write')),
    false,
  );
  f.input('Discovered model', 'discovered');
  f.input('Model ID', 'model/new');
  f.input('Maximum output tokens', '123');
  f.button('Register model').click();
  await flush();
  const write = f.calls.find((call) => call.path.endsWith('/write'));
  assert.ok(write);
  assert.deepEqual(
    (write.body as { model: { upstreamModelId: string; maxOutputTokens: number } }).model
      .upstreamModelId,
    'discovered',
  );
  assert.equal((write.body as { model: { maxOutputTokens: number } }).model.maxOutputTokens, 123);
  assert.ok(f.calls.filter((call) => call.path.endsWith('registered-models')).length >= 2);
});
test('each router saves explicit registered candidates through CAS and reads back', async () => {
  const f = fixture('routing');
  await flush();
  f.button('Configure Priority').click();
  f.button('Add model/one').click();
  f.button('Save routers').click();
  await flush();
  const write = f.calls.find((call) => call.path.endsWith('router-models/save'));
  assert.deepEqual(write?.body, {
    expectedGeneration: 3,
    routers: [
      {
        id: 'router/priority',
        displayName: 'Priority',
        enabled: true,
        strategy: 'priority',
        candidates: [{ modelId: 'model/one', priority: 0, weight: 1 }],
        maxAttempts: 4,
        totalTimeoutMs: 60000,
        sharePrompt: false,
      },
    ],
  });
  assert.equal(
    f.calls.some((call) => call.path.includes('routing-configurations/save')),
    false,
  );
});
test('live Playground sends real chat and displays selected target and fallback trace', async () => {
  const f = fixture('playground');
  await flush();
  f.input('Live model or router', 'model/one');
  f.input('Prompt', 'Synthetic prompt');
  f.button('Run live test').click();
  await flush();
  assert.deepEqual(f.calls.find((call) => call.path.endsWith('playground/test'))?.body, {
    model: 'model/one',
    messages: [{ role: 'user', content: 'Synthetic prompt' }],
    max_tokens: 128,
  });
  assert.ok(all(f.root).some((node) => node.textContent?.includes('Live reply')));
  assert.ok(all(f.root).some((node) => node.textContent?.includes('503')));
});
test('denial never renders untrusted response bodies and 401 clears session', async () => {
  for (const status of [401, 403, 503]) {
    const f = fixture('models', status);
    await flush();
    assert.equal(f.unauthorized(), status === 401 ? 1 : 0);
    assert.equal(
      all(f.root).some((node) => node.textContent === 'Register model'),
      false,
    );
  }
});
test('disposed controller cannot render late responses', async () => {
  const f = fixture('models');
  f.controller.dispose();
  await flush();
  assert.equal(
    all(f.root).some((node) => node.textContent === 'Register model'),
    false,
  );
});
test('CAS conflict retains the router draft and expected generation without retrying', async () => {
  const f = fixture('routing');
  await flush();
  f.button('Configure Weighted').click();
  f.button('Add model/one').click();
  f.input('model/one weight', '7');
  f.setStatus(409);
  f.button('Save routers').click();
  await flush();
  assert.ok(all(f.root).some((node) => node.textContent?.includes('Your draft is retained')));
  assert.equal(
    all(f.root).find((node) => node.attributes['aria-label'] === 'model/one weight')?.value,
    '7',
  );
  assert.equal(f.calls.filter((call) => call.path.endsWith('router-models/save')).length, 1);
  const last = f.calls.at(-1);
  assert.ok(last);
  assert.equal((last.body as { expectedGeneration: number }).expectedGeneration, 3);
});
test('candidate order and independent built-in/custom router choices survive save', async () => {
  const f = fixture('routing');
  await flush();
  f.button('Configure Priority').click();
  f.button('Add model/one').click();
  f.button('Add model/two').click();
  f.button('Move up model/two').click();
  f.button('Configure Weighted').click();
  f.button('Add model/one').click();
  f.input('model/one weight', '9');
  f.button('Add custom router').click();
  f.input('Router model ID', 'router/team');
  f.button('Add model/two').click();
  f.button('Save routers').click();
  await flush();
  const saved = f.calls.find((call) => call.path.endsWith('router-models/save'))?.body as {
    routers: { id: string; candidates: { modelId: string; priority: number; weight: number }[] }[];
  };
  assert.deepEqual(
    saved.routers[0]?.candidates.map((c) => [c.modelId, c.priority]),
    [
      ['model/two', 0],
      ['model/one', 1],
    ],
  );
  assert.equal(saved.routers[1]?.candidates[0]?.weight, 9);
  assert.equal(saved.routers[2]?.id, 'router/team');
  assert.equal(saved.routers[2]?.candidates[0]?.modelId, 'model/two');
});
test('accepted write with failed readback warns against resubmission', async () => {
  const f = fixture('models');
  await flush();
  f.input('Model ID', 'new');
  f.input('Upstream model ID', 'new');
  f.failReadback();
  f.button('Register model').click();
  await flush();
  assert.ok(all(f.root).some((node) => node.textContent?.includes('Write accepted')));
  assert.equal(f.calls.filter((call) => call.path.endsWith('/write')).length, 1);
});
test('editing a saved router immediately identifies unsaved changes', async () => {
  const f = fixture('routing');
  await flush();
  f.button('Configure Priority').click();
  f.button('Add model/one').click();
  f.button('Save routers').click();
  await flush();
  f.input('Maximum attempts', '2');
  assert.ok(all(f.root).some((node) => node.textContent === 'Unsaved router changes'));
});

const savedRouter = (id: string, strategy = 'priority') => ({
  id,
  enabled: true,
  strategy,
  candidates: [{ modelId: 'model/two', priority: 0, weight: 1 }],
  maxAttempts: 4,
  totalTimeoutMs: 60000,
  sharePrompt: false,
});
const control = (root: FakeNode, label: string) => {
  const node = all(root).find((node) => node.attributes['aria-label'] === label);
  assert.ok(node, label);
  return node;
};
test('read-only operators can navigate all saved routers without enabling edits or writes', async () => {
  const f = fixture('routing', 200, false);
  await flush();
  f.setRouters([savedRouter('router/first'), savedRouter('router/second', 'weighted')]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(control(f.root, 'Router').disabled, false);
  f.input('Router', 'router/second');
  assert.equal(control(f.root, 'Router model ID').value, 'router/second');
  assert.equal(control(f.root, 'Strategy').value, 'weighted');
  assert.equal(control(f.root, 'Strategy').disabled, true);
  assert.equal(f.button('Save routers').disabled, true);
  assert.equal(f.button('Add custom router').disabled, true);
  assert.equal(
    f.calls.some((call) => call.body !== undefined),
    false,
  );
});
test('reload replaces removed/disabled live choices, clears old output, and prevents empty submission', async () => {
  const f = fixture('playground');
  await flush();
  f.input('Prompt', 'Synthetic prompt');
  f.button('Run live test').click();
  await flush();
  f.setModels([
    { ...f.model, enabled: false },
    { ...f.model, id: 'model/two' },
  ]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(control(f.root, 'Live model or router').value, 'model/two');
  assert.equal(
    all(f.root).some((node) => node.textContent?.includes('Live reply')),
    false,
  );
  f.button('Run live test').click();
  await flush();
  const liveRequest = f.calls.filter((c) => c.path.endsWith('playground/test')).at(-1);
  assert.ok(liveRequest);
  assert.equal((liveRequest.body as { model: string }).model, 'model/two');
  f.setRouters([savedRouter('router/available')]);
  f.button('Reload saved state').click();
  await flush();
  f.input('Live model or router', 'router/available');
  f.setRouters([{ ...savedRouter('router/available'), enabled: false }]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(control(f.root, 'Live model or router').value, 'model/two');
  f.setModels([{ ...f.model, enabled: false }]);
  f.setRouters([]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(control(f.root, 'Live model or router').value, '');
  assert.equal(f.button('Run live test').disabled, true);
  assert.ok(
    all(f.root).some(
      (node) => node.tag === 'pre' && node.textContent?.includes('"model":"model/id"'),
    ),
  );
  const count = f.calls.length;
  f.button('Run live test').click();
  await flush();
  assert.equal(f.calls.length, count);
});
test('keyboard focus survives strategy/router changes, candidate operations and asynchronous save', async () => {
  const f = fixture('routing');
  await flush();
  f.button('Configure Priority').focus();
  f.button('Configure Priority').click();
  control(f.root, 'Strategy').focus();
  f.input('Strategy', 'weighted');
  assert.equal(f.document.activeElement, control(f.root, 'Strategy'));
  f.button('Add model/one').focus();
  f.button('Add model/one').click();
  assert.equal(f.document.activeElement, control(f.root, 'model/one stage'));
  f.button('Add model/two').focus();
  f.button('Add model/two').click();
  f.button('Move up model/two').focus();
  f.button('Move up model/two').click();
  assert.equal(f.document.activeElement, f.button('Move up model/two'));
  f.button('Remove model/two').focus();
  f.button('Remove model/two').click();
  assert.equal(f.document.activeElement, control(f.root, 'model/one stage'));
  f.button('Save routers').focus();
  f.button('Save routers').click();
  await flush();
  assert.equal(f.document.activeElement, f.button('Save routers'));
  control(f.root, 'Router').focus();
  f.input('Router', 'router/priority');
  assert.equal(f.document.activeElement, control(f.root, 'Router'));
  f.button('Remove router router/priority').focus();
  f.button('Remove router router/priority').click();
  assert.equal(f.document.activeElement, f.button('Add custom router'));
});
test('reload retains a valid live ID and asynchronous completion does not steal outside focus', async () => {
  const f = fixture('playground');
  await flush();
  f.input('Live model or router', 'model/two');
  f.button('Reload saved state').focus();
  f.button('Reload saved state').click();
  const outside = f.document.createElement('button');
  outside.focus();
  await flush();
  assert.equal(control(f.root, 'Live model or router').value, 'model/two');
  assert.equal(f.document.activeElement, outside);
  f.setModels([f.model]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(control(f.root, 'Live model or router').value, 'model/one');
});
