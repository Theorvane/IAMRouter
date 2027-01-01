import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build as esbuild } from 'esbuild';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import {
  type DashboardEnv,
  type DashboardResponse,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import {
  DEFAULT_ALERT_THRESHOLD_PERCENT,
  draftFromGuardrailScope,
  emptyGuardrailDraft,
  evaluateGuardrailLists,
  mountRoutingGuardrailsPanel,
  normalizeGuardrailScope,
  ROUTING_GUARDRAILS_COPY,
  ROUTING_GUARDRAILS_PATH,
  ROUTING_GUARDRAILS_SCOPE_KINDS,
  type RoutingGuardrailsDraft,
  type RoutingGuardrailsEnv,
  type RoutingGuardrailsErrorCode,
  type RoutingGuardrailsRequestInit,
  type RoutingGuardrailsScope,
  type RoutingGuardrailsScopeKind,
  UNVERIFIED_PROVIDER_KINDS,
  utcGuardrailWindows,
  validateGuardrailDraft,
} from '../src/management/routing-guardrails.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

interface ResponseLike {
  readonly status: number;
  readonly ok: boolean;
  json(): Promise<unknown>;
}

interface RequestCall {
  readonly path: string;
  readonly init: RoutingGuardrailsRequestInit | undefined;
}

const flush = async (turns = 12) => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
};

function fakeI18n() {
  let locale: 'en' | 'ko' = 'en';
  const listeners = new Set<(next: 'en' | 'ko') => void>();
  return {
    getLocale: () => locale,
    setLocale(next: 'en' | 'ko') {
      locale = next;
      for (const listener of listeners) listener(next);
    },
    t(_key: string, fallback: string, _vars?: Record<string, string | number>) {
      return fallback;
    },
    translateDynamic(_key: string, fallback: string) {
      return fallback;
    },
    subscribe(listener: (next: 'en' | 'ko') => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function response(status: number, body?: unknown): ResponseLike {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function brokenJson(status = 200): ResponseLike {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => {
      throw new Error('malformed json');
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function textOf(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((child): child is string => typeof child === 'string'),
    ])
    .join(' ');
}

type FakeControl = FakeNode & { checked?: boolean };

function control(root: FakeNode, name: string): FakeControl {
  const node = all(root).find((candidate) => candidate.attributes.name === name);
  assert.ok(node, `missing control ${name}`);
  return node as FakeControl;
}

function maybeControl(root: FakeNode, name: string): FakeControl | undefined {
  return all(root).find((candidate) => candidate.attributes.name === name) as
    | FakeControl
    | undefined;
}

function button(root: FakeNode, name: string): FakeNode {
  const node = all(root).find(
    (candidate) => candidate.tag === 'button' && candidate.attributes.name === name,
  );
  assert.ok(node, `missing button ${name}`);
  return node;
}

function maybeButton(root: FakeNode, name: string): FakeNode | undefined {
  return all(root).find(
    (candidate) => candidate.tag === 'button' && candidate.attributes.name === name,
  );
}

function section(root: FakeNode): FakeNode {
  const first = root.children.find((child): child is FakeNode => typeof child !== 'string');
  assert.ok(first, 'panel section is missing');
  return first;
}

function stateOf(root: FakeNode): string {
  return section(root).attributes['data-state'] ?? '';
}

function baseScope(overrides: Record<string, unknown> = {}): RoutingGuardrailsScope {
  return {
    scopeKind: 'org',
    scopeId: 'acme',
    version: 3,
    generation: 7,
    ...overrides,
  } as RoutingGuardrailsScope;
}

function makePanel(
  handler: (call: RequestCall, index: number) => ResponseLike | Promise<ResponseLike>,
  options: {
    readonly root?: FakeNode;
    readonly routingRead?: boolean;
    readonly routingWrite?: boolean;
    readonly locale?: 'en' | 'ko';
    readonly now?: number;
  } = {},
) {
  const root = options.root ?? new FakeNode('div');
  const calls: RequestCall[] = [];
  const request = async (path: string, init?: RoutingGuardrailsRequestInit) => {
    const call = { path, init };
    calls.push(call);
    return handler(call, calls.length);
  };
  const env = {
    root,
    document: { createElement: (tag: string) => new FakeNode(tag) },
    request,
    permissions: {
      routingRead: options.routingRead ?? true,
      routingWrite: options.routingWrite ?? true,
    },
    locale: options.locale ?? 'en',
    now: () => options.now ?? Date.UTC(2026, 11, 31, 23, 30, 0),
  } as unknown as RoutingGuardrailsEnv;
  const controller = mountRoutingGuardrailsPanel(env);
  return { root, controller, calls };
}

function writeBody(call: RequestCall | undefined): Record<string, unknown> {
  assert.ok(call?.init, 'expected a request call');
  assert.equal(call.init.method, 'PUT');
  assert.ok(call.init.body && typeof call.init.body === 'object');
  return call.init.body as Record<string, unknown>;
}

test('EN/KO copy has exact key parity, distinct translations, required title and six-provider ZDR warning', () => {
  const en = ROUTING_GUARDRAILS_COPY.en as Record<string, string>;
  const ko = ROUTING_GUARDRAILS_COPY.ko as Record<string, string>;
  const enKeys = Object.keys(en).sort();
  const koKeys = Object.keys(ko).sort();
  assert.deepEqual(koKeys, enKeys, 'EN and KO keys must match exactly');
  assert.ok(enKeys.length >= 60, 'panel copy should cover every state and field');

  const placeholders = (value: string) =>
    [...new Set([...value.matchAll(/\{\{(\w+)\}\}/gu)].map((match) => match[1] ?? ''))].sort();

  for (const key of enKeys) {
    const enValue = en[key] ?? '';
    const koValue = ko[key] ?? '';
    assert.equal(typeof enValue, 'string', `en.${key} must be a string`);
    assert.equal(typeof koValue, 'string', `ko.${key} must be a string`);
    assert.ok(enValue.trim().length > 0, `en.${key} must not be empty`);
    assert.ok(koValue.trim().length > 0, `ko.${key} must not be empty`);
    assert.notEqual(enValue, koValue, `ko.${key} must not leave English copy untranslated`);
    assert.match(koValue, /[\uac00-\ud7a3]/u, `ko.${key} must contain Korean text`);
    assert.deepEqual(
      placeholders(koValue),
      placeholders(enValue),
      `placeholders for ${key} must match`,
    );
  }

  assert.equal(en.title, 'Routing guardrails');
  assert.equal(ko.title, '라우팅 보호 규칙');
  assert.equal(DEFAULT_ALERT_THRESHOLD_PERCENT, 80);
  assert.deepEqual(
    [...ROUTING_GUARDRAILS_SCOPE_KINDS],
    ['org', 'principal', 'key', 'router', 'provider_account'],
  );
  assert.deepEqual(
    [...UNVERIFIED_PROVIDER_KINDS],
    ['nvidia', 'ollama', 'zhipu', 'groq', 'google', 'mistral'],
  );
  for (const provider of UNVERIFIED_PROVIDER_KINDS) {
    assert.ok(en.zdrWarning?.includes(provider), `EN ZDR warning must name ${provider}`);
    assert.ok(ko.zdrWarning?.includes(provider), `KO ZDR warning must name ${provider}`);
  }
  assert.match(en.zdrWarning ?? '', /unverified/iu);
  assert.match(ko.zdrWarning ?? '', /미검증/u);
  assert.match(en.alertThreshold ?? '', /80/u);
  assert.match(ko.alertThreshold ?? '', /80/u);
  assert.match(en.unconfirmed ?? '', /could not be confirmed/iu);
  assert.match(ko.unconfirmed ?? '', /확인할 수 없습니다/u);
  assert.doesNotMatch(en.unavailable ?? '', /Nothing was/iu);
  assert.doesNotMatch(en.invalidResponse ?? '', /Nothing was/iu);
  assert.doesNotMatch(en.serverInvalid ?? '', /Nothing was/iu);
  assert.doesNotMatch(ko.unavailable ?? '', /변경된 내용이 없습니다|저장된 내용이 없습니다/u);
  assert.notEqual(en.listAllowConfigured, en.listDenyConfigured);
  assert.match(en.listAllowConfigured ?? '', /denies all/iu);
  assert.match(en.listDenyConfigured ?? '', /denies nothing/iu);
  assert.doesNotMatch(en.listDenyConfigured ?? '', /denies all/iu);
  assert.match(ko.listAllowConfigured ?? '', /모두 거부/u);
  assert.match(ko.listDenyConfigured ?? '', /아무것도 거부하지/u);
  assert.notEqual(ko.listAllowConfigured, ko.listDenyConfigured);
});

test('locale switching preserves draft and state without leaking stale copy', async () => {
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] });
    }
    return response(200, {
      scope: baseScope({
        version: 4,
        generation: 8,
        allowedProviders: ['nvidia', 'groq'],
        requireZdr: true,
      }),
    });
  });
  await flush();
  assert.equal(panel.controller.getState(), 'ready');
  assert.equal(stateOf(panel.root), 'ready');
  assert.ok(textOf(panel.root).includes('Routing guardrails'));

  control(panel.root, 'allowedProviders').value = 'nvidia\ngroq';
  control(panel.root, 'requireZdr').checked = true;
  panel.controller.setLocale('ko');
  assert.equal(panel.calls.length, 1, 'locale switch must not reload server data');
  assert.equal(stateOf(panel.root), 'ready');
  assert.equal(control(panel.root, 'allowedProviders').value, 'nvidia\ngroq');
  assert.equal(control(panel.root, 'requireZdr').checked, true);
  assert.ok(textOf(panel.root).includes('라우팅 보호 규칙'));
  assert.ok(!textOf(panel.root).includes('Routing guardrails'));

  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.controller.getState(), 'ready');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.ko.saved));
  assert.ok(!textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(panel.root, 'allowedProviders').value, 'nvidia\ngroq');
  assert.equal(control(panel.root, 'requireZdr').checked, true);

  panel.controller.setLocale('en');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.ok(!textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.ko.saved));
  panel.controller.dispose();
});

