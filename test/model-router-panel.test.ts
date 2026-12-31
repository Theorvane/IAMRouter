import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInThisContext } from 'node:vm';
import { DICTIONARIES } from '../src/management/i18n/index.ts';
import { mountModelRouterPanel as source } from '../src/management/model-router-panel.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

// The built-in console serves this function as text, so every test runs that serialized form.
const mountModelRouterPanel = runInThisContext(`(${source.toString()})`) as typeof source;
const settle = async () => {
  for (let i = 0; i < 25; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('cooldown accounts can read and change policy in both locales without starting discovery', async () => {
  for (const locale of ['en', 'ko'] as const) {
    let override = 'all';
    const p = panel('models', {
      locale,
      models: [registered('legacy', false)],
      eligibility: [{ accountId: 'one', eligible: false, reason: 'account_cooldown' }],
      discover: (body) => {
        assert.equal(
          body.policyOnly,
          true,
          'cooldown preferences must not launch a catalogue scan',
        );
        return {
          status: 200,
          body: {
            policy: {
              version: 1,
              providerDefault: 'reviewed',
              effective: override,
              override,
              status: 'available',
            },
          },
        };
      },
      intercept: (path, body) => {
        if (path === 'registered-models/write' && body?.action === 'discovery-policy') {
          override = String(body.policy);
          return { status: 200, body: {} };
        }
        return undefined;
      },
    });
    await settle();
    await p.type(locale === 'en' ? 'Discovery policy for First' : 'First 검색 정책', 'reviewed');
    assert.equal(override, 'reviewed');
    assert.ok(
      p.text().includes(locale === 'en' ? 'Discovery policy saved.' : '검색 정책을 저장했습니다.'),
    );
    assert.ok(
      p.writes('provider-accounts/discover-models').every((body) => body?.policyOnly === true),
    );
    assert.equal(p.writes('registered-models/write').length, 1);
    assert.equal(p.writes('router-models/save').length, 0);
    assert.equal(p.state.models[0]?.enabled, false);
    p.controller.dispose();
  }
});

test('shared serialized consoles keep Show all presentation-only and preserve saved legacy rows', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const p = panel('models', {
      locale,
      models: [registered('legacy', false)],
      discover: () => ({
        status: 200,
        body: {
          policy: {
            version: 1,
            providerDefault: 'reviewed',
            effective: 'reviewed',
            override: 'auto',
            status: 'missing',
          },
          data: [
            { id: 'gpt-4o-paid', recommended: false },
            { id: 'gpt-4o-free', recommended: true },
          ],
        },
      }),
    });
    await settle();
    assert.ok(p.names().includes('legacy'));
    assert.ok(p.names().includes('gpt-4o-free'));
    assert.ok(!p.names().includes('gpt-4o-paid'));
    const before = p.calls.length;
    await p.press(locale === 'en' ? 'Show all discovered candidates' : '발견된 후보 모두 표시');
    assert.equal(
      p.labelled(locale === 'en' ? 'Show all discovered candidates' : '발견된 후보 모두 표시')
        .attributes['aria-pressed'],
      'true',
    );
    assert.ok(p.names().includes('gpt-4o-paid'));
    assert.equal(p.calls.length, before);
    assert.equal(p.writes('registered-models/write').length, 0);
    assert.equal(p.writes('router-models/save').length, 0);
    assert.match(p.text(), locale === 'en' ? /Policy storage: missing/u : /정책 저장소: missing/u);
    p.controller.dispose();
  }
});

test('account override is explicitly saved and read back; failed writes never claim success', async () => {
  for (const fail of [false, true]) {
    let override = 'auto';
    const p = panel('models', {
      discover: () => ({
        status: 200,
        body: {
          policy: {
            version: 1,
            providerDefault: 'reviewed',
            effective: override === 'all' ? 'all' : 'reviewed',
            override,
            status: 'available',
          },
          data: [{ id: 'gpt-4o-paid', recommended: override === 'all' }],
        },
      }),
      intercept: (path, body) => {
        if (path === 'registered-models/write' && body?.action === 'discovery-policy') {
          if (fail) return { status: 503, body: {} };
          override = String(body.policy);
          return { status: 200, body: { accountId: 'one', policy: override } };
        }
        return undefined;
      },
    });
    await settle();
    await p.type('Discovery policy for First', 'all');
    await settle();
    assert.equal(p.writes('registered-models/write').length, 1);
    assert.equal(p.writes('router-models/save').length, 0);
    assert.equal(p.text().includes('Discovery policy saved.'), !fail);
    assert.equal(p.names().includes('gpt-4o-paid'), !fail);
    assert.equal(p.labelled('Discovery policy for First').value, fail ? 'auto' : 'all');
    p.controller.dispose();
  }
});

test('failed inventory retains a separately read preference so an override can be reverted', async () => {
  let override = 'all';
  const p = panel('models', {
    models: [registered('legacy', false)],
    discover: (body) =>
      body.policyOnly
        ? {
            status: 200,
            body: {
              policy: {
                version: 1,
                providerDefault: 'reviewed',
                effective: override === 'all' ? 'all' : 'reviewed',
                override,
                status: 'available',
              },
            },
          }
        : { status: 409, body: { reason: 'model_limit_reached' } },
    intercept: (path, body) => {
      if (path === 'registered-models/write' && body?.action === 'discovery-policy') {
        override = String(body.policy);
        return { status: 200, body: { policy: override } };
      }
      return undefined;
    },
  });
  await settle();
  await p.type('Discovery policy for First', 'reviewed');
  assert.ok(p.text().includes('Discovery policy saved.'));
  assert.ok(p.names().includes('legacy'));
  assert.equal(override, 'reviewed');
  assert.equal(p.writes('router-models/save').length, 0);
  p.controller.dispose();
});

test('129 persisted embedding bindings preserve paged Models controls and Routing settings', async () => {
  const embeddings = {
    available: true,
    bindingLimit: 128,
    models: Array.from({ length: 129 }, (_, n) => ({
      accountId: `binding-${n}`,
      enabled: false,
      upstreamModelId: 'text-embedding-3-small',
      family: 'text-embedding-3-small',
      dimensions: 1536,
      execution: {
        liveEndpoint: '/v1/embeddings',
        canActivate: true,
        requiresConfirmation: false,
        routingEligibility: 'model_disabled',
      },
    })),
    routing: {
      generation: 0,
      candidates: ['binding-128'],
      maxAttempts: 1,
      totalTimeoutMs: 500,
      liabilityCeilingUsd: '0.1',
    },
  };
  const p = panel('models', { embeddings });
  await settle();
  assert.equal(p.has('Enable embedding binding-0'), true);
  assert.equal(p.has('Enable embedding binding-128'), false);
  await p.press('Next embedding bindings');
  assert.equal(p.has('Enable embedding binding-128'), true);
  await p.press('Enable embedding binding-128');
  assert.equal(p.writes('registered-models/write').at(-1)?.accountId, 'binding-128');
  const r = panel('routing', { embeddings });
  await settle();
  assert.equal(r.has('Embedding route candidates'), true);
  await r.press('Save embedding routing');
  assert.equal(r.writes('router-models/save').at(-1)?.action, 'embedding-routing');
});

test('embedding catalog and loaded-binding selector copy follow the active locale', async () => {
  const embeddings = {
    available: true,
    models: [
      {
        accountId: 'openai',
        enabled: true,
        upstreamModelId: 'text-embedding-3-small',
        family: 'text-embedding-3-small',
        dimensions: 1536,
        execution: {
          liveEndpoint: '/v1/embeddings',
          canActivate: true,
          requiresConfirmation: false,
          routingEligibility: 'eligible',
        },
      },
    ],
    routing: {
      generation: 0,
      candidates: [],
      maxAttempts: 1,
      totalTimeoutMs: 10000,
      liabilityCeilingUsd: '0.1',
    },
  };
  const copy = {
    en: {
      catalog: 'Catalog: GET /v1/embeddings/models · Execution: POST /v1/embeddings',
      hint: 'Selecting a loaded binding appends it; manual entry remains available.',
      select: 'Select a loaded binding',
    },
    ko: {
      catalog: '카탈로그: GET /v1/embeddings/models · 실행: POST /v1/embeddings',
      hint: '불러온 바인딩을 선택하면 추가됩니다. 직접 입력도 가능합니다.',
      select: '불러온 바인딩 선택',
    },
  } as const;
  for (const locale of ['en', 'ko'] as const) {
    const other = locale === 'en' ? 'ko' : 'en';
    const models = panel('models', { locale, embeddings });
    await settle();
    assert.ok(models.text().includes(copy[locale].catalog), `${locale} models catalog copy`);
    assert.equal(models.text().includes(copy[other].catalog), false);
    assert.equal(models.text().includes(copy[locale].hint), false);
    assert.equal(models.text().includes(copy[locale].select), false);
    assert.ok(
      models.requestedTranslations.includes('models.embedding.catalogEndpoints'),
      `${locale} models uses the catalog dictionary key`,
    );
    assert.equal(
      models.requestedTranslations.includes('models.embedding.loadedBindingHint'),
      false,
    );
    assert.equal(
      models.requestedTranslations.includes('models.embedding.selectLoadedBinding'),
      false,
    );
    models.controller.dispose();

    const routing = panel('routing', { locale, embeddings });
    await settle();
    assert.ok(routing.text().includes(copy[locale].catalog), `${locale} routing catalog copy`);
    assert.ok(routing.text().includes(copy[locale].hint), `${locale} routing selector hint`);
    assert.ok(routing.text().includes(copy[locale].select), `${locale} routing selector option`);
    assert.equal(routing.text().includes(copy[other].hint), false);
    assert.equal(routing.text().includes(copy[other].select), false);
    for (const key of [
      'models.embedding.catalogEndpoints',
      'models.embedding.loadedBindingHint',
      'models.embedding.selectLoadedBinding',
    ])
      assert.ok(
        routing.requestedTranslations.includes(key),
        `${locale} routing uses ${key} dictionary key`,
      );
    routing.controller.dispose();
  }
});

test('embedding execution projections fail closed on contradictory or extra eligibility fields', async () => {
  const execution = {
    liveEndpoint: '/v1/embeddings',
    canActivate: true,
    requiresConfirmation: false,
    routingEligibility: 'model_disabled',
  };
  for (const mutation of [
    { canActivate: false },
    { requiresConfirmation: true },
    { routingEligibility: 'eligible' },
    { liveEndpoint: '/v1/chat/completions' },
    { extra: true },
  ]) {
    const embeddings = {
      available: true,
      models: [
        {
          accountId: 'openai',
          enabled: false,
          upstreamModelId: 'text-embedding-3-small',
          family: 'text-embedding-3-small',
          dimensions: 1536,
          execution: { ...execution, ...mutation },
        },
      ],
      routing: {
        generation: 0,
        candidates: [],
        maxAttempts: 1,
        totalTimeoutMs: 1000,
        liabilityCeilingUsd: '0.1',
      },
    };
    const p = panel('models', { embeddings });
    await settle();
    assert.match(p.text(), /Embedding configuration unavailable/u);
    assert.equal(p.has('Enable embedding openai'), false);
    p.controller.dispose();
  }
});

test('opt-in embeddings keeps activation in Models and configuration in Routing', async () => {
  const off = panel('models');
  await settle();
  const section = off.root.children.at(-1);
  assert.ok(section && typeof section !== 'string');
  assert.match(
    section.attributes.class ?? '',
    /mr-hidden/u,
    'default-off leaves no visible empty embedding card',
  );
  const embeddings = {
    available: true,
    models: [
      {
        accountId: 'openai',
        enabled: false,
        upstreamModelId: 'text-embedding-3-small',
        family: 'text-embedding-3-small',
        dimensions: 1536,
        execution: {
          liveEndpoint: '/v1/embeddings',
          canActivate: true,
          requiresConfirmation: false,
          routingEligibility: 'model_disabled',
        },
      },
    ],
    routing: {
      generation: 0,
      candidates: [],
      maxAttempts: 1,
      totalTimeoutMs: 10000,
      liabilityCeilingUsd: '0.1',
    },
  };
  const p = panel('models', { embeddings });
  await settle();
  assert.match(p.text(), /Embeddings · OpenAI/u);
  assert.equal(p.has('Embedding route candidates'), false);
  await p.press('Enable embedding openai');
  assert.equal(p.writes('registered-models/write').at(-1)?.action, 'embedding-activation');
  const r = panel('routing', { embeddings });
  await settle();
  assert.equal(r.has('Enable embedding openai'), false);
  assert.equal(r.has('Embedding route candidates'), true);
  await r.type('Embedding route candidates', 'openai');
  await r.press('Save embedding routing');
  assert.equal(r.writes('router-models/save').at(-1)?.action, 'embedding-routing');
});

