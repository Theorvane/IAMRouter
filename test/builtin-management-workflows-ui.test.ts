import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

function content(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

function byText(root: FakeNode, tag: string, label: string): FakeNode {
  const found = all(root).find((node) => node.tag === tag && node.textContent === label);
  assert.ok(found, `missing <${tag}> "${label}"`);
  return found;
}

function nav(root: FakeNode, view: string): FakeNode {
  const found = all(root).find((node) => node.attributes['data-view'] === view);
  assert.ok(found, `missing nav ${view}`);
  return found;
}

const flush = async () => {
  for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve));
};

type Reply = { status: number; body?: unknown; text?: string };

function harness(
  routes: Record<string, Reply | ((body: unknown, path: string) => Reply | Promise<Reply>)>,
  capabilities: Partial<DashboardSession['capabilities']> = {},
  options: { initialView?: string } = {},
) {
  const root = new FakeNode('div');
  const calls: { path: string; body: unknown }[] = [];
  const navigated: string[] = [];
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root,
    async request(path, init) {
      calls.push({ path, body: init?.body });
      const key = Object.keys(routes)
        .sort((a, b) => b.length - a.length)
        .find((route) => path === route || path.startsWith(`${route}?`));
      const route = key === undefined ? { status: 404 } : routes[key];
      const reply =
        typeof route === 'function' ? await route(init?.body, path) : (route ?? { status: 404 });
      return {
        status: reply.status,
        ok: reply.status >= 200 && reply.status < 300,
        json: async () => reply.body,
        text: async () => reply.text ?? '',
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 17),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    ...(options.initialView ? { initialView: options.initialView } : {}),
    onNavigate: (viewId: string) => {
      navigated.push(viewId);
    },
  };
  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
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
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: true,
      tokenWrites: false,
      routingWrites: true,
      providerAccounts: false,
      ...capabilities,
    },
  };
  return { root, calls, navigated, dashboard, session };
}

const sampleRegistry = {
  version: 'reg-v1',
  providers: [
    { id: 'openai-primary', kind: 'openai', origin: 'https://api.openai.com' },
    { id: 'anthropic-backup', kind: 'anthropic', origin: 'https://api.anthropic.com' },
  ],
  mappings: [
    {
      alias: 'chat/primary',
      transportProviderId: 'openai-primary',
      providerId: 'openai-primary',
      upstreamModelId: 'gpt-4.1-mini',
      providerSlug: null,
      verified: true,
    },
    {
      alias: 'chat/primary',
      transportProviderId: 'anthropic-backup',
      providerId: 'anthropic-backup',
      upstreamModelId: 'claude-3-7-sonnet',
      providerSlug: null,
      verified: true,
    },
    {
      alias: 'code/fast',
      transportProviderId: 'openai-primary',
      providerId: 'openai-primary',
      upstreamModelId: 'gpt-4.1-nano',
      providerSlug: null,
      verified: true,
    },
  ],
};

const samplePublishedConfig = {
  schemaVersion: 1,
  providers: sampleRegistry.providers,
  routes: [
    {
      id: 'route-chat',
      alias: 'chat/primary',
      strategy: 'administrator-priority',
      candidates: [
        {
          id: 'cand-openai',
          transportProviderId: 'openai-primary',
          providerId: 'openai-primary',
          upstreamModelId: 'gpt-4.1-mini',
          providerSlug: null,
          priority: 0,
        },
        {
          id: 'cand-anthropic',
          transportProviderId: 'anthropic-backup',
          providerId: 'anthropic-backup',
          upstreamModelId: 'claude-3-7-sonnet',
          providerSlug: null,
          priority: 10,
        },
      ],
      research: { enabled: false, environment: 'research', sharePrompt: false },
    },
  ],
};

