import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createProviderDiscoverySession,
  mountSelfServicePanel,
} from '../src/management/self-service-panel.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
};
function fixture(
  mode: 'models' | 'routing' | 'playground',
  status = 200,
  canWrite = true,
  locale: 'en' | 'ko' = 'en',
  providerKind = 'custom',
  options: {
    accounts?: {
      accountId: string;
      providerKind: string;
      enabled: boolean;
      updatedAtMs?: number;
    }[];
    holdDiscovery?: (id: string) => Promise<void>;
    discoverySession?: ReturnType<typeof createProviderDiscoverySession>;
  } = {},
) {
  const document = {
    activeElement: null as FakeNode | null,
    body: new FakeNode('body'),
    createElement: (tag: string) => new FocusNode(tag),
  };
  class FocusNode extends FakeNode {
    selectionStart: number | null = null;
    selectionEnd: number | null = null;
    selectionDirection: 'forward' | 'backward' | 'none' = 'none';
    setSelectionRange(
      start: number,
      end: number,
      direction: 'forward' | 'backward' | 'none' = 'none',
    ) {
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    }
    override focus() {
      document.activeElement = this;
      if (this.tag === 'input' && this.type === 'text')
        this.setSelectionRange(this.value.length, this.value.length);
      super.focus();
    }
    override replaceChildren(...nodes: FakeNode[]) {
      if (document.activeElement && all(this).includes(document.activeElement))
        document.activeElement = document.body;
      super.replaceChildren(...nodes);
    }
  }
  const root = new FocusNode('div');
  const calls: { path: string; body: unknown; signal: AbortSignal | undefined }[] = [];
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
  let errorReason: string | undefined;
  let accountEligibility: unknown;
  let ignoreWrite = false;
  const controller = mountSelfServicePanel({
    root,
    document,
    mode,
    canWrite,
    locale,
    providerCatalog: PROVIDER_CATALOG,
    ...(options.discoverySession ? { discoverySession: options.discoverySession } : {}),
    unauthorized: () => {
      unauthorized++;
    },
    request: async (path, init) => {
      calls.push({ path, body: structuredClone(init?.body), signal: init?.signal });
      if (status >= 400 || (readbackFailure && !init))
        return {
          status: status >= 400 ? status : 503,
          ok: false,
          json: async () => {
            if (errorReason) return { reason: errorReason, message: 'private upstream secret' };
            throw new Error('Private error body must not be read');
          },
        };
      const body = init?.body as Record<string, unknown> | undefined;
      let data: unknown = {};
      if (path.endsWith('discover-models')) {
        await options.holdDiscovery?.(String(body?.accountId));
        if (discoveryStatus !== 200)
          return {
            status: discoveryStatus,
            ok: false,
            json: async () => ({ reason: errorReason, secret: 'never render' }),
          };
        data = { object: 'list', data: catalog.map((id) => ({ id })) };
      } else if (path.endsWith('registered-models/write')) {
        if (!ignoreWrite && body?.action === 'create') models = [...models, body.model];
        if (!ignoreWrite && body?.action === 'update')
          models = models.map((value) =>
            (value as typeof model).id === (body.model as typeof model).id ? body.model : value,
          );
        if (!ignoreWrite && body?.action === 'set-enabled')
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
      else if (path.endsWith('registered-models'))
        data = { object: 'list', data: models, accounts: accountEligibility };
      else if (path.endsWith('provider-accounts'))
        data = {
          data: options.accounts ?? [{ accountId: 'account', providerKind, enabled: true }],
        };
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
    setErrorReason: (reason: string) => {
      errorReason = reason;
    },
    ignoreWriteReadback: () => {
      ignoreWrite = true;
    },
    setAccountEligibility: (value: unknown) => {
      accountEligibility = value;
    },
  };
}
test('catalog enablement readback reconciles an editing draft without losing unrelated edits', async () => {
  const f = fixture('models');
  await flush();
  f.button('Edit model/one').click();
  f.input('Display name', 'Local name');
  const checkbox = control(f.root, 'Enable one on account');
  Object.assign(checkbox, { checked: false });
  checkbox.fire('change');
  await flush();
  assert.equal(Reflect.get(control(f.root, 'Enabled'), 'checked'), false);
  assert.equal(control(f.root, 'Display name').value, 'Local name');
  f.button('Update model').click();
  await flush();
  const writes = f.calls.filter((call) => call.path.endsWith('/write'));
  const update = writes.at(-1)?.body as {
    action: string;
    model: { enabled: boolean; displayName: string };
  };
  assert.equal(update.action, 'update');
  assert.equal(update.model.enabled, false);
  assert.equal(update.model.displayName, 'Local name');
});
test('saved field conflicts preserve local edits and require explicit reconfirmation', async () => {
  const f = fixture('models');
  await flush();
  f.button('Edit model/one').click();
  f.input('Display name', 'Local name');
  f.input('Maximum output tokens', '200');
  f.setModels([
    {
      ...f.model,
      enabled: false,
      upstreamModelId: 'migrated-one',
      maxInputTokens: 2048,
      maxOutputTokens: 123,
    },
    { ...f.model, id: 'model/two', upstreamModelId: 'two' },
  ]);
  const checkbox = control(f.root, 'Enable two on account');
  Object.assign(checkbox, { checked: false });
  checkbox.fire('change');
  await flush();
  assert.equal(f.button('Update model').disabled, true);
  assert.equal(control(f.root, 'Display name').value, 'Local name');
  assert.equal(control(f.root, 'Maximum input tokens').value, '2048');
  assert.equal(control(f.root, 'Upstream model ID').value, 'migrated-one');
  assert.equal(control(f.root, 'Maximum output tokens').value, '200');
  f.button('Reconfirm model edits').click();
  f.button('Update model').click();
  await flush();
  const update = f.calls.filter((call) => call.path.endsWith('/write')).at(-1)?.body as {
    model: {
      enabled: boolean;
      maxOutputTokens: number;
      maxInputTokens: number;
      upstreamModelId: string;
      displayName: string;
    };
  };
  assert.deepEqual(update.model, {
    ...f.model,
    enabled: false,
    upstreamModelId: 'migrated-one',
    maxInputTokens: 2048,
    maxOutputTokens: 200,
    displayName: 'Local name',
  });
});
test('advanced Update verifies authoritative definition readback before resetting its draft', async () => {
  const f = fixture('models');
  await flush();
  f.button('Edit model/one').click();
  f.input('Display name', 'Local name');
  f.ignoreWriteReadback();
  f.button('Update model').click();
  await flush();
  assert.ok(
    all(f.root).some((node) =>
      node.textContent?.includes('Write accepted; readback unavailable or changed'),
    ),
  );
  assert.equal(control(f.root, 'Display name').value, 'Local name');
  assert.equal(f.calls.filter((call) => call.path.endsWith('/write')).length, 1);
});
test('background rendering preserves selection only for the same unchanged draft field', async () => {
  for (const status of [200, 503]) {
    for (const range of [
      [2, 6, 'backward'],
      [4, 4, 'none'],
    ] as const) {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const f = fixture('models', 200, true, 'en', 'custom', { holdDiscovery: () => held });
      try {
        f.setCatalog(['discovered'], status);
        await flush();
        f.input('Model ID', 'model/one');
        const input = control(f.root, 'Model ID');
        input.focus();
        Object.assign(input, {
          selectionStart: range[0],
          selectionEnd: range[1],
          selectionDirection: range[2],
        });
        release();
        await flush();
        const replacement = control(f.root, 'Model ID');
        assert.equal(f.document.activeElement, replacement);
        assert.deepEqual(
          ['selectionStart', 'selectionEnd', 'selectionDirection'].map((key) =>
            Reflect.get(replacement, key),
          ),
          [...range],
        );
        f.button('Edit model/one').click();
        const edited = control(f.root, 'Model ID');
        assert.equal(edited.value, 'model/one');
        assert.deepEqual(
          ['selectionStart', 'selectionEnd', 'selectionDirection'].map((key) =>
            Reflect.get(edited, key),
          ),
          [9, 9, 'none'],
        );
      } finally {
        release();
        f.controller.dispose();
      }
    }
  }
});
test('background discovery retains expanded advanced editor, draft and keyboard focus', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture('models', 200, true, 'en', 'custom', { holdDiscovery: () => held });
  const advanced = () => {
    const details = all(f.root).find(
      (node) =>
        node.tag === 'details' &&
        node.children.some(
          (child) =>
            child instanceof FakeNode &&
            child.tag === 'summary' &&
            child.textContent === 'Advanced model management',
        ),
    );
    assert.ok(details);
    return details;
  };
  try {
    await flush();
    Object.assign(advanced(), { open: true });
    advanced().setAttribute('open', '');
    f.input('Model ID', 'draft/retained');
    control(f.root, 'Model ID').focus();
    release();
    await flush();
    assert.notEqual(advanced().getAttribute('open'), null);
    assert.equal(f.document.activeElement, control(f.root, 'Model ID'));
    assert.equal(control(f.root, 'Model ID').value, 'draft/retained');
    f.button('New model').click();
    assert.notEqual(advanced().getAttribute('open'), null);
    f.button('Edit model/one').click();
    assert.notEqual(advanced().getAttribute('open'), null);
  } finally {
    release();
    f.controller.dispose();
  }
});
test('session rejection aborts active discovery immediately and suppresses late work', async () => {
  let releaseFirst = () => {};
  let releaseSecond = () => {};
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const second = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  const f = fixture('models', 200, true, 'en', 'custom', {
    accounts: ['account', 'second', 'queued'].map((accountId) => ({
      accountId,
      providerKind: 'custom',
      enabled: true,
    })),
    holdDiscovery: (id) => (id === 'account' ? first : second),
  });
  try {
    f.setCatalog([], 401);
    await flush();
    const active = f.calls.filter((call) => call.path.endsWith('discover-models'));
    assert.equal(active.length, 2);
    releaseFirst();
    await flush();
    assert.equal(f.unauthorized(), 1);
    assert.ok(active.every((call) => call.signal?.aborted));
    assert.equal(f.root.children.length, 0);
    f.setCatalog(['late-model'], 200);
    releaseSecond();
    await flush();
    assert.equal(f.root.children.length, 0);
    assert.equal(f.calls.filter((call) => call.path.endsWith('discover-models')).length, 2);
  } finally {
    releaseFirst();
    releaseSecond();
    f.controller.dispose();
  }
});
test('acknowledged checkbox writes require matching authoritative selection before success', async () => {
  for (const [id, enabled, bindingChanged] of [
    ['one', false, false],
    ['discovered', true, false],
    ['one', true, true],
  ] as const) {
    const f = fixture('models');
    await flush();
    f.ignoreWriteReadback();
    if (bindingChanged) f.setModels([{ ...f.model, accountId: 'another-account' }]);
    const checkbox = control(f.root, `Enable ${id} on account`);
    Object.assign(checkbox, { checked: enabled });
    checkbox.fire('change');
    await flush();
    assert.ok(
      all(f.root).some((node) =>
        node.textContent?.includes('Write accepted; readback unavailable or changed'),
      ),
    );
    assert.equal(f.calls.filter((call) => call.path.endsWith('/write')).length, 1);
  }
});
test('slow discovery does not block saved model writes or another account catalog', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture('models', 200, true, 'en', 'custom', {
    accounts: [
      { accountId: 'account', providerKind: 'custom', enabled: true },
      { accountId: 'fast', providerKind: 'nvidia', enabled: true },
    ],
    holdDiscovery: (id) => (id === 'account' ? held : Promise.resolve()),
  });
  try {
    await flush();
    assert.ok(
      f.calls.some(
        (call) =>
          call.path.endsWith('discover-models') &&
          (call.body as { accountId: string }).accountId === 'fast',
      ),
    );
    const checkbox = control(f.root, 'Enable one on account');
    assert.equal(checkbox.disabled, false);
    Object.assign(checkbox, { checked: false });
    checkbox.fire('change');
    await flush();
    assert.ok(f.calls.some((call) => call.path.endsWith('/write')));
  } finally {
    release();
    await flush();
    f.controller.dispose();
  }
});
test('automatic discovery leaves interactive admission capacity for thirteen accounts', async () => {
  const f = fixture('models', 200, true, 'en', 'custom', {
    accounts: Array.from({ length: 13 }, (_, index) => ({
      accountId: `account-${index}`,
      providerKind: 'custom',
      enabled: true,
    })),
  });
  await flush();
  assert.equal(f.calls.filter((call) => call.path.endsWith('discover-models')).length, 6);
  assert.ok(all(f.root).some((node) => node.textContent?.includes('deferred')));
});
test('session discovery cache deduplicates remounts and invalidates on account revision', async () => {
  const discoverySession = createProviderDiscoverySession();
  const one = fixture('models', 200, true, 'en', 'custom', { discoverySession });
  await flush();
  one.controller.dispose();
  const two = fixture('models', 200, true, 'en', 'custom', { discoverySession });
  await flush();
  assert.equal(two.calls.filter((call) => call.path.endsWith('discover-models')).length, 0);
  assert.ok(
    all(two.root).some((node) => node.attributes['aria-label'] === 'Enable discovered on account'),
  );
  two.controller.dispose();
  const three = fixture('models', 200, true, 'en', 'custom', {
    discoverySession,
    accounts: [{ accountId: 'account', providerKind: 'custom', enabled: true, updatedAtMs: 2 }],
  });
  await flush();
  assert.equal(three.calls.filter((call) => call.path.endsWith('discover-models')).length, 1);
});
test('session admission reserves interactive capacity and recovers after one minute', async () => {
  let time = 0;
  const session = createProviderDiscoverySession(() => time, 'principal');
  const signal = new AbortController().signal;
  for (let index = 0; index < 6; index++)
    await session.discover(String(index), true, signal, async () => ['model']);
  await assert.rejects(
    session.discover('next', true, signal, async () => ['model']),
    /deferred/,
  );
  await session.discover('manual', false, signal, async () => ['model']);
  time = 60001;
  assert.deepEqual(await session.discover('next', true, signal, async () => ['model']), ['model']);
});
test('automatic catalog errors preserve safe custody and throttling diagnostics', async () => {
  for (const [reason, status, expected] of [
    ['discovery_credential_unavailable', 503, 'key custody'],
    ['unknown', 429, 'Rate limit reached'],
  ] as const) {
    const f = fixture('models');
    f.setErrorReason(reason);
    f.setCatalog([], status);
    await flush();
    assert.ok(all(f.root).some((node) => node.textContent?.includes(expected)));
    assert.equal(
      all(f.root).some((node) => node.textContent?.includes('never render')),
      false,
    );
  }
});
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
  const f = fixture('models', 200, true, 'en', 'nvidia');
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
    fixture('models', 200, true, 'en', 'anthropic'),
    fixture('models', 200, true, 'en', 'codex'),
  ]) {
    await flush();
    assert.equal(
      f.calls.some((call) => call.path.endsWith('discover-models')),
      false,
    );
  }
});
test('shared management panel explains unsupported accounts and storage failure without rendering server text', async () => {
  const f = fixture('models');
  await flush();
  f.setErrorReason('account_protocol_unsupported');
  f.setStatus(400);
  f.button('Discover models').click();
  await flush();
  assert.ok(
    all(f.root).some((n) => n.textContent?.includes('Choose an OpenAI-compatible account.')),
  );
  assert.ok(!all(f.root).some((n) => n.textContent?.includes('private upstream secret')));
  f.setStatus(503);
  f.setErrorReason('management_audit_unavailable');
  f.button('Discover models').click();
  await flush();
  assert.ok(all(f.root).some((n) => n.textContent?.includes('SELECT(event_id)')));
  f.setErrorReason('unknown_private_reason');
  f.button('Discover models').click();
  await flush();
  assert.ok(all(f.root).some((n) => n.textContent?.includes('database grants')));
});
test('Korean panel renders actionable local messages for missing capability and discovery failure', async () => {
  const f = fixture('models', 200, true, 'ko');
  await flush();
  f.setErrorReason('discovery_rejected');
  f.setStatus(503);
  f.button('모델 검색').click();
  await flush();
  assert.ok(all(f.root).some((n) => n.textContent?.includes('공급자가 모델 검색을 거부했습니다.')));
  f.setErrorReason('unrecognized');
  f.setStatus(404);
  f.button('모델 검색').click();
  await flush();
  assert.ok(all(f.root).some((n) => n.textContent?.includes('기능 활성화 및 배포 버전')));
  assert.ok(!all(f.root).some((n) => n.textContent?.includes('private upstream secret')));
});
test('shared panel removes ineligible accounts from the registration selector and explains recovery', async () => {
  const f = fixture('models');
  await flush();
  f.setAccountEligibility([
    { accountId: 'account', eligible: false, reason: 'account_protocol_unsupported' },
  ]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(
    all(control(f.root, 'Provider account')).some(
      (n) => n.tag === 'option' && n.value === 'account',
    ),
    false,
  );
  assert.equal(f.button('Discover models').disabled, true);
  assert.equal(f.button('Register model').disabled, true);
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
test('reload excludes ineligible callable targets, retains repair definitions and exposes recovery', async () => {
  const f = fixture('playground');
  await flush();
  f.setRouters([savedRouter('router/all')]);
  f.setAccountEligibility([
    { accountId: 'account', eligible: false, reason: 'account_auth_unsupported' },
  ]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(all(f.root).filter((n) => n.tag === 'option').length, 0);
  assert.equal(f.button('Run live test').disabled, true);
  assert.ok(all(f.root).some((n) => n.textContent?.includes('OAuth and account-session')));
  f.setAccountEligibility([{ accountId: 'account', eligible: true }]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(f.button('Run live test').disabled, false);
  assert.ok(all(f.root).some((n) => n.tag === 'option' && n.value === 'router/all'));
  const routing = fixture('routing');
  await flush();
  routing.setRouters([savedRouter('router/saved')]);
  routing.setAccountEligibility([
    { accountId: 'account', eligible: false, reason: 'account_auth_unsupported' },
  ]);
  routing.button('Reload saved state').click();
  await flush();
  assert.equal(control(routing.root, 'Router model ID').value, 'router/saved');
  assert.ok(
    !all(routing.root).some((n) => n.tag === 'button' && n.textContent === 'Add model/one'),
  );
  assert.ok(all(routing.root).some((n) => n.textContent?.includes('model/two')));
  const models = fixture('models');
  await flush();
  models.setAccountEligibility([
    { accountId: 'account', eligible: false, reason: 'account_auth_unsupported' },
  ]);
  models.button('Reload saved state').click();
  await flush();
  assert.ok(models.button('Edit model/one'));
});
test('reload selects an eligible replacement and retains routers with an eligible candidate', async () => {
  const f = fixture('playground');
  await flush();
  f.setModels([f.model, { ...f.model, id: 'model/two', accountId: 'usable' }]);
  f.setRouters([
    {
      ...savedRouter('router/blocked'),
      candidates: [{ modelId: 'model/one', priority: 0, weight: 1 }],
    },
    {
      ...savedRouter('router/mixed'),
      candidates: [
        { modelId: 'model/one', priority: 0, weight: 1 },
        { modelId: 'model/two', priority: 1, weight: 1 },
      ],
    },
  ]);
  f.setAccountEligibility([
    { accountId: 'account', eligible: false, reason: 'account_credential_missing' },
    { accountId: 'usable', eligible: true },
  ]);
  f.button('Reload saved state').click();
  await flush();
  assert.equal(control(f.root, 'Live model or router').value, 'model/two');
  assert.deepEqual(
    all(f.root)
      .filter((n) => n.tag === 'option')
      .map((n) => n.value),
    ['model/two', 'router/mixed'],
  );
});
test('Korean Playground shows account recovery when eligibility removes callable choices', async () => {
  const f = fixture('playground', 200, true, 'ko');
  await flush();
  f.setAccountEligibility([
    { accountId: 'account', eligible: false, reason: 'account_credential_missing' },
  ]);
  f.button('저장 상태 새로고침').click();
  await flush();
  assert.equal(f.button('실시간 테스트 실행').disabled, true);
  assert.ok(all(f.root).some((n) => n.textContent?.includes('공급자 및 키를 확인한 후')));
});
test('malformed reload diagnostics preserve prior eligibility exclusions and recovery guidance', async () => {
  const f = fixture('playground');
  await flush();
  f.setAccountEligibility([
    { accountId: 'account', eligible: false, reason: 'account_auth_unsupported' },
  ]);
  f.button('Reload saved state').click();
  await flush();
  for (const malformed of [
    { malformed: true },
    [{}],
    [{ accountId: 'account', eligible: true }, null],
  ]) {
    f.setAccountEligibility(malformed);
    f.button('Reload saved state').click();
    await flush();
    assert.equal(all(f.root).filter((n) => n.tag === 'option').length, 0);
    f.input('Live model or router', 'model/one');
    assert.equal(f.button('Run live test').disabled, true);
    assert.ok(all(f.root).some((n) => n.textContent?.includes('OAuth and account-session')));
  }
});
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