test('malicious strings stay inert and server errors never echo untrusted input', async () => {
  const imagePayload = '<img src=x onerror="alert(1)">';
  const scriptPayload = '<script>alert("x")</script>';
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, {
        scopes: [
          baseScope({
            scopeId: 'acme',
            allowedProviders: [imagePayload],
            deniedModels: [scriptPayload],
          }),
        ],
      });
    }
    return response(400, { error: imagePayload, scope: baseScope({ version: 99 }) });
  });
  await flush();

  assert.equal(panel.controller.getState(), 'ready');
  assert.equal(control(panel.root, 'allowedProviders').value, imagePayload);
  assert.equal(control(panel.root, 'deniedModels').value, scriptPayload);
  assert.ok(all(panel.root).every((node) => node.tag !== 'img' && node.tag !== 'script'));
  for (const node of all(panel.root)) {
    assert.ok(
      Object.keys(node.attributes).every((name) => !/^on/iu.test(name)),
      'no inline event attributes are allowed',
    );
  }
  assert.ok(!textOf(panel.root).includes(imagePayload));

  button(panel.root, 'save').click();
  await flush();
  assert.equal(stateOf(panel.root), 'invalid');
  const body = writeBody(panel.calls[1]);
  assert.deepEqual(body.allowedProviders, [imagePayload]);
  assert.deepEqual(body.deniedModels, [scriptPayload]);
  assert.ok(!textOf(panel.root).includes(imagePayload));
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.serverInvalid));
  assert.ok(all(panel.root).every((node) => node.tag !== 'img' && node.tag !== 'script'));

  const empty = makePanel((call) => {
    if (call.init?.method === 'GET') return response(200, { scopes: [] });
    return response(200, { scope: baseScope({ version: 1, generation: 1 }) });
  });
  await flush();
  control(empty.root, 'scopeId').value = imagePayload;
  button(empty.root, 'save').click();
  await flush();
  assert.equal(stateOf(empty.root), 'invalid');
  assert.equal(empty.calls.length, 1, 'invalid client input must not send a save');
  assert.ok(textOf(empty.root).includes(ROUTING_GUARDRAILS_COPY.en.errorInvalidScopeId));
  assert.ok(!textOf(empty.root).includes(imagePayload));
  assert.ok(all(empty.root).every((node) => node.tag !== 'img' && node.tag !== 'script'));
  panel.controller.dispose();
  empty.controller.dispose();
});

test('allow and deny lists preserve omitted, null and empty distinctions and deny precedence wins', async () => {
  const pureOmitted = validateGuardrailDraft(
    draftFromGuardrailScope({
      scopeKind: 'key',
      scopeId: 'k1',
      version: 1,
      generation: 1,
    }),
  );
  assert.equal(pureOmitted.ok, true);
  assert.ok(pureOmitted.write);
  for (const key of [
    'allowedProviders',
    'deniedProviders',
    'allowedModels',
    'deniedModels',
    'allowedRegions',
    'deniedRegions',
    'dailyUsdMicros',
    'monthlyUsdMicros',
    'dailyTokens',
    'monthlyTokens',
    'requestsPerMinute',
    'requestsPerDay',
    'alertThresholdPercent',
  ]) {
    assert.ok(!Object.hasOwn(pureOmitted.write, key), `${key} must stay omitted`);
  }

  const mixed = draftFromGuardrailScope({
    scopeKind: 'key',
    scopeId: 'k1',
    version: 1,
    generation: 1,
    allowedProviders: null,
    allowedModels: [],
    allowedRegions: [' us-east-1 ', 'us-east-1', 'eu-west-1'],
  });
  mixed.deniedProviders = { mode: 'list', text: '', base: 'null' };
  const mixedResult = validateGuardrailDraft(mixed);
  assert.equal(mixedResult.ok, true);
  assert.ok(mixedResult.write);
  assert.equal(mixedResult.write.allowedProviders, null);
  assert.deepEqual(mixedResult.write.allowedModels, []);
  assert.deepEqual(mixedResult.write.allowedRegions, ['us-east-1', 'eu-west-1']);
  assert.deepEqual(mixedResult.write.deniedProviders, []);

  const allowAndDeny = {
    allowedProviders: ['groq', 'google'],
    deniedProviders: ['groq'],
    allowedModels: null,
    deniedModels: [],
    allowedRegions: null,
    deniedRegions: null,
  };
  assert.equal(
    evaluateGuardrailLists(allowAndDeny, {
      providerKind: 'groq',
      modelId: 'llama',
      region: 'us',
    }),
    'deny',
    'deny must beat allow on the same entry',
  );
  assert.equal(
    evaluateGuardrailLists(allowAndDeny, {
      providerKind: 'google',
      modelId: 'gemini',
      region: 'us',
    }),
    'allow',
  );
  assert.equal(
    evaluateGuardrailLists(
      { ...allowAndDeny, allowedModels: [] },
      {
        providerKind: 'google',
        modelId: 'gemini',
        region: 'us',
      },
    ),
    'deny',
    'an empty configured allowlist denies all',
  );
  assert.equal(
    evaluateGuardrailLists(
      { ...allowAndDeny, deniedProviders: null },
      {
        providerKind: 'google',
        modelId: 'gemini',
        region: 'us',
      },
    ),
    'allow',
  );

  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, {
        scopes: [
          {
            scopeKind: 'key',
            scopeId: 'k1',
            version: 2,
            generation: 4,
            deniedProviders: null,
            allowedModels: [],
            allowedRegions: [],
            deniedRegions: null,
          },
        ],
      });
    }
    return response(200, {
      scope: {
        scopeKind: 'key',
        scopeId: 'k1',
        version: 3,
        generation: 5,
        deniedProviders: null,
        allowedModels: [],
        allowedRegions: [],
        deniedRegions: null,
      },
    });
  });
  await flush();
  assert.equal(control(panel.root, 'allowedProvidersConfigured').checked, false);
  assert.equal(control(panel.root, 'deniedProvidersConfigured').checked, false);
  assert.equal(control(panel.root, 'allowedModelsConfigured').checked, true);
  assert.equal(control(panel.root, 'allowedRegionsConfigured').checked, true);
  assert.equal(control(panel.root, 'allowedProviders').disabled, true);
  assert.equal(control(panel.root, 'deniedProviders').disabled, true);
  assert.equal(control(panel.root, 'allowedModels').disabled, false);
  assert.equal(control(panel.root, 'allowedRegions').disabled, false);
  button(panel.root, 'save').click();
  await flush();
  const body = writeBody(panel.calls[1]);
  assert.ok(!Object.hasOwn(body, 'allowedProviders'));
  assert.equal(body.deniedProviders, null);
  assert.deepEqual(body.allowedModels, []);
  assert.deepEqual(body.allowedRegions, []);
  assert.equal(body.deniedRegions, null);
  assert.ok(!Object.hasOwn(body, 'dailyUsdMicros'));
  assert.ok(!Object.hasOwn(body, 'monthlyUsdMicros'));
  assert.deepEqual(body.expected, { version: 2, generation: 4 });
  panel.controller.dispose();
});

test('allow and deny list labels, inactive textarea disabling and PUT bodies are accurate in EN and KO', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const copy = ROUTING_GUARDRAILS_COPY[locale];
    const panel = makePanel(
      (call) => {
        if (call.init?.method === 'GET') {
          return response(200, {
            scopes: [baseScope({ scopeKind: 'key', scopeId: 'k1', version: 2, generation: 4 })],
          });
        }
        return response(200, {
          scope: baseScope({
            scopeKind: 'key',
            scopeId: 'k1',
            version: 3,
            generation: 5,
            allowedProviders: ['groq'],
            deniedProviders: [],
            deniedModels: [],
          }),
        });
      },
      { locale },
    );
    await flush();
    assert.equal(stateOf(panel.root), 'ready');
    for (const field of [
      'allowedProviders',
      'deniedProviders',
      'allowedModels',
      'deniedModels',
      'allowedRegions',
      'deniedRegions',
    ]) {
      assert.equal(control(panel.root, field).disabled, true, `${locale} ${field} starts inactive`);
      assert.equal(
        control(panel.root, `${field}Configured`).checked,
        false,
        `${locale} ${field} starts unchecked`,
      );
    }
    assert.equal(
      control(panel.root, 'allowedProvidersConfigured').attributes['aria-label'],
      `${copy.allowedProviders} - ${copy.listAllowConfigured}`,
    );
    assert.equal(
      control(panel.root, 'deniedProvidersConfigured').attributes['aria-label'],
      `${copy.deniedProviders} - ${copy.listDenyConfigured}`,
    );
    assert.equal(
      control(panel.root, 'deniedModelsConfigured').attributes['aria-label'],
      `${copy.deniedModels} - ${copy.listDenyConfigured}`,
    );
    assert.ok(textOf(panel.root).includes(copy.listAllowConfigured));
    assert.ok(textOf(panel.root).includes(copy.listDenyConfigured));
    const allowWord = locale === 'en' ? 'denies all' : '모두 거부';
    const denyWord = locale === 'en' ? 'denies nothing' : '아무것도 거부하지';
    assert.ok(copy.listAllowConfigured.includes(allowWord));
    assert.ok(copy.listDenyConfigured.includes(denyWord));
    assert.ok(!copy.listDenyConfigured.includes(allowWord));
    assert.ok(copy.denyPrecedence.includes(allowWord));
    assert.ok(copy.denyPrecedence.includes(denyWord));

    const allowConfigured = control(panel.root, 'allowedProvidersConfigured');
    allowConfigured.checked = true;
    allowConfigured.fire('change');
    assert.equal(control(panel.root, 'allowedProviders').disabled, false);
    control(panel.root, 'allowedProviders').value = 'groq';
    const denyConfigured = control(panel.root, 'deniedProvidersConfigured');
    denyConfigured.checked = true;
    denyConfigured.fire('change');
    assert.equal(control(panel.root, 'deniedProviders').disabled, false);
    control(panel.root, 'deniedProviders').value = '';
    control(panel.root, 'allowedModels').value = 'ignored-entry';

    button(panel.root, 'save').click();
    await flush();
    assert.equal(panel.calls.length, 2);
    const body = writeBody(panel.calls[1]);
    assert.deepEqual(body.allowedProviders, ['groq']);
    assert.deepEqual(body.deniedProviders, []);
    assert.ok(!Object.hasOwn(body, 'allowedModels'));
    assert.equal(stateOf(panel.root), 'ready');
    assert.ok(textOf(panel.root).includes(copy.saved));
    assert.equal(
      control(panel.root, 'deniedProvidersConfigured').attributes['aria-label'],
      `${copy.deniedProviders} - ${copy.listDenyConfigured}`,
    );
    panel.controller.dispose();
  }
});

