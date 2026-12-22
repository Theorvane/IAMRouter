import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountSelfServicePanel } from '../src/management/self-service-panel.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
};
function fixture(mode: 'models' | 'routing' | 'playground', status = 200) {
  const root = new FakeNode('div');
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
  let unauthorized = 0;
  const controller = mountSelfServicePanel({
    root,
    document: { createElement: (tag) => new FakeNode(tag) },
    mode,
    canWrite: true,
    locale: 'en',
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
      if (path.endsWith('discover-models')) data = { object: 'list', data: [{ id: 'discovered' }] };
      else if (path.endsWith('registered-models/write')) {
        if (body?.action === 'create') models = [...models, body.model];
        data = { id: 'model/new' };
      } else if (path.endsWith('router-models/save')) {
        assert.equal(body?.expectedGeneration, generation);
        routers = body?.routers as unknown[];
        generation++;
        data = { generation, routers };
      } else if (path.endsWith('router-models')) data = { generation, routers };
      else if (path.endsWith('registered-models')) data = { object: 'list', data: models };
      else if (path.endsWith('provider-accounts'))
        data = { data: [{ accountId: 'account', providerKind: 'custom', enabled: true }] };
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
  };
}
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