const sampleUsage = [
  {
    requestId: 'req-1',
    attemptId: 'att-1',
    occurredAt: Date.UTC(2026, 11, 17, 1, 0, 0),
    modelAlias: 'chat/primary',
    actualInferenceProviderId: 'openai-primary',
    outcome: 'failed',
    latencyMs: 250,
    usage: { status: 'missing', totalTokens: null },
    estimatedCost: null,
    upstreamBilledCost: null,
    possiblyBilled: false,
    possibleDuplicate: false,
  },
  {
    requestId: 'req-1',
    attemptId: 'att-2',
    occurredAt: Date.UTC(2026, 11, 17, 1, 0, 1),
    modelAlias: 'chat/primary',
    actualInferenceProviderId: 'anthropic-backup',
    outcome: 'succeeded',
    latencyMs: 750,
    usage: { status: 'reported', promptTokens: 200, completionTokens: 100, totalTokens: 300 },
    estimatedCost: { amountDecimal: '0.03', currency: 'USD' },
    upstreamBilledCost: { amountDecimal: '0.031', currency: 'USD' },
    possiblyBilled: true,
    possibleDuplicate: false,
  },
  {
    requestId: 'req-2',
    attemptId: 'att-3',
    occurredAt: Date.UTC(2026, 11, 17, 1, 5, 0),
    modelAlias: 'code/fast',
    actualInferenceProviderId: 'openai-primary',
    outcome: 'succeeded',
    latencyMs: 200,
    usage: { status: 'reported', promptTokens: 80, completionTokens: 40, totalTokens: 120 },
    estimatedCost: { amountDecimal: '0.01', currency: 'USD' },
    upstreamBilledCost: null,
    possiblyBilled: false,
    possibleDuplicate: false,
  },
];

function createStatefulRoutes() {
  const savedRevisions = new Map<number, unknown>([[2, samplePublishedConfig]]);
  let publishedRevision = 2;
  let generation = 4;
  let nextRev = 3;
  const providerAccounts = [
    {
      accountId: 'openai-main',
      providerKind: 'openai',
      label: 'OpenAI Prod',
      origin: 'https://api.openai.com',
      enabled: true,
      credentialConfigured: true,
      credentialKeyVersion: 'v1',
      credentialUpdatedAtMs: Date.UTC(2026, 11, 16),
      updatedAtMs: Date.UTC(2026, 11, 16),
    },
  ];
  return {
    savedRevisions,
    providerAccounts,
    routes: {
      '/management/v1/models': {
        status: 200,
        body: {
          object: 'list',
          data: [
            {
              id: 'chat/primary',
              name: 'Primary Chat',
              context_length: 128000,
              architecture: { input_modalities: ['text'], output_modalities: ['text'] },
            },
            {
              id: 'code/fast',
              name: 'Fast Code',
              context_length: 64000,
              architecture: { input_modalities: ['text'], output_modalities: ['text'] },
            },
          ],
        },
      },
      '/management/v1/models/chat%2Fprimary': {
        status: 200,
        body: {
          id: 'chat/primary',
          name: 'Primary Chat',
          description: 'Primary organization chat alias',
          context_length: 128000,
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        },
      },
      '/management/v1/usage': {
        status: 200,
        body: { object: 'list', data: sampleUsage, has_more: false, next_cursor: null },
      },
      '/management/v1/routing-configurations/read': (body: unknown) => {
        const req = body as { revision?: number | null; view?: string };
        if (req.view === 'settings')
          return {
            status: 200,
            body: {
              publication: { revision: publishedRevision, generation },
              configuration: savedRevisions.get(publishedRevision),
            },
          };
        if (req.view === 'revisions') {
          return {
            status: 200,
            body: {
              revisions: [...savedRevisions.keys()]
                .sort((a, b) => b - a)
                .map((rev) => ({ revision: rev, createdAtMs: Date.UTC(2026, 11, 17) })),
              nextCursor: null,
            },
          };
        }
        if (req.view === 'approved-registry') {
          return { status: 200, body: { registry: sampleRegistry } };
        }
        if (req.revision === null) {
          return {
            status: 200,
            body: { publication: { revision: publishedRevision, generation } },
          };
        }
        const cfg = savedRevisions.get(req.revision ?? 0);
        if (!cfg) return { status: 404 };
        return {
          status: 200,
          body: {
            publication: { revision: publishedRevision, generation },
            configuration: cfg,
            provenance: null,
          },
        };
      },
      '/management/v1/routing-configurations/save': (body: unknown) => {
        const req = body as {
          configuration: unknown;
          expectedRevision: number;
          expectedGeneration: number;
        };
        if (req.expectedRevision !== publishedRevision || req.expectedGeneration !== generation)
          return { status: 409 };
        const rev = nextRev++;
        savedRevisions.set(rev, req.configuration);
        publishedRevision = rev;
        generation++;
        return { status: 200, body: { revision: rev, generation } };
      },
      '/management/v1/routing-configurations/create': (body: unknown) => {
        const req = body as { configuration: unknown };
        const rev = nextRev++;
        savedRevisions.set(rev, req.configuration);
        return { status: 201, body: { revision: rev } };
      },
      '/management/v1/routing-configurations/publish': (body: unknown) => {
        const req = body as {
          revision: number;
          expectedRevision: number | null;
          expectedGeneration: number;
        };
        if (req.expectedRevision !== publishedRevision || req.expectedGeneration !== generation) {
          return { status: 409 };
        }
        publishedRevision = req.revision;
        generation += 1;
        return { status: 200, body: { revision: publishedRevision, generation } };
      },
      '/management/v1/provider-accounts': () => ({
        status: 200,
        body: { object: 'list', data: [...providerAccounts] },
      }),
      '/management/v1/provider-accounts/write': (body: unknown) => {
        const req = body as {
          action: string;
          accountId: string;
          providerKind?: string;
          label?: string;
          origin?: string;
          enabled?: boolean;
        };
        if (req.action === 'create') {
          const created = {
            accountId: req.accountId,
            providerKind: req.providerKind ?? 'anthropic',
            label: req.label ?? req.accountId,
            origin: req.origin ?? 'https://api.anthropic.com',
            enabled: req.enabled ?? true,
            credentialConfigured: true,
            credentialKeyVersion: 'v1',
            credentialUpdatedAtMs: Date.UTC(2026, 11, 17),
            updatedAtMs: Date.UTC(2026, 11, 17),
          };
          providerAccounts.push(created);
          return { status: 201, body: { account: created } };
        }
        const existing = providerAccounts.find((a) => a.accountId === req.accountId);
        if (!existing) return { status: 404 };
        if (req.action === 'set-enabled') existing.enabled = Boolean(req.enabled);
        if (req.action === 'rotate-credential') existing.credentialKeyVersion = 'v2';
        return { status: 200, body: { account: { ...existing } } };
      },
    },
  };
}

