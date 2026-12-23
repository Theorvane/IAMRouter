import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInThisContext } from 'node:vm';
import { mountModelRouterPanel as source } from '../src/management/model-router-panel.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

// The built-in console serves this function as text, so every test runs that serialized form.
const mountModelRouterPanel = runInThisContext(`(${source.toString()})`) as typeof source;
const settle = async () => {
  for (let i = 0; i < 25; i++) await new Promise((resolve) => setImmediate(resolve));
};
interface Reply {
  readonly status: number;
  readonly body: unknown;
}
type Json = Record<string, unknown>;
const text = (node: FakeNode): string =>
  `${node.textContent ?? ''}${node.children.map((child) => (typeof child === 'string' ? child : text(child))).join(' ')}`;

/** An in-memory management API with the same CAS, readback and bulk rules as the server. */
function panel(
  mode: 'models' | 'routing',
  options: {
    readonly locale?: 'en' | 'ko';
    readonly canWrite?: boolean;
    readonly accounts?: readonly Json[];
    readonly eligibility?: readonly Json[];
    readonly models?: readonly Json[];
    readonly routers?: readonly Json[];
    readonly discover?: (body: Json) => Reply | Promise<Reply>;
    readonly intercept?: (path: string, body: Json | undefined) => Reply | undefined;
  } = {},
) {
  const doc = {
    activeElement: null as FakeNode | null,
    createElement: (tag: string) => new Focusable(tag),
  };
  class Focusable extends FakeNode {
    top = 0;
    checked = false;
    override focus() {
      doc.activeElement = this;
    }
    override replaceChildren(...nodes: FakeNode[]) {
      if (doc.activeElement && all(this).includes(doc.activeElement)) doc.activeElement = null;
      super.replaceChildren(...nodes);
    }
    getBoundingClientRect() {
      return { top: this.top, bottom: this.top + 50 };
    }
  }
  const root = new Focusable('div');
  const accounts = options.accounts ?? [
    { accountId: 'one', providerKind: 'custom', label: 'First', enabled: true },
  ];
  const state = {
    models: [...(options.models ?? [])] as Json[],
    routers: [...(options.routers ?? [])] as Json[],
    generation: 4,
  };
  const calls: { path: string; body: Json | undefined }[] = [];
  let signedOut = 0;
  const controller = mountModelRouterPanel({
    root,
    document: doc,
    mode,
    canWrite: options.canWrite ?? true,
    locale: options.locale ?? 'en',
    providerCatalog: PROVIDER_CATALOG,
    unauthorized: () => {
      signedOut++;
    },
    copy: async () => {},
    request: async (url, init) => {
      const path = url.replace('/management/v1/', '');
      const body = init === undefined ? undefined : (structuredClone(init.body) as Json);
      calls.push({ path, body });
      const reply = (): Reply | Promise<Reply> => {
        const forced = options.intercept?.(path, body);
        if (forced) return forced;
        if (path === 'provider-accounts/discover-models')
          return (
            options.discover?.(body ?? {}) ?? {
              status: 200,
              body: { data: ['alpha', 'beta', 'gamma'].map((id) => ({ id })) },
            }
          );
        if (path === 'registered-models')
          return {
            status: 200,
            body: {
              data: structuredClone(state.models),
              accounts:
                options.eligibility ??
                accounts.map(({ accountId }) => ({ accountId, eligible: true })),
            },
          };
        if (path === 'provider-accounts') return { status: 200, body: { data: accounts } };
        if (path === 'router-models')
          return {
            status: 200,
            body: { generation: state.generation, routers: structuredClone(state.routers) },
          };
        if (path === 'router-models/save') {
          if (body?.expectedGeneration !== state.generation) return { status: 409, body: {} };
          state.routers = body.routers as Json[];
          state.generation++;
          return { status: 200, body: {} };
        }
        if (path === 'registered-models/write') {
          for (const model of (body?.models as Json[] | undefined) ?? []) {
            const existing = state.models.find((entry) => entry.id === model.id);
            if (existing) existing.enabled = true;
            else state.models.push(registered(String(model.id), true, model));
          }
          for (const id of (body?.ids as string[] | undefined) ?? [])
            for (const model of state.models) if (model.id === id) model.enabled = false;
          return { status: 200, body: {} };
        }
        throw new Error(`unexpected ${path}`);
      };
      const { status, body: data } = await reply();
      return { status, ok: status < 400, json: async () => data };
    },
  });
  const labelled = (label: string) => {
    const node = all(root).find(
      (entry) =>
        entry.attributes['aria-label'] === label ||
        (entry.tag === 'button' && !entry.attributes['aria-label'] && entry.textContent === label),
    );
    assert.ok(node, `missing control: ${label}`);
    return node;
  };
  return {
    root,
    doc,
    calls,
    state,
    controller,
    signedOut: () => signedOut,
    labelled,
    has: (label: string) =>
      all(root).some(
        (entry) => entry.attributes['aria-label'] === label || entry.textContent === label,
      ),
    async press(label: string) {
      const node = labelled(label);
      assert.equal(node.disabled, false, `disabled: ${label}`);
      node.focus();
      node.fire('click');
      await settle();
    },
    async type(label: string, value: string) {
      const node = labelled(label);
      node.value = value;
      node.fire('input');
      node.fire('change');
      await settle();
    },
    async check(label: string, on = true) {
      const node = labelled(label) as FakeNode & { checked: boolean };
      node.checked = on;
      node.fire('change');
      await settle();
    },
    async event(label: string, type: string, detail: Json) {
      for (const listener of labelled(label).listeners[type] ?? [])
        listener({ preventDefault() {}, ...detail } as Parameters<typeof listener>[0]);
      await settle();
    },
    text: () => text(root),
    names: () =>
      all(root)
        .filter((entry) => entry.attributes.class === 'mr-name')
        .map((entry) => entry.textContent),
    ranks: () =>
      all(root)
        .filter((entry) => entry.attributes.class?.startsWith('mr-rank'))
        .map((entry) => entry.textContent),
    writes: (path: string) => calls.filter((call) => call.path === path).map((call) => call.body),
  };
}
const registered = (id: string, enabled = true, extra: Json = {}): Json => ({
  accountId: 'one',
  upstreamModelId: id,
  basePath: '/v1',
  capabilities: ['text'],
  maxInputTokens: 32768,
  maxOutputTokens: 4096,
  liabilityCeilingUsd: '1',
  timeoutMs: 30000,
  ...extra,
  id,
  enabled,
});
const router = (id: string, ids: readonly string[], extra: Json = {}): Json => ({
  id,
  enabled: true,
  strategy: 'priority',
  candidates: ids.map((modelId, priority) => ({ modelId, priority, weight: 1 })),
  maxAttempts: 4,
  totalTimeoutMs: 60000,
  sharePrompt: false,
  ...extra,
});
/** Reads one item of a list inside a recorded request; a missing list or item fails the test. */
const item = (body: Json | undefined, list: string, index = 0): Json => {
  const rows = body?.[list];
  assert.ok(Array.isArray(rows) && rows[index], `missing ${list}[${index}]`);
  return rows[index] as Json;
};
const candidatesOf = (body: Json | undefined, index = 0) =>
  (item(body, 'routers', index).candidates as Json[]).map((entry) => entry.modelId);