test('embedding section shows alias and endpoints and keeps visible candidate order synchronized', async () => {
  const binding = (accountId: string, enabled: boolean) => ({
    accountId,
    enabled,
    upstreamModelId: 'text-embedding-3-small',
    family: 'text-embedding-3-small',
    dimensions: 1536,
    execution: {
      liveEndpoint: '/v1/embeddings',
      canActivate: true,
      requiresConfirmation: false,
      routingEligibility: enabled ? 'eligible' : 'model_disabled',
    },
  });
  const embeddings = {
    available: true,
    models: [
      binding('openai', true),
      binding('backup', false),
      binding('third', false),
      binding('fourth', false),
    ],
    routing: {
      generation: 7,
      candidates: [],
      maxAttempts: 1,
      totalTimeoutMs: 5000,
      liabilityCeilingUsd: '0.1',
    },
  };
  const p = panel('models', { embeddings });
  await settle();
  const modelText = p.text();
  assert.match(modelText, /embedding\/default/u);
  assert.match(modelText, /GET \/v1\/embeddings\/models/u);
  assert.match(modelText, /POST \/v1\/embeddings/u);
  assert.equal(p.has('Eligible embedding binding'), false);
  const r = panel('routing', { embeddings });
  await settle();
  assert.match(r.text(), /embedding\/default/u);
  assert.match(r.text(), /GET \/v1\/embeddings\/models/u);
  assert.match(r.text(), /POST \/v1\/embeddings/u);
  assert.equal(r.has('Embedding route candidates'), true);
  assert.equal(r.labelled('Embedding route candidates').value, '');
  await r.type('Eligible embedding binding', 'openai');
  assert.equal(
    r.labelled('Embedding route candidates').value,
    'openai',
    'visible route input must match the selector selection before Save',
  );
  assert.equal(r.writes('router-models/save').length, 0);
  const visible = r.labelled('Embedding route candidates').value;
  await r.type('Embedding route candidates', `${visible}, backup`);
  assert.equal(r.labelled('Embedding route candidates').value, 'openai, backup');
  await r.press('Save embedding routing');
  const saved = r.writes('router-models/save').at(-1);
  assert.equal(saved?.action, 'embedding-routing');
  assert.equal(saved?.expectedGeneration, 7);
  assert.equal(saved?.maxAttempts, 1);
  assert.equal(saved?.totalTimeoutMs, 5000);
  assert.equal(saved?.liabilityCeilingUsd, '0.1');
  assert.deepEqual(saved?.candidates, ['openai', 'backup']);

  const limited = panel('routing', { embeddings });
  await settle();
  for (const value of ['openai', 'backup', 'third', 'fourth']) {
    await limited.type('Eligible embedding binding', value);
  }
  assert.equal(limited.labelled('Embedding route candidates').value, 'openai, backup, third');
  await limited.press('Save embedding routing');
  const capped = limited.writes('router-models/save').at(-1);
  assert.equal(capped?.expectedGeneration, 7);
  assert.deepEqual(capped?.candidates, ['openai', 'backup', 'third']);
});
interface Reply {
  readonly status: number;
  readonly body: unknown;
}
type Json = Record<string, unknown>;
const objRecord = (value: unknown): Json | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : undefined;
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
    /** Saved-model limit; null stands for a server that does not report one. */
    readonly limit?: number | null;
    readonly sharedMetadata?: 'available' | 'missing' | 'unavailable';
    readonly healthStorage?: 'available' | 'missing' | 'unavailable';
    readonly embeddings?: unknown;
    readonly discover?: (body: Json) => Reply | Promise<Reply>;
    readonly intercept?: (
      path: string,
      body: Json | undefined,
    ) => Reply | Promise<Reply> | undefined;
    readonly onAccountIssues?: (
      issues: readonly { accountId: string; code: string; title: string }[],
    ) => void;
  } = {},
) {
  const doc = {
    activeElement: null as FakeNode | null,
    createElement: (tag: string) => new Focusable(tag),
  };
  class Focusable extends FakeNode {
    top = 0;
    checked = false;
    selectionStart = 0;
    selectionEnd = 0;
    selectionDirection = 'none';
    setSelectionRange(start: number, end: number, direction = 'none') {
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    }
    get isConnected() {
      return all(root).includes(this);
    }
    override focus() {
      // Like a browser: a control that already left the page cannot take focus.
      if (this.isConnected) doc.activeElement = this;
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
  const accounts: Json[] = (
    options.accounts ?? [
      { accountId: 'one', providerKind: 'custom', label: 'First', enabled: true },
    ]
  ).map((account) => ({ origin: 'https://provider.example.com', ...account }));
  const state = {
    models: [...(options.models ?? [])] as Json[],
    routers: [...(options.routers ?? [])] as Json[],
    generation: 4,
    eligibility: (options.eligibility ??
      accounts.map(({ accountId }) => ({ accountId, eligible: true, basePath: '/v1' }))) as unknown,
  };
  const calls: { path: string; body: Json | undefined; signal: AbortSignal | undefined }[] = [];
  let signedOut = 0;
  let openedRouting = 0;
  const limit = options.limit === undefined ? 1024 : options.limit;
  const locale = options.locale ?? 'en';
  const requestedTranslations: string[] = [];
  const controller = mountModelRouterPanel({
    root,
    document: doc,
    mode,
    canWrite: options.canWrite ?? true,
    locale,
    translate: (key: string, fallback: string) => {
      requestedTranslations.push(key);
      return DICTIONARIES[locale][key as keyof (typeof DICTIONARIES)['en']] ?? fallback;
    },
    providerCatalog: PROVIDER_CATALOG,
    unauthorized: () => {
      signedOut++;
    },
    copy: async () => {},
    openRouting: () => {
      openedRouting++;
    },
    ...(options.onAccountIssues ? { onAccountIssues: options.onAccountIssues } : {}),
    request: async (url, init) => {
      const parsed = new URL(url, 'https://fixture.example');
      const path = parsed.pathname.replace('/management/v1/', '');
      const body = init === undefined ? undefined : (structuredClone(init.body) as Json);
      calls.push({ path, body, signal: init?.signal });
      const reply = (): Reply | Promise<Reply> => {
        const forced = options.intercept?.(path, body);
        if (forced) return forced;
        if (path === 'provider-accounts/discover-models') {
          const raw = options.discover?.(body ?? {}) ?? {
            status: 200,
            body: { data: ['alpha', 'beta', 'gamma'].map((id) => ({ id })) },
          };
          const normalized = Promise.resolve(raw).then((reply) => {
            if (
              body?.modelId !== undefined ||
              reply.status !== 200 ||
              !objRecord(reply.body) ||
              !Array.isArray(objRecord(reply.body)?.data)
            )
              return reply;
            const bodyRecord = objRecord(reply.body) as Record<string, unknown>;
            return {
              ...reply,
              body: {
                ...bodyRecord,
                data: (bodyRecord.data as unknown[])
                  .map((entry) => {
                    const row = objRecord(entry);
                    if (!row) return entry;
                    if (row.modality === undefined && row.chat !== false)
                      return { ...row, modality: 'chat', classificationSource: 'provider' };
                    if (
                      typeof row.modality === 'string' &&
                      !['chat', 'embeddings'].includes(row.modality)
                    )
                      return undefined;
                    return entry;
                  })
                  .filter((entry) => entry !== undefined),
              },
            };
          });
          return normalized;
        }
        if (path === 'registered-models') {
          const visibleModels = state.models.filter(
            (row) =>
              typeof row.modality === 'string' && ['chat', 'embeddings'].includes(row.modality),
          );
          const suppressedModelIds = state.models
            .filter(
              (row) =>
                typeof row.modality !== 'string' || !['chat', 'embeddings'].includes(row.modality),
            )
            .map((row) => String(row.id));
          const after = parsed.searchParams.get('after') ?? '';
          const sortedAfter = visibleModels
            .filter((row) => String(row.id) > after)
            .sort((a, b) => String(a.id).localeCompare(String(b.id)));
          const pageSize = Number(parsed.searchParams.get('pageSize') ?? '100');
          return {
            status: 200,
            body: {
              data: structuredClone(
                parsed.searchParams.has('pageSize')
                  ? sortedAfter.slice(0, pageSize)
                  : visibleModels,
              ),
              ...(parsed.searchParams.has('pageSize') && sortedAfter.length > pageSize
                ? { next: sortedAfter[pageSize - 1]?.id }
                : {}),
              inventoryCount: state.models.length,
              suppressedModelIds,
              accounts: state.eligibility,
              ...(limit === null ? {} : { limit }),
              ...(options.sharedMetadata ? { sharedMetadata: options.sharedMetadata } : {}),
              ...(options.healthStorage ? { healthStorage: options.healthStorage } : {}),
              ...(options.embeddings ? { embeddings: options.embeddings } : {}),
            },
          };
        }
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
          const refuse = (reason: string) => ({ status: 409, body: { reason } });
          const known = (id: unknown) => state.models.some((entry) => entry.id === id);
          const added = ((body?.models as Json[] | undefined) ?? []).filter(({ id }) => !known(id));
          if (state.models.length + added.length > (limit ?? 1024))
            return refuse('model_limit_reached');
          if (body?.action === 'remove' || body?.action === 'delete') {
            const gone = (body.ids as string[] | undefined) ?? [String(body.id)];
            const ranked = state.routers.flatMap((entry) => entry.candidates as Json[]);
            if (ranked.some(({ modelId }) => gone.includes(String(modelId))))
              return refuse('model_in_router');
            if (!gone.every(known)) return { status: 404, body: {} };
            state.models = state.models.filter((entry) => !gone.includes(String(entry.id)));
            return { status: 200, body: {} };
          }
          for (const model of (body?.models as Json[] | undefined) ?? []) {
            const existing = state.models.find((entry) => entry.id === model.id);
            if (existing) existing.enabled = true;
            else state.models.push(registered(String(model.id), true, model));
          }
          if (body?.action === 'update') {
            const next = body.model as Json;
            state.models = state.models.map((model) =>
              model.id === next.id ? { ...model, ...next } : model,
            );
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
    requestedTranslations,
    signedOut: () => signedOut,
    openedRouting: () => openedRouting,
    /** Text of the bar that stays in view; results must appear here, not at the top. */
    bar: () =>
      all(root)
        .filter((entry) => entry.attributes.class === 'mr-bulk')
        .map(text)
        .join(' '),
    checked: () =>
      all(root).filter(
        (entry) =>
          /^Select (?!all )/u.test(entry.attributes['aria-label'] ?? '') &&
          Reflect.get(entry, 'checked') === true,
      ).length,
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
  modality: 'chat',
  classificationSource: 'provider',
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

test('Models uses one semantic table with provider metadata and scoped headers', async () => {
  const p = panel('models', {
    accounts: [
      { accountId: 'one', providerKind: 'custom', label: 'First', enabled: true },
      { accountId: 'two', providerKind: 'nvidia', label: 'Second', enabled: true },
    ],
  });
  await settle();
  const tables = all(p.root).filter((node) => node.tag === 'table');
  assert.equal(tables.length, 1);
  assert.equal(all(tables[0]!).filter((node) => node.tag === 'caption').length, 1);
  const headers = all(tables[0]!).filter((node) => node.tag === 'th');
  assert.ok(headers.length >= 5);
  assert.ok(headers.every((node) => node.attributes.scope === 'col'));
  assert.match(text(tables[0]!), /First/u);
  assert.match(text(tables[0]!), /Second/u);
  assert.match(text(tables[0]!), /NVIDIA/u);
});

test('filtered select-all exposes mixed state and preserves hidden selections', async () => {
  const p = panel('models');
  await settle();
  await p.check('Select alpha');
  assert.equal(p.labelled('Select all filtered models').attributes['aria-checked'], 'mixed');
  assert.equal(Reflect.get(p.labelled('Select all filtered models'), 'indeterminate'), true);
  assert.match(p.text(), /1 selected.*3 matching.*3 total/u);
  await p.type('Search models', 'beta');
  assert.equal(p.labelled('Select all filtered models').attributes['aria-checked'], 'false');
  await p.check('Select all filtered models');
  assert.match(p.text(), /2 selected.*1 matching.*3 total/u);
  await p.check('Select all filtered models', false);
  await p.type('Search models', '');
  assert.equal(Reflect.get(p.labelled('Select alpha'), 'checked'), true);
  assert.equal(Reflect.get(p.labelled('Select beta'), 'checked'), false);
  await p.press('Clear');
  assert.equal(p.labelled('Select all filtered models').attributes['aria-checked'], 'false');
});

test('model filtering includes the stable provider account ID as well as its label', async () => {
  const p = panel('models', {
    accounts: [
      { accountId: 'needle-account', providerKind: 'custom', label: 'Friendly', enabled: true },
    ],
  });
  await settle();
  await p.type('Search models', 'needle-account');
  assert.deepEqual(p.names(), ['alpha', 'beta', 'gamma']);
});

test('provider filtering retains search and explicitly explains hidden bulk targets', async () => {
  const p = panel('models', {
    accounts: [
      { accountId: 'one', providerKind: 'custom', label: 'First', enabled: true },
      { accountId: 'two', providerKind: 'nvidia', label: 'Second', enabled: true },
    ],
    discover: ({ accountId }) => catalogue(accountId === 'one' ? 'alpha' : 'beta'),
  });
  await settle();
  await p.check('Select alpha');
  await p.type('Search models', 'beta');
  await p.type('Provider', 'nvidia');
  assert.deepEqual(p.names(), ['beta']);
  assert.equal(p.labelled('Search models').value, 'beta');
  await p.check('Select all filtered models');
  assert.match(p.text(), /2 selected · 1 matching · 2 total/u);
  assert.match(p.text(), /Select-all applies to filter matches/u);
  assert.match(p.text(), /Bulk actions apply to all selected rows, including hidden selections/u);
  await p.press('Turn on');
  assert.deepEqual(p.state.models.map((model) => model.id).sort(), [
    'model/one/alpha',
    'model/two/beta',
  ]);
});

test('bulk enable retains skipped blocked rows for an explicit later action', async () => {
  const p = panel('models', {
    accounts: [
      { accountId: 'one', providerKind: 'custom', label: 'First', enabled: true },
      { accountId: 'two', providerKind: 'custom', label: 'Disabled', enabled: false },
    ],
    models: [registered('blocked', false, { accountId: 'two' })],
  });
  await settle();
  await p.check('Select alpha');
  await p.check('Select blocked');
  await p.press('Turn on');
  assert.equal(Reflect.get(p.labelled('Select blocked'), 'checked'), true);
  assert.equal(Reflect.get(p.labelled('Select alpha'), 'checked'), false);
  assert.match(p.text(), /1 selected/u);
  assert.equal(p.state.models.find((model) => model.id === 'blocked')?.enabled, false);
});

test('filtered bulk enable retains the 128-row bound and recovers confirmed partial state', async () => {
  let count = 0;
  const p = panel('models', {
    discover: () => ({
      status: 200,
      body: { data: Array.from({ length: 130 }, (_, i) => ({ id: 'bulk-' + i })) },
    }),
    intercept: (path) =>
      path === 'registered-models/write' && ++count === 2 ? { status: 429, body: {} } : undefined,
  });
  await settle();
  await p.check('Select all filtered models');
  await p.press('Turn on');
  assert.deepEqual(
    p.writes('registered-models/write').map((body) => ((body?.models ?? []) as unknown[]).length),
    [128, 2],
  );
  assert.equal(p.state.models.filter((model) => model.enabled).length, 128);
  assert.match(p.text(), /130 selected/u);
  assert.match(p.text(), /Too many requests|limit|later/iu);
  await p.press('Turn on');
  assert.equal(p.state.models.filter((model) => model.enabled).length, 130);
  assert.equal(p.labelled('Select all filtered models').attributes['aria-checked'], 'false');
});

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
  const discovered = p
    .writes('provider-accounts/discover-models')
    .filter((body) => !body?.policyOnly)
    .map((body) => body?.accountId);
  assert.equal(
    p.writes('provider-accounts/discover-models').filter((body) => body?.policyOnly).length,
    3,
  );
  assert.equal(discovered.length, 32);
  assert.equal(new Set(discovered).size, 32);
  assert.match(p.text(), /4 accounts need attention · 1 not supported · 1 off/u);
  assert.match(p.text(), /Cannot reach provider: timed out 2/u);
  assert.match(p.text(), /Key rejected 1/u);
  assert.match(p.text(), /0 activated · 0 chat-compatible · 29 in this modality/u);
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

test('Models banner names affected accounts per issue, filters details, and clears stale filters on recovery', async () => {
  let recovered = false;
  const p = panel('models', {
    accounts: [
      { accountId: 'dup-1', providerKind: 'groq', label: 'Team A', enabled: true },
      { accountId: 'dup-2', providerKind: 'groq', label: 'Team A', enabled: true },
      { accountId: 'third', providerKind: 'groq', label: 'Team B', enabled: true },
      { accountId: 'rate', providerKind: 'groq', label: 'Team C', enabled: true },
      { accountId: 'off', providerKind: 'custom', label: 'Off One', enabled: false },
      { accountId: 'ok', providerKind: 'custom', label: 'Healthy', enabled: true },
    ],
    models: [registered('alpha', true, { accountId: 'ok' })],
    discover: ({ accountId }) => {
      if (accountId === 'ok' || recovered)
        return { status: 200, body: { data: [{ id: 'alpha' }, { id: 'beta' }] } };
      if (accountId === 'rate')
        return {
          status: 429,
          body: { reason: 'discovery_rate_limited', message: 'private upstream detail' },
        };
      return {
        status: 503,
        body: { reason: 'discovery_unauthorized', message: 'private upstream detail' },
      };
    },
  });
  await settle();
  assert.match(p.text(), /4 accounts need attention · 1 off/u);
  const reasonButtons = () =>
    all(p.root).filter(
      (node) => node.tag === 'button' && (node.attributes.class ?? '').includes('mr-issue-reason'),
    );
  assert.deepEqual(
    reasonButtons().map((node) => node.textContent),
    [
      'Key rejected 3 · Groq · Team A (dup-1), Groq · Team A (dup-2) +1 more',
      'Rate limited 1 · Groq · Team C',
      'Account is off 1 · Off One',
    ],
  );
  assert.ok(p.text().includes('Affected accounts'));
  assert.ok(p.text().includes('All affected accounts'));
  assert.ok(p.text().includes('+1 more'));
  assert.ok(!p.text().includes('private upstream detail'));
  assert.ok(!p.text().includes('Replace the key'));
  const discoverCalls = p.writes('provider-accounts/discover-models').length;
  const tableNames = () =>
    all(all(p.root).find((node) => node.tag === 'table')!)
      .filter((node) => node.attributes.class === 'mr-name')
      .map((node) => node.textContent);
  assert.deepEqual(tableNames(), ['alpha', 'beta']);

  const rejected = reasonButtons()[0]!;
  rejected.focus();
  rejected.fire('click');
  await settle();
  assert.equal(
    reasonButtons().find((node) => node.textContent?.startsWith('Key rejected 3'))?.attributes[
      'aria-pressed'
    ],
    'true',
  );
  assert.equal(
    all(p.root).find(
      (node) => node.tag === 'button' && node.textContent === 'All affected accounts',
    )?.attributes['aria-pressed'],
    'false',
  );
  assert.equal(p.doc.activeElement?.attributes['aria-pressed'], 'true');
  assert.equal(p.text().split('Replace the key in Providers & Keys.').length - 1, 3);
  assert.ok(!p.text().includes('The provider asked us to slow down'));
  assert.ok(!p.text().includes('Turn it on in Providers & Keys.'));
  assert.deepEqual(
    all(p.root)
      .filter((node) => (node.attributes.class ?? '').includes('mr-account-id'))
      .map((node) => node.textContent),
    ['dup-1', 'dup-2', 'third'],
  );
  assert.equal(
    all(p.root).filter((node) => (node.attributes.class ?? '').includes('mr-chip-warn')).length,
    3,
  );
  assert.deepEqual(tableNames(), ['alpha', 'beta']);
  assert.equal(p.writes('provider-accounts/discover-models').length, discoverCalls);

  await p.press('All affected accounts');
  assert.equal(
    all(p.root).find(
      (node) => node.tag === 'button' && node.textContent === 'All affected accounts',
    )?.attributes['aria-pressed'],
    'true',
  );
  assert.equal(p.text().split('Replace the key in Providers & Keys.').length - 1, 3);
  assert.equal(p.text().split('The provider asked us to slow down').length - 1, 1);
  assert.equal(p.text().split('Turn it on in Providers & Keys.').length - 1, 1);

  const limited = reasonButtons().find((node) => node.textContent?.startsWith('Rate limited 1'))!;
  limited.focus();
  limited.fire('click');
  await settle();
  assert.equal(p.text().split('The provider asked us to slow down').length - 1, 1);
  assert.ok(!p.text().includes('Replace the key in Providers & Keys.'));
  assert.deepEqual(
    all(p.root)
      .filter((node) => (node.attributes.class ?? '').includes('mr-account-id'))
      .map((node) => node.textContent),
    ['rate'],
  );

  recovered = true;
  await p.press('Retry all');
  for (let i = 0; i < 25; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.match(p.text(), /1 off/u);
  assert.ok(!p.text().includes('Rate limited 1'));
  assert.ok(!p.text().includes('Key rejected'));
  assert.equal(
    all(p.root).find(
      (node) => node.tag === 'button' && node.textContent === 'All affected accounts',
    )?.attributes['aria-pressed'],
    'true',
  );
  assert.deepEqual(
    all(p.root)
      .filter((node) => (node.attributes.class ?? '').includes('mr-account-id'))
      .map((node) => node.textContent),
    ['off'],
  );
});

for (const locale of ['en', 'ko'] as const)
  test(`Models summary keeps 6 attention / 2 unsupported / 2 off counts with named reasons in ${locale}`, async () => {
    const accounts = Array.from({ length: 10 }, (_, index) => ({
      accountId: `acct-${index}`,
      providerKind: 'custom',
      label: `Account ${index}`,
      enabled: index < 8,
    }));
    const p = panel('models', {
      locale,
      accounts,
      eligibility: accounts.map((account, index) => ({
        accountId: account.accountId,
        eligible: index >= 2 && index < 8,
        ...(index >= 8
          ? { reason: 'account_disabled' }
          : index < 2
            ? { reason: 'account_protocol_unsupported' }
            : {}),
      })),
      discover: ({ accountId }) => {
        const index = Number(String(accountId).slice(5));
        if (index < 5) return { status: 503, body: { reason: 'discovery_rate_limited' } };
        return { status: 503, body: { reason: 'discovery_not_found' } };
      },
    });
    await settle();
    if (locale === 'en') {
      assert.match(p.text(), /6 accounts need attention · 2 not supported · 2 off/u);
      assert.ok(p.text().includes('Rate limited 3 · Account 2, Account 3 +1 more'));
      assert.ok(p.text().includes('No model list 3 · Account 5, Account 6 +1 more'));
      assert.ok(p.text().includes('Not supported in routers yet 2 · Account 0, Account 1'));
      assert.ok(p.text().includes('Account is off 2 · Account 8, Account 9'));
    } else {
      assert.match(p.text(), /계정 6개 확인 필요 · 2개 미지원 · 2개 꺼짐/u);
      assert.ok(p.text().includes('요청 한도 초과 3 · Account 2, Account 3 외 1개'));
      assert.ok(p.text().includes('모델 목록 없음 3 · Account 5, Account 6 외 1개'));
      assert.ok(p.text().includes('라우터에서 아직 지원하지 않음 2 · Account 0, Account 1'));
      assert.ok(p.text().includes('계정 꺼짐 2 · Account 8, Account 9'));
      assert.ok(p.text().includes('문제가 있는 모든 계정'));
      assert.ok(p.text().includes('영향받는 계정'));
    }
  });

test('read-only Models issue filters work in Korean and emit only sanitized account issues', async () => {
  const snapshots: { accountId: string; code: string; title: string }[][] = [];
  const p = panel('models', {
    canWrite: false,
    locale: 'ko',
    accounts: [
      { accountId: 'a', providerKind: 'custom', label: 'Alpha', enabled: true },
      { accountId: 'b', providerKind: 'custom', label: 'Beta', enabled: false },
    ],
    eligibility: [
      { accountId: 'a', eligible: false, reason: 'account_protocol_unsupported' },
      { accountId: 'b', eligible: false, reason: 'account_disabled' },
    ],
    onAccountIssues: (issues) => snapshots.push([...issues]),
  });
  await settle();
  assert.equal(p.writes('provider-accounts/discover-models').length, 0);
  assert.match(p.text(), /1개 미지원 · 1개 꺼짐/u);
  const unsupported = all(p.root).find(
    (node) =>
      node.tag === 'button' &&
      (node.attributes.class ?? '').includes('mr-issue-reason') &&
      (node.textContent ?? '').includes('라우터에서 아직 지원하지 않음 1'),
  );
  assert.ok(unsupported);
  assert.equal(unsupported.textContent, '라우터에서 아직 지원하지 않음 1 · Alpha');
  unsupported.focus();
  unsupported.fire('click');
  await settle();
  assert.equal(p.doc.activeElement?.attributes['aria-pressed'], 'true');
  assert.ok(p.text().includes('영향받는 계정'));
  assert.ok(p.text().includes('문제가 있는 모든 계정'));
  assert.ok(p.text().includes('이 공급자에 필요한 어댑터가 라우터에 없습니다.'));
  assert.ok(!p.text().includes('공급자 및 키에서 켜세요.'));
  const snapshot = snapshots.at(-1);
  assert.deepEqual(snapshot, [
    {
      accountId: 'a',
      code: 'account_protocol_unsupported',
      title: '라우터에서 아직 지원하지 않음',
    },
    { accountId: 'b', code: 'account_disabled', title: '계정 꺼짐' },
  ]);
  for (const issue of snapshot ?? [])
    assert.deepEqual(Object.keys(issue).sort(), ['accountId', 'code', 'title']);
  await p.press('문제가 있는 모든 계정');
  assert.equal(p.writes('provider-accounts/discover-models').length, 0);
  assert.equal(p.writes('registered-models/write').length, 0);
});

test('Models emits a sanitized account issue snapshot only after discovery settles', async () => {
  const snapshots: { accountId: string; code: string; title: string }[][] = [];
  let release: (() => void) | undefined;
  const p = panel('models', {
    accounts: [
      { accountId: 'slow', providerKind: 'custom', label: 'Slow', enabled: true },
      { accountId: 'bad', providerKind: 'custom', label: 'Bad', enabled: true },
    ],
    discover: async ({ accountId, policyOnly }) => {
      if (policyOnly === true) return { status: 200, body: {} };
      if (accountId === 'slow')
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return { status: 503, body: { reason: 'discovery_unauthorized', message: 'secret payload' } };
    },
    onAccountIssues: (issues) => snapshots.push([...issues]),
  });
  await settle();
  assert.equal(snapshots.length, 0, 'partial or loading discovery state must not be published');
  release?.();
  await settle();
  const snapshot = snapshots.at(-1) ?? [];
  assert.deepEqual(snapshot, [
    { accountId: 'slow', code: 'discovery_unauthorized', title: 'Key rejected' },
    { accountId: 'bad', code: 'discovery_unauthorized', title: 'Key rejected' },
  ]);
  for (const issue of snapshot) {
    assert.deepEqual(Object.keys(issue).sort(), ['accountId', 'code', 'title']);
    assert.ok(!JSON.stringify(issue).includes('secret payload'));
    assert.ok(!JSON.stringify(issue).includes('provider.example.com'));
  }
  p.controller.dispose();
});

test('refresh retains the settled account issue snapshot until second-pass discovery settles', async () => {
  const snapshots: { accountId: string; code: string; title: string }[][] = [];
  const pending = held<Reply>();
  let holdDiscovery = false;
  const p = panel('models', {
    accounts: [{ accountId: 'one', providerKind: 'custom', label: 'First', enabled: true }],
    eligibility: [{ accountId: 'one', eligible: false, reason: 'account_disabled' }],
    discover: ({ policyOnly }) => {
      if (policyOnly === true) return { status: 200, body: {} };
      if (holdDiscovery) return pending.promise;
      return { status: 200, body: { data: [{ id: 'alpha' }] } };
    },
    onAccountIssues: (issues) => snapshots.push([...issues]),
  });
  await settle();
  const settled = [{ accountId: 'one', code: 'account_disabled', title: 'Account is off' }];
  assert.deepEqual(snapshots.at(-1), settled);
  const beforeRefresh = snapshots.length;

  p.state.eligibility = [{ accountId: 'one', eligible: true, basePath: '/v1' }];
  holdDiscovery = true;
  await p.press('Refresh');
  assert.equal(
    snapshots.length,
    beforeRefresh,
    'refresh must not publish an intermediate empty snapshot while discovery is pending',
  );
  assert.deepEqual(snapshots.at(-1), settled);

  pending.release({
    status: 503,
    body: { reason: 'discovery_unauthorized', message: 'private refresh detail' },
  });
  await settle();
  assert.ok(snapshots.length > beforeRefresh);
  assert.deepEqual(snapshots.at(-1), [
    { accountId: 'one', code: 'discovery_unauthorized', title: 'Key rejected' },
  ]);
  assert.ok(!JSON.stringify(snapshots).includes('private refresh detail'));
  p.controller.dispose();
});

test('overlapping refresh keeps the settled snapshot until the latest load settles', async () => {
  const snapshots: { accountId: string; code: string; title: string }[][] = [];
  const pendingMetadata = held<Reply>();
  let holdMetadata = false;
  let metadataCalls = 0;
  const accounts = [
    {
      accountId: 'one',
      providerKind: 'custom',
      label: 'First',
      origin: 'https://provider.example.com',
      enabled: true,
    },
  ];
  const p = panel('models', {
    canWrite: false,
    accounts,
    eligibility: [{ accountId: 'one', eligible: false, reason: 'account_disabled' }],
    intercept: (path) => {
      if (path === 'provider-accounts' && holdMetadata && ++metadataCalls === 2)
        return pendingMetadata.promise;
      return undefined;
    },
    onAccountIssues: (issues) => snapshots.push([...issues]),
  });
  await settle();
  const settled = [{ accountId: 'one', code: 'account_disabled', title: 'Account is off' }];
  assert.deepEqual(snapshots.at(-1), settled);
  const beforeRefresh = snapshots.length;

  p.state.eligibility = [{ accountId: 'one', eligible: true, basePath: '/v1' }];
  holdMetadata = true;
  metadataCalls = 0;
  const refresh = p.labelled('Refresh');
  refresh.fire('click');
  refresh.fire('click');
  await settle();
  assert.equal(
    snapshots.length,
    beforeRefresh,
    'stale refresh A must not publish or clear the guard while refresh B awaits metadata',
  );
  assert.deepEqual(snapshots.at(-1), settled);

  pendingMetadata.release({ status: 200, body: { data: accounts } });
  await settle();
  assert.ok(snapshots.length > beforeRefresh);
  assert.deepEqual(snapshots.at(-1), []);
  p.controller.dispose();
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
  assert.match(p.text(), /Key rejected/u);
  assert.match(p.text(), /Replace the key in Providers & Keys\./u);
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
  await p.check('Select all filtered models');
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

test('Models shows ranks but has no control that changes a router', async () => {
  const p = panel('models', {
    models: [registered('x'), registered('y')],
    routers: [router('router/a', ['y', 'x'], { displayName: 'Main' })],
  });
  await settle();
  assert.match(p.text(), /Main #2/u);
  await p.press('Settings for x');
  await p.check('Select all filtered models');
  const controls = all(p.root)
    .filter((node) => ['button', 'input', 'select'].includes(node.tag))
    .map((node) => node.attributes['aria-label'] ?? node.textContent ?? '');
  assert.ok(controls.includes('x on') && controls.includes('Turn on'));
  assert.deepEqual(
    controls.filter((label) => /router/iu.test(label)),
    [],
  );
  await p.press('Turn on');
  assert.equal(p.writes('router-models/save').length, 0);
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

test('manual model IDs are sent to the server gate without local chat grant or confirmation', async () => {
  const p = panel('models', {
    discover: () => ({ status: 503, body: { reason: 'discovery_not_found' } }),
  });
  await settle();
  assert.match(p.text(), /No model list 1/u);
  await p.press('Add a model ID by hand');
  await p.type('Model ID at the provider', 'bad id');
  await p.press('Turn on model');
  assert.match(p.text(), /Enter a valid model ID/u);
  assert.equal(p.writes('registered-models/write').length, 0);
  await p.type('Model ID at the provider', '@cf/meta/llama');
  assert.equal(p.labelled('Turn on model').disabled, false);
  await p.press('Turn on model');
  const write = p.writes('registered-models/write').at(-1);
  assert.equal(write?.action, 'activate');
  assert.equal('allowUnclassified' in (write ?? {}), false);
  assert.deepEqual(write?.models, [
    {
      id: 'model/one/cf/meta/llama',
      accountId: 'one',
      upstreamModelId: '@cf/meta/llama',
      basePath: '/v1',
    },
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
  await p.press('B');
  assert.deepEqual(p.names(), ['gamma', 'beta', 'alpha']);
  await p.press('Move gamma down');
  await p.press('Save');
  const saved = p.writes('router-models/save');
  assert.equal(saved.length, 1);
  assert.deepEqual(item(saved[0], 'routers').candidates, [
    { modelId: 'gamma', priority: 0, weight: 1 },
    { modelId: 'alpha', priority: 1, weight: 1 },
    { modelId: 'beta', priority: 2, weight: 1 },
  ]);
  assert.deepEqual(item(saved[0], 'routers', 1).candidates, [
    { modelId: 'beta', priority: 0, weight: 1 },
    { modelId: 'gamma', priority: 1, weight: 1 },
    { modelId: 'alpha', priority: 2, weight: 1 },
  ]);
  assert.match(p.text(), /Saved\. New requests use this order/u);
  assert.ok(!p.has('Save'));
});

test('ranked ties keep stored order and priorities across edits in priority and jev modes', async () => {
  for (const strategy of ['priority', 'jev'] as const) {
    const p = panel('routing', {
      models: [registered('a'), registered('c'), registered('d'), registered('e')],
      routers: [
        {
          ...router('router/tied', []),
          strategy,
          displayName: 'Tied',
          candidates: [
            { modelId: 'c', priority: 0, weight: 1 },
            { modelId: 'a', priority: 0, weight: 1 },
            { modelId: 'e', priority: 5, weight: 1 },
            { modelId: 'd', priority: 5, weight: 1 },
          ],
        },
        {
          ...router('router/other', []),
          strategy,
          displayName: 'Other',
          candidates: [
            { modelId: 'c', priority: 0, weight: 1 },
            { modelId: 'a', priority: 0, weight: 1 },
          ],
        },
      ],
    });
    await settle();
    // Stable numeric priority order: stored order wins within a tie, not model ID.
    assert.deepEqual(p.names(), ['c', 'a', 'e', 'd']);
    await p.press('Other');
    await p.type('Router name', 'Other renamed');
    await p.press('Tied');
    await p.type('Router name', 'Tied renamed');
    await p.press('Save');
    const saved = p.writes('router-models/save')[0];
    assert.deepEqual(item(saved, 'routers').candidates, [
      { modelId: 'c', priority: 0, weight: 1 },
      { modelId: 'a', priority: 0, weight: 1 },
      { modelId: 'e', priority: 5, weight: 1 },
      { modelId: 'd', priority: 5, weight: 1 },
    ]);
    assert.deepEqual(item(saved, 'routers', 1).candidates, [
      { modelId: 'c', priority: 0, weight: 1 },
      { modelId: 'a', priority: 0, weight: 1 },
    ]);
    assert.ok(!p.has('Save'));
    assert.deepEqual(p.names(), ['c', 'a', 'e', 'd']);
  }
});

test('removal and reload preserve sparse tied priorities without inventing new ranks', async () => {
  const p = panel('routing', {
    models: [registered('a'), registered('c'), registered('d'), registered('e')],
    routers: [
      {
        ...router('router/a', []),
        strategy: 'priority',
        candidates: [
          { modelId: 'c', priority: 0, weight: 1 },
          { modelId: 'a', priority: 0, weight: 1 },
          { modelId: 'e', priority: 5, weight: 1 },
          { modelId: 'd', priority: 5, weight: 1 },
        ],
      },
    ],
  });
  await settle();
  assert.deepEqual(p.names(), ['c', 'a', 'e', 'd']);
  await p.press('Remove e from this router');
  await p.press('Save');
  assert.deepEqual(item(p.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'c', priority: 0, weight: 1 },
    { modelId: 'a', priority: 0, weight: 1 },
    { modelId: 'd', priority: 5, weight: 1 },
  ]);
  const reloaded = panel('routing', { models: p.state.models, routers: p.state.routers });
  await settle();
  assert.deepEqual(reloaded.names(), ['c', 'a', 'd']);
  await reloaded.type('Router name', 'Reloaded');
  await reloaded.press('Save');
  assert.deepEqual(item(reloaded.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'c', priority: 0, weight: 1 },
    { modelId: 'a', priority: 0, weight: 1 },
    { modelId: 'd', priority: 5, weight: 1 },
  ]);
});

test('explicit drag reorder in ranked modes reindexes only the moved router', async () => {
  for (const strategy of ['priority', 'jev'] as const) {
    const p = panel('routing', {
      models: [registered('a'), registered('c'), registered('d')],
      routers: [
        {
          ...router('router/one', []),
          strategy,
          displayName: 'One',
          candidates: [
            { modelId: 'c', priority: 0, weight: 1 },
            { modelId: 'a', priority: 0, weight: 1 },
            { modelId: 'd', priority: 0, weight: 1 },
          ],
        },
        {
          ...router('router/two', []),
          strategy,
          displayName: 'Two',
          candidates: [
            { modelId: 'c', priority: 0, weight: 1 },
            { modelId: 'a', priority: 0, weight: 1 },
          ],
        },
      ],
    });
    await settle();
    all(p.root)
      .filter((node) => node.tag === 'li' && node.attributes.class === 'mr-item')
      .forEach((node, index) => {
        (node as FakeNode & { top: number }).top = index * 50;
      });
    const handle = 'Move a, rank 2. Drag, or press the up and down arrow keys.';
    await p.event(handle, 'pointerdown', { pointerId: 1, button: 0, clientY: 125 });
    await p.event(handle, 'pointermove', { pointerId: 1, clientY: 10 });
    await p.event(handle, 'pointerup', { pointerId: 1 });
    assert.deepEqual(p.names(), ['a', 'c', 'd']);
    await p.press('Save');
    const saved = p.writes('router-models/save')[0];
    assert.deepEqual(item(saved, 'routers').candidates, [
      { modelId: 'a', priority: 0, weight: 1 },
      { modelId: 'c', priority: 1, weight: 1 },
      { modelId: 'd', priority: 2, weight: 1 },
    ]);
    assert.deepEqual(item(saved, 'routers', 1).candidates, [
      { modelId: 'c', priority: 0, weight: 1 },
      { modelId: 'a', priority: 0, weight: 1 },
    ]);
  }
});

test('ranked additions append after the last group and compact distinct groups on overflow', async () => {
  const models = [registered('a'), registered('b'), registered('c'), registered('d')];
  const empty = panel('routing', {
    models,
    routers: [{ ...router('router/empty', []), strategy: 'jev', candidates: [] }],
  });
  await settle();
  await empty.press('Add a');
  await empty.press('Save');
  assert.deepEqual(item(empty.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'a', priority: 0, weight: 1 },
  ]);

  const sparse = panel('routing', {
    models,
    routers: [
      {
        ...router('router/sparse', []),
        strategy: 'priority',
        candidates: [
          { modelId: 'c', priority: 0, weight: 1 },
          { modelId: 'a', priority: 0, weight: 1 },
          { modelId: 'b', priority: 5, weight: 1 },
        ],
      },
    ],
  });
  await settle();
  await sparse.press('Add d');
  await sparse.press('Save');
  assert.deepEqual(item(sparse.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'c', priority: 0, weight: 1 },
    { modelId: 'a', priority: 0, weight: 1 },
    { modelId: 'b', priority: 5, weight: 1 },
    { modelId: 'd', priority: 6, weight: 1 },
  ]);

  const overflow = panel('routing', {
    models,
    routers: [
      {
        ...router('router/overflow', []),
        strategy: 'jev',
        candidates: [
          { modelId: 'c', priority: 0, weight: 1 },
          { modelId: 'a', priority: 0, weight: 1 },
          { modelId: 'b', priority: 8191, weight: 1 },
        ],
      },
    ],
  });
  await settle();
  await overflow.press('Add d');
  await overflow.press('Save');
  assert.deepEqual(item(overflow.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'c', priority: 0, weight: 1 },
    { modelId: 'a', priority: 0, weight: 1 },
    { modelId: 'b', priority: 1, weight: 1 },
    { modelId: 'd', priority: 2, weight: 1 },
  ]);
});

test('unranked grouping stays intact on addition and reorder', async () => {
  const p = panel('routing', {
    models: [registered('a'), registered('b'), registered('c')],
    routers: [
      {
        ...router('router/grouped', []),
        strategy: 'weighted',
        candidates: [
          { modelId: 'a', priority: 0, weight: 1 },
          { modelId: 'b', priority: 1, weight: 1 },
        ],
      },
    ],
  });
  await settle();
  await p.press('Add c');
  await p.press('Move c up');
  await p.press('Save');
  assert.deepEqual(item(p.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'a', priority: 0, weight: 1 },
    { modelId: 'c', priority: 1, weight: 1 },
    { modelId: 'b', priority: 1, weight: 1 },
  ]);
});

test('switching between ranked modes keeps ties and ranked-to-unranked still flattens', async () => {
  const p = panel('routing', {
    models: [registered('a'), registered('c'), registered('d')],
    routers: [
      {
        ...router('router/a', []),
        strategy: 'priority',
        candidates: [
          { modelId: 'c', priority: 0, weight: 1 },
          { modelId: 'a', priority: 0, weight: 1 },
          { modelId: 'd', priority: 4, weight: 1 },
        ],
      },
    ],
  });
  await settle();
  await p.press('Jev');
  await p.press('Priority');
  await p.press('Jev');
  await p.press('Save');
  assert.deepEqual(item(p.writes('router-models/save')[0], 'routers').candidates, [
    { modelId: 'c', priority: 0, weight: 1 },
    { modelId: 'a', priority: 0, weight: 1 },
    { modelId: 'd', priority: 4, weight: 1 },
  ]);
  await p.press('Split by weight');
  await p.press('Jev');
  await p.press('Save');
  assert.deepEqual(item(p.writes('router-models/save')[1], 'routers').candidates, [
    { modelId: 'c', priority: 0, weight: 1 },
    { modelId: 'a', priority: 0, weight: 1 },
    { modelId: 'd', priority: 0, weight: 1 },
  ]);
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

test('every router shows the models that are on but not ranked, without opening anything', async () => {
  const p = panel('routing', {
    models: [...three, registered('off', false), registered('delta')],
    routers: [
      router('router/a', ['alpha', 'beta', 'off'], { displayName: 'A', maxAttempts: 2 }),
      router('router/b', ['delta'], { displayName: 'B' }),
    ],
  });
  await settle();
  assert.match(p.text(), /On, not ranked in this router/u);
  assert.match(p.text(), /Skipped: model is off/u);
  assert.ok(p.has('Add gamma') && p.has('Add delta'));
  assert.ok(!p.has('Add off') && !p.has('Add alpha'));
  // Showing a model changes nothing until it is added and saved.
  assert.ok(!p.has('Save'));
  await p.press('B');
  assert.ok(p.has('Add alpha') && p.has('Add beta') && p.has('Add gamma') && !p.has('Add delta'));
  assert.ok(!p.has('Add off'));
  await p.press('A');
  await p.press('Add gamma');
  assert.deepEqual(p.names(), ['alpha', 'beta', 'off', 'gamma']);
  assert.match(p.doc.activeElement?.attributes['aria-label'] ?? '', /^Add delta/u);
  assert.match(p.text(), /Not reached: only 2 tries per request/u);
  await p.press('Allow all');
  assert.ok(!p.text().includes('Not reached'));
  await p.press('Remove beta from this router');
  assert.ok(p.has('Add beta'));
  await p.press('Save');
  const saved = p.writes('router-models/save')[0];
  assert.deepEqual(candidatesOf(saved), ['alpha', 'off', 'gamma']);
  assert.deepEqual(candidatesOf(saved, 1), ['delta']);
});

test('a ranking entry has no switch and is saved without an enabled field', async () => {
  const p = panel('routing', { models: three, routers: [router('router/a', ['alpha', 'beta'])] });
  await settle();
  const switches = all(p.root).filter((node) => node.attributes.role === 'switch');
  assert.deepEqual(
    switches.map((node) => node.attributes['aria-label']),
    ['Router on'],
  );
  await p.press('Move beta up');
  await p.press('Save');
  for (const entry of item(p.writes('router-models/save')[0], 'routers').candidates as Json[])
    assert.deepEqual(Object.keys(entry).sort(), ['modelId', 'priority', 'weight']);
});

test('percentages and try limits ignore entries that are never called', async () => {
  const accounts = ['one', 'gone'].map((accountId) => ({
    accountId,
    providerKind: 'custom',
    label: accountId,
    enabled: true,
  }));
  const p = panel('routing', {
    accounts,
    eligibility: [
      { accountId: 'one', eligible: true, basePath: '/v1' },
      { accountId: 'gone', eligible: false, reason: 'account_credential_missing' },
    ],
    models: [
      registered('off', false),
      registered('blocked', true, { accountId: 'gone' }),
      registered('alpha'),
      registered('beta'),
    ],
    routers: [
      router('router/a', ['off', 'blocked', 'removed', 'alpha', 'beta'], { maxAttempts: 2 }),
    ],
  });
  await settle();
  assert.doesNotMatch(p.text(), /Not reached|stops after/u);
  await p.press('Split by weight');
  assert.deepEqual(p.text().match(/\d+%/gu), ['0%', '0%', '0%', '50%', '50%']);
  await p.press('Priority');
  await p.press('Advanced settings');
  await p.type('Most tries per request', '1');
  await p.press('Jev');
  assert.match(p.text(), /stops after 1 tries, but has 2 models/u);
  assert.equal(p.text().split('Not reached').length - 1, 1);
});

test('a long list of unranked models can be searched without losing focus', async () => {
  const p = panel('routing', {
    models: Array.from({ length: 60 }, (_, index) => registered(`model-${index + 1}`)),
    routers: [router('router/a', ['model-60'])],
  });
  await settle();
  assert.match(p.text(), /9 more\. Search to narrow the list/u);
  const search = p.labelled('Search models that are on');
  search.focus();
  await p.type('Search models that are on', 'model-59');
  assert.equal(p.doc.activeElement, search);
  assert.ok(p.has('Add model-59') && !p.has('Add model-1'));
  await p.press('Add model-59');
  assert.deepEqual(p.names(), ['model-60', 'model-59']);
  assert.match(p.text(), /No models that are on match/u);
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
  const plain = (value: string) =>
    value.replace(
      /provider\.example\.com|IAMRouter|Jev|HTTPS|API|ID|ms|OpenRouter|alpha|beta|gamma|router\/a|First|one|model/gu,
      '',
    );
  assert.match(p.text(), /시간 초과/u);
  assert.match(r.text(), /항상 1순위부터 시도합니다/u);
  for (const screen of [p, r]) assert.doesNotMatch(plain(screen.text()), /[A-Za-z]{3,}/u);
});

/** A promise the test completes later, to hold one upstream catalogue open. */
function held<T>() {
  let release: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
const catalogue = (...ids: string[]): Reply => ({
  status: 200,
  body: { data: ids.map((id) => ({ id })) },
});

test('activation and manual entry save the API path of the provider account', async () => {
  const p = panel('models', {
    accounts: [{ accountId: 'groq', providerKind: 'groq', label: 'Groq', enabled: true }],
    eligibility: [{ accountId: 'groq', eligible: true, basePath: '/openai/v1' }],
  });
  await settle();
  await p.press('alpha on');
  assert.equal(item(p.writes('registered-models/write')[0], 'models').basePath, '/openai/v1');
  await p.press('Add a model ID by hand');
  await p.type('Model ID at the provider', 'beta');
  await p.press('Turn on model');
  assert.equal(item(p.writes('registered-models/write')[1], 'models').basePath, '/openai/v1');
  // A wrong saved path can be repaired without an API client.
  await p.press('Settings for alpha');
  await p.type('API path', '/other/v1');
  await p.press('Save settings');
  assert.equal(
    (p.writes('registered-models/write')[2] as { model: Json }).model.basePath,
    '/other/v1',
  );
});

test('a discovered verified path overrides the account default for activation and manual entry', async () => {
  const p = panel('models', {
    accounts: [{ accountId: 'kilo', providerKind: 'kilo', label: 'Kilo', enabled: true }],
    eligibility: [{ accountId: 'kilo', eligible: true, basePath: '/api/gateway/v1' }],
    discover: () => ({
      status: 200,
      body: {
        data: [
          { id: 'kilo/verified-chat', recommended: true, basePath: '/verified-path' },
          { id: 'kilo/manual-verified', recommended: true, basePath: '/verified-path' },
        ],
      },
    }),
  });
  await settle();
  await p.press('kilo/verified-chat on');
  assert.equal(item(p.writes('registered-models/write')[0], 'models').basePath, '/verified-path');
  await p.press('Add a model ID by hand');
  await p.type('Model ID at the provider', 'kilo/manual-verified');
  await p.press('Turn on model');
  assert.equal(item(p.writes('registered-models/write')[1], 'models').basePath, '/verified-path');
  p.controller.dispose();
});

test('a settings draft, its focus and text selection survive background renders', async () => {
  const slow = held<Reply>();
  const p = panel('models', {
    models: [registered('alpha', true, { displayName: 'Long model name' })],
    discover: () => slow.promise,
  });
  await settle();
  await p.press('Settings for Long model name');
  await p.type('Most output tokens', '77');
  const name = p.labelled('Display name') as FakeNode & {
    selectionStart: number;
    setSelectionRange(start: number, end: number, direction: string): void;
  };
  name.focus();
  name.setSelectionRange(2, 6, 'backward');
  slow.release(catalogue('alpha', 'beta'));
  await settle();
  const next = p.labelled('Display name');
  assert.notEqual(next, name);
  assert.equal(p.doc.activeElement, next);
  assert.deepEqual(
    ['selectionStart', 'selectionEnd', 'selectionDirection'].map((key) => Reflect.get(next, key)),
    [2, 6, 'backward'],
  );
  assert.equal(p.labelled('Most output tokens').value, '77');
  await p.check('Select all filtered models');
  await p.press('On');
  assert.equal(p.labelled('Most output tokens').value, '77');
  // Discarding starts a new draft, which never inherits the old selection.
  await p.press('Discard edits');
  assert.equal(p.labelled('Most output tokens').value, '4096');
  assert.equal(Reflect.get(p.labelled('Display name'), 'selectionStart'), 0);
});

test('saving settings keeps a change another administrator made to an untouched field', async () => {
  const p = panel('models', { models: [registered('alpha')] });
  await settle();
  await p.press('Settings for alpha');
  await p.type('Display name', 'Mine');
  p.state.models = [registered('alpha', false, { maxInputTokens: 2048 })];
  await p.press('Save settings');
  const expected = registered('alpha', false, { maxInputTokens: 2048, displayName: 'Mine' });
  delete expected.classificationSource;
  delete expected.modality;
  assert.deepEqual(
    p.writes('registered-models/write').map((body) => body?.model),
    [expected],
  );
  assert.equal(p.state.models[0]?.enabled, false);
});

test('a field changed on both sides blocks saving until the edit is confirmed', async () => {
  const p = panel('models', { models: [registered('alpha')] });
  await settle();
  await p.press('Settings for alpha');
  await p.type('Most output tokens', '200');
  p.state.models = [registered('alpha', true, { maxOutputTokens: 123 })];
  await p.press('Save settings');
  assert.equal(p.writes('registered-models/write').length, 0);
  assert.equal(p.labelled('Save settings').disabled, true);
  assert.equal(p.labelled('Most output tokens').value, '200');
  assert.match(p.text(), /Most output tokens: saved 123, yours 200/u);
  await p.press('Keep my values');
  await p.press('Save settings');
  assert.equal(
    (p.writes('registered-models/write')[0] as { model: Json }).model.maxOutputTokens,
    200,
  );
  assert.match(p.text(), /Model settings saved/u);
});

test('settings of a model that was removed elsewhere cannot be saved back', async () => {
  const p = panel('models', { models: [registered('alpha')] });
  await settle();
  await p.press('Settings for alpha');
  await p.type('Display name', 'Mine');
  p.state.models = [];
  await p.press('Save settings');
  assert.equal(p.writes('registered-models/write').length, 0);
  assert.match(p.text(), /was removed/u);
});

test('model writes report success only for the record that was read back', async () => {
  const settings = panel('models', {
    models: [registered('alpha')],
    // Accepted, then replaced by another writer before the readback.
    intercept: (path) => (path.endsWith('/write') ? { status: 200, body: {} } : undefined),
  });
  await settle();
  await settings.press('Settings for alpha');
  await settings.type('Most output tokens', '77');
  await settings.press('Save settings');
  assert.match(settings.text(), /could not be confirmed/u);
  assert.doesNotMatch(settings.text(), /Model settings saved/u);
  assert.equal(settings.labelled('Most output tokens').value, '77');
  assert.equal(settings.writes('registered-models/write').length, 1);

  for (const change of [
    { accountId: 'two' },
    { upstreamModelId: 'other' },
    { basePath: '/elsewhere' },
    { providerSlug: 'other' },
    { enabled: false },
  ]) {
    const p: ReturnType<typeof panel> = panel('models', {
      intercept: (path) => {
        if (!path.endsWith('/write')) return undefined;
        p.state.models = [
          registered('model/one/alpha', true, { upstreamModelId: 'alpha', ...change }),
        ];
        if ('enabled' in change) Object.assign(p.state.models[0] ?? {}, change);
        return { status: 200, body: {} };
      },
    });
    await settle();
    await p.press('alpha on');
    assert.match(p.text(), /could not be confirmed/u, JSON.stringify(change));
    assert.doesNotMatch(p.text(), /alpha is on/u);
    assert.equal(p.writes('registered-models/write').length, 1);
  }

  let written = false;
  const unread = panel('models', {
    intercept: (path) => {
      if (path.endsWith('/write')) written = true;
      return written && path === 'registered-models' ? { status: 503, body: {} } : undefined;
    },
  });
  await settle();
  await unread.press('alpha on');
  assert.match(unread.text(), /could not be confirmed/u);
});

test('models of an unusable account stay visible in a router but cannot be added', async () => {
  const p = panel('routing', {
    models: [registered('alpha'), registered('beta')],
    routers: [router('router/a', ['alpha'])],
    eligibility: [{ accountId: 'one', eligible: false, reason: 'account_auth_unsupported' }],
  });
  await settle();
  assert.deepEqual(p.names(), ['alpha']);
  assert.match(p.text(), /Skipped: Sign-in account/u);
  assert.ok(!p.has('Add beta'));
  assert.match(p.text(), /accounts cannot be used/u);
});

test('a malformed reload keeps the last valid state and exclusions', async () => {
  const good = [{ accountId: 'one', eligible: false, reason: 'account_auth_unsupported' }];
  for (const bad of [
    undefined,
    { malformed: true },
    [{ accountId: 'one' }],
    [{ accountId: '', eligible: true }],
    [null],
  ]) {
    const p = panel('models', { models: [registered('alpha')], eligibility: good });
    await settle();
    await p.press('Details');
    p.state.eligibility = bad;
    p.state.models = [registered('changed')];
    await p.press('Refresh');
    assert.equal(p.writes('provider-accounts/discover-models').length, 0);
    assert.deepEqual(
      p.names().filter((name) => name !== 'First'),
      ['alpha'],
    );
    assert.match(p.text(), /Sign-in account/u);
    assert.match(p.text(), /Routers need an API key\./u);
    assert.match(p.text(), /Something went wrong/u);
  }
  let broken = false;
  const accounts = panel('models', {
    eligibility: good,
    intercept: (path) =>
      broken && path === 'provider-accounts' ? { status: 200, body: { data: {} } } : undefined,
  });
  await settle();
  broken = true;
  await accounts.press('Refresh');
  assert.match(accounts.text(), /1 not supported/u);
});

test('a refresh ignores late results of the previous catalogue load', async () => {
  const first = held<Reply>();
  let round = 0;
  const p = panel('models', {
    discover: () => (++round === 1 ? first.promise : catalogue('fresh')),
  });
  await settle();
  await p.press('Refresh');
  assert.deepEqual(p.names(), ['fresh']);
  assert.equal(
    p.calls.find((call) => call.path.endsWith('discover-models'))?.signal?.aborted,
    true,
  );
  first.release(catalogue('obsolete'));
  await settle();
  assert.deepEqual(p.names(), ['fresh']);
});

test('a refresh stops the remaining queue of the previous load', async () => {
  const first = held<Reply>();
  const accounts = Array.from({ length: 20 }, (_, index) => ({
    accountId: `a${index}`,
    providerKind: 'custom',
    label: `P${index}`,
    enabled: true,
  }));
  let refreshed = false;
  const p = panel('models', {
    accounts,
    discover: () => (refreshed ? catalogue('fresh') : first.promise),
  });
  await settle();
  refreshed = true;
  await p.press('Refresh');
  const before = p.writes('provider-accounts/discover-models').length;
  first.release(catalogue('obsolete'));
  await settle();
  assert.equal(p.writes('provider-accounts/discover-models').length, before);
  assert.ok(!p.names().includes('obsolete'));
});

test('session rejection during loading aborts every request and suppresses late work', async () => {
  const slow = held<Reply>();
  const accounts = ['one', 'two'].map((accountId) => ({
    accountId,
    providerKind: 'custom',
    label: accountId,
    enabled: true,
  }));
  const p = panel('models', {
    accounts,
    discover: ({ accountId }) => (accountId === 'one' ? { status: 401, body: {} } : slow.promise),
  });
  await settle();
  assert.equal(p.signedOut(), 1);
  assert.ok(
    p.calls
      .filter((call) => call.path.endsWith('discover-models'))
      .every((call) => call.signal?.aborted),
  );
  slow.release(catalogue('late'));
  await settle();
  assert.equal(p.root.children.length, 0);
});

/** Applies nothing until released, like a slow server holding one POST. */
const holdWrite = (path: string) => {
  const gate = held<Reply | undefined>();
  let waiting = true;
  return {
    release: (reply?: Reply) => gate.release(reply),
    first: (called: string) => {
      if (called !== path || !waiting) return false;
      waiting = false;
      return true;
    },
    reply: gate.promise,
  };
};

test('settings cannot be edited while their save is pending, and open again if it fails', async () => {
  const slow = holdWrite('registered-models/write');
  const p = panel('models', {
    models: [registered('alpha'), registered('beta')],
    intercept: (path) =>
      slow.first(path) ? slow.reply.then((reply) => reply ?? { status: 200, body: {} }) : undefined,
  });
  await settle();
  await p.press('Settings for alpha');
  await p.type('Most output tokens', '77');
  await p.press('Save settings');
  for (const label of [
    'Display name',
    'Most input tokens',
    'Most output tokens',
    'Timeout (ms)',
    'Cost reserved per attempt (USD)',
    'API path',
    'Allow tool requests',
    'Discard edits',
    'Remove',
  ])
    assert.equal(p.labelled(label).disabled, true, label);
  slow.release({ status: 503, body: {} });
  await settle();
  assert.equal(p.labelled('Most output tokens').disabled, false);
  assert.equal(p.labelled('Most output tokens').value, '77');
  await p.press('Save settings');
  assert.match(p.text(), /Model settings saved/u);
});

test('another model write does not lock or reset an open settings form', async () => {
  const slow = holdWrite('registered-models/write');
  const p = panel('models', {
    models: [registered('alpha'), registered('beta')],
    intercept: (path) =>
      slow.first(path)
        ? slow.reply.then(() => {
            p.state.models = [registered('alpha'), registered('beta', false)];
            return { status: 200, body: {} };
          })
        : undefined,
  });
  await settle();
  await p.press('Settings for alpha');
  await p.press('beta on');
  await p.type('Most output tokens', '88');
  slow.release();
  await settle();
  assert.equal(p.labelled('Most output tokens').value, '88');
});

test('a ranking cannot be edited while its save is pending', async () => {
  const slow = holdWrite('router-models/save');
  const p = panel('routing', {
    models: [registered('alpha'), registered('beta'), registered('gamma')],
    routers: [router('router/a', ['alpha', 'beta'], { strategy: 'priority' })],
    intercept: (path) =>
      slow.first(path) ? slow.reply.then((reply) => reply ?? { status: 200, body: {} }) : undefined,
  });
  await settle();
  await p.press('Advanced settings');
  await p.press('Move beta up');
  await p.press('Save');
  for (const label of [
    'Router name',
    'Router on',
    'Router ID',
    'Most tries per request',
    'Total time limit (ms)',
    'Jev',
    'Move beta down',
    'Remove beta from this router',
    'Add gamma',
    'Delete router',
    '+ New router',
    'Discard',
  ])
    assert.equal(p.labelled(label).disabled, true, label);
  await p.event('Move alpha, rank 2. Drag, or press the up and down arrow keys.', 'keydown', {
    key: 'ArrowUp',
  });
  assert.deepEqual(p.names().slice(0, 2), ['beta', 'alpha']);
  slow.release({ status: 503, body: {} });
  await settle();
  assert.deepEqual(p.names().slice(0, 2), ['beta', 'alpha']);
  assert.equal(p.labelled('Router name').disabled, false);
  await p.press('Save');
  assert.deepEqual(candidatesOf(p.writes('router-models/save')[1]), ['beta', 'alpha']);
  assert.match(p.text(), /Saved/u);
});

test('bulk actions keep rows that were selected while they were running', async () => {
  for (const action of ['On', 'Off'] as const) {
    const slow = holdWrite('registered-models/write');
    const p: ReturnType<typeof panel> = panel('models', {
      models: [registered('alpha', action === 'Off'), registered('beta', action === 'Off')],
      intercept: (path) =>
        slow.first(path)
          ? slow.reply.then(() => {
              p.state.models = [
                registered('alpha', action === 'On'),
                registered('beta', action === 'Off'),
              ];
              return { status: 200, body: {} };
            })
          : undefined,
    });
    await settle();
    await p.check('Select alpha');
    await p.press(action === 'On' ? 'Turn on' : 'Turn off');
    await p.check('Select beta');
    slow.release();
    await settle();
    assert.match(p.text(), /1 selected/u, action);
    const checked = (label: string) => Reflect.get(p.labelled(label), 'checked');
    assert.deepEqual([checked('Select alpha'), checked('Select beta')], [false, true], action);
    assert.deepEqual(
      action === 'On'
        ? [item(p.writes('registered-models/write')[0], 'models').id]
        : p.writes('registered-models/write')[0]?.ids,
      ['alpha'],
    );
  }
});

test('typing the next model ID while one is being turned on keeps the text', async () => {
  const slow = holdWrite('registered-models/write');
  const p: ReturnType<typeof panel> = panel('models', {
    discover: () => catalogue('first', 'second'),
    intercept: (path) =>
      slow.first(path)
        ? slow.reply.then(() => {
            p.state.models = [registered('model/one/first', true, { upstreamModelId: 'first' })];
            return { status: 200, body: {} };
          })
        : undefined,
  });
  await settle();
  await p.press('Add a model ID by hand');
  await p.type('Model ID at the provider', 'first');
  await p.press('Turn on model');
  await p.type('Model ID at the provider', 'second');
  slow.release();
  await settle();
  assert.match(p.text(), /first is on/u);
  assert.equal(p.labelled('Model ID at the provider').value, 'second');
});

test('a refresh keeps selected models that are not registered yet', async () => {
  let ids = ['alpha', 'beta'];
  const slow = held<Reply>();
  let hold = false;
  const p = panel('models', { discover: () => (hold ? slow.promise : catalogue(...ids)) });
  await settle();
  await p.check('Select all filtered models');
  hold = true;
  await p.press('Refresh');
  assert.match(p.text(), /2 selected/u);
  ids = ['alpha'];
  slow.release(catalogue(...ids));
  await settle();
  assert.match(p.text(), /1 selected/u);
});

test('catalog replacement prunes selection before publishing the live count', async () => {
  let ids = ['alpha'];
  const p = panel('models', { discover: () => catalogue(...ids) });
  await settle();
  await p.check('Select alpha');
  ids = ['beta'];
  await p.press('Refresh');
  assert.match(p.text(), /0 selected · 1 matching · 1 total/u);
  assert.equal(p.labelled('Select all filtered models').attributes['aria-checked'], 'false');
  assert.equal(
    all(p.root).some((node) => node.attributes.class === 'mr-bulk'),
    false,
  );
});

test('table scroll focus and horizontal position survive successful and failed discovery', async () => {
  for (const status of [200, 503]) {
    const slow = held<Reply>();
    let hold = false;
    const p = panel('models', { discover: () => (hold ? slow.promise : catalogue('alpha')) });
    await settle();
    hold = true;
    await p.press('Refresh');
    const previous = p.labelled('Model table');
    Object.assign(previous, { scrollLeft: 180 });
    previous.focus();
    slow.release(status === 200 ? catalogue('alpha', 'beta') : { status, body: {} });
    await settle();
    const next = p.labelled('Model table');
    assert.equal(p.doc.activeElement, next, String(status));
    assert.equal(Reflect.get(next, 'scrollLeft'), 180, String(status));
  }
});

test('one malformed row in any part of a reload keeps the last valid state', async () => {
  const model = registered('changed');
  delete model.classificationSource;
  const without = (row: Json, key: string) =>
    Object.fromEntries(Object.entries(row).filter(([name]) => name !== key));
  const blocked = [{ accountId: 'one', eligible: false, reason: 'account_auth_unsupported' }];
  const usable = [{ accountId: 'one', eligible: true, basePath: '/v1' }];
  const account = {
    accountId: 'one',
    providerKind: 'custom',
    label: 'First',
    enabled: true,
    origin: 'https://provider.example.com',
  };
  const ranking = router('router/b', ['changed']);
  const entry = { modelId: 'changed', priority: 0, weight: 1 };
  const cases: [path: string, body: Json][] = [
    ...[
      ...Object.keys(model).map((key) => without(model, key)),
      ...Object.entries({
        id: 'has space',
        accountId: 7,
        upstreamModelId: '',
        basePath: 'v1',
        enabled: 'true',
        capabilities: ['text', 'images'],
        maxInputTokens: 0,
        maxOutputTokens: 1.5,
        liabilityCeilingUsd: 1,
        timeoutMs: '30000',
        displayName: 5,
        providerSlug: false,
      }).map(([key, value]) => ({ ...model, [key]: value })),
      { ...model, capabilities: [] },
      { ...model, liabilityCeilingUsd: '0.00' },
      null,
    ].map((row): [string, Json] => [
      'registered-models',
      { data: [registered('fine'), row], accounts: usable },
    ]),
    ['registered-models', { data: [model, model], accounts: usable }],
    ...[
      { accountId: 'one', eligible: false },
      { accountId: 'one', eligible: true, notice: 4 },
      { accountId: 'one', eligible: true, basePath: 'https://elsewhere.example' },
    ].map((row): [string, Json] => ['registered-models', { data: [model], accounts: [row] }]),
    ['registered-models', { data: [model], accounts: [...blocked, ...usable] }],
    ...[
      ...Object.keys(account).map((key) => without(account, key)),
      { ...account, enabled: 'yes' },
      { ...account, providerKind: 3 },
      { ...account, label: {} },
      { ...account, origin: 3 },
    ].map((row): [string, Json] => ['provider-accounts', { data: [row] }]),
    ['provider-accounts', { data: [account, account] }],
    ...[
      ...Object.keys(ranking).map((key) => without(ranking, key)),
      { ...ranking, strategy: 'random' },
      { ...ranking, enabled: 1 },
      { ...ranking, maxAttempts: 0 },
      { ...ranking, displayName: 9 },
      { ...ranking, unreadable: 'yes' },
      { ...ranking, candidates: [entry, entry] },
      { ...ranking, candidates: [{ ...entry, priority: '0' }] },
      { ...ranking, candidates: [{ ...entry, weight: null }] },
    ].map((row): [string, Json] => ['router-models', { generation: 5, routers: [row] }]),
    ['router-models', { generation: 5, routers: [ranking, ranking] }],
  ];
  for (const [path, body] of cases) {
    let broken = false;
    const label = `${path} ${JSON.stringify(body)}`;
    const options = {
      models: [registered('alpha')],
      routers: [router('router/a', ['alpha'])],
      eligibility: blocked,
      intercept: (called: string): Reply | undefined =>
        !broken
          ? undefined
          : called === path
            ? { status: 200, body }
            : called === 'registered-models'
              ? { status: 200, body: { data: [model], accounts: usable } }
              : called === 'router-models'
                ? { status: 200, body: { generation: 5, routers: [ranking] } }
                : undefined,
    };
    for (const mode of ['models', 'routing'] as const) {
      broken = false;
      const p = panel(mode, options);
      await settle();
      broken = true;
      await p.press('Refresh');
      assert.match(p.text(), /Something went wrong/u, `${mode} ${label}`);
      assert.deepEqual(p.names(), ['alpha'], `${mode} ${label}`);
      assert.match(p.text(), mode === 'models' ? /router\/a #1/u : /Skipped: Sign-in/u, label);
      assert.equal(p.writes('provider-accounts/discover-models').length, 0, label);
      p.controller.dispose();
    }
  }
});

test('a malformed catalogue keeps the previous list, and malformed providers are not pinned', async () => {
  let broken = false;
  const p = panel('models', {
    discover: () =>
      broken ? { status: 200, body: { data: [{ id: 'new' }, { id: 4 }] } } : catalogue('alpha'),
  });
  await settle();
  broken = true;
  await p.press('Refresh');
  assert.deepEqual(p.names(), ['alpha']);
  assert.match(p.text(), /Unreadable list/u);

  const pinned = panel('models', {
    accounts: [{ accountId: 'or', providerKind: 'openrouter', label: 'OR', enabled: true }],
    discover: ({ modelId }) =>
      modelId ? { status: 200, body: { data: [{ id: 'groq' }, {}] } } : catalogue('alpha'),
  });
  await settle();
  await pinned.press('alpha on');
  assert.equal(pinned.writes('registered-models/write').length, 0);
});

test('a failed account read keeps router labels, while a reader without access still loads', async () => {
  let status = 200;
  const options = {
    models: [registered('alpha')],
    routers: [router('router/a', ['alpha'])],
    intercept: (path: string): Reply | undefined =>
      path === 'provider-accounts' && status !== 200 ? { status, body: {} } : undefined,
  };
  const p = panel('routing', options);
  await settle();
  status = 503;
  await p.press('Refresh');
  assert.match(p.text(), /First/u);
  status = 403;
  const reader = panel('routing', { ...options, canWrite: false });
  await settle();
  assert.deepEqual(reader.names(), ['alpha']);
});

test('rankings from an older server with switched-off entries are refused, not reactivated', async () => {
  for (const enabled of [false, true]) {
    const old = router('router/a', ['alpha', 'beta']);
    const entries = old.candidates as Record<string, unknown>[];
    Object.assign(entries[0] as object, { enabled });
    for (const screen of ['routing', 'models'] as const) {
      const p = panel(screen, {
        models: [registered('alpha'), registered('beta')],
        routers: [old],
      });
      await settle();
      assert.match(p.text(), /server runs an older version/u, `${screen} ${enabled}`);
      assert.ok(!p.has('Save'));
      assert.ok(!p.has('Move beta up'));
      assert.equal(p.writes('router-models/save').length, 0);
    }
  }
});

test('no ranking is saved after an older server was seen, until a compatible reload', async () => {
  const start = async (when: 'load' | 'refresh' | 'readback') => {
    let old = when === 'load';
    const p = panel('routing', {
      models: [registered('alpha'), registered('beta')],
      routers: [router('router/a', ['alpha', 'beta'])],
      intercept: (path) => {
        if (path === 'router-models/save' && when === 'readback') old = true;
        if (path !== 'router-models' || !old) return undefined;
        const row = router('router/a', ['alpha', 'beta']);
        Object.assign((row.candidates as object[])[0] as object, { enabled: false });
        return { status: 200, body: { generation: 4, routers: [row] } };
      },
    });
    await settle();
    return {
      p,
      saves: () => p.writes('router-models/save').length,
      update: () => (old = false),
      downgrade: () => (old = true),
    };
  };
  const first = await start('load');
  assert.ok(!first.p.has('Save'));
  assert.equal(first.saves(), 0);

  for (const when of ['refresh', 'readback'] as const) {
    const { p, saves, update, downgrade } = await start(when);
    if (when === 'refresh') {
      downgrade();
      await p.press('Refresh');
      assert.match(p.text(), /server runs an older version/u);
    }
    await p.press('Move beta up');
    if (when === 'readback') await p.press('Save');
    const sent = when === 'readback' ? 1 : 0;
    assert.equal(saves(), sent, when);
    // The draft stays, the reason is shown, and even a click that still arrives sends nothing.
    assert.deepEqual(p.names(), ['beta', 'alpha'], when);
    assert.match(p.text(), /Update the server and refresh before saving/u, when);
    assert.equal(p.labelled('Save').disabled, true, when);
    p.labelled('Save').disabled = false;
    await p.press('Save');
    assert.equal(saves(), sent, when);
    // Another old answer changes nothing; a compatible one releases the draft for saving.
    await p.press('Refresh');
    assert.equal(p.labelled('Save').disabled, true, when);
    update();
    await p.press('Refresh');
    assert.deepEqual(p.names(), ['beta', 'alpha'], when);
    assert.equal(p.labelled('Save').disabled, false, when);
    if (when === 'refresh') {
      await p.press('Save');
      assert.equal(saves(), 1);
      assert.match(p.text(), /Saved/u);
    }
  }
});

test('a finished save does not take focus back from outside the panel', async () => {
  let release: (() => void) | undefined;
  const p = panel('routing', {
    models: [registered('alpha'), registered('beta')],
    routers: [router('router/a', ['alpha', 'beta'])],
    intercept: (path) =>
      path === 'router-models/save'
        ? new Promise<Reply>((resolve) => {
            release = () => resolve({ status: 409, body: {} });
          })
        : undefined,
  });
  await settle();
  await p.press('Move beta up');
  await p.press('Save');
  const outside = p.doc.createElement('input');
  p.doc.activeElement = outside;
  release?.();
  await settle();
  assert.equal(p.doc.activeElement, outside);
});

test('a queued refresh that meets an older server disables Save at once', async () => {
  let loads = 0;
  let old = true;
  let release: (() => void) | undefined;
  let hold = false;
  const p = panel('routing', {
    models: [registered('alpha'), registered('beta')],
    routers: [router('router/a', ['alpha', 'beta'])],
    intercept: (path) => {
      if (path !== 'router-models') return undefined;
      const row = router('router/a', ['alpha', 'beta']);
      const entry = (row.candidates as object[])[0] as object;
      if (loads++ && old) Object.assign(entry, { enabled: false });
      const reply = { status: 200, body: { generation: 4, routers: [row] } };
      if (!hold) return reply;
      hold = false;
      return new Promise<Reply>((resolve) => {
        release = () => resolve(reply);
      });
    },
  });
  await settle();
  await p.press('Refresh');
  await p.press('Move beta up');
  assert.equal(p.labelled('Save').disabled, true);
  old = false;
  hold = true;
  await p.press('Refresh');
  await p.press('Refresh');
  old = true;
  release?.();
  await settle();
  assert.match(p.text(), /server runs an older version/u);
  assert.equal(p.labelled('Save').disabled, true);
  assert.match(p.text(), /Update the server and refresh before saving/u);
  assert.deepEqual(p.names(), ['beta', 'alpha']);
  assert.equal(p.writes('router-models/save').length, 0);
});

test('a router without usable stored entries opens, explains itself and is repaired by saving', async () => {
  const p = panel('routing', {
    models: [registered('alpha'), registered('beta')],
    routers: [
      router('router/a', ['alpha']),
      router('router/off', []),
      router('router/bad', [], { enabled: false, unreadable: true }),
    ],
  });
  await settle();
  assert.deepEqual(p.names(), ['alpha']);
  assert.ok(!p.has('Save'));
  assert.doesNotMatch(p.text(), /could not be read/u);
  await p.press('router/off');
  assert.match(p.text(), /Add at least one model below/u);
  await p.press('Add beta');
  // The unreadable router blocks saving instead of being dropped silently.
  assert.match(p.text(), /Add a model to router\/bad before saving/u);
  assert.equal(p.labelled('Save').disabled, true);
  await p.press('router/bad');
  assert.match(p.text(), /saved settings of this router could not be read/u);
  await p.press('Add alpha');
  await p.press('Router on');
  await p.press('Save');
  const saved = p.writes('router-models/save')[0];
  assert.deepEqual(
    [0, 1, 2].map((at) => candidatesOf(saved, at)),
    [['alpha'], ['beta'], ['alpha']],
  );
  assert.ok(!('unreadable' in item(saved, 'routers', 2)));
  assert.match(p.text(), /Saved/u);
  assert.doesNotMatch(p.text(), /could not be read/u);
});

const numbered = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
const manySaved = (count: number, enabled = true) =>
  numbered('saved', count).map((id) => registered(id, enabled));

test('remaining places are shown before activation, and a selection that does not fit is not sent', async () => {
  const p = panel('models', { models: manySaved(1022, false) });
  await settle();
  assert.match(p.text(), /1,022 of 1,024 saved/u);
  await p.check('Select alpha');
  await p.check('Select beta');
  assert.match(p.bar(), /needs 2 .*2 of 1,024 are free/u);
  assert.equal(p.labelled('Turn on').disabled, false);
  await p.check('Select gamma');
  assert.match(p.bar(), /3 .*not saved yet.*2 places are left/u);
  assert.match(p.bar(), /Turning models off does not free places/u);
  assert.equal(p.labelled('Turn on').disabled, true);
  await p.check('Select gamma', false);
  await p.press('Turn on');
  assert.equal(p.state.models.length, 1024);
  // The switch of one more model explains the same limit without a request.
  const writes = p.writes('registered-models/write').length;
  await p.press('gamma on');
  assert.match(p.bar(), /limit is 1,024 saved models and 1,024 are saved/u);
  assert.equal(p.writes('registered-models/write').length, writes);
  // Models that are already saved need no place.
  await p.check('Select saved-0');
  assert.equal(p.labelled('Turn on').disabled, false);
});

test('a limit met on the server reports counts in the bulk bar and keeps the rest selected', async () => {
  const p = panel('models', {
    limit: null,
    models: manySaved(800),
    discover: () => catalogue(...numbered('new', 300)),
  });
  await settle();
  await p.type('Search models', 'new-');
  await p.check('Select all filtered models');
  await p.press('Turn on');
  assert.equal(p.state.models.length, 928);
  assert.match(p.bar(), /128 of 300 selected models are on/u);
  assert.match(p.bar(), /172 were not turned on and stay selected/u);
  assert.match(p.bar(), /limit .*928 are saved/u);
  assert.doesNotMatch(p.text(), /Someone else changed/u);
  assert.match(p.bar(), /172 selected/u);
});

test('a failed batch keeps only the unchanged models selected, and a retry finishes them', async () => {
  let count = 0;
  const p = panel('models', {
    discover: () => catalogue(...numbered('new', 200)),
    intercept: (path) =>
      path === 'registered-models/write' && ++count === 2 ? { status: 503, body: {} } : undefined,
  });
  await settle();
  await p.check('Select all filtered models');
  await p.press('Turn on');
  assert.match(p.bar(), /128 of 200 selected models are on/u);
  assert.match(p.bar(), /72 selected/u);
  await p.press('Turn on');
  assert.match(p.bar(), /72 models are on/u);
  assert.equal(p.checked(), 0);
  count = 1;
  await p.check('Select all filtered models');
  await p.press('Turn off');
  assert.match(p.bar(), /0 of 200 selected models are off/u);
  assert.match(p.bar(), /200 selected/u);
});

test('bulk removal names routers in use, asks first, and removed models can be turned on again', async () => {
  const p = panel('models', {
    models: [
      registered('model/one/alpha', false, { upstreamModelId: 'alpha', maxOutputTokens: 9 }),
      registered('model/one/beta', true, { upstreamModelId: 'beta' }),
      registered('by-hand', true),
    ],
    routers: [router('router/a', ['model/one/beta'], { displayName: 'Main' })],
  });
  await settle();
  for (const name of ['alpha', 'beta', 'gamma', 'by-hand']) await p.check(`Select ${name}`);
  await p.press('Remove');
  assert.equal(p.writes('registered-models/write').length, 0);
  assert.match(p.bar(), /Remove 2 models\?/u);
  assert.match(p.bar(), /limits and settings are deleted/u);
  assert.match(p.bar(), /1 model stays.*used in a router.*beta.*Main/u);
  assert.match(p.bar(), /1 .*not in a provider list/u);
  assert.equal(p.doc.activeElement, p.labelled('Cancel'));
  await p.press('Cancel');
  assert.equal(p.doc.activeElement, p.labelled('Remove'));
  assert.equal(p.state.models.length, 3);
  await p.press('Remove');
  await p.press('Remove 2 models');
  assert.deepEqual(p.writes('registered-models/write'), [
    { action: 'remove', ids: ['model/one/alpha', 'by-hand'] },
  ]);
  assert.match(p.bar(), /2 models removed.*1 of 1,024 saved/u);
  assert.equal(p.doc.activeElement, p.labelled('Dismiss'));
  assert.match(p.bar(), /beta.*Main/u);
  assert.equal(p.labelled('alpha on').attributes['aria-checked'], 'false');
  assert.ok(!p.has('by-hand on'));
  // Everything that was not removed is still selected.
  assert.match(p.bar(), /2 selected/u);
  await p.press('alpha on');
  assert.equal(p.state.models.find((entry) => entry.upstreamModelId === 'alpha')?.enabled, true);
});

test('a model ranked while its removal is confirmed is refused by name', async () => {
  const p = panel('models', { models: [registered('alpha'), registered('beta')] });
  await settle();
  await p.check('Select alpha');
  await p.check('Select beta');
  await p.press('Remove');
  p.state.routers = [router('router/late', ['beta'])];
  await p.press('Remove 2 models');
  assert.equal(p.state.models.length, 2);
  assert.match(p.bar(), /0 of 2 .*removed/u);
  assert.match(p.bar(), /beta.*router\/late/u);
  assert.match(p.bar(), /2 selected/u);
});

test('removal is sent in batches of 128 and reports what a failure left behind', async () => {
  let count = 0;
  const p = panel('models', {
    models: manySaved(300),
    intercept: (path) =>
      path === 'registered-models/write' && ++count === 3 ? { status: 429, body: {} } : undefined,
  });
  await settle();
  await p.type('Search models', 'saved-');
  await p.check('Select all filtered models');
  await p.press('Remove');
  await p.press('Remove 300 models');
  assert.deepEqual(
    p.writes('registered-models/write').map((body) => ((body?.ids ?? []) as unknown[]).length),
    [128, 128, 44],
  );
  assert.match(p.bar(), /256 of 300 .*removed.*Too many requests/u);
  assert.match(p.bar(), /44 selected/u);
});

test('activation points to Routing and says that models can be called directly', async () => {
  const p = panel('models');
  await settle();
  await p.check('Select alpha');
  await p.press('Turn on');
  assert.match(p.bar(), /call .*directly/u);
  await p.press('Next: create a router');
  assert.equal(p.openedRouting(), 1);
  await p.press('Dismiss');
  assert.equal(p.bar(), '');
  await p.check('Select alpha');
  await p.press('Turn off');
  assert.ok(!p.has('Next: create a router'));
});

test('an unknown OpenRouter provider is not confused with a failed lookup', async () => {
  let lookups = 0;
  const p = panel('models', {
    accounts: [{ accountId: 'or', providerKind: 'openrouter', label: 'OR', enabled: true }],
    discover: ({ modelId }) =>
      modelId === undefined
        ? catalogue(...numbered('m', 40))
        : ++lookups > 10
          ? { status: 429, body: {} }
          : catalogue('groq'),
  });
  await settle();
  await p.check('Select all filtered models');
  await p.press('Turn on');
  assert.match(p.bar(), /10 of 40 selected models are on/u);
  assert.match(p.bar(), /30 .*could not be looked up.*Too many requests/u);
  assert.doesNotMatch(p.bar(), /lists no provider/u);
  assert.ok(lookups < 20, `${lookups} lookups after the first refusal`);
  assert.match(p.bar(), /30 selected/u);
});

test('Korean covers the limit, removal and next-step texts', async () => {
  const p = panel('models', {
    locale: 'ko',
    limit: 4,
    models: [registered('alpha'), registered('beta')],
    routers: [router('router/a', ['alpha'], { displayName: '기본' })],
    discover: () => catalogue('gamma', 'delta', 'omega'),
  });
  await settle();
  const texts: string[] = [];
  for (const name of ['gamma', 'delta', 'omega']) await p.check(`${name} 선택`);
  texts.push(p.bar());
  assert.match(p.bar(), /2자리/u);
  await p.check('omega 선택', false);
  await p.press('켜기');
  texts.push(p.bar());
  assert.match(p.bar(), /다음: 라우터 만들기/u);
  await p.press('omega 켜기');
  texts.push(p.bar());
  assert.match(p.bar(), /4개/u);
  await p.check('alpha 선택');
  await p.check('beta 선택');
  await p.press('제거');
  texts.push(p.bar());
  await p.press('모델 1개 제거');
  texts.push(p.bar());
  for (const value of texts)
    assert.doesNotMatch(value.replace(/alpha|beta|gamma|delta|omega|ID/gu, ''), /[A-Za-z]{2,}/u);
});

test('a bulk action whose readback fails confirms nothing and keeps the selection', async (t) => {
  for (const [action, enabled] of [
    ['Turn on', true],
    ['Turn on', false],
    ['Turn off', true],
    ['Remove', true],
  ] as const)
    for (const writeStatus of [200, 429])
      await t.test(
        `${action}, second model ${enabled ? 'on' : 'off'}, write ${writeStatus}`,
        async () => {
          let written = false;
          let reading = 0;
          const p: ReturnType<typeof panel> = panel('models', {
            models: [registered('alpha'), registered('beta', enabled)],
            discover: () => catalogue(),
            intercept: (path) => {
              if (path === 'registered-models') reading++;
              if (path === 'registered-models/write') {
                written = true;
                return writeStatus === 200 ? undefined : { status: writeStatus, body: {} };
              }
              if (path !== 'registered-models') return undefined;
              // Models that were already on send no write; their readback fails as well.
              return written || (action === 'Turn on' && enabled && reading > 1)
                ? { status: 503, body: {} }
                : undefined;
            },
          });
          await settle();
          await p.check('Select alpha');
          await p.check('Select beta');
          // Another administrator turns both off after this page was loaded.
          if (action === 'Turn on') for (const model of p.state.models) model.enabled = false;
          const reads = () => p.calls.filter((call) => call.path === 'registered-models').length;
          const before = reads();
          await p.press(action);
          if (action === 'Remove') await p.press('Remove 2 models');
          assert.equal(reads(), before + 1);
          assert.match(p.bar(), /could not be confirmed/u);
          if (written && writeStatus === 429) assert.match(p.bar(), /Too many requests/u);
          assert.match(p.bar(), /2 selected/u);
          assert.equal(p.checked(), 2);
          assert.doesNotMatch(
            p.bar(),
            /models are o|models removed|were removed|unchanged|Next: create/u,
          );
        },
      );
});

test('focus reaches the result after an unread removal, but is not taken from outside the panel', async (t) => {
  for (const outsideFocus of [false, true])
    await t.test(outsideFocus ? 'focus moved outside' : 'focus stayed in the bar', async () => {
      const slow = held<Reply>();
      let written = false;
      const p = panel('models', {
        models: [registered('alpha')],
        intercept: (path) => {
          if (path === 'registered-models/write') written = true;
          return written && path === 'registered-models' ? slow.promise : undefined;
        },
      });
      await settle();
      await p.check('Select alpha');
      await p.press('Remove');
      await p.press('Remove 1 model');
      const outside = p.doc.createElement('input');
      if (outsideFocus) p.doc.activeElement = outside;
      slow.release({ status: 503, body: {} });
      await settle();
      assert.match(p.bar(), /could not be confirmed/u);
      assert.equal(p.doc.activeElement, outsideFocus ? outside : p.labelled('Dismiss'));
    });
});

test('router bulk addition includes all 5000 eligible enabled models and saves their ranks', async () => {
  const ids = Array.from({ length: 5000 }, (_, i) => `bulk-${i}`);
  const p = panel('routing', {
    models: ids.map((id) => registered(id)),
    routers: [router('router/bulk', [ids[0]!])],
  });
  await settle();
  await p.press('Add all matching models');
  assert.equal(p.doc.activeElement, p.labelled('Priority'));
  assert.equal(p.has('Allow all'), false);
  await p.press('Allow up to 32 tries');
  await p.press('Save');
  const saved = item(p.writes('router-models/save')[0], 'routers');
  assert.equal((saved.candidates as Json[]).length, 5000);
  assert.equal(saved.maxAttempts, 32);
  assert.equal((saved.candidates as Json[])[4999]?.priority, 4999);
});

test('filtered bulk addition skips disabled models and ineligible accounts and preserves existing rank', async () => {
  const p = panel('routing', {
    models: [
      registered('first'),
      registered('match-one'),
      registered('match-off', false),
      registered('match-blocked', true, { accountId: 'blocked' }),
      registered('other'),
      ...Array.from({ length: 6 }, (_, i) => registered(`unrelated-${i}`)),
    ],
    accounts: [
      { accountId: 'one', providerKind: 'custom', label: 'First', enabled: true },
      { accountId: 'blocked', providerKind: 'custom', label: 'Blocked', enabled: false },
    ],
    routers: [router('router/a', ['first'])],
  });
  await settle();
  await p.type('Search models that are on', 'match');
  await p.press('Add all matching models');
  assert.deepEqual(p.names(), ['first', 'match-one']);
  await p.press('Save');
  const saved = item(p.writes('router-models/save')[0], 'routers');
  assert.deepEqual(
    (saved.candidates as Json[]).map((c) => c.modelId),
    ['first', 'match-one'],
  );
});

test('Jev displays its full-set decision boundary without reducing saved router capacity', async () => {
  const ids = Array.from({ length: 1024 }, (_, i) => `long-${i}`.padEnd(256, 'x'));
  const p = panel('routing', {
    models: ids.map((id) => registered(id)),
    routers: [router('router/jev-large', ids)],
  });
  await settle();
  await p.press('Jev');
  assert.match(p.text(), /2–8 eligible targets/u);
  assert.match(p.text(), /160 characters/u);
  assert.match(p.text(), /1,200 characters/u);
  assert.match(p.text(), /384-token head/u);
  assert.match(p.text(), /512 rendered tokens/u);
  assert.match(p.text(), /complete eligible set/u);
  assert.doesNotMatch(p.text(), /255 eligible|32,768/u);
  await p.press('Save');
  const saved = item(p.writes('router-models/save')[0], 'routers');
  assert.equal((saved.candidates as Json[]).length, 1024);
});

test('router payload validation is visible and retains unsaved edits', async () => {
  const p = panel('routing', {
    models: three,
    routers: [router('router/a', ['alpha'])],
    intercept: (path) =>
      path === 'router-models/save'
        ? { status: 400, body: { reason: 'router_payload_too_large', error: 'invalid_request' } }
        : undefined,
  });
  await settle();
  await p.press('Add beta');
  await p.press('Save');
  assert.match(p.text(), /exceed the 4 MiB save limit/u);
  assert.deepEqual(p.names(), ['alpha', 'beta']);
});

test('Models labels capability provenance, local endpoint and activation independently', async () => {
  const p = panel('models', {
    models: [
      registered('vision-chat', false, {
        modality: 'chat',
        classificationSource: 'provider',
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
        execution: {
          liveEndpoint: '/v1/chat/completions',
          canActivate: true,
          requiresConfirmation: false,
          routingEligibility: 'model_disabled',
        },
      }),
    ],
  });
  await settle();
  assert.match(p.text(), /Provider-declared: Chat \(LLM\)/u);
  assert.match(p.text(), /Inputs: text, image/u);
  assert.match(p.text(), /Outputs: text/u);
  assert.match(p.text(), /Live API: Chat completions/u);
  assert.match(p.text(), /Activation: off/u);
  assert.match(p.text(), /Routing: model is off/u);
  await p.press('vision-chat on');
  const write = p.writes('registered-models/write')[0] as { model?: Record<string, unknown> };
  assert.equal('execution' in (write.model ?? {}), false);
  await p.press('Settings for vision-chat');
  assert.ok(p.has('Allow tool requests'));
  assert.match(p.text(), /Operator allowance for tool requests. Provider support is separate./u);
});

test('Models keeps only Chat and isolated Embeddings tabs while unsupported modalities stay hidden', async () => {
  const p = panel('models', {
    models: [
      registered('model/one/gpt-4o', true, {
        upstreamModelId: 'gpt-4o',
        modality: 'chat',
        supportedEndpoints: ['/v1/chat/completions'],
        classificationSource: 'provider',
      }),
      registered('model/one/embed', false, {
        upstreamModelId: 'text-embedding-3-small',
        modality: 'embeddings',
        supportedEndpoints: [],
        classificationSource: 'provider',
      }),
      // Legacy unsupported rows stay suppressed from primary menus.
      registered('model/one/dall-e-3', true, {
        upstreamModelId: 'dall-e-3',
        modality: 'image',
        supportedEndpoints: [],
        classificationSource: 'provider',
      }),
      registered('model/one/opaque-v1', false, {
        upstreamModelId: 'opaque-v1',
        modality: 'unknown',
        supportedEndpoints: [],
        classificationSource: 'unknown',
      }),
    ],
    discover: () => ({
      status: 200,
      body: {
        data: [
          {
            id: 'gpt-4o',
            modality: 'chat',
            supportedEndpoints: ['/v1/chat/completions'],
            classificationSource: 'provider',
          },
          { id: 'dall-e-3', chat: false, modality: 'image', classificationSource: 'provider' },
          { id: 'sora-2', chat: false, modality: 'video', classificationSource: 'provider' },
          { id: 'opaque-v1', chat: false, modality: 'unknown', classificationSource: 'unknown' },
        ],
      },
    }),
  });
  await settle();
  assert.match(p.text(), /1 activated · 1 chat-compatible/u);
  assert.deepEqual(p.names(), ['gpt-4o']);
  assert.ok(p.has('Chat (LLM) (1)'));
  assert.ok(p.has('Embeddings (1)'));
  for (const label of [
    'Image (1)',
    'Video (1)',
    'Audio (1)',
    'Rerank (1)',
    'Moderation (1)',
    'Unclassified (1)',
    'Show unclassified / other',
  ])
    assert.equal(p.has(label), false, label);
  assert.doesNotMatch(p.text(), /Not routable yet|Confirm|Unclassified/u);
  await p.press('Embeddings (1)');
  assert.deepEqual(p.names(), ['text-embedding-3-small']);
  assert.equal(p.has('opaque-v1 on'), false);
  assert.equal(p.has('dall-e-3 on'), false);
});

test('inventory count includes hidden rows for slots and limit errors while menu counts stay scoped', async () => {
  const p = panel('models', {
    limit: 2,
    models: [registered('visible-chat'), registered('hidden-embed', true, { modality: 'image' })],
  });
  await settle();
  assert.match(p.text(), /1 activated · 1 chat-compatible/u);
  assert.match(p.text(), /2 of 2 saved/u);
  await p.press('Add a model ID by hand');
  await p.type('Model ID at the provider', 'new-chat');
  await p.press('Turn on model');
  assert.match(p.text(), /409|limit|saved models/iu);
  assert.match(p.text(), /maximum 2|The limit is 2/u);
  p.controller.dispose();
});

test('Routing lists only chat candidates and preserves hidden legacy router references for cleanup', async () => {
  const p = panel('routing', {
    models: [
      registered('chat-1', true, { upstreamModelId: 'gpt-4o', modality: 'chat' }),
      registered('chat-2', true, { upstreamModelId: 'claude-3-7-sonnet', modality: 'chat' }),
      registered('img-1', true, { upstreamModelId: 'dall-e-3', modality: 'image' }),
      registered('vid-1', true, { upstreamModelId: 'sora-2', modality: 'video' }),
      registered('unk-1', true, { upstreamModelId: 'opaque-v1', modality: 'unknown' }),
    ],
    routers: [router('router/mixed', ['chat-1', 'img-1'])],
  });
  await settle();
  // Hidden legacy reference stays listed as missing until explicitly removed.
  assert.deepEqual(p.names(), ['gpt-4o', 'img-1']);
  assert.match(p.text(), /Hidden legacy model — unsupported, remove to clean up/u);
  assert.ok(p.has('Add claude-3-7-sonnet'));
  assert.equal(p.has('Add opaque-v1'), false);
  assert.equal(p.has('Add sora-2'), false);
  await p.press('Add all matching models');
  assert.deepEqual(p.names(), ['gpt-4o', 'img-1', 'claude-3-7-sonnet']);
  await p.press('Remove img-1 from this router');
  await p.press('Save');
  assert.deepEqual(candidatesOf(p.writes('router-models/save')[0]), ['chat-1', 'chat-2']);
});

test('shared metadata notice remains visible in EN and KO while strict chat hides unsupported confirmation flows', async () => {
  const pEn = panel('models', {
    sharedMetadata: 'missing',
    discover: () => ({
      status: 200,
      body: {
        data: [
          {
            id: 'vendor/img-declared',
            chat: false,
            modality: 'image',
            classificationSource: 'provider',
            supportedEndpoints: [],
          },
          {
            id: 'llava-next-video-7b',
            chat: false,
            modality: 'video',
            classificationSource: 'heuristic',
            supportedEndpoints: [],
          },
        ],
      },
    }),
  });
  await settle();
  assert.match(pEn.text(), /Shared model metadata is not active/u);
  assert.match(pEn.text(), /contracts\/sql\/self-service-model-metadata\.sql/u);
  assert.doesNotMatch(pEn.text(), /Image \(|Video \(|Confirm|Unclassified/u);
  await pEn.press('Add a model ID by hand');
  await pEn.type('Model ID at the provider', 'custom-private-model');
  assert.equal(pEn.labelled('Turn on model').disabled, false);
  await pEn.press('Turn on model');
  assert.equal(pEn.writes('registered-models/write').length, 1);
  assert.equal('allowUnclassified' in (pEn.writes('registered-models/write')[0] ?? {}), false);

  const pKo = panel('models', { locale: 'ko', sharedMetadata: 'unavailable' });
  await settle();
  assert.match(pKo.text(), /공유 모델 메타데이터 테이블이 활성화되지 않았습니다/u);
  await pKo.press('모델 ID 직접 추가');
  await pKo.type('공급자의 모델 ID', 'custom-ko-model');
  assert.equal(pKo.labelled('모델 켜기').disabled, false);
  await pKo.press('모델 켜기');
  assert.equal(pKo.writes('registered-models/write').length, 1);
  assert.equal('allowUnclassified' in (pKo.writes('registered-models/write')[0] ?? {}), false);
});

for (const locale of ['en', 'ko'] as const)
  test(`serialized panel explains retired accounts in ${locale} without discovery`, async () => {
    let requests = 0;
    const p = panel('models', {
      locale,
      eligibility: [{ accountId: 'one', eligible: false, reason: 'account_provider_retired' }],
      discover: () => {
        requests++;
        return { status: 400, body: { reason: 'account_provider_retired' } };
      },
    });
    await settle();
    await p.press(locale === 'ko' ? '세부 정보' : 'Details');
    assert.match(p.text(), locale === 'ko' ? /사용 불가 공급자/u : /Unavailable provider/u);
    assert.match(
      p.text(),
      locale === 'ko' ? /저장된 기록은 유지됩니다/u : /Saved records are preserved/u,
    );
    if (locale === 'ko')
      assert.doesNotMatch(p.text(), /Retired provider destination|Saved records are preserved/u);
    assert.equal(requests, 0);
  });

for (const locale of ['en', 'ko'] as const)
  test(`server-side model revision CAS conflict preserves draft edits and blocks overwrite in ${locale}`, async () => {
    const rev1 = '1'.repeat(64);
    const rev2 = '2'.repeat(64);
    const rev3 = '3'.repeat(64);
    let interceptedFirstSave = false;
    const p = panel('models', {
      locale,
      models: [registered('alpha', true, { revision: rev1 })],
      intercept: (path, body) => {
        if (path === 'registered-models/write' && body?.action === 'update') {
          if (!interceptedFirstSave) {
            interceptedFirstSave = true;
            // Simulate another administrator disabling alpha right between preflight GET and POST.
            const latest = registered('alpha', false, { revision: rev2 });
            p.state.models = [latest];
            return {
              status: 409,
              body: { error: 'conflict', reason: 'model_revision_conflict', current: latest },
            };
          }
          if (body.expectedRevision !== rev2) {
            return {
              status: 409,
              body: {
                error: 'conflict',
                reason: 'model_revision_conflict',
                current: p.state.models[0],
              },
            };
          }
          const saved = { ...p.state.models[0], ...(body.model as Json), revision: rev3 };
          p.state.models = [saved];
          return { status: 200, body: { id: 'alpha', revision: rev3 } };
        }
        return undefined;
      },
    });
    await settle();
    await p.press(locale === 'ko' ? 'alpha 설정' : 'Settings for alpha');
    await p.type(locale === 'ko' ? '표시 이름' : 'Display name', 'My Draft Name');
    await p.press(locale === 'ko' ? '설정 저장' : 'Save settings');

    // First write sent expectedRevision=rev1 without leaking revision inside model payload.
    const firstWrite = p.writes('registered-models/write')[0] as {
      action: string;
      expectedRevision?: string;
      model: Json;
    };
    assert.equal(firstWrite.action, 'update');
    assert.equal(firstWrite.expectedRevision, rev1);
    assert.equal(Object.hasOwn(firstWrite.model, 'revision'), false);

    // Concurrent disable was NOT overwritten, draft edit is preserved, Save is blocked, and conflict is surfaced.
    assert.equal(p.state.models[0]?.enabled, false);
    assert.equal(p.labelled(locale === 'ko' ? '표시 이름' : 'Display name').value, 'My Draft Name');
    assert.equal(p.labelled(locale === 'ko' ? '설정 저장' : 'Save settings').disabled, true);
    assert.match(p.text(), locale === 'ko' ? /다른 사용자가 변경함/u : /Changed by someone else/u);
    assert.match(p.text(), locale === 'ko' ? /활성화: 저장된 값 꺼짐/u : /Enabled: saved off/u);

    // Explicit review re-enables Save and submits with refreshed expectedRevision=rev2 while keeping enabled=false.
    await p.press(locale === 'ko' ? '내 값 유지' : 'Keep my values');
    assert.equal(p.labelled(locale === 'ko' ? '표시 이름' : 'Display name').value, 'My Draft Name');
    assert.equal(p.labelled(locale === 'ko' ? '설정 저장' : 'Save settings').disabled, false);
    await p.press(locale === 'ko' ? '설정 저장' : 'Save settings');

    const secondWrite = p.writes('registered-models/write')[1] as {
      action: string;
      expectedRevision?: string;
      model: Json;
    };
    assert.equal(secondWrite.expectedRevision, rev2);
    assert.equal(secondWrite.model.enabled, false);
    assert.equal(secondWrite.model.displayName, 'My Draft Name');
    assert.equal(p.state.models[0]?.enabled, false);
    assert.equal(p.state.models[0]?.displayName, 'My Draft Name');
    assert.match(p.text(), locale === 'ko' ? /모델 설정을 저장했습니다/u : /Model settings saved/u);
    p.controller.dispose();
  });

test('server-side 409 conflict with same-field edit and failed follow-up read still reconciles authoritative current state', async () => {
  const rev1 = 'a'.repeat(64);
  const rev2 = 'b'.repeat(64);
  let conflicted = false;
  const p = panel('models', {
    models: [registered('alpha', true, { maxOutputTokens: 4096, revision: rev1 })],
    intercept: (path, body) => {
      if (path === 'registered-models/write' && body?.action === 'update' && !conflicted) {
        conflicted = true;
        const latest = registered('alpha', true, { maxOutputTokens: 123, revision: rev2 });
        p.state.models = [latest];
        return {
          status: 409,
          body: { error: 'conflict', reason: 'model_revision_conflict', current: latest },
        };
      }
      if (conflicted && path === 'registered-models') {
        return { status: 503, body: {} };
      }
      return undefined;
    },
  });
  await settle();
  await p.press('Settings for alpha');
  await p.type('Most output tokens', '200');
  await p.press('Save settings');
  assert.equal(p.labelled('Most output tokens').value, '200');
  assert.equal(p.labelled('Save settings').disabled, true);
  assert.match(p.text(), /Most output tokens: saved 123, yours 200/u);
  await p.press('Discard edits');
  assert.equal(p.labelled('Most output tokens').value, '123');
  p.controller.dispose();
});

test('concurrent model removal between preflight GET and POST surfaces removal without recreating', async () => {
  const rev1 = 'c'.repeat(64);
  const p = panel('models', {
    models: [registered('alpha', true, { revision: rev1 })],
    intercept: (path, body) => {
      if (path === 'registered-models/write' && body?.action === 'update') {
        p.state.models = [];
        return { status: 404, body: { error: 'not_found' } };
      }
      return undefined;
    },
  });
  await settle();
  await p.press('Settings for alpha');
  await p.type('Display name', 'Removed Model Edit');
  await p.press('Save settings');
  assert.match(p.text(), /was removed/u);
  assert.equal(p.state.models.length, 0);
  p.controller.dispose();
});

for (const locale of ['en', 'ko'] as const)
  test(`refresh after a reverted external change drops stale conflict diff while preserving draft in ${locale}`, async () => {
    const rev1 = '1'.repeat(64);
    const rev2 = '2'.repeat(64);
    const rev3 = '3'.repeat(64);
    const rev4 = '4'.repeat(64);
    let conflicted = false;
    const p = panel('models', {
      locale,
      models: [registered('alpha', true, { revision: rev1 })],
      intercept: (path, body) => {
        if (path === 'registered-models/write' && body?.action === 'update') {
          if (!conflicted) {
            conflicted = true;
            const disabled = registered('alpha', false, { revision: rev2 });
            p.state.models = [disabled];
            return {
              status: 409,
              body: { error: 'conflict', reason: 'model_revision_conflict', current: disabled },
            };
          }
          assert.equal(body.expectedRevision, rev3);
          const saved = { ...p.state.models[0], ...(body.model as Json), revision: rev4 };
          p.state.models = [saved];
          return { status: 200, body: { id: 'alpha', revision: rev4 } };
        }
        return undefined;
      },
    });
    await settle();
    await p.press(locale === 'ko' ? 'alpha 설정' : 'Settings for alpha');
    await p.type(locale === 'ko' ? '표시 이름' : 'Display name', 'Keep Draft After Revert');
    await p.press(locale === 'ko' ? '설정 저장' : 'Save settings');

    // Initial 409 shows concurrent disable.
    assert.match(p.text(), locale === 'ko' ? /활성화: 저장된 값 꺼짐/u : /Enabled: saved off/u);

    // Another admin re-enables alpha back to enabled=true (rev3); user clicks Refresh.
    p.state.models = [registered('alpha', true, { revision: rev3 })];
    await p.press(locale === 'ko' ? '새로고침' : 'Refresh');

    // Row shows on, reverted off-warning is gone, draft edit stays intact, explicit review stays required.
    assert.match(p.text(), locale === 'ko' ? /활성화: 켜짐/u : /Activation: on/u);
    assert.doesNotMatch(
      p.text(),
      locale === 'ko' ? /활성화: 저장된 값 꺼짐/u : /Enabled: saved off/u,
    );
    assert.equal(
      p.labelled(locale === 'ko' ? '표시 이름' : 'Display name').value,
      'Keep Draft After Revert',
    );
    assert.equal(p.labelled(locale === 'ko' ? '설정 저장' : 'Save settings').disabled, true);
    assert.match(p.text(), locale === 'ko' ? /다른 사용자가 변경함/u : /Changed by someone else/u);

    // After explicit review, saving succeeds against rev3 with enabled=true and the preserved draft.
    await p.press(locale === 'ko' ? '내 값 유지' : 'Keep my values');
    await p.press(locale === 'ko' ? '설정 저장' : 'Save settings');
    assert.equal(p.state.models[0]?.enabled, true);
    assert.equal(p.state.models[0]?.displayName, 'Keep Draft After Revert');
    assert.match(p.text(), locale === 'ko' ? /모델 설정을 저장했습니다/u : /Model settings saved/u);
    p.controller.dispose();
  });

const healthy = (status: string, extra: Json = {}) => ({
  status,
  cooldownUntilMs: null,
  lastCheckedAtMs: 1_700_000_000_000,
  reasonCode: status === 'ok' ? 'http_200' : status === 'unverified' ? null : 'http_5xx',
  httpStatus: status === 'ok' ? 200 : status === 'unverified' ? null : 500,
  ...extra,
});

test('Models displays all seven health statuses, cooldown expiry, reset and chat opt-in without clearing health', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const statuses = [
      'ok',
      'not_found',
      'unauthorized',
      'rate_limited',
      'non_chat',
      'error',
      'unverified',
    ];
    const models = [
      ...statuses.map((status, index) =>
        registered(`health-${status}`, true, {
          upstreamModelId: `upstream-${status}`,
          revision: String(index + 1).padStart(64, 'a'),
          modality: 'chat',
          classificationSource: 'provider',
          health: healthy(status, {
            cooldownUntilMs: status === 'rate_limited' ? 1_767_225_600_000 : null,
            reasonCode:
              status === 'rate_limited'
                ? 'http_429'
                : status === 'ok'
                  ? 'http_200'
                  : status === 'unverified'
                    ? null
                    : 'http_5xx',
            httpStatus:
              status === 'rate_limited'
                ? 429
                : status === 'ok'
                  ? 200
                  : status === 'unverified'
                    ? null
                    : 500,
          }),
        }),
      ),
    ];
    let resetBody: Json | undefined;
    const p = panel('models', {
      locale,
      models,
      intercept: (path, body) => {
        if (path === 'registered-models/reset-health') {
          resetBody = body;
          p.state.models = p.state.models.map((model) =>
            model.id === body?.id
              ? {
                  ...model,
                  health: healthy('unverified', {
                    lastCheckedAtMs: 1_700_000_000_100,
                    reasonCode: 'manual_reset',
                  }),
                }
              : model,
          );
          return { status: 200, body: { id: body?.id, health: healthy('unverified') } };
        }
        return undefined;
      },
    });
    await settle();
    const text = p.text();
    if (locale === 'en') {
      for (const label of [
        'OK',
        'Not Found',
        'Unauthorized',
        'Rate Limited',
        'Non-Chat',
        'Error',
        'Unverified',
      ]) {
        assert.ok(text.includes(label), `missing health label ${label}`);
      }
      assert.match(text, /Cooldown until 2026-01-01 \d{2}:\d{2}/u);
    } else {
      for (const label of [
        '정상',
        '찾을 수 없음',
        '인증 실패',
        '요청 제한',
        '비채팅',
        '오류',
        '미검증',
      ]) {
        assert.ok(text.includes(label), `missing Korean health label ${label}`);
      }
      assert.match(text, /쿨다운 만료 2026-01-01/u);
    }
    const resetLabel = locale === 'ko' ? '쿨다운 초기화' : 'Reset cooldown';
    const firstResetRow = all(p.root)
      .filter((node) => node.tag === 'button' && node.textContent === resetLabel)
      .map((node) => node)[0];
    assert.ok(firstResetRow);
    await p.press(resetLabel);
    assert.equal(resetBody?.id, 'health-error');
    assert.equal(resetBody?.expectedRevision, 'a'.repeat(63) + '6');
    assert.equal(p.writes('registered-models/write').length, 0);
    assert.equal(p.writes('router-models/save').length, 0);

    assert.equal(p.writes('registered-models/reset-health').length, 1);
    assert.equal(p.has('Chat opt-in'), false);
    assert.equal(p.has(locale === 'ko' ? '미분류 (1)' : 'Unclassified (1)'), false);
    p.controller.dispose();
  }
});

test('Models distinguishes missing health storage from unverified and hides non-chat rows proactively', async () => {
  const p = panel('models', {
    healthStorage: 'missing',
    models: [
      registered('saved', true, {
        revision: 'a'.repeat(64),
        modality: 'chat',
        classificationSource: 'provider',
        health: healthy('unverified'),
      }),
    ],
    discover: () => ({
      status: 200,
      body: {
        data: [
          {
            id: 'declared-image',
            chat: false,
            modality: 'image',
            classificationSource: 'provider',
            supportedEndpoints: [],
          },
          {
            id: 'unknown-one',
            modality: 'unknown',
            classificationSource: 'unknown',
            supportedEndpoints: [],
          },
        ],
      },
    }),
  });
  await settle();
  assert.match(p.text(), /Model health storage is not active/u);
  assert.match(p.text(), /separate from an unverified model status/u);
  assert.equal(p.has('Unverified'), false);
  assert.equal(p.has('Image (1)'), false);
  assert.equal(p.has('Unclassified (1)'), false);
  assert.deepEqual(p.names(), ['saved']);
  await p.press('Add a model ID by hand');
  await p.type('Model ID at the provider', 'declared-image');
  assert.equal(p.labelled('Turn on model').disabled, false);
  await p.type('Model ID at the provider', 'brand-new-model');
  assert.equal(p.labelled('Turn on model').disabled, false);
  p.controller.dispose();
});

for (const locale of ['en', 'ko'] as const)
  test(`Models probe dialog defaults to Cancel, restores focus, disables double-submit, refreshes models and uses exact wire in ${locale}`, async () => {
    const release = held<Reply>();
    let probeCalls = 0;
    let probeBody: Json | undefined;
    const p = panel('models', {
      locale,
      models: [
        registered('alpha', true, {
          revision: 'b'.repeat(64),
          modality: 'chat',
          classificationSource: 'provider',
          health: healthy('unverified'),
        }),
      ],
      intercept: (path, body) => {
        if (path === 'registered-models/probe') {
          probeCalls++;
          probeBody = body;
          return release.promise.then((reply) => {
            if (reply.status !== 200) return reply;
            p.state.models = p.state.models.map((model) =>
              model.id === 'alpha' ? { ...model, health: healthy('ok') } : model,
            );
            return reply;
          });
        }
        return undefined;
      },
    });
    await settle();
    const modelsReadsBefore = p.calls.filter((call) => call.path === 'registered-models').length;
    const probe = p.labelled(locale === 'ko' ? '모델 상태 확인' : 'Check model health');
    probe.focus();
    await p.press(locale === 'ko' ? '모델 상태 확인' : 'Check model health');
    assert.ok(all(p.root).some((node) => (node.attributes.class ?? '').includes('mr-dialog')));
    assert.equal(p.doc.activeElement?.textContent, locale === 'ko' ? '취소' : 'Cancel');
    assert.match(p.text(), locale === 'ko' ? /1토큰 응답 제한/u : /max_tokens: 1/u);
    assert.equal(probeCalls, 0);
    await p.press(locale === 'ko' ? '취소' : 'Cancel');
    assert.equal(probeCalls, 0);
    assert.equal(
      p.doc.activeElement?.textContent,
      locale === 'ko' ? '모델 상태 확인' : 'Check model health',
    );
    assert.equal(
      all(p.root).some((node) => (node.attributes.class ?? '').includes('mr-dialog')),
      false,
    );

    await p.press(locale === 'ko' ? '모델 상태 확인' : 'Check model health');
    const confirmLabel = locale === 'ko' ? '확인 후 확인' : 'Confirm check';
    const confirm = p.labelled(confirmLabel);
    confirm.focus();
    confirm.fire('click');
    await settle();
    assert.equal(probeCalls, 1);
    assert.deepEqual(probeBody, {
      id: 'alpha',
      expectedRevision: 'b'.repeat(64),
      confirmBillingRisk: true,
    });
    const pendingButton = p.labelled(locale === 'ko' ? '확인 중…' : 'Checking…');
    assert.equal(pendingButton.disabled, true);
    pendingButton.fire('click');
    assert.equal(probeCalls, 1);

    release.release({
      status: 200,
      body: { id: 'alpha', health: healthy('ok'), outcome: { status: 'ok' } },
    });
    await settle();
    assert.equal(
      p.doc.activeElement?.textContent,
      locale === 'ko' ? '모델 상태 확인' : 'Check model health',
    );
    assert.equal(
      all(p.root).some((node) => (node.attributes.class ?? '').includes('mr-dialog')),
      false,
    );
    assert.ok(
      p.calls.filter((call) => call.path === 'registered-models').length > modelsReadsBefore,
    );
    assert.ok(
      p.text().includes(locale === 'ko' ? '상태 확인 완료: 정상' : 'Health check finished: OK'),
    );
    assert.equal(p.writes('registered-models/write').length, 0);
    p.controller.dispose();
  });

test('Routing removes generic purpose selection and keeps chat-only picker with tied priorities', async () => {
  const p = panel('routing', {
    models: [
      registered('chat-1', true, { upstreamModelId: 'gpt-4o', modality: 'chat', purpose: 'chat' }),
      registered('chat-2', true, {
        upstreamModelId: 'claude-3-7-sonnet',
        modality: 'chat',
        purpose: 'chat',
      }),
      registered('embed-1', true, {
        upstreamModelId: 'text-embedding-3-small',
        modality: 'embeddings',
        purpose: 'embeddings',
      }),
      registered('image-1', true, {
        upstreamModelId: 'dall-e-3',
        modality: 'image',
        purpose: 'image',
      }),
    ],
    routers: [
      router('router/a', ['chat-1'], {
        purpose: 'chat',
        candidates: [{ modelId: 'chat-1', priority: 0, weight: 1 }],
      }),
    ],
  });
  await settle();
  assert.equal(p.has('Router purpose'), false);
  assert.ok(p.has('Add claude-3-7-sonnet'));
  assert.equal(p.has('Add text-embedding-3-small'), false);
  assert.equal(p.has('Add dall-e-3'), false);
  assert.equal(p.has('Show unclassified / other'), false);
  assert.equal(p.has('Embeddings router'), false);
  assert.deepEqual(p.names(), ['gpt-4o']);
  await p.press('Add claude-3-7-sonnet');
  await p.press('Save');
  const saved = item(p.writes('router-models/save').at(-1), 'routers');
  assert.equal(saved.purpose, 'chat');
  assert.deepEqual(
    (saved.candidates as Json[]).map(({ modelId, priority }) => ({ modelId, priority })),
    [
      { modelId: 'chat-1', priority: 0 },
      { modelId: 'chat-2', priority: 1 },
    ],
  );
  p.controller.dispose();
});

test('Routing preserves hidden legacy references under CAS and allows explicit cleanup saves', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const p = panel('routing', {
      locale,
      models: [
        registered('chat-1', true, {
          upstreamModelId: 'gpt-4o',
          modality: 'chat',
          purpose: 'chat',
        }),
        registered('chat-2', true, {
          upstreamModelId: 'claude-3-7-sonnet',
          modality: 'chat',
          purpose: 'chat',
        }),
        registered('img-1', true, {
          upstreamModelId: 'dall-e-3',
          modality: 'image',
          purpose: 'image',
        }),
        registered('img-2', true, {
          upstreamModelId: 'flux-1',
          modality: 'image',
          purpose: 'image',
        }),
      ],
      routers: [
        router('router/legacy', ['chat-1', 'img-1', 'img-2'], {
          displayName: locale === 'ko' ? '기본' : 'Main',
          purpose: 'chat',
        }),
      ],
    });
    await settle();
    assert.ok(p.text().includes(locale === 'ko' ? '채팅 라우터' : 'Chat router'));
    assert.ok(p.text().includes(locale === 'ko' ? '라우터 켜짐' : 'Router on'));
    assert.deepEqual(p.names(), ['gpt-4o', 'img-1', 'img-2']);
    assert.match(p.text(), locale === 'ko' ? /숨겨진 레거시 모델/u : /Hidden legacy model/u);
    assert.doesNotMatch(p.text(), locale === 'ko' ? /삭제된 모델/u : /Model was removed/u);
    // Saving unchanged preserves hidden legacy candidates.
    await p.press(locale === 'ko' ? 'claude-3-7-sonnet 추가' : 'Add claude-3-7-sonnet');
    await p.press(locale === 'ko' ? '저장' : 'Save');
    const saved = item(p.writes('router-models/save').at(-1), 'routers');
    assert.equal(saved.purpose, 'chat');
    assert.deepEqual(candidatesOf(p.writes('router-models/save').at(-1)), [
      'chat-1',
      'img-1',
      'img-2',
      'chat-2',
    ]);
    // Explicit cleanup removes hidden references.
    const r = panel('routing', {
      locale,
      models: [],
      routers: [router('router/legacy', ['chat-1', 'img-1'])],
    });
    await settle();
    await r.press(locale === 'ko' ? '이 라우터에서 img-1 제거' : 'Remove img-1 from this router');
    await r.press(locale === 'ko' ? '저장' : 'Save');
    assert.deepEqual(candidatesOf(r.writes('router-models/save').at(-1)), ['chat-1']);
    p.controller.dispose();
    r.controller.dispose();
  }
});

test('Routing hides generic purpose labels and keeps Korean chat labels clean', async () => {
  const p = panel('routing', {
    locale: 'ko',
    models: [
      registered('chat-1', true, {
        upstreamModelId: 'gpt-4o',
        modality: 'chat',
        classificationSource: 'provider',
        purpose: 'chat',
      }),
    ],
    routers: [router('router/a', ['chat-1'], { purpose: 'embeddings' })],
  });
  await settle();
  assert.ok(!p.text().includes('임베딩 라우터'));
  assert.equal(p.has('라우터 용도'), false);
  assert.equal(
    all(p.root).some((node) => node.tag === 'option' && node.textContent === '임베딩'),
    false,
  );
  assert.equal(p.has('Chat router'), false);
  p.controller.dispose();
});

for (const locale of ['en', 'ko'] as const)
  test(`Models disables probe for disabled chat and non-chat rows with localized explanations in ${locale}`, async () => {
    const p = panel('models', {
      locale,
      models: [
        registered('disabled-chat', false, {
          upstreamModelId: 'gpt-4o-disabled',
          revision: '1'.repeat(64),
          modality: 'chat',
          classificationSource: 'provider',
          health: healthy('unverified'),
        }),
        registered('enabled-chat', true, {
          upstreamModelId: 'gpt-4o-enabled',
          revision: '2'.repeat(64),
          modality: 'chat',
          classificationSource: 'provider',
          health: healthy('unverified'),
        }),
        registered('declared-image', true, {
          upstreamModelId: 'dall-e-3',
          revision: '3'.repeat(64),
          modality: 'image',
          classificationSource: 'provider',
          health: healthy('unverified'),
        }),
      ],
    });
    await settle();
    const probeText = locale === 'ko' ? '모델 상태 확인' : 'Check model health';
    const probeFor = (upstream: string) =>
      all(p.root).find(
        (node) =>
          node.tag === 'button' &&
          node.textContent === probeText &&
          (node.attributes.title ?? '').includes(upstream),
      );
    const disabledProbe = probeFor('gpt-4o-disabled');
    assert.ok(disabledProbe);
    assert.equal(disabledProbe.disabled, true);
    assert.match(
      disabledProbe.attributes.title ?? '',
      locale === 'ko' ? /먼저 이 모델을 활성화하세요/u : /Turn this model on first/u,
    );
    const enabledProbe = probeFor('gpt-4o-enabled');
    assert.ok(enabledProbe);
    assert.equal(enabledProbe.disabled, false);
    assert.equal(probeFor('dall-e-3'), undefined);
    assert.equal(p.has(locale === 'ko' ? '이미지 (1)' : 'Image (1)'), false);
    p.controller.dispose();
  });

test('Models reviewed evidence shows capability, source and expiry with explicit preview then confirmed import or clear', async (t) => {
  let now = Date.UTC(2026, 11, 12);
  t.mock.method(Date, 'now', () => now);
  for (const locale of ['en', 'ko'] as const) {
    const writes: Json[] = [];
    const p = panel('models', {
      locale,
      models: [registered('alpha')],
      intercept: (path, body) => {
        if (path === 'registered-models/evidence')
          return {
            status: 200,
            body: {
              etag: 'evidence-etag-1',
              availability: { prices: 'available', benchmarks: 'available' },
              price: {
                sourceId: 'reviewed-source',
                expiresAtMs: Date.UTC(2026, 11, 12, 1),
              },
              benchmarks: [{ task: 'chat', tier: 'high', status: 'current' }],
            },
          };
        if (path === 'registered-models/evidence/write') {
          writes.push(body ?? {});
          return {
            status: 200,
            body: {
              dryRun: body?.dryRun === true,
              price:
                body?.action === 'import'
                  ? {
                      sourceId: 'preview-source',
                      inputRate: '1',
                      outputRate: '2',
                      expiresAtMs: now + 3_600_000,
                    }
                  : null,
              benchmarks: body?.action === 'import' ? [{ task: 'chat', tier: 'mid' }] : [],
            },
          };
        }
        return undefined;
      },
    });
    await settle();
    await p.press(locale === 'en' ? 'Settings for alpha' : 'alpha 설정');
    await settle();
    assert.ok(
      p
        .text()
        .includes(locale === 'en' ? 'Reviewed rates and benchmarks' : '검토된 요금 및 벤치마크'),
    );
    assert.match(p.text(), /reviewed-source/u);
    assert.match(p.text(), /2026/u);
    await p.press(locale === 'en' ? 'Preview import' : '가져오기 미리보기');
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.dryRun, true);
    assert.equal(writes[0]?.action, 'import');
    assert.equal(writes[0]?.reviewed, true);
    const benchmarks = writes[0]?.benchmarks;
    assert.ok(Array.isArray(benchmarks));
    assert.equal(benchmarks[0]?.task, 'chat');
    now += 23;
    await p.press(locale === 'en' ? 'Confirm import' : '가져오기');
    assert.deepEqual(writes[1], { ...writes[0], dryRun: false });
    assert.equal(writes.length, 2);
    await settle();
    await p.press(locale === 'en' ? 'Preview clear' : '삭제 미리보기');
    assert.equal(writes.length, 3);
    assert.equal(writes[2]?.dryRun, true);
    assert.equal(writes[2]?.action, 'clear');
    assert.deepEqual(writes[2]?.tasks, ['chat', 'code', 'vision', 'reasoning']);
    assert.ok(p.text().includes(locale === 'en' ? 'No price' : '요금 없음'));
    await p.press(locale === 'en' ? 'Confirm clear' : '삭제');
    assert.equal(writes.length, 4);
    assert.equal(writes[3]?.dryRun, false);
    assert.deepEqual(writes[3], { ...writes[2], dryRun: false });
    const preview = locale === 'en' ? 'Preview import' : '가져오기 미리보기';
    const confirm = locale === 'en' ? 'Confirm import' : '가져오기';
    await p.press(preview);
    now += 3_600_000;
    await p.press(confirm);
    assert.equal(writes.length, 5);
    assert.equal(p.has(confirm), false);
    await p.press(preview);
    assert.ok(p.text().includes(locale === 'en' ? 'Proposed evidence' : '변경 예정 근거'));
    assert.match(p.text(), /preview-source · 1\/2 USD\/M .* UTC · chat=mid/u);
    await p.press(confirm);
    assert.deepEqual(writes[6], { ...writes[5], dryRun: false });
    p.controller.dispose();
  }
});

test('Routing exposes collapsible Jev signals, explicit same-priority tie control and singleton explanation without auto-renumbering', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const p = panel('routing', {
      locale,
      models: [registered('alpha'), registered('beta')],
      routers: [
        router('router/jev', ['alpha', 'beta'], {
          strategy: 'jev',
          candidates: [
            { modelId: 'alpha', priority: 0, weight: 1 },
            { modelId: 'beta', priority: 0, weight: 1 },
          ],
        }),
      ],
      intercept: (path) =>
        path === 'routing/traces'
          ? {
              status: 200,
              body: {
                object: 'list',
                scope: 'self',
                coverage: 'process-local',
                data: [
                  {
                    requestId: 'r1',
                    jev: {
                      outcome: 'selected',
                      selection: { version: 2, coverage: 'process-local', rows: [] },
                    },
                  },
                ],
              },
            }
          : undefined,
    });
    await settle();
    const text = p.text();
    assert.ok(text.includes(locale === 'en' ? 'Signals sent to Jev' : 'Jev에 전달한 신호'));
    assert.match(
      text,
      locale === 'en'
        ? /Saved priorities are never renumbered automatically/u
        : /저장된 우선순위는 자동으로 다시 번호가 매겨지지 않으며/u,
    );
    const sameLabel =
      locale === 'en' ? 'Same priority as previous for beta' : 'beta: 이전 대상과 같은 우선순위';
    assert.equal(Reflect.get(p.labelled(sameLabel), 'checked'), true);
    await p.check(sameLabel, false);
    assert.equal(Reflect.get(p.labelled(sameLabel), 'checked'), false);
    await p.press(locale === 'en' ? 'Save' : '저장');
    const changed = item(p.writes('router-models/save').at(-1), 'routers');
    assert.deepEqual(
      (changed.candidates as Json[]).map((entry) => [entry.modelId, entry.priority]),
      [
        ['alpha', 0],
        ['beta', 1],
      ],
    );
    await p.check(sameLabel, true);
    assert.equal(Reflect.get(p.labelled(sameLabel), 'checked'), true);
    await p.press(locale === 'en' ? 'Save' : '저장');
    const tied = item(p.writes('router-models/save').at(-1), 'routers');
    assert.deepEqual(
      (tied.candidates as Json[]).map((entry) => [entry.modelId, entry.priority]),
      [
        ['alpha', 0],
        ['beta', 0],
      ],
    );
    await p.press(locale === 'en' ? 'Signals sent to Jev' : 'Jev에 전달한 신호');
    assert.match(p.text(), /process-local/u);
    assert.match(p.text(), /r1/u);
    p.controller.dispose();
  }
});

test('Models evidence confirmation is bound to the preview ETag and current inputs and is blocked after edits or stale ETag', async () => {
  let etag = 'evidence-etag-1';
  let staleConfirm = false;
  const writes: Json[] = [];
  const p = panel('models', {
    models: [registered('alpha')],
    intercept: (path, body) => {
      if (path === 'registered-models/evidence')
        return {
          status: 200,
          body: {
            etag,
            availability: { prices: 'available', benchmarks: 'available' },
            price: { sourceId: 'reviewed-source', expiresAtMs: Date.UTC(2026, 11, 12, 1) },
            benchmarks: [],
          },
        };
      if (path === 'registered-models/evidence/write') {
        writes.push(body ?? {});
        if (body?.dryRun !== true && (staleConfirm || body?.expectedEtag !== etag))
          return { status: 409, body: { reason: 'jev_evidence_conflict' } };
        return { status: 200, body: { dryRun: body?.dryRun === true } };
      }
      return undefined;
    },
  });
  await settle();
  await p.press('Settings for alpha');
  await settle();
  await p.press('Preview import');
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.expectedEtag, 'evidence-etag-1');
  assert.ok(p.has('Confirm import'));
  await p.type('Source', 'changed-source');
  assert.equal(p.has('Confirm import'), false);
  assert.equal(writes.length, 1);

  await p.press('Preview import');
  assert.equal(writes.length, 2);
  assert.equal(writes[1]?.expectedEtag, 'evidence-etag-1');
  await p.press('Confirm import');
  assert.equal(writes.length, 3);
  assert.equal(writes[2]?.expectedEtag, 'evidence-etag-1');
  assert.equal(writes[2]?.dryRun, false);
  assert.equal(writes[2]?.price && (writes[2].price as Json).sourceId, 'changed-source');

  // A stale confirmation against a changed server ETag fails and requires a fresh preview.
  await settle();
  await p.press('Preview import');
  const previewCount = writes.length;
  staleConfirm = true;
  etag = 'evidence-etag-2';
  await p.press('Confirm import');
  assert.equal(writes.length, previewCount + 1);
  assert.equal(writes.at(-1)?.expectedEtag, 'evidence-etag-1');
  assert.equal(p.has('Confirm import'), false);
  staleConfirm = false;
  await settle();
  await p.press('Preview import');
  assert.equal(writes.at(-1)?.expectedEtag, 'evidence-etag-2');
  await p.press('Confirm import');
  assert.equal(writes.at(-1)?.dryRun, false);
  assert.equal(writes.at(-1)?.expectedEtag, 'evidence-etag-2');
  p.controller.dispose();
});