test('models catalog links authorized editors to route settings without exposing private fallback chains', async () => {
  const stateful = createStatefulRoutes();
  const h = harness(stateful.routes);
  h.dashboard.open(h.session);
  await flush();

  // Dedicated Providers & Keys nav section exists
  nav(h.root, 'providers');

  nav(h.root, 'models').fire('click');
  await flush();
  const listText = content(h.root);
  assert.match(listText, /Edit route settings/);
  assert.doesNotMatch(listText, /openai-primary|2 candidates/);

  // Open model detail and inspect its ordered fallback chain
  byText(h.root, 'button', 'chat/primary').fire('click');
  await flush();
  const detailText = content(h.root);
  assert.doesNotMatch(detailText, /Ordered fallback chain|cand-openai|cand-anthropic/);

  // Jump straight to editor with published draft loaded
  byText(h.root, 'button', 'Edit route settings').fire('click');
  await flush();
  assert.equal(h.navigated.at(-1), 'routing');
  assert.match(content(h.root), /Route & fallback editor/);
  assert.match(content(h.root), /cand-openai/);
  assert.match(content(h.root), /cand-anthropic/);
});

test('visual settings reorders fallback stages and atomically saves without credentialRef across reload', async () => {
  const stateful = createStatefulRoutes();
  const h = harness(stateful.routes);
  h.dashboard.open(h.session);
  await flush();

  nav(h.root, 'routing').fire('click');
  await flush();

  // Move second candidate (cand-anthropic) UP to become #1 Primary
  const moveUpBtn = all(h.root).find(
    (n) =>
      n.tag === 'button' && n.attributes['data-action'] === 'move-up:route-chat:cand-anthropic',
  );
  assert.ok(moveUpBtn, 'move-up button for fallback candidate must exist');
  moveUpBtn.fire('click');

  // Save new revision
  byText(h.root, 'button', 'Save').fire('click');
  await flush();

  const createCall = h.calls.find((c) => c.path === '/management/v1/routing-configurations/save');
  assert.ok(createCall, 'create call must be sent');
  const sentJson = JSON.stringify(createCall.body);
  assert.doesNotMatch(sentJson, /credentialRef/);
  const sentCfg = (
    createCall.body as {
      configuration: { routes: { candidates: { id: string; priority: number }[] }[] };
    }
  ).configuration;
  const ordered = [...(sentCfg.routes[0]?.candidates ?? [])].sort(
    (a, b) => a.priority - b.priority,
  );
  assert.deepEqual(
    ordered.map((c) => c.id),
    ['cand-anthropic', 'cand-openai'],
  );

  assert.equal(
    h.calls.some((call) => call.path.endsWith('/publish') || call.path.endsWith('/create')),
    false,
  );
  h.dashboard.close();
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'routing').fire('click');
  await flush();
  const saved = stateful.savedRevisions.get(3) as {
    routes: { candidates: { id: string; priority: number }[] }[];
  };
  assert.equal(
    [...saved.routes[0]!.candidates].sort((a, b) => a.priority - b.priority)[0]?.id,
    'cand-anthropic',
  );
  assert.match(content(h.root), /cand-anthropic/);
});