test('34 accounts list once each, and problems collapse into one short summary', async () => {
  const failures = new Set([3, 4, 5]);
  const accounts = Array.from({ length: 34 }, (_, index) => ({
    accountId: `a${index}`,
    providerKind: 'custom',
    label: `Provider ${index}`,
    enabled: index !== 7,
  }));
  let recovered = false;
  const p = panel('models', {
    accounts,
    eligibility: accounts.map(({ accountId }, index) =>
      index === 7
        ? { accountId, eligible: false, reason: 'account_disabled' }
        : index === 8
          ? { accountId, eligible: false, reason: 'account_protocol_unsupported' }
          : index === 9
            ? { accountId, eligible: true, notice: 'account_quota_unmeasurable' }
            : { accountId, eligible: true },
    ),
    discover: ({ accountId }) =>
      !recovered && failures.has(Number(String(accountId).slice(1)))
        ? {
            status: 503,
            body: {
              reason: accountId === 'a3' ? 'discovery_unauthorized' : 'discovery_timeout',
              message: 'private upstream detail',
            },
          }
        : { status: 200, body: { data: [{ id: 'chat-model' }] } },
  });
  await settle();
  const discovered = p.writes('provider-accounts/discover-models').map((body) => body?.accountId);
  assert.equal(discovered.length, 32);
  assert.equal(new Set(discovered).size, 32);
  assert.match(p.text(), /4 accounts need attention · 1 not supported · 1 off/u);
  assert.match(p.text(), /Cannot reach provider: timed out 2/u);
  assert.match(p.text(), /Key rejected 1/u);
  assert.match(p.text(), /0 on · 29 available/u);
  assert.ok(!p.text().includes('private upstream detail'));
  // Long explanations stay out of the page until asked for, then appear once per account.
  assert.ok(!p.text().includes('Replace the key'));
  await p.press('Details');
  assert.equal(p.text().split('Replace the key').length - 1, 1);
  recovered = true;
  p.calls.length = 0;
  await p.press('Retry all');
  assert.deepEqual(
    p.writes('provider-accounts/discover-models').map((body) => [body?.accountId, body?.refresh]),
    [
      ['a3', true],
      ['a4', true],
      ['a5', true],
    ],
  );
  assert.match(p.text(), /1 account needs attention/u);
});