test('client validation matches Lane A safe integers, no invented monetary defaults and fixed error codes', () => {
  const draft = emptyGuardrailDraft();
  assert.equal(draft.expected, null);
  assert.equal(draft.requireZdr, false);
  assert.equal(draft.sessionAffinityEnabled, false);
  draft.scopeId = 'acme';
  const emptyCaps = validateGuardrailDraft(draft);
  assert.equal(emptyCaps.ok, true);
  assert.ok(emptyCaps.write);
  assert.equal(emptyCaps.write.expected, null);
  for (const key of [
    'dailyUsdMicros',
    'monthlyUsdMicros',
    'dailyTokens',
    'monthlyTokens',
    'requestsPerMinute',
    'requestsPerDay',
    'alertThresholdPercent',
    'sessionAffinityEnabled',
  ]) {
    assert.ok(!Object.hasOwn(emptyCaps.write, key), `${key} must stay omitted for a new org scope`);
  }

  const edge = emptyGuardrailDraft();
  edge.scopeKind = 'router';
  edge.scopeId = 'r1';
  edge.dailyUsdMicros = { text: '0', base: 'omit' };
  edge.monthlyUsdMicros = { text: '1000000', base: 'omit' };
  edge.dailyTokens = { text: '0', base: 'omit' };
  edge.monthlyTokens = { text: '42', base: 'omit' };
  edge.requestsPerMinute = { text: '1', base: 'omit' };
  edge.requestsPerDay = { text: '86400', base: 'omit' };
  edge.alertThresholdPercent = '1';
  edge.sessionAffinityEnabled = true;
  const lower = validateGuardrailDraft(edge);
  assert.equal(lower.ok, true);
  assert.ok(lower.write);
  assert.equal(lower.write.dailyUsdMicros, 0);
  assert.equal(lower.write.monthlyUsdMicros, 1000000);
  assert.equal(lower.write.dailyTokens, 0);
  assert.equal(lower.write.monthlyTokens, 42);
  assert.equal(lower.write.requestsPerMinute, 1);
  assert.equal(lower.write.requestsPerDay, 86400);
  assert.equal(lower.write.alertThresholdPercent, 1);
  assert.equal(lower.write.sessionAffinityEnabled, true);
  edge.alertThresholdPercent = '99';
  assert.equal(validateGuardrailDraft(edge).write?.alertThresholdPercent, 99);
  edge.sessionAffinityEnabled = false;
  assert.equal(validateGuardrailDraft(edge).write?.sessionAffinityEnabled, false);

  const invalidCases: [string, (target: RoutingGuardrailsDraft) => void, string][] = [
    [
      'invalid scope kind',
      (target) => {
        target.scopeKind = 'global' as unknown as RoutingGuardrailsScopeKind;
      },
      'invalid_scope_kind',
    ],
    ['empty scope id', (target) => (target.scopeId = ''), 'invalid_scope_id'],
    ['tagged scope id', (target) => (target.scopeId = '<script>'), 'invalid_scope_id'],
    [
      'invalid expected',
      (target) => {
        target.expected = { version: 0, generation: 1 };
      },
      'invalid_expected',
    ],
    [
      'non-boolean ZDR',
      (target) => {
        target.requireZdr = 'yes' as unknown as boolean;
      },
      'invalid_require_zdr',
    ],
    [
      'session affinity on non-router',
      (target) => {
        target.scopeKind = 'org';
        target.sessionAffinityEnabled = true;
      },
      'invalid_session_affinity',
    ],
    [
      'control char list entry',
      (target) => {
        target.allowedProviders = { mode: 'list', text: 'groq\nbad\u0007value', base: 'null' };
      },
      'invalid_list_entry',
    ],
    [
      'too long list entry',
      (target) => {
        target.deniedModels = { mode: 'list', text: 'm'.repeat(257), base: 'null' };
      },
      'invalid_list_entry',
    ],
    [
      'negative daily USD',
      (target) => (target.dailyUsdMicros = { text: '-1', base: 'omit' }),
      'invalid_daily_usd_micros',
    ],
    [
      'fractional monthly USD',
      (target) => (target.monthlyUsdMicros = { text: '1.5', base: 'omit' }),
      'invalid_monthly_usd_micros',
    ],
    [
      'NaN daily tokens',
      (target) => (target.dailyTokens = { text: 'NaN', base: 'omit' }),
      'invalid_daily_tokens',
    ],
    [
      'Infinite monthly tokens',
      (target) => (target.monthlyTokens = { text: 'Infinity', base: 'omit' }),
      'invalid_monthly_tokens',
    ],
    [
      'zero requests per minute',
      (target) => (target.requestsPerMinute = { text: '0', base: 'omit' }),
      'invalid_requests_per_minute',
    ],
    [
      'fractional requests per day',
      (target) => (target.requestsPerDay = { text: '1.5', base: 'omit' }),
      'invalid_requests_per_day',
    ],
    [
      'unsafe integer tokens',
      (target) => (target.dailyTokens = { text: '9007199254740992', base: 'omit' }),
      'invalid_daily_tokens',
    ],
    ['threshold zero', (target) => (target.alertThresholdPercent = '0'), 'invalid_alert_threshold'],
    [
      'threshold one hundred',
      (target) => (target.alertThresholdPercent = '100'),
      'invalid_alert_threshold',
    ],
    [
      'threshold fractional',
      (target) => (target.alertThresholdPercent = '1.5'),
      'invalid_alert_threshold',
    ],
  ];
  for (const [label, mutate, expectedCode] of invalidCases) {
    const target = emptyGuardrailDraft();
    target.scopeKind = 'router';
    target.scopeId = 'r1';
    mutate(target);
    const result = validateGuardrailDraft(target);
    assert.equal(result.ok, false, label);
    assert.equal(result.write, null, label);
    assert.ok(
      result.errors.includes(expectedCode as RoutingGuardrailsErrorCode),
      `${label}: ${result.errors.join(',')}`,
    );
  }

  assert.equal(normalizeGuardrailScope({ scopeKind: 'org', scopeId: 'acme', version: 0 }), null);
  assert.equal(
    normalizeGuardrailScope({
      scopeKind: 'org',
      scopeId: 'acme',
      version: 1,
      generation: 1,
      dailyTokens: -1,
    }),
    null,
  );
  assert.equal(
    normalizeGuardrailScope({
      scopeKind: 'org',
      scopeId: 'acme',
      version: 1,
      generation: 1,
      extra: '<script>',
    }),
    null,
  );
  assert.equal(
    normalizeGuardrailScope({
      scopeKind: 'org',
      scopeId: 'acme',
      version: 1,
      generation: 1,
      allowedModles: [],
    }),
    null,
  );
  assert.ok(
    normalizeGuardrailScope({
      scopeKind: 'org',
      scopeId: 'acme',
      version: 1,
      generation: 1,
    }),
  );
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, -1]) {
    assert.equal(
      normalizeGuardrailScope({
        scopeKind: 'org',
        scopeId: 'acme',
        version: 1,
        generation: 1,
        dailyTokens: bad,
      }),
      null,
    );
  }
});

test('loading, empty insert expected null, optimistic update and confirmed server state', async () => {
  const getDeferred = deferred<ResponseLike>();
  const putFirst = deferred<ResponseLike>();
  const putSecond = deferred<ResponseLike>();
  const putThird = deferred<ResponseLike>();
  let putCount = 0;
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') return getDeferred.promise;
    putCount++;
    if (putCount === 1) return putFirst.promise;
    if (putCount === 2) return putSecond.promise;
    return putThird.promise;
  });
  assert.equal(stateOf(panel.root), 'loading');
  assert.equal(section(panel.root).attributes['aria-busy'], 'true');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.loading));
  assert.equal(maybeButton(panel.root, 'save'), undefined);
  assert.equal(button(panel.root, 'reload').disabled, true);
  assert.equal(panel.calls[0]?.path, ROUTING_GUARDRAILS_PATH);
  assert.equal(panel.calls[0]?.init?.method, 'GET');

  getDeferred.resolve(response(200, { scopes: [] }));
  await flush();
  assert.equal(stateOf(panel.root), 'empty');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.empty));
  const kindSelect = control(panel.root, 'scopeKind');
  assert.deepEqual(
    all(kindSelect)
      .filter((node) => node.tag === 'option')
      .map((node) => node.attributes.value),
    [...ROUTING_GUARDRAILS_SCOPE_KINDS],
  );
  assert.equal(control(panel.root, 'scopeId').value, '');
  assert.equal(control(panel.root, 'requireZdr').checked, false);
  assert.equal(control(panel.root, 'alertThresholdPercent').value, '');
  assert.equal(control(panel.root, 'alertThresholdPercent').attributes.placeholder, '80');
  assert.equal(maybeControl(panel.root, 'sessionAffinityEnabled'), undefined);

  control(panel.root, 'scopeId').value = 'acme';
  control(panel.root, 'requireZdr').checked = true;
  control(panel.root, 'dailyUsdMicros').value = '100';
  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 2);
  const insertBody = writeBody(panel.calls[1]);
  assert.equal(insertBody.scopeKind, 'org');
  assert.equal(insertBody.scopeId, 'acme');
  assert.equal(insertBody.expected, null);
  assert.equal(insertBody.requireZdr, true);
  assert.equal(insertBody.dailyUsdMicros, 100);
  assert.ok(!Object.hasOwn(insertBody, 'monthlyUsdMicros'));
  assert.ok(!Object.hasOwn(insertBody, 'sessionAffinityEnabled'));
  assert.equal(stateOf(panel.root), 'empty');
  assert.equal(section(panel.root).attributes['aria-busy'], 'true');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saving));
  assert.equal(control(panel.root, 'allowedProviders').value, '');
  assert.equal(button(panel.root, 'save').disabled, true);

  putFirst.resolve(
    response(200, {
      scope: baseScope({
        version: 1,
        generation: 1,
        requireZdr: true,
        deniedProviders: ['mistral'],
        dailyUsdMicros: 100,
      }),
    }),
  );
  await flush();
  assert.equal(stateOf(panel.root), 'ready');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(panel.root, 'requireZdr').checked, true);
  assert.equal(control(panel.root, 'dailyUsdMicros').value, '100');
  assert.equal(control(panel.root, 'deniedProviders').value, 'mistral');
  assert.equal(control(panel.root, 'deniedProvidersConfigured').checked, true);
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.version}.*1`, 'u'));
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.generation}.*1`, 'u'));
  assert.equal(button(panel.root, 'save').disabled, false);

  control(panel.root, 'allowedProvidersConfigured').checked = true;
  control(panel.root, 'allowedProvidersConfigured').fire('change');
  control(panel.root, 'allowedProviders').value = 'nvidia';
  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 3);
  const updateBody = writeBody(panel.calls[2]);
  assert.deepEqual(updateBody.expected, { version: 1, generation: 1 });
  assert.ok(!Object.hasOwn(updateBody, 'version'));
  assert.ok(!Object.hasOwn(updateBody, 'generation'));
  assert.equal(stateOf(panel.root), 'ready');
  assert.equal(section(panel.root).attributes['aria-busy'], 'true');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saving));

  putSecond.resolve(
    response(200, {
      scope: baseScope({
        version: 2,
        generation: 2,
        requireZdr: true,
        deniedProviders: ['mistral'],
        allowedProviders: ['nvidia'],
        dailyUsdMicros: 100,
        deniedModels: ['server-model'],
      }),
    }),
  );
  await flush();
  assert.equal(stateOf(panel.root), 'ready');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(panel.root, 'allowedProviders').value, 'nvidia');
  assert.equal(control(panel.root, 'dailyUsdMicros').value, '100');
  assert.equal(control(panel.root, 'deniedProviders').value, 'mistral');
  assert.equal(control(panel.root, 'deniedModelsConfigured').checked, true);
  assert.equal(control(panel.root, 'deniedModels').value, 'server-model');
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.version}.*2`, 'u'));
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.generation}.*2`, 'u'));
  assert.equal(button(panel.root, 'save').disabled, false);

  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 4);
  const nextBody = writeBody(panel.calls[3]);
  assert.deepEqual(nextBody.expected, { version: 2, generation: 2 });
  putThird.resolve(
    response(200, {
      scope: baseScope({
        version: 3,
        generation: 3,
        requireZdr: true,
        deniedProviders: ['mistral'],
        allowedProviders: ['nvidia'],
        dailyUsdMicros: 100,
        deniedModels: ['server-model'],
      }),
    }),
  );
  await flush();
  assert.equal(stateOf(panel.root), 'ready');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  panel.controller.dispose();
});