test('providers view supports write-only encrypted account create, rotate, toggle, and clears secrets', async () => {
  const stateful = createStatefulRoutes();
  const h = harness(stateful.routes, { providerAccounts: true });
  h.dashboard.open(h.session);
  await flush();

  nav(h.root, 'providers').fire('click');
  await flush();
  assert.match(content(h.root), /OpenAI Prod/);
  assert.match(content(h.root), /Encrypted · v1/);

  // Open + Add Provider catalog modal and select Anthropic
  const openCatalogBtn = all(h.root).find((n) => n.attributes['data-action'] === 'pa-open-catalog');
  assert.ok(openCatalogBtn);
  openCatalogBtn.fire('click');
  await flush();
  const pickAnthropicBtn = all(h.root).find(
    (n) => n.attributes['data-action'] === 'pa-catalog-connect:anthropic',
  );
  assert.ok(pickAnthropicBtn);
  pickAnthropicBtn.fire('click');
  await flush();

  // Fill create account form with write-only secret
  const accountIdInput = all(h.root).find((n) => n.attributes['data-field'] === 'pa-account-id');
  const kindSelect = all(h.root).find((n) => n.attributes['data-field'] === 'pa-kind');
  const labelInput = all(h.root).find((n) => n.attributes['data-field'] === 'pa-label');
  const originInput = all(h.root).find((n) => n.attributes['data-field'] === 'pa-origin');
  const secretInput = all(h.root).find((n) => n.attributes['data-field'] === 'pa-credential');
  assert.ok(accountIdInput && kindSelect && labelInput && originInput && secretInput);

  const syntheticSecret = 'write-only-test-provider-secret-4242';
  accountIdInput.value = 'anthropic-main';
  kindSelect.value = 'anthropic';
  labelInput.value = 'Anthropic Primary';
  originInput.value = 'https://api.anthropic.com';
  secretInput.value = syntheticSecret;

  const createForm = all(h.root).find((n) => n.attributes['data-form'] === 'pa-create');
  assert.ok(createForm);
  createForm.fire('submit');
  await flush();

  // Verify secret was sent in write-only POST and NEVER rendered in DOM
  const writeCall = h.calls.find((c) => c.path === '/management/v1/provider-accounts/write');
  assert.ok(writeCall);
  assert.equal((writeCall.body as { action: string }).action, 'create');
  assert.doesNotMatch(content(h.root), new RegExp(syntheticSecret, 'u'));
  assert.match(content(h.root), /Anthropic Primary/);

  // Toggle disable on openai-main
  const toggleBtn = all(h.root).find(
    (n) => n.tag === 'button' && n.attributes['data-action'] === 'pa-toggle:openai-main',
  );
  assert.ok(toggleBtn);
  toggleBtn.fire('click');
  await flush();
  assert.match(content(h.root), /Disabled/);

  // Rotate key via inline settings panel and ensure secret never leaks
  const rotateOpenBtn = all(h.root).find(
    (n) => n.tag === 'button' && n.attributes['data-action'] === 'pa-rotate:openai-main',
  );
  assert.ok(rotateOpenBtn);
  rotateOpenBtn.fire('click');
  const rotateInput = all(h.root).find((n) => n.attributes['data-field'] === 'pa-rotate-secret');
  assert.ok(rotateInput);
  const rotatedSecret = 'rotated-secret-never-shown-8888';
  rotateInput.value = rotatedSecret;
  const rotateForm = all(h.root).find((n) => n.attributes['data-form'] === 'pa-rotate');
  assert.ok(rotateForm);
  rotateForm.fire('submit');
  await flush();
  assert.doesNotMatch(content(h.root), new RegExp(rotatedSecret, 'u'));
  assert.match(content(h.root), /Encrypted · v2/);
});

test('analytics view renders durable outcomes, measured latency, and model/provider breakdowns honestly', async () => {
  const stateful = createStatefulRoutes();
  const h = harness(stateful.routes);
  h.dashboard.open(h.session);
  await flush();

  nav(h.root, 'history').fire('click');
  await flush();
  const text = content(h.root);
  assert.match(text, /Distinct requests: 2/);
  assert.match(text, /Succeeded: 2 · Failed: 1 · Unknown: 0/);
  assert.match(text, /Min 200 ms · Avg 400 ms · Max 750 ms/);
  assert.match(text, /By model/);
  assert.match(text, /chat\/primary/);
  assert.match(text, /code\/fast/);
  assert.match(text, /By inference provider/);
  // chat/primary has 1 reported (300 tok) and 1 missing attempt -> must surface partial coverage
  assert.match(text, /300 \(1 of 2\)/);
});