test('an unreachable provider names the host to allow, unlike a bad key or unsupported provider', async () => {
  const accounts = ['slow', 'reset', 'key', 'native'].map((accountId) => ({
    accountId,
    providerKind: 'custom',
    label: accountId,
    origin: `https://${accountId}.example.com`,
    enabled: true,
  }));
  const reasons: Record<string, string> = {
    slow: 'discovery_timeout',
    reset: 'discovery_connection_failed',
    key: 'discovery_unauthorized',
  };
  const p = panel('models', {
    accounts,
    eligibility: accounts.map(({ accountId }) =>
      accountId === 'native'
        ? { accountId, eligible: false, reason: 'account_protocol_unsupported' }
        : { accountId, eligible: true },
    ),
    discover: ({ accountId }) => ({ status: 503, body: { reason: reasons[String(accountId)] } }),
  });
  await settle();
  assert.match(p.text(), /Cannot reach provider: timed out 1/u);
  assert.match(p.text(), /Cannot reach provider: connection failed 1/u);
  await p.press('Details');
  const line = (host: string) =>
    `This server could not reach ${host}. Outbound access to it may need to be allowed.`;
  assert.ok(p.text().includes(line('slow.example.com')));
  assert.ok(p.text().includes(line('reset.example.com')));
  assert.equal(p.text().split('Outbound access').length - 1, 2);
  assert.match(p.text(), /Key rejected\. Replace the key/u);
  assert.match(p.text(), /Not supported in routers yet/u);
});

test('switching, searching, filtering and bulk activation use confirmed state', async () => {
  const p = panel('models', { models: [registered('old', false, { upstreamModelId: 'alpha' })] });
  await settle();
  assert.deepEqual(p.names(), ['alpha', 'beta', 'gamma']);
  await p.press('alpha on');
  // The existing definition, with its own bounds and alias, is switched on again.
  assert.equal(item(p.writes('registered-models/write')[0], 'models').id, 'old');
  assert.equal(p.labelled('alpha on').attributes['aria-checked'], 'true');
  assert.equal(p.doc.activeElement, p.labelled('alpha on'));
  await p.type('Search models', 'GAM');
  assert.deepEqual(p.names(), ['gamma']);
  await p.type('Search models', '');
  await p.press('Off');
  assert.deepEqual(p.names(), ['beta', 'gamma']);
  await p.check('Select all 2 from First');
  await p.press('Turn on');
  assert.deepEqual(
    [0, 1].map((at) => item(p.writes('registered-models/write')[1], 'models', at).id),
    ['model/one/beta', 'model/one/gamma'],
  );
  assert.match(p.text(), /2 models are on/u);
  await p.press('On');
  assert.equal(p.names().length, 3);
  await p.press('beta on');
  assert.deepEqual(p.writes('registered-models/write')[2]?.ids, ['model/one/beta']);
  assert.deepEqual(p.names(), ['alpha', 'gamma']);
});