test('stale or mismatched successful PUT responses preserve draft and report unconfirmed without retry', async () => {
  const stalePairs: [number, number][] = [
    [3, 7],
    [4, 7],
    [3, 8],
    [2, 6],
  ];
  for (const [version, generation] of stalePairs) {
    for (const locale of ['en', 'ko'] as const) {
      const panel = makePanel(
        (call) => {
          if (call.init?.method === 'GET') {
            return response(200, {
              scopes: [baseScope({ allowedProviders: ['groq'], dailyUsdMicros: 100 })],
            });
          }
          return response(200, {
            scope: baseScope({
              version,
              generation,
              allowedProviders: ['server-provider'],
              dailyUsdMicros: 999,
            }),
          });
        },
        { locale },
      );
      await flush();
      control(panel.root, 'dailyUsdMicros').value = '555';
      control(panel.root, 'allowedProviders').value = 'draft-provider';
      button(panel.root, 'save').click();
      await flush();
      const copy = ROUTING_GUARDRAILS_COPY[locale];
      assert.equal(stateOf(panel.root), 'unavailable', `${locale} stale ${version}/${generation}`);
      assert.ok(textOf(panel.root).includes(copy.unconfirmed));
      assert.ok(!textOf(panel.root).includes(copy.saved));
      assert.equal(control(panel.root, 'dailyUsdMicros').value, '555');
      assert.equal(control(panel.root, 'allowedProviders').value, 'draft-provider');
      assert.notEqual(control(panel.root, 'allowedProviders').value, 'server-provider');
      assert.equal(panel.calls.length, 2);
      await new Promise((resolve) => setTimeout(resolve, 15));
      await flush();
      assert.equal(panel.calls.length, 2, 'stale 200 response must not auto-retry');
      panel.controller.dispose();
    }
  }

  const mismatch = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] });
    }
    return response(200, {
      scope: baseScope({
        scopeId: 'other-scope',
        version: 4,
        generation: 8,
        allowedProviders: ['server-provider'],
      }),
    });
  });
  await flush();
  control(mismatch.root, 'allowedProviders').value = 'draft-provider';
  button(mismatch.root, 'save').click();
  await flush();
  assert.equal(stateOf(mismatch.root), 'unavailable');
  assert.ok(textOf(mismatch.root).includes(ROUTING_GUARDRAILS_COPY.en.unconfirmed));
  assert.ok(!textOf(mismatch.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(mismatch.root, 'allowedProviders').value, 'draft-provider');
  assert.equal(mismatch.calls.length, 2);
  mismatch.controller.dispose();
});

test('mismatched insert PUT responses prioritize unconfirmed-save guidance in EN and KO', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const copy = ROUTING_GUARDRAILS_COPY[locale];
    for (const responseScope of [
      baseScope({ scopeKind: 'org', scopeId: 'o1', version: 1, generation: 1 }),
      baseScope({ scopeKind: 'org', scopeId: 'o2', version: 1, generation: 1 }),
    ]) {
      let putCount = 0;
      const panel = makePanel(
        (call) => {
          if (call.init?.method === 'GET') {
            return response(200, {
              scopes: [baseScope({ scopeKind: 'org', scopeId: 'o1', version: 3, generation: 7 })],
            });
          }
          putCount++;
          return response(200, { scope: responseScope });
        },
        { locale },
      );
      await flush();
      button(panel.root, 'newScope').click();
      control(panel.root, 'scopeId').value = 'r2';
      const kind = control(panel.root, 'scopeKind');
      kind.value = 'router';
      kind.fire('change');
      control(panel.root, 'scopeId').value = 'r2';
      control(panel.root, 'dailyUsdMicros').value = '444';
      button(panel.root, 'save').click();
      await flush();
      assert.equal(putCount, 1, `${locale} insert PUT must be sent once`);
      assert.equal(stateOf(panel.root), 'unavailable');
      assert.equal(panel.calls.length, 2);
      const text = textOf(panel.root);
      assert.ok(text.includes(copy.unconfirmed), `${locale} mismatch must report unconfirmed`);
      assert.ok(!text.includes(copy.insertDuplicateScope));
      assert.ok(!text.includes(copy.insertSecondOrg));
      assert.ok(!text.includes(copy.saved));
      assert.equal(control(panel.root, 'scopeKind').value, 'router');
      assert.equal(control(panel.root, 'scopeId').value, 'r2');
      assert.equal(control(panel.root, 'dailyUsdMicros').value, '444');
      await new Promise((resolve) => setTimeout(resolve, 15));
      await flush();
      assert.equal(panel.calls.length, 2, 'mismatched insert response must not auto-retry');
      panel.controller.dispose();
    }
  }
});