test('analytics breakdowns preserve Unknown for missing-only token groups vs measured 0', async () => {
  const stateful = createStatefulRoutes();
  const h = harness({
    ...stateful.routes,
    '/management/v1/usage': {
      status: 200,
      body: {
        object: 'list',
        data: [
          {
            requestId: 'req-miss',
            attemptId: 'att-miss',
            occurredAt: Date.UTC(2026, 11, 17, 2, 0, 0),
            modelAlias: 'chat/missing-only',
            actualInferenceProviderId: 'openai-primary',
            outcome: 'failed',
            latencyMs: 120,
            usage: { status: 'missing', totalTokens: null },
            estimatedCost: null,
            upstreamBilledCost: null,
            possiblyBilled: false,
            possibleDuplicate: false,
          },
        ],
        has_more: false,
        next_cursor: null,
      },
    },
  });
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'history').fire('click');
  await flush();
  const rows = all(h.root).filter((n) => n.tag === 'tr');
  const providerRow = rows.find(
    (r) => content(r).includes('openai-primary') && content(r).includes('0 / 1'),
  );
  const modelRow = rows.find(
    (r) => content(r).includes('chat/missing-only') && content(r).includes('0 / 1 / 0'),
  );
  assert.ok(providerRow, 'provider breakdown row must exist');
  assert.ok(modelRow, 'model breakdown row must exist');
  assert.match(content(providerRow), /Unknown/);
  assert.match(content(modelRow), /Unknown/);
});

test('initialView restores bookmarked section without modifying other views', async () => {
  const stateful = createStatefulRoutes();
  const h = harness(stateful.routes, {}, { initialView: 'providers' });
  h.dashboard.open(h.session);
  await flush();
  const activeNav = all(h.root).find((n) => n.attributes['aria-current'] === 'page');
  assert.equal(activeNav?.attributes['data-view'], 'providers');
  assert.match(content(h.root), /Encrypted credential custody is not wired/);
});

test('empty analytics page renders truthful zeros and None reported latency without fabricated metrics', async () => {
  const stateful = createStatefulRoutes();
  const h = harness({
    ...stateful.routes,
    '/management/v1/usage': {
      status: 200,
      body: { object: 'list', data: [], has_more: false, next_cursor: null },
    },
  });
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'history').fire('click');
  await flush();
  const text = content(h.root);
  assert.match(text, /Distinct requests: 0/);
  assert.match(text, /None reported/);
  assert.match(text, /No usage records match/);
  assert.doesNotMatch(text, /By inference provider/);
});

test('routing editor blocks removing the last candidate, adds approved route, and clearSecrets closes key rotation', async () => {
  const stateful = createStatefulRoutes();
  const h = harness(stateful.routes, { providerAccounts: true });
  h.dashboard.open(h.session);
  await flush();

  nav(h.root, 'routing').fire('click');
  await flush();

  // Add approved alias code/fast (1 candidate)
  const aliasSelect = all(h.root).find((n) => n.attributes['data-field'] === 'draft-alias-select');
  assert.ok(aliasSelect);
  aliasSelect.value = 'code/fast';
  byText(h.root, 'button', 'New Custom Router').fire('click');
  assert.match(content(h.root), /code\/fast/);

  // Attempting to remove the sole candidate is blocked cleanly
  const removeBtn = all(h.root).find(
    (n) =>
      n.tag === 'button' &&
      (n.attributes['data-action'] ?? '').startsWith('remove:') &&
      (n.attributes['data-action'] ?? '').endsWith(':target-1'),
  );
  assert.ok(removeBtn);
  removeBtn.fire('click');
  assert.match(content(h.root), /requires at least one candidate/);

  // Opening key rotation and calling clearSecrets closes the secret input
  nav(h.root, 'providers').fire('click');
  await flush();
  const rotateBtn = all(h.root).find(
    (n) => n.tag === 'button' && n.attributes['data-action'] === 'pa-rotate:openai-main',
  );
  assert.ok(rotateBtn);
  rotateBtn.fire('click');
  assert.ok(all(h.root).some((n) => n.attributes['data-field'] === 'pa-rotate-secret'));
  h.dashboard.clearSecrets();
  assert.equal(
    all(h.root).some((n) => n.attributes['data-field'] === 'pa-rotate-secret'),
    false,
  );
});