test('Add to router turns the model on, appends it at the end and reports its rank', async () => {
  const p = panel('models', {
    models: [registered('x'), registered('y')],
    routers: [router('router/a', ['y', 'x'], { displayName: 'Main' })],
  });
  await settle();
  assert.match(p.text(), /Main #2/u);
  await p.press('Add beta to a router');
  await p.press('Main');
  const saved = p.writes('router-models/save')[0];
  assert.equal(saved?.expectedGeneration, 4);
  assert.deepEqual(candidatesOf(saved), ['y', 'x', 'model/one/beta']);
  assert.match(p.text(), /Added to Main as #3/u);
  await p.press('Add beta to a router');
  assert.equal(p.labelled('Main · #3').disabled, true);
  await p.press('+ New router');
  assert.deepEqual(candidatesOf(p.writes('router-models/save')[1], 1), ['model/one/beta']);
});

test('OpenRouter models are pinned to a listed provider before they are turned on', async () => {
  const p = panel('models', {
    accounts: [{ accountId: 'or', providerKind: 'openrouter', label: 'OR', enabled: true }],
    discover: ({ modelId }) => ({
      status: 200,
      body: {
        data:
          modelId === 'vendor/none'
            ? []
            : modelId
              ? [{ id: 'groq' }, { id: 'deepinfra' }]
              : [{ id: 'vendor/chat' }, { id: 'vendor/none' }],
      },
    }),
  });
  await settle();
  await p.press('vendor/chat on');
  assert.equal(item(p.writes('registered-models/write')[0], 'models').providerSlug, 'groq');
  assert.match(p.text(), /running on groq/u);
  await p.press('vendor/none on');
  assert.equal(p.writes('registered-models/write').length, 1);
  assert.match(p.text(), /1 skipped/u);
});

test('model IDs can be entered by hand when a provider has no list', async () => {
  const p = panel('models', {
    discover: () => ({ status: 503, body: { reason: 'discovery_not_found' } }),
  });
  await settle();
  assert.match(p.text(), /No model list 1/u);
  await p.press('Add a model ID by hand');
  await p.type('Model ID at the provider', 'bad id');
  await p.press('Turn on model');
  assert.match(p.text(), /Enter a valid model ID/u);
  await p.type('Model ID at the provider', '@cf/meta/llama');
  await p.press('Turn on model');
  assert.deepEqual(p.writes('registered-models/write')[0]?.models, [
    { id: 'model/one/cf/meta/llama', accountId: 'one', upstreamModelId: '@cf/meta/llama' },
  ]);
  assert.deepEqual(p.names(), ['@cf/meta/llama']);
});

const three = [registered('alpha'), registered('beta'), registered('gamma')];
test('each router keeps its own ranking; buttons, keys and drag write priority by position', async () => {
  const p = panel('routing', {
    models: three,
    routers: [
      router('router/a', ['alpha', 'beta', 'gamma'], { displayName: 'A' }),
      router('router/b', ['gamma', 'beta', 'alpha'], { displayName: 'B' }),
    ],
  });
  await settle();
  assert.deepEqual(p.names(), ['alpha', 'beta', 'gamma']);
  assert.deepEqual(p.ranks(), ['1', '2', '3']);
  assert.ok(!p.has('Save'));
  await p.press('Move beta up');
  assert.deepEqual(p.names(), ['beta', 'alpha', 'gamma']);
  // Focus stays with the moved entry even when its button reaches the end of the list.
  assert.match(p.doc.activeElement?.attributes['aria-label'] ?? '', /^Move beta, rank 1/u);
  await p.event('Move beta, rank 1. Drag, or press the up and down arrow keys.', 'keydown', {
    key: 'ArrowDown',
  });
  assert.deepEqual(p.names(), ['alpha', 'beta', 'gamma']);
  assert.match(p.text(), /beta is now 2 of 3/u);
  all(p.root)
    .filter((node) => node.tag === 'li' && node.attributes.class === 'mr-item')
    .forEach((node, index) => {
      (node as FakeNode & { top: number }).top = index * 50;
    });
  const handle = 'Move gamma, rank 3. Drag, or press the up and down arrow keys.';
  await p.event(handle, 'pointerdown', { pointerId: 1, button: 0, clientY: 125 });
  await p.event(handle, 'pointermove', { pointerId: 1, clientY: 10 });
  await p.event(handle, 'pointerup', { pointerId: 1 });
  assert.deepEqual(p.names(), ['gamma', 'alpha', 'beta']);
  await p.press('Use alpha in this router');
  await p.press('B');
  assert.deepEqual(p.names(), ['gamma', 'beta', 'alpha']);
  await p.press('Move gamma down');
  await p.press('Save');
  const saved = p.writes('router-models/save');
  assert.equal(saved.length, 1);
  assert.deepEqual(item(saved[0], 'routers').candidates, [
    { modelId: 'gamma', priority: 0, weight: 1 },
    { modelId: 'alpha', priority: 1, weight: 1, enabled: false },
    { modelId: 'beta', priority: 2, weight: 1 },
  ]);
  assert.deepEqual(candidatesOf(saved[0], 1), ['beta', 'gamma', 'alpha']);
  assert.match(p.text(), /Saved\. New requests use this order/u);
  assert.ok(!p.has('Save'));
});

test('loading shows the order the server executes, not the stored array order', async () => {
  const p = panel('routing', {
    models: three,
    routers: [
      {
        ...router('router/a', []),
        candidates: [
          { modelId: 'gamma', priority: 5, weight: 1 },
          { modelId: 'beta', priority: 0, weight: 1 },
          { modelId: 'alpha', priority: 0, weight: 1 },
        ],
      },
    ],
  });
  await settle();
  assert.deepEqual(p.names(), ['alpha', 'beta', 'gamma']);
});

test('modes that ignore ranking show no rank and never become strict priority', async () => {
  const p = panel('routing', {
    models: three,
    routers: [router('router/a', ['alpha', 'beta', 'gamma'])],
  });
  await settle();
  assert.match(p.text(), /Always tries #1 first/u);
  await p.press('Split by weight');
  assert.match(p.text(), /order of this list has no effect/u);
  assert.deepEqual(p.ranks(), []);
  assert.ok(!p.has('Move beta up'));
  await p.type('Weight of beta', '8');
  assert.match(p.text(), /80%/u);
  await p.press('Save');
  assert.deepEqual(item(p.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'alpha', priority: 0, weight: 1 },
    { modelId: 'beta', priority: 0, weight: 8 },
    { modelId: 'gamma', priority: 0, weight: 1 },
  ]);
  await p.press('Jev');
  assert.match(p.text(), /Your ranking is the backup order/u);
  assert.deepEqual(p.ranks(), ['1', '2', '3']);
});

test('the picker offers only models that are on, and unreachable entries are explained', async () => {
  const p = panel('routing', {
    models: [...three, registered('off', false), registered('delta')],
    routers: [router('router/a', ['alpha', 'beta', 'off'], { maxAttempts: 2 })],
  });
  await settle();
  assert.match(p.text(), /Skipped: model is off/u);
  await p.press('Add models');
  assert.ok(p.has('Add gamma') && p.has('Add delta'));
  assert.ok(!p.has('Add off') && !p.has('Add alpha'));
  await p.press('Add gamma');
  assert.match(p.text(), /Not reached: only 2 tries per request/u);
  await p.press('Allow all');
  assert.ok(!p.text().includes('Not reached'));
  await p.press('Remove beta from this router');
  await p.press('Save');
  assert.deepEqual(candidatesOf(p.writes('router-models/save')[0]), ['alpha', 'off', 'gamma']);
});

test('a conflicting save keeps the edits and offers the latest state', async () => {
  const p = panel('routing', { models: three, routers: [router('router/a', ['alpha', 'beta'])] });
  await settle();
  await p.press('Move beta up');
  p.state.generation = 9;
  await p.press('Save');
  assert.match(p.text(), /Your edits are still here/u);
  assert.deepEqual(p.names(), ['beta', 'alpha']);
  await p.press('Refresh');
  assert.deepEqual(p.names(), ['beta', 'alpha']);
  await p.press('Drop my edits and load latest');
  assert.deepEqual(p.names(), ['alpha', 'beta']);
});

test('a new router needs a model before it can be saved', async () => {
  const p = panel('routing', { models: three });
  await settle();
  await p.press('+ New router');
  assert.equal(p.labelled('Save').disabled, true);
  assert.match(p.text(), /Add a model to Router 1 before saving/u);
  await p.press('Add beta');
  await p.press('Save');
  const created = item(p.writes('router-models/save')[0], 'routers');
  assert.equal(created.id, 'router/custom-1');
  assert.equal(created.maxAttempts, 32);
});

test('a write that cannot be read back is not reported as saved', async () => {
  let saved = false;
  const p = panel('routing', {
    models: three,
    routers: [router('router/a', ['alpha', 'beta'])],
    intercept: (path) => {
      if (path === 'router-models/save') saved = true;
      return saved && path === 'router-models' ? { status: 503, body: {} } : undefined;
    },
  });
  await settle();
  await p.press('Move beta up');
  await p.press('Save');
  assert.match(p.text(), /could not be confirmed/u);
  assert.ok(!p.text().includes('New requests use this order'));
});

test('read-only access shows rankings without changing or discovering anything', async () => {
  const models = panel('models', { canWrite: false, models: three });
  const routing = panel('routing', {
    canWrite: false,
    models: three,
    routers: [router('router/a', ['beta', 'alpha'])],
  });
  await settle();
  assert.equal(models.writes('provider-accounts/discover-models').length, 0);
  assert.equal(models.labelled('alpha on').disabled, true);
  assert.deepEqual(routing.names(), ['beta', 'alpha']);
  assert.equal(routing.labelled('Move beta down').disabled, true);
  assert.match(routing.text(), /You can view this/u);
});

test('an expired session clears the panel and signs out once', async () => {
  const p = panel('models', { intercept: () => ({ status: 401, body: {} }) });
  await settle();
  assert.equal(p.root.children.length, 0);
  assert.equal(p.signedOut(), 1);
});

test('a failed first load says so instead of loading forever', async () => {
  for (const mode of ['models', 'routing'] as const) {
    const p = panel(mode, { intercept: () => ({ status: 503, body: { message: 'internal' } }) });
    assert.match(p.text(), /Loading…/u);
    await settle();
    assert.match(p.text(), /Something went wrong/u);
    assert.doesNotMatch(p.text(), /Loading…|internal/u);
  }
});

test('Korean has its own wording for every visible sentence', async () => {
  const p = panel('models', {
    locale: 'ko',
    discover: () => ({ status: 503, body: { reason: 'discovery_timeout' } }),
  });
  const r = panel('routing', {
    locale: 'ko',
    models: three,
    routers: [router('router/a', ['alpha', 'beta'], { displayName: '기본' })],
  });
  await settle();
  await p.press('세부 정보');
  await r.press('고급 설정');
  await r.press('모델 추가');
  const plain = (value: string) =>
    value.replace(
      /IAMRouter|Jev|HTTPS|API|ID|ms|OpenRouter|alpha|beta|gamma|router\/a|First|model/gu,
      '',
    );
  assert.match(p.text(), /시간 초과/u);
  assert.match(r.text(), /항상 1순위부터 시도합니다/u);
  for (const screen of [p, r]) assert.doesNotMatch(plain(screen.text()), /[A-Za-z]{3,}/u);
});