test('writers can start new scopes and switch existing rows without losing their expected pairs; readers can switch too', async () => {
  const org = baseScope({
    scopeKind: 'org',
    scopeId: 'acme',
    version: 3,
    generation: 7,
    allowedProviders: ['groq'],
  });
  const routerScope = baseScope({
    scopeKind: 'router',
    scopeId: 'router-a',
    version: 5,
    generation: 9,
    allowedProviders: ['google'],
  });
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') return response(200, { scopes: [org, routerScope] });
    const body = call.init?.body as Record<string, unknown>;
    const expected = body.expected as { version: number; generation: number } | null;
    if (expected === null) {
      return response(200, {
        scope: baseScope({
          scopeKind: body.scopeKind as string,
          scopeId: body.scopeId as string,
          version: 10,
          generation: 20,
          allowedProviders: ['new-provider'],
        }),
      });
    }
    return response(200, {
      scope: baseScope({
        scopeKind: body.scopeKind as string,
        scopeId: body.scopeId as string,
        version: expected.version + 1,
        generation: expected.generation + 1,
        allowedProviders: ['updated-provider'],
      }),
    });
  });
  await flush();
  assert.equal(stateOf(panel.root), 'ready');
  const picker = control(panel.root, 'scopePicker');
  assert.deepEqual(
    all(picker)
      .filter((node) => node.tag === 'option')
      .map((node) => node.attributes.value),
    ['0', '1', 'new'],
  );
  assert.equal(picker.value, '0');
  assert.equal(control(panel.root, 'scopeId').value, 'acme');

  button(panel.root, 'newScope').click();
  assert.equal(stateOf(panel.root), 'ready');
  assert.equal(control(panel.root, 'scopePicker').value, 'new');
  assert.equal(control(panel.root, 'scopeId').value, '');
  assert.equal(control(panel.root, 'scopeId').disabled, false);
  assert.equal(control(panel.root, 'scopeKind').disabled, false);
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.expectedInsert));
  control(panel.root, 'scopeId').value = 'router-b';
  const kind = control(panel.root, 'scopeKind');
  kind.value = 'router';
  kind.fire('change');
  assert.equal(control(panel.root, 'scopeId').value, 'router-b');
  assert.equal(control(panel.root, 'sessionAffinityEnabled').checked, false);
  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 2);
  const insertBody = writeBody(panel.calls[1]);
  assert.equal(insertBody.scopeKind, 'router');
  assert.equal(insertBody.scopeId, 'router-b');
  assert.equal(insertBody.expected, null);
  assert.equal(stateOf(panel.root), 'ready');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(panel.root, 'scopePicker').value, '2');
  assert.equal(control(panel.root, 'scopeId').value, 'router-b');
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.version}.*10`, 'u'));
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.generation}.*20`, 'u'));

  button(panel.root, 'newScope').click();
  assert.equal(control(panel.root, 'scopePicker').value, 'new');
  assert.equal(control(panel.root, 'scopeId').value, '');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.expectedInsert));

  const picker2 = control(panel.root, 'scopePicker');
  picker2.value = '0';
  picker2.fire('change');
  assert.equal(stateOf(panel.root), 'ready');
  assert.equal(control(panel.root, 'scopeId').value, 'acme');
  assert.equal(control(panel.root, 'allowedProviders').value, 'groq');
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.version}.*3`, 'u'));
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.generation}.*7`, 'u'));
  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 3);
  const orgUpdate = writeBody(panel.calls[2]);
  assert.deepEqual(orgUpdate.expected, { version: 3, generation: 7 });
  assert.equal(orgUpdate.scopeId, 'acme');
  assert.equal(stateOf(panel.root), 'ready');

  const picker3 = control(panel.root, 'scopePicker');
  assert.deepEqual(
    all(picker3)
      .filter((node) => node.tag === 'option')
      .map((node) => node.attributes.value),
    ['0', '1', '2', 'new'],
  );
  picker3.value = '1';
  picker3.fire('change');
  assert.equal(control(panel.root, 'scopeId').value, 'router-a');
  assert.equal(control(panel.root, 'allowedProviders').value, 'google');
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.version}.*5`, 'u'));
  assert.match(textOf(panel.root), new RegExp(`${ROUTING_GUARDRAILS_COPY.en.generation}.*9`, 'u'));
  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 4);
  const routerUpdate = writeBody(panel.calls[3]);
  assert.deepEqual(routerUpdate.expected, { version: 5, generation: 9 });
  assert.equal(routerUpdate.scopeId, 'router-a');
  assert.equal(stateOf(panel.root), 'ready');
  panel.controller.dispose();

  const reader = makePanel(
    (call) =>
      call.init?.method === 'GET'
        ? response(200, { scopes: [org, routerScope] })
        : response(200, {}),
    { routingWrite: false },
  );
  await flush();
  assert.equal(stateOf(reader.root), 'read-only');
  const readerPicker = control(reader.root, 'scopePicker');
  assert.equal(readerPicker.disabled, false);
  assert.deepEqual(
    all(readerPicker)
      .filter((node) => node.tag === 'option')
      .map((node) => node.attributes.value),
    ['0', '1'],
  );
  readerPicker.value = '1';
  readerPicker.fire('change');
  assert.equal(stateOf(reader.root), 'read-only');
  assert.equal(control(reader.root, 'scopeId').value, 'router-a');
  assert.equal(control(reader.root, 'scopeKind').value, 'router');
  assert.equal(control(reader.root, 'allowedProviders').value, 'google');
  assert.equal(control(reader.root, 'allowedProviders').disabled, true);
  assert.equal(control(reader.root, 'scopeKind').disabled, true);
  assert.equal(control(reader.root, 'scopeId').disabled, true);
  assert.equal(button(reader.root, 'save').disabled, true);
  assert.equal(maybeButton(reader.root, 'newScope'), undefined);
  assert.ok(textOf(reader.root).includes(ROUTING_GUARDRAILS_COPY.en.readOnly));
  assert.equal(reader.calls.length, 1);
  reader.controller.dispose();
});

test('new scope insert rejects a duplicate loaded identity before PUT in EN and KO', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const copy = ROUTING_GUARDRAILS_COPY[locale];
    let putCount = 0;
    const panel = makePanel(
      (call) => {
        if (call.init?.method === 'GET') {
          return response(200, {
            scopes: [
              baseScope({
                scopeKind: 'org',
                scopeId: 'o1',
                version: 3,
                generation: 7,
                allowedProviders: ['groq'],
              }),
            ],
          });
        }
        putCount++;
        return response(200, {
          scope: baseScope({ scopeKind: 'org', scopeId: 'o1', version: 1, generation: 1 }),
        });
      },
      { locale },
    );
    await flush();
    button(panel.root, 'newScope').click();
    control(panel.root, 'scopeId').value = 'o1';
    control(panel.root, 'dailyUsdMicros').value = '222';
    button(panel.root, 'save').click();
    await flush();
    assert.equal(putCount, 0, 'duplicate identity insert must not send PUT');
    assert.equal(panel.calls.length, 1);
    assert.equal(stateOf(panel.root), 'invalid');
    assert.ok(textOf(panel.root).includes(copy.insertDuplicateScope));
    assert.ok(!textOf(panel.root).includes(copy.saved));
    assert.equal(control(panel.root, 'scopeId').value, 'o1');
    assert.equal(control(panel.root, 'dailyUsdMicros').value, '222');
    assert.equal(control(panel.root, 'scopeId').disabled, false);
    assert.deepEqual(
      all(control(panel.root, 'scopePicker'))
        .filter((node) => node.tag === 'option')
        .map((node) => node.attributes.value),
      ['0', 'new'],
    );

    const picker = control(panel.root, 'scopePicker');
    picker.value = '0';
    picker.fire('change');
    assert.equal(stateOf(panel.root), 'ready');
    assert.equal(control(panel.root, 'scopeId').value, 'o1');
    assert.equal(control(panel.root, 'scopeId').disabled, true);
    panel.controller.dispose();
  }
});

test('new scope insert rejects a second organization before PUT in EN and KO', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const copy = ROUTING_GUARDRAILS_COPY[locale];
    let putCount = 0;
    const panel = makePanel(
      (call) => {
        if (call.init?.method === 'GET') {
          return response(200, {
            scopes: [baseScope({ scopeKind: 'org', scopeId: 'o1', version: 3, generation: 7 })],
          });
        }
        putCount++;
        return response(200, {
          scope: baseScope({ scopeKind: 'org', scopeId: 'o2', version: 1, generation: 1 }),
        });
      },
      { locale },
    );
    await flush();
    button(panel.root, 'newScope').click();
    control(panel.root, 'scopeId').value = 'o2';
    control(panel.root, 'dailyUsdMicros').value = '333';
    button(panel.root, 'save').click();
    await flush();
    assert.equal(putCount, 0, 'second organization insert must not send PUT');
    assert.equal(panel.calls.length, 1);
    assert.equal(stateOf(panel.root), 'invalid');
    assert.ok(textOf(panel.root).includes(copy.insertSecondOrg));
    assert.ok(!textOf(panel.root).includes(copy.saved));
    assert.equal(control(panel.root, 'scopeId').value, 'o2');
    assert.equal(control(panel.root, 'dailyUsdMicros').value, '333');
    assert.equal(control(panel.root, 'scopeKind').value, 'org');
    assert.deepEqual(
      all(control(panel.root, 'scopePicker'))
        .filter((node) => node.tag === 'option')
        .map((node) => node.attributes.value),
      ['0', 'new'],
    );
    panel.controller.dispose();
  }
});

test('unknown scope keys and unreadable PUT responses fail closed and preserve draft', async () => {
  const badJson = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] });
    }
    return brokenJson(200);
  });
  await flush();
  control(badJson.root, 'allowedProviders').value = 'draft-provider';
  button(badJson.root, 'save').click();
  await flush();
  assert.equal(stateOf(badJson.root), 'unavailable');
  assert.ok(textOf(badJson.root).includes(ROUTING_GUARDRAILS_COPY.en.unconfirmed));
  assert.ok(!textOf(badJson.root).includes(ROUTING_GUARDRAILS_COPY.en.invalidResponse));
  assert.ok(!textOf(badJson.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(badJson.root, 'allowedProviders').value, 'draft-provider');
  assert.equal(badJson.calls.length, 2);
  badJson.controller.dispose();

  const getUnknown = makePanel(() => response(200, { scopes: [baseScope({ allowedModles: [] })] }));
  await flush();
  assert.equal(getUnknown.controller.getState(), 'unavailable');
  assert.ok(textOf(getUnknown.root).includes(ROUTING_GUARDRAILS_COPY.en.invalidResponse));
  assert.equal(maybeControl(getUnknown.root, 'allowedProviders'), undefined);
  assert.equal(getUnknown.calls.length, 1);
  getUnknown.controller.dispose();

  const putUnknown = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, {
        scopes: [baseScope({ allowedProviders: ['groq'], version: 3, generation: 7 })],
      });
    }
    return response(200, {
      scope: baseScope({ version: 4, generation: 8, allowedModles: [] }),
    });
  });
  await flush();
  control(putUnknown.root, 'dailyUsdMicros').value = '777';
  button(putUnknown.root, 'save').click();
  await flush();
  assert.equal(stateOf(putUnknown.root), 'unavailable');
  assert.ok(textOf(putUnknown.root).includes(ROUTING_GUARDRAILS_COPY.en.unconfirmed));
  assert.ok(!textOf(putUnknown.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(putUnknown.root, 'dailyUsdMicros').value, '777');
  assert.equal(control(putUnknown.root, 'allowedProviders').value, 'groq');
  assert.equal(putUnknown.calls.length, 2);
  await flush();
  assert.equal(putUnknown.calls.length, 2, 'unknown PUT response must not auto-retry');
  putUnknown.controller.dispose();
});

test('hidden 404, denied 403 and read-only states stay fail-closed', async () => {
  const hidden = makePanel(() => response(404, { error: 'not wired' }));
  await flush();
  assert.equal(hidden.controller.getState(), 'hidden');
  assert.equal(stateOf(hidden.root), 'hidden');
  assert.notEqual(section(hidden.root).attributes.hidden, undefined);
  assert.equal(textOf(hidden.root).trim(), '');
  assert.equal(hidden.calls.length, 1);

  const denied = makePanel((call) =>
    call.init?.method === 'GET'
      ? response(403, { error: '<script>denied</script>' })
      : response(403, {}),
  );
  await flush();
  assert.equal(denied.controller.getState(), 'denied');
  assert.ok(textOf(denied.root).includes(ROUTING_GUARDRAILS_COPY.en.denied));
  assert.ok(!textOf(denied.root).includes('<script>'));
  assert.equal(maybeButton(denied.root, 'save'), undefined);

  const noRead = makePanel(() => response(200, { scopes: [] }), { routingRead: false });
  await flush();
  assert.equal(noRead.controller.getState(), 'denied');
  assert.equal(noRead.calls.length, 0, 'missing routingRead must not issue a request');

  let putDenied = 0;
  const writeDenied = makePanel((call) => {
    if (call.init?.method === 'GET') return response(200, { scopes: [baseScope()] });
    putDenied++;
    return response(403, { error: '<script>forbidden</script>' });
  });
  await flush();
  button(writeDenied.root, 'save').click();
  await flush();
  assert.equal(stateOf(writeDenied.root), 'denied');
  assert.equal(putDenied, 1);
  assert.ok(textOf(writeDenied.root).includes(ROUTING_GUARDRAILS_COPY.en.denied));
  assert.ok(!textOf(writeDenied.root).includes('<script>'));
  assert.equal(maybeButton(writeDenied.root, 'save'), undefined);
  await flush();
  assert.equal(putDenied, 1, 'denied save must not auto-retry');

  const readOnly = makePanel(
    (call) =>
      call.init?.method === 'GET'
        ? response(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] })
        : response(200, {}),
    { routingWrite: false },
  );
  await flush();
  assert.equal(readOnly.controller.getState(), 'read-only');
  assert.equal(stateOf(readOnly.root), 'read-only');
  assert.ok(textOf(readOnly.root).includes(ROUTING_GUARDRAILS_COPY.en.readOnly));
  assert.equal(control(readOnly.root, 'requireZdr').disabled, true);
  assert.equal(control(readOnly.root, 'allowedProviders').disabled, true);
  assert.equal(button(readOnly.root, 'save').disabled, true);
  assert.equal(button(readOnly.root, 'reload').disabled, false);
  button(readOnly.root, 'save').click();
  await flush();
  assert.equal(readOnly.calls.length, 1, 'read-only must not send PUT');
});

test('unavailable 503, network failure and malformed responses fail closed with fixed copy', async () => {
  let getAttempt = 0;
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') {
      getAttempt++;
      if (getAttempt === 1) return response(503, { error: '<script>down</script>' });
      return response(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] });
    }
    return response(200, {});
  });
  await flush();
  assert.equal(panel.controller.getState(), 'unavailable');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.unavailable));
  assert.ok(!textOf(panel.root).includes('<script>'));
  assert.equal(button(panel.root, 'reload').disabled, false);
  button(panel.root, 'reload').click();
  await flush();
  assert.equal(stateOf(panel.root), 'ready');
  assert.equal(control(panel.root, 'allowedProviders').value, 'groq');
  panel.controller.dispose();

  for (const handler of [
    () =>
      response(200, { scopes: [{ scopeKind: 'org', scopeId: 'acme', version: 0, generation: 1 }] }),
    () =>
      response(200, {
        scopes: [baseScope({ scopeId: '<img src=x onerror="alert(1)">' })],
      }),
    () => response(200, { scopes: 'not-an-array' }),
    () => brokenJson(200),
  ]) {
    const malformed = makePanel(handler);
    await flush();
    assert.equal(malformed.controller.getState(), 'unavailable');
    assert.ok(textOf(malformed.root).includes(ROUTING_GUARDRAILS_COPY.en.invalidResponse));
    assert.ok(!textOf(malformed.root).includes('<img'));
    assert.ok(all(malformed.root).every((node) => node.tag !== 'img'));
    assert.equal(malformed.calls.length, 1);
    malformed.controller.dispose();
  }

  let putAttempt = 0;
  const unavailableSave = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, { scopes: [baseScope({ allowedModels: ['base-model'] })] });
    }
    putAttempt++;
    if (putAttempt === 1) return response(503, {});
    if (putAttempt === 2) return Promise.reject(new Error('offline'));
    return response(200, {
      scope: baseScope({ version: 4, generation: 8, allowedModels: ['base-model', 'next-model'] }),
    });
  });
  await flush();
  control(unavailableSave.root, 'allowedModels').value = 'base-model\nnext-model';
  button(unavailableSave.root, 'save').click();
  await flush();
  assert.equal(stateOf(unavailableSave.root), 'unavailable');
  assert.ok(textOf(unavailableSave.root).includes(ROUTING_GUARDRAILS_COPY.en.unconfirmed));
  assert.equal(control(unavailableSave.root, 'allowedModels').value, 'base-model\nnext-model');
  assert.equal(button(unavailableSave.root, 'save').disabled, false);
  assert.ok(!textOf(unavailableSave.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));

  button(unavailableSave.root, 'save').click();
  await flush();
  assert.equal(stateOf(unavailableSave.root), 'unavailable');
  assert.ok(textOf(unavailableSave.root).includes(ROUTING_GUARDRAILS_COPY.en.unconfirmed));
  assert.equal(control(unavailableSave.root, 'allowedModels').value, 'base-model\nnext-model');
  assert.equal(unavailableSave.calls.length, 3);

  button(unavailableSave.root, 'save').click();
  await flush();
  assert.equal(stateOf(unavailableSave.root), 'ready');
  assert.ok(textOf(unavailableSave.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  assert.equal(control(unavailableSave.root, 'allowedModels').value, 'base-model\nnext-model');
  assert.equal(unavailableSave.calls.length, 4);
  unavailableSave.controller.dispose();
});

test('409 conflict never auto-retries and only explicit reload refreshes server state', async () => {
  let getAttempt = 0;
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') {
      getAttempt++;
      if (getAttempt === 1) {
        return response(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] });
      }
      return response(200, {
        scopes: [baseScope({ version: 9, generation: 9, allowedProviders: ['google'] })],
      });
    }
    return response(409, {
      error: '<script>conflict</script>',
      scope: baseScope({ version: 8, generation: 8, allowedProviders: ['zhipu'] }),
    });
  });
  await flush();
  control(panel.root, 'allowedProviders').value = 'nvidia';
  button(panel.root, 'save').click();
  await flush();
  assert.equal(stateOf(panel.root), 'conflict');
  assert.equal(panel.calls.length, 2);
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.conflict));
  assert.ok(!textOf(panel.root).includes('<script>'));
  assert.equal(control(panel.root, 'allowedProviders').value, 'nvidia');
  assert.notEqual(control(panel.root, 'allowedProviders').value, 'zhipu');
  assert.notEqual(control(panel.root, 'allowedProviders').value, 'google');
  assert.equal(button(panel.root, 'save').disabled, true);

  await new Promise((resolve) => setTimeout(resolve, 25));
  await flush();
  assert.equal(panel.calls.length, 2, 'stale 409 must not be retried automatically');

  button(panel.root, 'reload').click();
  await flush();
  assert.equal(panel.calls.length, 3);
  assert.equal(stateOf(panel.root), 'ready');
  assert.equal(control(panel.root, 'allowedProviders').value, 'google');
  panel.controller.dispose();
});

test('double submit is suppressed while save is pending', async () => {
  const putDeferred = deferred<ResponseLike>();
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] });
    }
    return putDeferred.promise;
  });
  await flush();
  const save = button(panel.root, 'save');
  save.click();
  save.click();
  save.click();
  await flush();
  assert.equal(panel.calls.length, 2, 'only one PUT may be sent while pending');
  assert.equal(stateOf(panel.root), 'ready');
  assert.equal(section(panel.root).attributes['aria-busy'], 'true');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saving));
  assert.equal(button(panel.root, 'save').disabled, true);
  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 2);

  putDeferred.resolve(response(200, { scope: baseScope({ version: 4, generation: 8 }) }));
  await flush();
  assert.equal(panel.calls.length, 2);
  assert.equal(stateOf(panel.root), 'ready');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  panel.controller.dispose();
});

test('stale async responses are discarded on unmount, navigation and re-entry', async () => {
  const root = new FakeNode('div');
  const oldDeferred = deferred<ResponseLike>();
  const old = makePanel(() => oldDeferred.promise, { root });
  assert.equal(old.calls.length, 1);
  old.controller.dispose();
  assert.equal(root.children.length, 0);

  const newDeferred = deferred<ResponseLike>();
  const current = makePanel(() => newDeferred.promise, { root });
  oldDeferred.resolve(response(200, { scopes: [baseScope({ scopeId: 'old-scope' })] }));
  await flush();
  assert.equal(stateOf(root), 'loading');
  assert.ok(!textOf(root).includes('old-scope'));
  assert.equal(maybeControl(root, 'scopeId'), undefined);

  newDeferred.resolve(response(200, { scopes: [baseScope({ scopeId: 'new-scope' })] }));
  await flush();
  assert.equal(stateOf(root), 'ready');
  assert.equal(control(root, 'scopeId').value, 'new-scope');
  assert.ok(!textOf(root).includes('old-scope'));
  current.controller.dispose();
});

test('logout discards pending save responses and aborts the request', async () => {
  const putDeferred = deferred<ResponseLike>();
  const panel = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, { scopes: [baseScope({ allowedModels: ['m1'] })] });
    }
    return putDeferred.promise;
  });
  await flush();
  control(panel.root, 'allowedModels').value = 'm1\nm2';
  button(panel.root, 'save').click();
  await flush();
  assert.equal(panel.calls.length, 2);
  panel.controller.logout();
  assert.equal(panel.root.children.length, 0);
  assert.equal(panel.calls[1]?.init?.signal?.aborted, true);

  putDeferred.resolve(response(200, { scope: baseScope({ version: 4, generation: 8 }) }));
  await flush();
  assert.equal(panel.root.children.length, 0);
  assert.equal(panel.calls.length, 2);
});

test('locale switch discards stale load and save responses while preserving draft state', async () => {
  const firstGet = deferred<ResponseLike>();
  const secondGet = deferred<ResponseLike>();
  let getCalls = 0;
  const loading = makePanel(
    (call) => {
      if (call.init?.method === 'GET') {
        getCalls++;
        return getCalls === 1 ? firstGet.promise : secondGet.promise;
      }
      return response(200, {});
    },
    { locale: 'en' },
  );
  loading.controller.setLocale('ko');
  assert.equal(loading.calls.length, 2, 'locale switch re-requests while loading');
  firstGet.resolve(
    response(200, { scopes: [baseScope({ allowedProviders: ['stale-provider'] })] }),
  );
  await flush();
  assert.equal(stateOf(loading.root), 'loading');
  assert.ok(!textOf(loading.root).includes('stale-provider'));
  secondGet.resolve(
    response(200, { scopes: [baseScope({ allowedProviders: ['fresh-provider'] })] }),
  );
  await flush();
  assert.equal(stateOf(loading.root), 'ready');
  assert.ok(textOf(loading.root).includes('라우팅 보호 규칙'));
  assert.equal(control(loading.root, 'allowedProviders').value, 'fresh-provider');
  loading.controller.dispose();

  const putDeferred = deferred<ResponseLike>();
  const saving = makePanel((call) => {
    if (call.init?.method === 'GET') {
      return response(200, { scopes: [baseScope({ allowedProviders: ['base'] })] });
    }
    return putDeferred.promise;
  });
  await flush();
  control(saving.root, 'allowedProviders').value = 'draft';
  button(saving.root, 'save').click();
  await flush();
  assert.equal(saving.calls.length, 2);
  saving.controller.setLocale('ko');
  assert.equal(stateOf(saving.root), 'ready');
  assert.equal(control(saving.root, 'allowedProviders').value, 'draft');
  putDeferred.resolve(
    response(200, {
      scope: baseScope({ version: 4, generation: 8, allowedProviders: ['server'] }),
    }),
  );
  await flush();
  assert.equal(stateOf(saving.root), 'ready');
  assert.equal(control(saving.root, 'allowedProviders').value, 'draft');
  assert.ok(!textOf(saving.root).includes(ROUTING_GUARDRAILS_COPY.ko.saved));
  assert.equal(saving.calls.length, 2);
  saving.controller.dispose();
});

test('router-only affinity toggle, strict ZDR warning and UTC window display', async () => {
  const panel = makePanel(
    (call) => {
      if (call.init?.method === 'GET') {
        return response(200, {
          scopes: [{ scopeKind: 'router', scopeId: 'r1', version: 2, generation: 4 }],
        });
      }
      return response(200, {
        scope: {
          scopeKind: 'router',
          scopeId: 'r1',
          version: 3,
          generation: 5,
          requireZdr: true,
          sessionAffinityEnabled: true,
        },
      });
    },
    { now: Date.UTC(2026, 11, 31, 23, 30, 0) },
  );
  await flush();
  assert.equal(stateOf(panel.root), 'ready');
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.zdrWarning));
  for (const provider of UNVERIFIED_PROVIDER_KINDS) {
    assert.ok(textOf(panel.root).includes(provider));
  }
  assert.equal(control(panel.root, 'requireZdr').checked, false);
  assert.equal(control(panel.root, 'sessionAffinityEnabled').checked, false);
  const rendered = textOf(panel.root);
  assert.ok(rendered.includes('utc-day:2026-12-31'));
  assert.ok(rendered.includes('utc-month:2026-12'));
  assert.ok(rendered.includes('2026-12-01T00:00:00.000Z'));
  assert.ok(rendered.includes('2027-01-01T00:00:00.000Z'));

  control(panel.root, 'sessionAffinityEnabled').checked = true;
  control(panel.root, 'requireZdr').checked = true;
  button(panel.root, 'save').click();
  await flush();
  const body = writeBody(panel.calls[1]);
  assert.equal(body.requireZdr, true);
  assert.equal(body.sessionAffinityEnabled, true);
  assert.ok(textOf(panel.root).includes(ROUTING_GUARDRAILS_COPY.en.saved));
  panel.controller.dispose();

  const org = makePanel((call) =>
    call.init?.method === 'GET'
      ? response(200, { scopes: [baseScope({ scopeKind: 'org', scopeId: 'acme' })] })
      : response(200, {}),
  );
  await flush();
  assert.equal(maybeControl(org.root, 'sessionAffinityEnabled'), undefined);
  org.controller.dispose();

  const orgDraft = emptyGuardrailDraft();
  orgDraft.scopeId = 'acme';
  orgDraft.sessionAffinityEnabled = true;
  assert.ok(validateGuardrailDraft(orgDraft).errors.includes('invalid_session_affinity'));
  const routerDraft = emptyGuardrailDraft();
  routerDraft.scopeKind = 'router';
  routerDraft.scopeId = 'r1';
  const routerWrite = validateGuardrailDraft(routerDraft).write;
  assert.ok(routerWrite);
  assert.equal(routerWrite.sessionAffinityEnabled, false);

  const empty = makePanel((call) =>
    call.init?.method === 'GET'
      ? response(200, { scopes: [] })
      : response(200, { scope: baseScope({ version: 1, generation: 1 }) }),
  );
  await flush();
  control(empty.root, 'scopeId').value = 'r9';
  const kind = control(empty.root, 'scopeKind');
  kind.value = 'router';
  kind.fire('change');
  assert.equal(control(empty.root, 'scopeId').value, 'r9');
  assert.equal(control(empty.root, 'sessionAffinityEnabled').checked, false);
  empty.controller.dispose();
});

test('dashboard mounts optional guardrails on routing entry, keeps locale sync and read-only state, and disposes on leave and logout', async () => {
  const i18n = fakeI18n();
  const root = new FakeNode('div');
  const mountCalls: { root: FakeNode; permissions: unknown }[] = [];
  const disposed: number[] = [];
  const guardrailCalls: { method: string; body: unknown }[] = [];
  let mountedController: number | undefined;

  function reply(status: number, body?: unknown): DashboardResponse {
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => body,
      text: async () => '',
      headers: { get: () => null },
    };
  }

  async function request(
    path: string,
    init?: {
      readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<DashboardResponse> {
    if (path === ROUTING_GUARDRAILS_PATH) {
      guardrailCalls.push({ method: init?.method ?? 'GET', body: init?.body });
      if ((init?.method ?? 'GET') === 'GET')
        return reply(200, {
          scopes: [baseScope({ scopeKind: 'org', scopeId: 'acme', version: 3, generation: 7 })],
        });
      return reply(200, {
        scope: baseScope({ scopeKind: 'org', scopeId: 'acme', version: 4, generation: 8 }),
      });
    }
    if (path === '/management/v1/models') return reply(200, { object: 'list', data: [] });
    if (path === '/management/v1/usage')
      return reply(200, { object: 'list', data: [], has_more: false, next_cursor: null });
    if (path === '/management/v1/routing/state') return reply(200, { targets: [] });
    if (path === '/management/v1/routing/jev')
      return reply(200, {
        source: 'unconfigured',
        enabled: false,
        origin: 'https://jev.synthetic.test',
        tokenConfigured: false,
        writable: false,
        timeoutMs: 3000,
        defaultSharePrompt: false,
      });
    return reply(200, { publication: { revision: 2, generation: 3 } });
  }

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root,
    request,
    now: () => Date.UTC(2026, 11, 31, 23, 30, 0),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    i18n,
    mountGuardrails(target, permissions) {
      mountCalls.push({ root: target as FakeNode, permissions });
      mountedController = mountCalls.length;
      const controller = mountRoutingGuardrailsPanel({
        root: target,
        document: { createElement: (tag) => new FakeNode(tag) },
        request: (path, init) =>
          request(path, {
            ...(init?.method ? { method: init.method } : {}),
            ...(init?.body === undefined ? {} : { body: init.body }),
            ...(init?.signal ? { signal: init.signal } : {}),
          }),
        permissions: {
          routingRead:
            (permissions as { readonly routingRead?: boolean } | undefined)?.routingRead === true,
          routingWrite:
            (permissions as { readonly guardrailsWrite?: boolean } | undefined)?.guardrailsWrite ===
            true,
        },
        i18n,
      });
      const id = mountedController;
      return {
        dispose() {
          if (id !== undefined) disposed.push(id);
          controller.dispose();
        },
      };
    },
  };
  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:ops',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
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
      routingWrite: false,
      guardrailsWrite: false,
      auditRead: false,
    },
  };
  dashboard.open(session);
  await flush();
  assert.equal(mountCalls.length, 0, 'guardrails must load only on routing entry');
  const routingNav = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'routing',
  );
  assert.ok(routingNav);
  routingNav.fire('click');
  await flush();
  assert.equal(mountCalls.length, 1);
  assert.deepEqual(mountCalls[0]?.permissions, session.permissions);
  assert.equal(guardrailCalls.length, 1);
  assert.equal(guardrailCalls[0]?.method, 'GET');
  let visible = textOf(root);
  assert.ok(visible.includes(ROUTING_GUARDRAILS_COPY.en.title));
  assert.ok(visible.includes(ROUTING_GUARDRAILS_COPY.en.readOnly));
  const save = all(root).find((node) => node.tag === 'button' && node.attributes.name === 'save') as
    | FakeControl
    | undefined;
  assert.equal(save?.disabled, true);

  i18n.setLocale('ko');
  await flush();
  assert.equal(mountCalls.length, 1, 'locale sync must not duplicate the panel mount');
  assert.equal(guardrailCalls.length, 1, 'locale sync must not re-fetch the panel');
  visible = textOf(root);
  assert.ok(visible.includes(ROUTING_GUARDRAILS_COPY.ko.title));
  assert.ok(visible.includes(ROUTING_GUARDRAILS_COPY.ko.readOnly));
  assert.ok(!visible.includes(ROUTING_GUARDRAILS_COPY.en.title));

  const overviewNav = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'overview',
  );
  assert.ok(overviewNav);
  overviewNav.fire('click');
  await flush();
  assert.deepEqual(disposed, [1], 'leaving routing must dispose the panel');
  assert.ok(!textOf(root).includes(ROUTING_GUARDRAILS_COPY.ko.title));

  const routingAgain = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'routing',
  );
  assert.ok(routingAgain);
  routingAgain.fire('click');
  await flush();
  assert.equal(mountCalls.length, 2);
  assert.equal(guardrailCalls.length, 2);
  dashboard.close();
  assert.deepEqual(disposed, [1, 2], 'logout/close must dispose the panel');
});

test('dashboard keeps guardrails read-only when shared routingWrite comes only from route:Write', async () => {
  const root = new FakeNode('div');
  const guardrailCalls: { method: string; body: unknown }[] = [];
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root,
    request: async (path) => ({
      status: 200,
      ok: true,
      json: async () =>
        path === '/management/v1/models'
          ? { object: 'list', data: [] }
          : path === '/management/v1/usage'
            ? { object: 'list', data: [], has_more: false, next_cursor: null }
            : {},
      text: async () => '',
      headers: { get: () => null },
    }),
    now: () => Date.UTC(2026, 11, 31, 23, 30, 0),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    mountGuardrails(target, permissions) {
      return mountRoutingGuardrailsPanel({
        root: target,
        document: { createElement: (tag) => new FakeNode(tag) },
        request: async (_path, init) => {
          guardrailCalls.push({ method: init?.method ?? 'GET', body: init?.body });
          if ((init?.method ?? 'GET') === 'GET')
            return response(200, {
              scopes: [
                baseScope({
                  scopeKind: 'org',
                  scopeId: 'acme',
                  version: 3,
                  generation: 7,
                  allowedProviders: ['groq'],
                }),
              ],
            });
          return response(200, {
            scope: baseScope({
              scopeKind: 'org',
              scopeId: 'acme',
              version: 4,
              generation: 8,
            }),
          });
        },
        permissions: {
          routingRead: permissions?.routingRead === true,
          routingWrite: permissions?.guardrailsWrite === true,
        },
      });
    },
  };
  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:ops',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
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
      guardrailsWrite: false,
      auditRead: false,
    },
  };
  dashboard.open(session);
  await flush();
  const routingNav = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'routing',
  );
  assert.ok(routingNav);
  routingNav.fire('click');
  await flush();
  assert.equal(guardrailCalls.length, 1);
  assert.equal(guardrailCalls[0]?.method, 'GET');
  const visible = textOf(root);
  assert.ok(visible.includes(ROUTING_GUARDRAILS_COPY.en.title));
  assert.ok(visible.includes(ROUTING_GUARDRAILS_COPY.en.readOnly));
  const save = all(root).find((node) => node.tag === 'button' && node.attributes.name === 'save') as
    | FakeControl
    | undefined;
  assert.equal(save?.disabled, true);
  save?.click();
  await flush();
  assert.equal(guardrailCalls.length, 1, 'read-only mixed-permission reader must not send PUT');
  assert.equal(
    guardrailCalls.some((call) => call.method === 'PUT'),
    false,
  );
  const origin = 'https://management.synthetic.test';
  const served = managementBrowserResponse(
    new Request(`${origin}/management.js`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'script',
      },
    }),
    origin,
  );
  const servedSource = (await served?.text()) ?? '';
  assert.ok(servedSource.includes('routingWrite:p?.guardrailsWrite===true'));
  assert.ok(!servedSource.includes('routingWrite:p?.routingWrite===true'));
  dashboard.close();
});

test('dashboard hides guardrails on 404 and keeps rendering when the deferred script is missing', async () => {
  const root = new FakeNode('div');
  const calls: { method: string }[] = [];
  let hookCalls = 0;
  const request = async (
    path: string,
    init?: { readonly method?: 'GET' | 'PUT' | 'POST' | 'DELETE' },
  ): Promise<DashboardResponse> => {
    if (path === ROUTING_GUARDRAILS_PATH) {
      calls.push({ method: init?.method ?? 'GET' });
      return {
        status: 404,
        ok: false,
        json: async () => ({ error: 'not_found' }),
        text: async () => '',
        headers: { get: () => null },
      };
    }
    if (path === '/management/v1/models')
      return {
        status: 200,
        ok: true,
        json: async () => ({ object: 'list', data: [] }),
        text: async () => '',
        headers: { get: () => null },
      };
    if (path === '/management/v1/usage')
      return {
        status: 200,
        ok: true,
        json: async () => ({ object: 'list', data: [], has_more: false, next_cursor: null }),
        text: async () => '',
        headers: { get: () => null },
      };
    return {
      status: 200,
      ok: true,
      json: async () => ({}),
      text: async () => '',
      headers: { get: () => null },
    };
  };
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root,
    request,
    now: () => Date.UTC(2026, 11, 31, 23, 30, 0),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    mountGuardrails(target, permissions) {
      hookCalls++;
      return mountRoutingGuardrailsPanel({
        root: target,
        document: { createElement: (tag) => new FakeNode(tag) },
        request,
        permissions: {
          routingRead: permissions?.routingRead === true,
          routingWrite: permissions?.guardrailsWrite === true,
        },
      });
    },
  };
  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:ops',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: false,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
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
      routingWrite: false,
      auditRead: false,
    },
  };
  dashboard.open(session);
  await flush();
  const routingNav = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'routing',
  );
  assert.ok(routingNav);
  routingNav.fire('click');
  await flush();
  assert.equal(hookCalls, 1, 'guardrail mount is independent of routing configuration wiring');
  assert.equal(calls.length, 1, 'hidden 404 panel fetches once and stays hidden');
  assert.ok(!textOf(root).includes(ROUTING_GUARDRAILS_COPY.en.title));
  assert.ok(textOf(root).includes('Not available'));
  dashboard.close();

  const missingRoot = new FakeNode('div');
  let missingHooks = 0;
  const missing = mountManagementDashboard({
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root: missingRoot,
    request: async (path) => ({
      status: 200,
      ok: true,
      json: async () =>
        path === '/management/v1/models'
          ? { object: 'list', data: [] }
          : path === '/management/v1/usage'
            ? { object: 'list', data: [], has_more: false, next_cursor: null }
            : {},
      text: async () => '',
      headers: { get: () => null },
    }),
    now: () => Date.UTC(2026, 11, 31, 23, 30, 0),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    mountGuardrails() {
      missingHooks++;
      return undefined;
    },
  });
  missing.open(session);
  await flush();
  const missingNav = all(missingRoot).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'routing',
  );
  assert.ok(missingNav);
  missingNav.fire('click');
  await flush();
  assert.equal(missingHooks, 1);
  assert.ok(!textOf(missingRoot).includes(ROUTING_GUARDRAILS_COPY.en.title));
  missing.close();
});

test('dashboard discards stale guardrail responses on unmount and logout', async () => {
  const i18n = fakeI18n();
  const root = new FakeNode('div');
  const pending: ReturnType<typeof deferred<DashboardResponse>>[] = [];
  const guardrailCalls: { method: string; signal?: AbortSignal }[] = [];
  let hookCalls = 0;
  let disposed = 0;
  const hosts: FakeNode[] = [];
  const dashReply = (status: number, body?: unknown): DashboardResponse => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => '',
    headers: { get: () => null },
  });
  const request = async (
    path: string,
    init?: {
      readonly method?: 'GET' | 'PUT' | 'POST' | 'DELETE';
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<DashboardResponse> => {
    if (path === ROUTING_GUARDRAILS_PATH) {
      guardrailCalls.push({
        method: init?.method ?? 'GET',
        ...(init?.signal ? { signal: init.signal } : {}),
      });
      const waiting = deferred<DashboardResponse>();
      pending.push(waiting);
      return waiting.promise;
    }
    if (path === '/management/v1/models') return dashReply(200, { object: 'list', data: [] });
    if (path === '/management/v1/usage')
      return dashReply(200, { object: 'list', data: [], has_more: false, next_cursor: null });
    return dashReply(200, {});
  };
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root,
    request,
    now: () => Date.UTC(2026, 11, 31, 23, 30, 0),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    i18n,
    mountGuardrails(target, permissions) {
      hookCalls++;
      hosts.push(target as FakeNode);
      const controller = mountRoutingGuardrailsPanel({
        root: target,
        document: { createElement: (tag) => new FakeNode(tag) },
        request,
        permissions: {
          routingRead: permissions?.routingRead === true,
          routingWrite: permissions?.guardrailsWrite === true,
        },
        i18n,
      });
      return {
        dispose() {
          disposed++;
          controller.dispose();
        },
      };
    },
  };
  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:ops',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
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
      guardrailsWrite: true,
      auditRead: false,
    },
  };
  dashboard.open(session);
  await flush();
  const nav = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'routing',
  );
  assert.ok(nav);
  nav.fire('click');
  await flush();
  assert.equal(hookCalls, 1);
  assert.equal(pending.length, 1, 'routing entry loads guardrails once');
  const overview = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'overview',
  );
  assert.ok(overview);
  overview.fire('click');
  assert.equal(disposed, 1, 'leaving routing disposes the panel');
  await flush();
  pending[0]?.resolve(dashReply(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] }));
  await flush();
  assert.equal(hosts[0]?.children.length, 0, 'stale GET after unmount is discarded');
  assert.ok(!textOf(root).includes(ROUTING_GUARDRAILS_COPY.en.title));

  const routingNav = all(root).find(
    (node) => node.tag === 'button' && node.attributes['data-view'] === 'routing',
  );
  assert.ok(routingNav);
  routingNav.fire('click');
  await flush();
  assert.equal(hookCalls, 2);
  assert.equal(pending.length, 2);
  pending[1]?.resolve(dashReply(200, { scopes: [baseScope({ allowedProviders: ['groq'] })] }));
  await flush();
  assert.ok(textOf(root).includes(ROUTING_GUARDRAILS_COPY.en.title));
  assert.equal(control(root, 'allowedProviders').value, 'groq');
  control(root, 'allowedProviders').value = 'nvidia';
  button(root, 'save').click();
  await flush();
  assert.equal(pending.length, 3, 'explicit save sends one PUT');
  assert.equal(guardrailCalls[2]?.method, 'PUT');
  assert.equal(guardrailCalls[2]?.signal?.aborted, false);
  dashboard.close();
  assert.equal(disposed, 2, 'logout/close disposes the panel');
  assert.equal(guardrailCalls[2]?.signal?.aborted, true, 'logout aborts the pending PUT');
  pending[2]?.resolve(
    dashReply(200, {
      scope: baseScope({ version: 9, generation: 9, allowedProviders: ['nvidia'] }),
    }),
  );
  await flush();
  assert.equal(hosts[1]?.children.length, 0, 'stale PUT after logout is discarded');
  assert.ok(!textOf(root).includes(ROUTING_GUARDRAILS_COPY.en.title));
});

test('standalone source is compact, browser-safe and free of HTML sinks', async () => {
  const source = await readFile(
    new URL('../src/management/routing-guardrails.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    source,
    /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|\bfetch\s*\(/u,
  );
  assert.doesNotMatch(source, /^import\s/mu, 'standalone module must not import server code');
  assert.match(source, /textContent/u);
  const built = await esbuild({
    stdin: { contents: source, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'IAMRouterGuardrails',
    target: 'es2022',
    minify: true,
    charset: 'utf8',
  });
  const output = built.outputFiles[0]?.text ?? '';
  assert.match(output, /mountRoutingGuardrailsPanel/u);
  const bytes = Buffer.byteLength(output);
  assert.ok(bytes <= 32_768, `serialized standalone JS must stay <= 32768 bytes, got ${bytes}`);
});

test('UTC window helper matches Lane A UTC day and month boundaries', () => {
  const windows = utcGuardrailWindows(Date.UTC(2026, 11, 31, 23, 30, 0));
  assert.ok(windows);
  assert.equal(windows.day.key, 'utc-day:2026-12-31');
  assert.equal(windows.day.startIso, '2026-12-31T00:00:00.000Z');
  assert.equal(windows.day.endIso, '2027-01-01T00:00:00.000Z');
  assert.equal(windows.month.key, 'utc-month:2026-12');
  assert.equal(windows.month.startIso, '2026-12-01T00:00:00.000Z');
  assert.equal(windows.month.endIso, '2027-01-01T00:00:00.000Z');
  assert.equal(utcGuardrailWindows(Number.NaN), null);
  assert.equal(utcGuardrailWindows(-1), null);
});
