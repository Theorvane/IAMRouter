import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en, ko } from '../src/management/i18n/index.ts';
import { playgroundStylesheet } from '../src/management/playground-css.ts';
import {
  createPlaygroundSession,
  mountPlaygroundPanel,
  type PlaygroundBlock,
  parsePlaygroundMarkdown,
} from '../src/management/playground-panel.ts';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';
import { invokeOwnedRoute } from '../src/routing/owned-route.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
};
const model = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  accountId: 'account',
  upstreamModelId: `upstream-${id}`,
  modality: 'chat',
  classificationSource: 'heuristic',
  enabled: true,
  capabilities: ['text'],
  basePath: '/v1',
  maxInputTokens: 32768,
  maxOutputTokens: 4096,
  liabilityCeilingUsd: '1',
  timeoutMs: 30000,
  ...extra,
});
const router = (id: string, modelIds: string[], extra: Record<string, unknown> = {}) => ({
  id,
  strategy: 'priority',
  enabled: true,
  sharePrompt: false,
  maxAttempts: 4,
  totalTimeoutMs: 60000,
  candidates: modelIds.map((modelId, priority) => ({ modelId, priority, weight: 1 })),
  ...extra,
});
const attempt = (candidateId: string, extra: Record<string, unknown> = {}) => ({
  attemptNumber: 1,
  stage: 0,
  candidateId,
  providerId: 'account',
  upstreamModelId: `upstream-${candidateId}`,
  status: 'succeeded',
  latencyMs: 10,
  possiblyBilled: true,
  contentDelivered: true,
  ...extra,
});
function answer(content: string, extra: Record<string, unknown> = {}) {
  return {
    response: {
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
    },
    trace: { requestId: 'req-1', strategy: 'priority', excluded: [], attempts: [attempt('one')] },
    selectedModel: 'one',
    selectedProvider: 'account',
    totalLatencyMs: 812,
    billingStatus: 'unverified',
    ...extra,
  };
}
interface Sent {
  readonly body: { model: string; messages: { role: string; content: string }[] } & Record<
    string,
    unknown
  >;
  readonly signal: AbortSignal | undefined;
}
function fixture(
  options: {
    models?: unknown[];
    routers?: unknown[];
    accounts?: unknown;
    callable?: string[] | null;
    status?: Record<string, number>;
    canSend?: boolean;
    enabled?: boolean;
    locale?: 'en' | 'ko';
    storage?: Map<string, string>;
    origin?: string;
    session?: ReturnType<typeof createPlaygroundSession>;
    canOpen?: (view: string) => boolean;
    copy?: (text: string) => Promise<void>;
    mount?: typeof mountPlaygroundPanel;
    parseMarkdown?: typeof parsePlaygroundMarkdown;
  } = {},
) {
  const root = new FakeNode('div');
  const sent: Sent[] = [];
  const calls: string[] = [];
  const copied: string[] = [];
  const visited: string[] = [];
  const storage = options.storage ?? new Map<string, string>();
  const replies: (() => Promise<{ status: number; body: unknown }>)[] = [];
  const settings = { models: [model('one'), model('two')], routers: [], ...options };
  let locale = options.locale ?? 'en';
  let time = 1000;
  let unauthorized = 0;
  const missing: string[] = [];
  const reply = (status: number, body: unknown) => ({
    status,
    ok: status < 400,
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  });
  const session = options.session ?? createPlaygroundSession('fixture-user');
  const controller = (options.mount ?? mountPlaygroundPanel)({
    root,
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    session,
    parseMarkdown: options.parseMarkdown ?? parsePlaygroundMarkdown,
    origin: options.origin ?? 'https://fixture.example',
    canSend: options.canSend ?? true,
    enabled: options.enabled ?? true,
    now: () => time,
    t: (key, vars) => {
      const text = (locale === 'ko' ? ko : en)[key as keyof typeof en] as string | undefined;
      if (text === undefined) missing.push(key);
      return (text ?? key).replace(/\{\{(\w+)\}\}/gu, (_, name: string) =>
        String(vars?.[name] ?? ''),
      );
    },
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => storage.set(key, value),
      remove: (key) => storage.delete(key),
    },
    copy:
      options.copy ??
      (async (text) => {
        copied.push(text);
      }),
    navigate: (view) => visited.push(view),
    canOpen: options.canOpen ?? (() => true),
    unauthorized: () => {
      unauthorized++;
    },
    request: async (path, init) => {
      calls.push(path);
      if (path.endsWith('/playground/test')) {
        sent.push({ body: structuredClone(init?.body) as Sent['body'], signal: init?.signal });
        const next = replies.shift();
        const aborted = new Promise<never>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
        const result = await Promise.race([
          next ? next() : Promise.resolve({ status: 200, body: answer(`Reply ${sent.length}`) }),
          aborted,
        ]);
        return reply(result.status, result.body);
      }
      const name = new URL(path, 'https://fixture.example').pathname.split('/').at(-1) ?? '';
      const status = settings.status?.[name] ?? 200;
      if (status !== 200) return reply(status, { error: 'private server detail' });
      if (name === 'registered-models')
        return reply(200, {
          data: settings.models,
          accounts:
            settings.accounts ??
            [
              ...new Set(settings.models.map((row) => (row as { accountId: string }).accountId)),
            ].map((accountId) => ({ accountId, eligible: true })),
        });
      if (name === 'router-models') return reply(200, { generation: 1, routers: settings.routers });
      const ids =
        settings.callable ??
        [...settings.models, ...settings.routers].map((row) => (row as { id: string }).id);
      return reply(200, { data: ids.map((id) => ({ id })) });
    },
  });
  const nodes = () => all(root);
  const text = () =>
    nodes()
      .flatMap((node) => [
        node.textContent ?? '',
        ...node.children.filter((child): child is string => typeof child === 'string'),
      ])
      .filter(Boolean)
      .join('\n');
  const find = (key: string) => nodes().find((node) => node.attributes['data-key'] === key);
  const get = (key: string) => {
    const node = find(key);
    assert.ok(node, `Missing control ${key}. Page:\n${text()}`);
    return node;
  };
  const type = (key: string, value: string) => {
    const node = get(key);
    node.value = value;
    node.fire('input');
  };
  return {
    root,
    sent,
    calls,
    copied,
    visited,
    storage,
    session,
    controller,
    settings,
    missing,
    nodes,
    text,
    find,
    get,
    type,
    click: (key: string) => get(key).click(),
    choose: (id: string) => {
      get('target').click();
      get(`target:${id}`).click();
    },
    say: async (value: string) => {
      type('input', value);
      get('send').click();
      await flush();
    },
    next: (status: number, body: unknown) => {
      replies.push(async () => ({ status, body }));
    },
    hold: () => {
      let release: (body: unknown) => void = () => {};
      const held = new Promise<unknown>((resolve) => {
        release = resolve;
      });
      replies.push(async () => ({ status: 200, body: await held }));
      return (body: unknown) => release(body);
    },
    setLocale: (next: 'en' | 'ko') => {
      locale = next;
      controller.refresh();
    },
    advance: (ms: number) => {
      time += ms;
    },
    unauthorized: () => unauthorized,
    history: (index = -1) => sent.at(index)?.body.messages.map((m) => [m.role, m.content]),
  };
}
const file = (name: string, content: string | Uint8Array, type = '') => ({
  name,
  type,
  size: typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength,
  arrayBuffer: async () => {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    return bytes.slice().buffer;
  },
});

test('a model answer shows who served it, latency and reported tokens', async () => {
  const f = fixture();
  await flush();
  f.choose('two');
  f.next(200, answer('Hello **there**', { trace: { attempts: [attempt('two')], excluded: [] } }));
  await f.say('Hi');
  assert.equal(f.sent[0]?.body.model, 'two');
  assert.deepEqual(f.history(), [['user', 'Hi']]);
  assert.deepEqual(Object.keys(f.sent[0]?.body ?? {}).sort(), ['messages', 'model']);
  const page = f.text();
  for (const part of ['upstream-two', 'account', '812 ms', '12 tokens (5 in, 7 out)'])
    assert.ok(page.includes(part), part);
  assert.ok(f.nodes().some((n) => n.tag === 'strong' && n.textContent === 'there'));
  assert.equal(f.get('input').value, '');
});

test('missing token usage is stated, never shown as zero', async () => {
  const f = fixture();
  await flush();
  const body = answer('Hi');
  f.next(200, { ...body, response: { choices: body.response.choices } });
  await f.say('Hi');
  assert.match(f.text(), /Tokens not reported/u);
  assert.doesNotMatch(f.text(), /0 tokens/u);
});

test('a router answer lists every attempt with the reason for the failure', async () => {
  const f = fixture({ routers: [router('router/priority', ['one', 'two'])] });
  await flush();
  f.choose('router/priority');
  f.next(
    200,
    answer('From the backup', {
      selectedModel: 'two',
      trace: {
        strategy: 'priority',
        excluded: [
          {
            candidateId: 'three',
            providerId: 'other',
            upstreamModelId: 'x',
            stage: 0,
            reason: 'cooldown',
          },
        ],
        attempts: [
          attempt('one', { status: 'failed', httpStatus: 503, errorClass: 'server-error' }),
          attempt('two', { attemptNumber: 2, latencyMs: 40 }),
        ],
      },
    }),
  );
  await f.say('Hi');
  assert.equal(f.sent[0]?.body.model, 'router/priority');
  const page = f.text();
  assert.match(page, /1 fallback/u);
  assert.match(page, /The provider had a server error \(HTTP 503\)/u);
  assert.match(page, /upstream-one/u);
  assert.match(page, /Cooling down after recent failures/u);
  assert.equal(f.get('details:1').attributes['aria-expanded'], 'true');
  f.click('details:1');
  assert.equal(f.get('details:1').attributes['aria-expanded'], 'false');
});

test('large failed router distinguishes Jev bounds, terminal stop and planned exclusions', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const f = fixture({ locale, routers: [router('router/jev', ['one', 'two'])] });
    await flush();
    f.choose('router/jev');
    f.next(502, {
      error: { code: 'upstream_failed' },
      trace: {
        strategy: 'jev',
        jev: { outcome: 'error', choice: null, fallbackReason: 'candidate-limit' },
        attempts: [
          attempt('one', {
            status: 'failed',
            httpStatus: 404,
            errorClass: 'client-error',
            disposition: 'stop',
          }),
        ],
        excluded: Array.from({ length: 2186 }, (_, i) => ({
          candidateId: `not-tried-${i}`,
          providerId: 'routeway',
          reason: 'attempt-limit',
        })),
      },
    });
    await f.say('Hi');
    const dictionary = locale === 'en' ? en : ko;
    assert.ok(f.text().includes(dictionary['playground.jevReason.candidate-limit']));
    assert.ok(f.text().includes(dictionary['playground.stoppedBeforeBackup']));
    assert.match(f.text(), /2186/u);
    assert.doesNotMatch(f.text(), /not-tried-2185/u);
    assert.ok(
      all(f.root).filter((node) => node.attributes['data-status'] === 'excluded').length < 10,
    );
    f.click('excluded:1');
    assert.match(f.text(), /not-tried-2185/u);
    assert.ok(f.text().includes(dictionary['playground.skip.attemptLimit']));
    assert.doesNotMatch(f.text(), /attempt limit was reached|최대 시도 횟수에 도달/u);
    if (locale === 'en') {
      assert.doesNotMatch(f.text(), /1 fallback/u);
      assert.match(f.text(), /The provider returned Not Found \(HTTP 404\)/u);
    }
    assert.equal(f.get('excluded:1').attributes['aria-expanded'], 'true');
    f.click('excluded:1');
    assert.doesNotMatch(f.text(), /not-tried-2185/u);
    assert.deepEqual(f.missing, []);
  }
});

test('404 attempt labels separate verified OpenAI, unverified non-OpenAI, terminal and unknown stops in EN/KO', async () => {
  const failed404 = (extra: Record<string, unknown> = {}) =>
    attempt('one', {
      status: 'failed',
      httpStatus: 404,
      errorClass: 'model-not-found',
      contentDelivered: false,
      ...extra,
    });
  const verified = failed404({
    disposition: 'failover',
    diagnosticReason: 'openai-model-not-found',
    billingGuarantee: 'verified-nonbillable',
    possiblyBilled: false,
  });
  const unverified = failed404({
    disposition: 'failover',
    diagnosticReason: 'non-openai-no-usage-404',
    billingGuarantee: 'unverified',
    possiblyBilled: true,
  });
  async function show(
    locale: 'en' | 'ko',
    responseStatus: number,
    attempts: Record<string, unknown>[],
    traceExtra: Record<string, unknown> = {},
  ) {
    const f = fixture({ locale, routers: [router('router/p', ['one', 'two'])] });
    await flush();
    f.choose('router/p');
    const trace = {
      strategy: 'priority',
      maxAttempts: 4,
      totalTimeoutMs: 60000,
      totalDurationMs: 100,
      attempts,
      excluded: [],
      ...traceExtra,
    };
    f.next(
      responseStatus,
      responseStatus === 200
        ? answer('From backup', { selectedModel: 'two', trace })
        : { error: { code: 'upstream_failed' }, trace },
    );
    await f.say('Hi');
    return f;
  }
  for (const locale of ['en', 'ko'] as const) {
    const dictionary = locale === 'en' ? en : ko;
    const withStatus = (key: keyof typeof en, status: number) =>
      dictionary['playground.attempt.withStatus']
        .replace('{{reason}}', dictionary[key])
        .replace('{{status}}', String(status));

    const verifiedPage = await show(locale, 200, [verified, attempt('two', { attemptNumber: 2 })]);
    assert.ok(verifiedPage.text().includes(withStatus('playground.attempt.missing', 404)));
    assert.ok(
      !verifiedPage.text().includes(dictionary['playground.attempt.non-openai-no-usage-404']),
    );
    assert.ok(!verifiedPage.text().includes(dictionary['playground.maybeBilled']));
    assert.doesNotMatch(verifiedPage.text(), /Eligible for fallback|Billing is unverified/u);

    const unverifiedPage = await show(locale, 200, [
      unverified,
      attempt('two', { attemptNumber: 2 }),
    ]);
    assert.ok(
      unverifiedPage.text().includes(withStatus('playground.attempt.non-openai-no-usage-404', 404)),
    );
    assert.ok(unverifiedPage.text().includes(dictionary['playground.maybeBilled']));
    assert.ok(!unverifiedPage.text().includes(withStatus('playground.attempt.missing', 404)));

    const terminalPage = await show(locale, 502, [
      failed404({
        disposition: 'stop',
        diagnosticReason: 'usage-present',
        billingGuarantee: 'unverified',
        possiblyBilled: true,
      }),
    ]);
    assert.ok(terminalPage.text().includes(withStatus('playground.attempt.missing', 404)));
    assert.ok(terminalPage.text().includes(dictionary['playground.maybeBilled']));
    assert.ok(terminalPage.text().includes(dictionary['playground.stoppedBeforeBackup']));
    assert.ok(
      !terminalPage.text().includes(dictionary['playground.attempt.non-openai-no-usage-404']),
    );

    const unknownPage = await show(locale, 502, [
      failed404({ disposition: 'failover', possiblyBilled: true }),
    ]);
    assert.ok(unknownPage.text().includes(withStatus('playground.attempt.missing', 404)));
    assert.ok(unknownPage.text().includes(dictionary['playground.maybeBilled']));
    assert.ok(
      !unknownPage.text().includes(dictionary['playground.attempt.non-openai-no-usage-404']),
    );
    assert.ok(!unknownPage.text().includes(dictionary['playground.stoppedOnAttemptBudget']));
    assert.ok(!unknownPage.text().includes(dictionary['playground.stoppedOnDeadline']));
    assert.deepEqual(verifiedPage.missing, []);
    assert.deepEqual(unverifiedPage.missing, []);
    assert.deepEqual(terminalPage.missing, []);
    assert.deepEqual(unknownPage.missing, []);
  }
});

test('budget and deadline banners show for unverified 404 failover without another attempt', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const dictionary = locale === 'en' ? en : ko;
    const unverified = attempt('one', {
      status: 'failed',
      httpStatus: 404,
      errorClass: 'model-not-found',
      disposition: 'failover',
      diagnosticReason: 'non-openai-no-usage-404',
      billingGuarantee: 'unverified',
      possiblyBilled: true,
      contentDelivered: false,
    });
    const run = async (
      attempts: Record<string, unknown>[],
      traceExtra: Record<string, unknown>,
    ) => {
      const f = fixture({ locale, routers: [router('router/p', ['one', 'two'])] });
      await flush();
      f.choose('router/p');
      const trace = {
        strategy: 'priority',
        maxAttempts: 1,
        totalTimeoutMs: 1000,
        totalDurationMs: 1000,
        attempts,
        excluded: [],
        ...traceExtra,
      };
      f.next(502, { error: { code: 'upstream_failed' }, trace });
      await f.say('Hi');
      return f;
    };
    const budget = await run([unverified], { totalDurationMs: 100 });
    assert.ok(budget.text().includes(dictionary['playground.attempt.non-openai-no-usage-404']));
    assert.ok(budget.text().includes(dictionary['playground.maybeBilled']));
    assert.ok(budget.text().includes(dictionary['playground.stoppedOnAttemptBudget']));
    const deadline = await run(
      [{ ...unverified, disposition: 'stop', fallbackReason: 'deadline-exceeded' }],
      { maxAttempts: 4 },
    );
    assert.ok(deadline.text().includes(dictionary['playground.stoppedOnDeadline']));
    assert.deepEqual(budget.missing, []);
    assert.deepEqual(deadline.missing, []);
  }
});

test('provider 422 and Jev 422 use distinct labels and Jev status is only appended when present in EN/KO', async () => {
  async function show(locale: 'en' | 'ko', trace: Record<string, unknown>) {
    const f = fixture({ locale, routers: [router('router/p', ['one', 'two'])] });
    await flush();
    f.choose('router/p');
    f.next(502, {
      error: { code: 'upstream_failed' },
      trace: {
        strategy: 'jev',
        maxAttempts: 4,
        totalTimeoutMs: 60000,
        totalDurationMs: 100,
        excluded: [],
        ...trace,
      },
    });
    await f.say('Hi');
    return f;
  }
  const failed422 = attempt('one', {
    status: 'failed',
    httpStatus: 422,
    errorClass: 'client-error',
    disposition: 'stop',
    possiblyBilled: true,
    contentDelivered: false,
  });
  const failed503 = attempt('one', {
    status: 'failed',
    httpStatus: 503,
    errorClass: 'server-error',
    disposition: 'failover',
    possiblyBilled: true,
    contentDelivered: false,
  });
  for (const locale of ['en', 'ko'] as const) {
    const dictionary = locale === 'en' ? en : ko;
    const withStatus = (key: keyof typeof en, status: number) =>
      dictionary['playground.attempt.withStatus']
        .replace('{{reason}}', dictionary[key])
        .replace('{{status}}', String(status));

    const provider = await show(locale, { attempts: [failed422] });
    assert.ok(provider.text().includes(withStatus('playground.attempt.invalid', 422)));
    assert.ok(provider.text().includes(dictionary['playground.stoppedBeforeBackup']));
    assert.ok(!provider.text().includes(dictionary['playground.jevReason.invalid-request']));

    const both = await show(locale, {
      jev: { outcome: 'error', choice: null, fallbackReason: 'invalid-request', httpStatus: 422 },
      attempts: [failed422],
    });
    assert.ok(both.text().includes(withStatus('playground.jevReason.invalid-request', 422)));
    assert.ok(both.text().includes(withStatus('playground.attempt.invalid', 422)));
    assert.equal(both.text().split('(HTTP 422)').length - 1, 2);

    const badRequest = await show(locale, {
      jev: { outcome: 'error', choice: null, fallbackReason: 'invalid-request', httpStatus: 400 },
      attempts: [failed503],
    });
    assert.ok(badRequest.text().includes(withStatus('playground.jevReason.invalid-request', 400)));

    const missingStatus = await show(locale, {
      jev: { outcome: 'error', choice: null, fallbackReason: 'invalid-request' },
      attempts: [failed503],
    });
    assert.ok(missingStatus.text().includes(dictionary['playground.jevReason.invalid-request']));
    assert.doesNotMatch(missingStatus.text(), /HTTP 422|HTTP 400/u);
    for (const page of [provider, both, badRequest, missingStatus])
      assert.deepEqual(page.missing, []);
  }
});

test('real routing traces distinguish deadline, attempt budget and terminal provider stops in EN/KO', async () => {
  async function run(
    status: number,
    elapsed: number,
    maxAttempts: number,
    totalTimeoutMs: number,
    skipFirst = false,
  ) {
    let clock = 0;
    const contacted: string[] = [];
    const store = createRoutingTraceStore();
    const result = await invokeOwnedRoute({
      principalId: 'fixture-user',
      credentialId: 'fixture-token',
      policyVersions: [],
      requestId: 'deadline-fixture',
      routeVersion: 'fixture-v1',
      modelAlias: 'router/priority',
      principalActive: true,
      statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
      routeStrategy: 'priority',
      maxAttempts,
      totalTimeoutMs,
      traceStore: store,
      registrations: [{ id: 'nvidia', providerId: 'freellmapi-10-nvidia', kind: 'direct' }],
      candidates: Array.from({ length: maxAttempts + 1 }, (_, i) => ({
        id: `candidate-${i}`,
        registrationId: 'nvidia',
        providerId: 'freellmapi-10-nvidia',
        upstreamModelId: i === 0 ? 'bigcode/starcoder2-15b' : `mock-backup-${i}`,
        priority: i,
        capabilityEligible: true,
        healthy: true,
        quotaEligible: true,
      })),
      ports: {
        now: () => clock,
        reserve: async () => ({ complete: async () => {} }),
        writeAudit: async () => {},
        writeUsage: async () => {},
        beforeAttempt: async (candidate) =>
          skipFirst && candidate.id === 'candidate-0'
            ? { allowed: false, reason: 'cooldown' }
            : { allowed: true },
        invokeDirect: async (candidate) => {
          contacted.push(candidate.id);
          clock += elapsed;
          throw new DirectProviderFailure(
            status === 503 ? 'server-error' : 'other',
            true,
            true,
            undefined,
            status,
          );
        },
        invokeOpenRouter: async () => {
          throw new Error('Unexpected mock transport');
        },
      },
    });
    assert.equal(result.status, 'failed');
    const trace = store.get('deadline-fixture');
    assert.ok(trace);
    return { trace, contacted };
  }
  const exact = await run(503, 1001, 2, 1000);
  assert.equal(exact.contacted.length, 1);
  assert.equal(exact.trace.attempts[0]?.fallbackReason, 'deadline-exceeded');
  assert.equal(exact.trace.attempts[0]?.disposition, 'stop');
  const budget = await run(503, 100, 2, 1000);
  assert.equal(budget.contacted.length, 2);
  const oneAttempt = await run(503, 100, 1, 1000);
  const nvidia = await run(404, 565, 32, 60000);
  assert.equal(nvidia.contacted.length, 1);
  assert.equal(nvidia.trace.attempts[0]?.possiblyBilled, true);
  const slowTerminal = await run(404, 1001, 2, 1000);
  const terminalAtLimit = await run(404, 1001, 1, 1000);
  const boundary = await run(503, 1000, 2, 1000);
  const skipped = await run(503, 100, 2, 1000, true);
  assert.deepEqual(
    skipped.trace.attempts.map((a) => a.attemptNumber),
    [0, 1],
  );
  const cases = [
    { trace: exact.trace, expected: 'playground.stoppedOnDeadline' },
    {
      trace: { ...exact.trace, totalTimeoutMs: undefined, totalDurationMs: undefined },
      expected: 'playground.stoppedOnDeadline',
    },
    { trace: boundary.trace, expected: 'playground.stoppedOnDeadline' },
    {
      trace: {
        ...exact.trace,
        attempts: exact.trace.attempts.map(({ fallbackReason: _reason, ...a }) => a),
      },
      expected: 'playground.stoppedOnDeadline',
    },
    { trace: budget.trace, expected: 'playground.stoppedOnAttemptBudget' },
    {
      trace: { ...budget.trace, totalDurationMs: 1001 },
      expected: 'playground.stoppedOnAttemptBudget',
    },
    { trace: oneAttempt.trace, expected: 'playground.stoppedOnAttemptBudget' },
    { trace: nvidia.trace, expected: 'playground.stoppedBeforeBackup' },
    { trace: slowTerminal.trace, expected: 'playground.stoppedBeforeBackup' },
    { trace: terminalAtLimit.trace, expected: 'playground.stoppedBeforeBackup' },
    { trace: skipped.trace, expected: undefined },
    { trace: { ...budget.trace, maxAttempts: undefined }, expected: undefined },
    {
      trace: {
        ...budget.trace,
        attempts: budget.trace.attempts.map((a) => ({ ...a, contentDelivered: true })),
      },
      expected: undefined,
    },
    {
      trace: {
        ...budget.trace,
        attempts: budget.trace.attempts.map((a) => ({ ...a, httpStatus: 404 })),
      },
      expected: undefined,
    },
    {
      trace: {
        ...exact.trace,
        attempts: exact.trace.attempts.map(
          ({ fallbackReason: _reason, contentDelivered: _content, ...a }) => a,
        ),
      },
      expected: undefined,
    },
  ];
  for (const locale of ['en', 'ko'] as const) {
    const dictionary = locale === 'en' ? en : ko;
    for (const { trace, expected } of cases) {
      const f = fixture({ locale, routers: [router('router/priority', ['one', 'two'])] });
      await flush();
      f.choose('router/priority');
      f.next(502, { error: { code: 'upstream_failed' }, trace });
      await f.say('Hi');
      for (const key of [
        'playground.stoppedOnDeadline',
        'playground.stoppedOnAttemptBudget',
        'playground.stoppedBeforeBackup',
      ]) {
        const message = dictionary[key as keyof typeof dictionary];
        assert.equal(
          f.text().includes(message),
          expected === key,
          `${locale}: ${expected}, ${key}`,
        );
      }
      assert.deepEqual(f.missing, []);
    }
  }
});

test('unknown Jev diagnostics remain generic and small exclusion lists stay visible', async () => {
  const f = fixture();
  await flush();
  f.next(
    200,
    answer('ok', {
      trace: {
        jev: { outcome: 'error', fallbackReason: 'private upstream error with secret' },
        attempts: [attempt('one')],
        excluded: [{ candidateId: 'outside-plan', reason: 'attempt-limit' }],
      },
    }),
  );
  await f.say('Hi');
  f.click('details:1');
  assert.match(f.text(), /Jev made no choice/u);
  assert.match(f.text(), /outside-plan/u);
  assert.doesNotMatch(f.text(), /private upstream|secret/u);
  assert.equal(f.find('excluded:1'), undefined);
  assert.deepEqual(f.missing, []);
});

test('follow-up messages replay the conversation without failed turns', async () => {
  const f = fixture();
  await flush();
  f.type('system', 'Be brief');
  await f.say('First');
  f.next(502, { error: { code: 'upstream_failed' }, trace: { attempts: [], excluded: [] } });
  await f.say('Second');
  await f.say('Third');
  assert.deepEqual(f.history(), [
    ['system', 'Be brief'],
    ['user', 'First'],
    ['assistant', 'Reply 1'],
    ['user', 'Second'],
    ['user', 'Third'],
  ]);
});

test('a failed request explains each attempt and can be retried on another target', async () => {
  const f = fixture();
  await flush();
  f.next(502, {
    error: { code: 'upstream_failed', message: 'private server detail' },
    trace: {
      attempts: [attempt('one', { status: 'failed', httpStatus: 401, errorClass: 'client-error' })],
      excluded: [],
    },
  });
  await f.say('Hi');
  assert.match(f.text(), /No provider could answer/u);
  assert.match(f.text(), /The provider rejected the API key \(HTTP 401\)/u);
  assert.doesNotMatch(f.text(), /private server detail/u);
  f.click('error-action');
  assert.deepEqual(f.visited, ['providers']);
  f.choose('two');
  f.click('retry');
  await flush();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1]?.body.model, 'two');
  assert.deepEqual(f.history(), [['user', 'Hi']]);
  assert.doesNotMatch(f.text(), /No provider could answer/u);
  assert.match(f.text(), /Reply 2/u);
});

test('each request failure names a next step in plain language', async () => {
  const cases: [number, unknown, RegExp][] = [
    [400, { error: { code: 'invalid_request' } }, /request was not accepted/iu],
    [403, { error: { code: 'forbidden' } }, /IAM policy does not allow/u],
    [404, { error: { code: 'unknown_model' } }, /no longer active/u],
    [429, { error: 'try_later' }, /Too many requests/u],
    [503, { error: { code: 'route_unavailable' } }, /temporarily unavailable/u],
  ];
  for (const [status, body, expected] of cases) {
    const f = fixture();
    await flush();
    f.next(status, body);
    await f.say('Hi');
    assert.match(f.text(), expected, String(status));
    assert.ok(f.find('retry'), String(status));
    f.controller.dispose();
  }
});

test('Stop aborts the request, keeps the question and offers a retry', async () => {
  const f = fixture();
  await flush();
  const release = f.hold();
  f.type('input', 'Slow question');
  f.click('send');
  await flush();
  assert.equal(f.find('send'), undefined);
  assert.match(f.text(), /Waiting for one/u);
  f.get('input').fire('keydown', { key: 'Enter' });
  assert.equal(f.sent.length, 1);
  f.click('stop');
  await flush();
  assert.equal(f.sent[0]?.signal?.aborted, true);
  release(answer('Too late'));
  await flush();
  assert.match(f.text(), /Slow question/u);
  assert.match(f.text(), /Stopped/u);
  assert.doesNotMatch(f.text(), /Too late/u);
  f.click('retry');
  await flush();
  assert.deepEqual(f.history(), [['user', 'Slow question']]);
  assert.match(f.text(), /Reply 2/u);
});

test('Clear removes the conversation after a confirmation', async () => {
  const f = fixture();
  await flush();
  await f.say('Remove me');
  f.click('clear');
  assert.match(f.text(), /Remove me/u);
  f.click('clear');
  assert.doesNotMatch(f.text(), /Remove me/u);
  assert.equal(f.session.conversations.length, 0);
  await f.say('Fresh');
  assert.deepEqual(f.history(), [['user', 'Fresh']]);
});

test('conversations keep their own target and system prompt', async () => {
  const f = fixture();
  await flush();
  f.type('system', 'First rules');
  await f.say(`${'A long opening question that keeps going '.repeat(3)}\nsecond line`);
  const first = f.session.conversations[0];
  assert.ok(first);
  assert.equal(first.title.length, 40);
  f.click('new-chat');
  assert.match(f.text(), /Send a message to start/u);
  f.choose('two');
  f.type('system', 'Second rules');
  await f.say('Another');
  assert.equal(f.session.conversations.length, 2);
  f.click(`open:${first.id}`);
  assert.equal(f.get('system').value, 'First rules');
  await f.say('Back again');
  assert.equal(f.sent.at(-1)?.body.model, 'one');
  assert.equal(f.history()?.length, 4);

  f.click(`rename:${first.id}`);
  f.type(`title:${first.id}`, 'Renamed');
  f.get(`title:${first.id}`).fire('keydown', { key: 'Enter' });
  await f.say('Again');
  assert.equal(first.title, 'Renamed');
  f.click(`delete:${first.id}`);
  assert.equal(f.session.conversations.length, 2);
  f.click(`delete:${first.id}`);
  assert.equal(f.session.conversations.length, 1);
  assert.match(f.text(), /Send a message to start/u);
});

test('finishing a rename never reopens it or swallows the click that ended it', async () => {
  const f = fixture();
  await flush();
  await f.say('First');
  const id = f.session.conversations[0]?.id ?? '';
  f.click(`rename:${id}`);
  f.type(`title:${id}`, 'By key');
  let prevented = false;
  f.get(`title:${id}`).fire('keydown', {
    key: 'Enter',
    preventDefault: () => {
      prevented = true;
    },
  });
  // Focus moves to the rename button, which the same key press would otherwise activate.
  assert.equal(prevented, true);
  f.click(`rename:${id}`);
  f.type(`title:${id}`, 'By click');
  const elsewhere = f.get('collapse-conversations');
  f.get(`title:${id}`).fire('blur');
  assert.equal(f.session.conversations[0]?.title, 'By click');
  assert.equal(f.get('collapse-conversations'), elsewhere);
  elsewhere.click();
  assert.equal(f.root.attributes['data-conversations'], 'closed');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(f.find(`title:${id}`), undefined);
});

test('the stylesheet is plain ASCII, so it renders the same without a charset', () => {
  assert.ok([...playgroundStylesheet].every((char) => char.charCodeAt(0) < 128));
});

test('leaving a running conversation stops it instead of answering in another one', async () => {
  const f = fixture();
  await flush();
  const release = f.hold();
  f.type('input', 'Slow');
  f.click('send');
  await flush();
  f.click('new-chat');
  release(answer('Late answer'));
  await flush();
  assert.equal(f.sent[0]?.signal?.aborted, true);
  assert.doesNotMatch(f.text(), /Late answer/u);
  const slow = f.session.conversations[0];
  assert.equal(slow?.turns.at(-1)?.kind, 'stopped');
});

test('sampling values are sent only when switched on, and are remembered when memory is on', async () => {
  const storage = new Map<string, string>();
  const f = fixture({ storage, session: createPlaygroundSession('fixture-user') });
  await flush();
  f.click('memory-toggle');
  f.click('sampling:temperature:switch');
  f.type('sampling:temperature', '0.3');
  f.click('sampling:topP:switch');
  f.type('sampling:topP', '0.5');
  f.click('sampling:topP:switch');
  f.click('sampling:maxTokens:switch');
  f.type('sampling:maxTokens', '64');
  await f.say('Hi');
  assert.equal(f.sent[0]?.body.temperature, 0.3);
  assert.equal(f.sent[0]?.body.max_tokens, 64);
  assert.equal('top_p' in (f.sent[0]?.body ?? {}), false);
  f.type('system', 'Private rules');
  f.choose('two');
  f.controller.dispose();
  const again = fixture({ storage, session: createPlaygroundSession('fixture-user') });
  await flush();
  await again.say('Hi');
  assert.equal(again.sent[0]?.body.model, 'two');
  assert.equal(again.sent[0]?.body.temperature, 0.3);
  assert.match(JSON.stringify([...storage]), /Private rules/u);
});

test('model limits are explained before a request is sent', async () => {
  const f = fixture({
    models: [model('one', { maxInputTokens: 700, maxOutputTokens: 100 }), model('two')],
    routers: [router('router/all', ['one', 'two'])],
  });
  await flush();
  f.choose('one');
  f.type('input', 'x'.repeat(400));
  f.click('send');
  await flush();
  assert.equal(f.sent.length, 0);
  assert.match(f.text(), /too long for one/u);
  assert.equal(f.get('input').value.length, 400);
  f.choose('router/all');
  await f.say('x'.repeat(400));
  assert.equal(f.sent.length, 1);
  f.click('new-chat');
  f.choose('one');
  f.click('sampling:maxTokens:switch');
  f.type('sampling:maxTokens', '101');
  await f.say('Hi');
  assert.equal(f.sent.length, 1);
  assert.match(f.text(), /at most 100 output tokens/u);
});

test('Enter sends, Shift+Enter and Korean composition do not', async () => {
  const f = fixture();
  await flush();
  f.type('input', '안녕');
  f.get('input').fire('keydown', { key: 'Enter', isComposing: true });
  f.get('input').fire('keydown', { key: 'Enter', keyCode: 229 });
  f.get('input').fire('keydown', { key: 'Enter', shiftKey: true });
  await flush();
  assert.equal(f.sent.length, 0);
  f.get('input').fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(f.sent.length, 1);
  f.type('input', '   ');
  f.click('send');
  await flush();
  assert.equal(f.sent.length, 1);
});

test('an empty conversation names its target, and sending returns focus to the message', async () => {
  const f = fixture();
  await flush();
  f.choose('two');
  assert.match(f.text(), /You are talking to two\./u);
  f.get('input').focused = false;
  await f.say('Hi');
  assert.equal(f.get('input').focused, true);
  const pasted = { clipboardData: { files: [file('log.txt', 'line')] } };
  f.get('input').fire('paste', pasted);
  await flush();
  assert.ok(f.find('remove-file:0'));
});

test('text files are inlined as labelled blocks and every rejection is named', async () => {
  const f = fixture();
  await flush();
  const picker = f.get('file');
  Object.assign(picker, {
    files: [
      file('notes.md', '# Title\n```\ncode\n```\n'),
      file('photo.png', 'x', 'image/png'),
      file('broken.txt', new Uint8Array([0xff, 0xfe, 0x00])),
    ],
  });
  picker.fire('change');
  await flush();
  assert.match(f.text(), /notes\.md/u);
  assert.match(f.text(), /photo\.png: only text files/u);
  assert.match(f.text(), /broken\.txt: could not be read as text/u);
  await f.say('Summarize');
  assert.equal(
    f.sent[0]?.body.messages[0]?.content,
    'Summarize\n\nnotes.md:\n````markdown\n# Title\n```\ncode\n```\n````',
  );
  const dropped = Array.from({ length: 6 }, (_, i) => file(`f${i}.txt`, 'x'));
  f.get('drop').fire('drop', { dataTransfer: { files: dropped } });
  await flush();
  assert.match(f.text(), /Up to 5 files/u);
  f.click('remove-file:0');
  await f.say('');
  assert.equal(f.sent[1]?.body.messages.at(-1)?.content.match(/f\d\.txt:/gu)?.length, 4);
});

const held = (name: string, content: string, size = content.length) => {
  let finish = () => {};
  const read = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    finish: async () => {
      finish();
      await flush();
    },
    file: {
      name,
      type: 'text/plain',
      size,
      arrayBuffer: async () => {
        await read;
        return new TextEncoder().encode(content).buffer;
      },
    },
  };
};
const drop = (f: ReturnType<typeof fixture>, ...files: unknown[]) =>
  f.get('drop').fire('drop', { dataTransfer: { files } });

test('a slow file stays with the conversation it was added to', async () => {
  const f = fixture();
  await flush();
  f.choose('one');
  await f.say('First conversation');
  const first = f.session.conversations[0]?.id ?? '';
  const slow = held('private.txt', 'PRIVATE FILE');
  drop(f, slow.file);
  await flush();
  f.type('input', 'About the file');
  f.click('send');
  await flush();
  assert.equal(f.sent.length, 1, 'a file still being read is never left out silently');
  assert.match(f.text(), /still being read/u);
  f.click('new-chat');
  f.choose('two');
  assert.equal(f.get('input').value, '');
  await slow.finish();
  assert.equal(f.find('remove-file:0'), undefined);
  await f.say('Unrelated');
  assert.equal(f.sent.at(-1)?.body.model, 'two');
  assert.doesNotMatch(JSON.stringify(f.sent), /PRIVATE FILE/u);
  f.click(`open:${first}`);
  assert.equal(f.get('input').value, 'About the file');
  assert.ok(f.find('remove-file:0'));
  f.click('send');
  await flush();
  assert.equal(f.sent.at(-1)?.body.model, 'one');
  assert.match(JSON.stringify(f.sent.at(-1)), /PRIVATE FILE/u);
});

test('a slow file is discarded with its conversation', async () => {
  for (const remove of ['clear', 'delete', 'remove-file', 'sign-out']) {
    const f = fixture();
    await flush();
    await f.say('First');
    const id = f.session.conversations[0]?.id ?? '';
    const slow = held('private.txt', 'PRIVATE FILE');
    drop(f, slow.file);
    await flush();
    const key = { clear: 'clear', delete: `delete:${id}`, 'remove-file': 'remove-file:0' }[remove];
    if (key) f.click(key);
    else f.session.clear();
    if (key && remove !== 'remove-file') f.click(key);
    await slow.finish();
    if (!key) f.choose('one');
    await f.say('Next');
    assert.equal(f.sent.length, 2, remove);
    assert.doesNotMatch(JSON.stringify(f.sent), /PRIVATE FILE/u, remove);
  }
});

test('a file that fails while another conversation is open is reported on return', async () => {
  const f = fixture();
  await flush();
  await f.say('First');
  const id = f.session.conversations[0]?.id ?? '';
  const slow = held('blank.txt', ' ', 1);
  drop(f, slow.file);
  f.click('new-chat');
  await slow.finish();
  assert.doesNotMatch(f.text(), /blank\.txt/u);
  f.click(`open:${id}`);
  assert.match(f.text(), /blank\.txt: the file is empty/u);
  assert.equal(f.find('remove-file:0'), undefined);
});

test('an unsent new chat keeps its own draft while another conversation is open', async () => {
  const f = fixture();
  await flush();
  await f.say('First');
  const id = f.session.conversations[0]?.id ?? '';
  f.click('new-chat');
  f.type('input', 'Unsent');
  drop(f, file('draft.txt', 'draft body'));
  await flush();
  f.click(`open:${id}`);
  assert.equal(f.get('input').value, '');
  assert.equal(f.find('remove-file:0'), undefined);
  f.click('new-chat');
  assert.equal(f.get('input').value, 'Unsent');
  assert.ok(f.find('remove-file:0'));
});

test('file limits also hold for files that are still being read', async () => {
  const count = fixture();
  await flush();
  const six = Array.from({ length: 6 }, (_, i) => held(`f${i}.txt`, String(i)));
  for (const item of six) drop(count, item.file);
  await flush();
  assert.match(count.text(), /Up to 5 files/u);
  for (const item of six) await item.finish();
  await count.say('Send');
  assert.equal(count.sent[0]?.body.messages[0]?.content.match(/f\d\.txt:/gu)?.length, 5);

  const bytes = fixture({ models: [model('one', { maxInputTokens: 262144 })] });
  await flush();
  const two = ['a.txt', 'b.txt'].map((name) => held(name, name.repeat(24000), 120000));
  for (const item of two) drop(bytes, item.file);
  await flush();
  assert.match(bytes.text(), /b\.txt: attached files can total at most 200 KB/u);
  for (const item of two) await item.finish();
  await bytes.say('Send');
  const sent = bytes.sent[0]?.body.messages[0]?.content ?? '';
  assert.ok(sent.includes('a.txt:') && !sent.includes('b.txt:'));

  // A failed read gives its place back.
  const freed = fixture();
  await flush();
  drop(freed, file('bad.txt', new Uint8Array([0xff])), ...six.slice(0, 4).map((x) => x.file));
  await flush();
  drop(freed, file('last.txt', 'x'));
  await flush();
  assert.ok(freed.find('remove-file:4'));
});

test('no activated model leads to the Models page', async () => {
  for (const options of [
    { models: [] },
    { models: [model('one', { enabled: false })], routers: [router('r', ['one'])] },
  ]) {
    const f = fixture(options);
    await flush();
    assert.match(f.text(), /No activated models/u);
    assert.equal(f.find('input'), undefined);
    f.click('state-action');
    assert.deepEqual(f.visited, ['models']);
  }
});

test('account problems and IAM limits are distinguished from an empty list', async () => {
  const blocked = fixture({
    accounts: [{ accountId: 'account', eligible: false, reason: 'account_disabled' }],
  });
  await flush();
  assert.match(blocked.text(), /provider account needs attention/u);
  blocked.click('state-action');
  assert.deepEqual(blocked.visited, ['providers']);

  const denied = fixture({ callable: [] });
  await flush();
  assert.match(denied.text(), /IAM policy does not allow you to call/u);
  denied.click('state-action');
  assert.deepEqual(denied.visited, ['iam']);

  const closed = fixture({ callable: [], canOpen: (view) => view !== 'iam' });
  await flush();
  assert.equal(closed.find('state-action'), undefined);

  const partial = fixture({ callable: ['two'], routers: [router('r', ['one'])] });
  await flush();
  partial.click('target');
  assert.equal(partial.find('target:one'), undefined);
  assert.equal(partial.find('target:r'), undefined);
  assert.ok(partial.find('target:two'));
});

const refresh = async (f: ReturnType<typeof fixture>) => {
  f.next(503, { error: { code: 'route_unavailable' } });
  await f.say('Reload the lists');
};
const offered = (f: ReturnType<typeof fixture>) => {
  f.click('target');
  const ids = f
    .nodes()
    .map((node) => node.attributes['data-key'] ?? '')
    .filter((key) => key.startsWith('target:'));
  f.click('target');
  return ids;
};

test('malformed account diagnostics never bring back an excluded model', async () => {
  const excluded = [
    { accountId: 'account', eligible: false, reason: 'account_disabled' },
    { accountId: 'other', eligible: true },
  ];
  const models = [model('one'), model('two', { accountId: 'other' })];
  const routers = [router('r/blocked', ['one'])];
  for (const malformed of [
    [{ accountId: 'account', eligible: 'false' }, excluded[1]],
    [excluded[1], null],
    [{ eligible: true }, excluded[1]],
    { rows: excluded },
    null,
  ]) {
    const f = fixture({ models, routers, accounts: excluded });
    await flush();
    assert.deepEqual(offered(f), ['target:two']);
    f.settings.accounts = malformed;
    // `null` stands for an absent field, which the fixture would otherwise fill in.
    if (malformed === null) f.settings.accounts = false;
    await refresh(f);
    assert.deepEqual(offered(f), ['target:two'], JSON.stringify(malformed));
    assert.match(f.text(), /Could not refresh the list/u);
    assert.doesNotMatch(f.text(), /playground\.\w/u, 'every label is translated');
    f.settings.accounts = excluded;
    f.click('reload-targets');
    await flush();
    assert.doesNotMatch(f.text(), /Could not refresh the list/u);

    const first = fixture({ models, accounts: malformed ?? false });
    await flush();
    assert.equal(first.find('send'), undefined);
    assert.match(first.text(), /Could not load models and routers/u);
    first.settings.accounts = excluded;
    first.click('state-action');
    await flush();
    assert.deepEqual(offered(first), ['target:two']);
  }
  const unlisted = fixture({ models, accounts: [excluded[1]] });
  await flush();
  assert.deepEqual(offered(unlisted), ['target:two']);
});

test('a failed or malformed callable list never widens the choices', async () => {
  const f = fixture({ callable: ['two'] });
  await flush();
  assert.deepEqual(offered(f), ['target:two']);
  f.settings.status = { models: 503 };
  await refresh(f);
  assert.deepEqual(offered(f), ['target:two']);
  assert.match(f.text(), /Could not refresh the list/u);
  f.settings.status = {};
  f.click('reload-targets');
  await flush();
  assert.doesNotMatch(f.text(), /Could not refresh the list/u);
  assert.deepEqual(offered(f), ['target:two']);

  const first = fixture({ callable: ['two'], status: { models: 503 } });
  await flush();
  assert.equal(first.find('send'), undefined);
  assert.match(first.text(), /Could not load models and routers/u);
  first.settings.status = {};
  first.click('state-action');
  await flush();
  assert.deepEqual(offered(first), ['target:two']);

  const denied = fixture({ status: { models: 403 } });
  await flush();
  assert.match(denied.text(), /You do not have access/u);

  const malformed = fixture({ callable: [1 as unknown as string] });
  await flush();
  assert.match(malformed.text(), /Could not load models and routers/u);
});

test('permission, disabled and unavailable states each explain what to do', async () => {
  const readOnly = fixture({ canSend: false });
  await flush();
  assert.match(readOnly.text(), /routing:WriteConfiguration/u);
  assert.equal(readOnly.find('send'), undefined);

  const off = fixture({ enabled: false });
  await flush();
  assert.match(off.text(), /not enabled on this server/u);
  assert.deepEqual(off.calls, []);

  const denied = fixture({ status: { 'registered-models': 403 } });
  await flush();
  assert.match(denied.text(), /You do not have access/u);

  const down = fixture({ status: { 'router-models': 503 } });
  await flush();
  assert.match(down.text(), /Could not load/u);
  assert.doesNotMatch(down.text(), /private server detail/u);
  down.settings.status = {};
  down.click('state-action');
  await flush();
  assert.ok(down.find('send'));
});

test('an expired session clears the page and stops', async () => {
  const f = fixture();
  await flush();
  f.next(401, { error: 'unauthorized' });
  await f.say('Hi');
  assert.equal(f.unauthorized(), 1);
  assert.equal(f.root.children.length, 0);
});

test('a target that disappears is replaced after a reload', async () => {
  const f = fixture();
  await flush();
  f.settings.models = [model('two')];
  f.next(404, { error: { code: 'unknown_model' } });
  await f.say('Hi');
  f.click('retry');
  await flush();
  assert.equal(f.sent.at(-1)?.body.model, 'two');
});

test('the target list filters by name and works from the keyboard', async () => {
  const f = fixture({
    models: [model('alpha'), model('beta', { displayName: 'Beta Large' })],
    routers: [router('router/fast', ['alpha'], { strategy: 'latency' })],
  });
  await flush();
  f.click('target');
  f.type('target-search', 'large');
  assert.equal(f.find('target:alpha'), undefined);
  assert.ok(f.find('target:beta'));
  f.type('target-search', 'nothing');
  assert.match(f.text(), /No match/u);
  f.type('target-search', '');
  f.get('target-search').fire('keydown', { key: 'ArrowDown' });
  f.get('target-search').fire('keydown', { key: 'Enter' });
  assert.equal(f.find('target-search'), undefined);
  await f.say('Hi');
  assert.equal(f.sent[0]?.body.model, 'alpha');
  f.click('target');
  f.get('target-search').fire('keydown', { key: 'Escape' });
  assert.equal(f.find('target-search'), undefined);
});

test('conversations survive leaving the page, and a running request is stopped', async () => {
  const session = createPlaygroundSession();
  const first = fixture({ session });
  await flush();
  await first.say('Keep me');
  first.hold();
  first.type('input', 'Interrupted');
  first.click('send');
  await flush();
  first.controller.dispose();
  await flush();
  assert.equal(first.sent.at(-1)?.signal?.aborted, true);
  const second = fixture({ session });
  await flush();
  assert.match(second.text(), /Keep me/u);
  assert.match(second.text(), /Stopped/u);
  session.clear();
  const third = fixture({ session });
  await flush();
  assert.doesNotMatch(third.text(), /Keep me/u);
});

test('answers copy as text and note truncation, refusal, reasoning and empty output', async () => {
  const f = fixture();
  await flush();
  const respond = (message: Record<string, unknown>, finish = 'stop') => ({
    ...answer(''),
    response: { choices: [{ message, finish_reason: finish }] },
  });
  f.next(200, respond({ content: 'Partial **text**', reasoning: 'My thinking' }, 'length'));
  await f.say('One');
  assert.match(f.text(), /output limit/u);
  assert.match(f.text(), /My thinking/u);
  f.click('copy:1');
  await flush();
  assert.deepEqual(f.copied, ['Partial **text**']);
  f.next(200, respond({ content: null, refusal: 'I cannot help' }));
  await f.say('Two');
  assert.match(f.text(), /I cannot help/u);
  f.next(200, respond({ content: null }));
  await f.say('Three');
  assert.match(f.text(), /returned no text/u);
});

test('Korean and English cover every state and switch without losing a draft', async () => {
  const f = fixture({ locale: 'ko' });
  await flush();
  f.type('input', '초안');
  assert.match(f.text(), /메시지를 보내/u);
  f.setLocale('en');
  assert.match(f.text(), /Send a message to start/u);
  assert.equal(f.get('input').value, '초안');
  f.setLocale('ko');
  f.next(502, {
    error: { code: 'upstream_failed' },
    trace: {
      attempts: [attempt('one', { status: 'failed', httpStatus: 429, errorClass: 'rate-limit' })],
      excluded: [],
    },
  });
  await f.say('안녕');
  assert.match(f.text(), /HTTP 429/u);
  assert.deepEqual(f.missing, []);
  const keys = Object.keys(en).filter((key) => key.startsWith('playground.'));
  assert.ok(keys.length > 40);
  for (const key of keys as (keyof typeof en)[]) assert.ok(ko[key], key);
});

test('the panel runs from its own source text, as the built-in console serves it', async () => {
  // A reference to anything outside a function would throw here and break /management.js.
  const alone = <T>(source: T): T => new Function(`'use strict'; return (${source});`)() as T;
  const f = fixture({
    mount: alone(mountPlaygroundPanel),
    parseMarkdown: alone(parsePlaygroundMarkdown),
    session: alone(createPlaygroundSession)(),
    routers: [router('router/all', ['one', 'two'])],
  });
  await flush();
  f.next(200, answer('| A | B |\n| - | - |\n| 1 | 2 |\n\n- one\n  - [two](https://example.com)'));
  await f.say('Hi');
  assert.ok(f.nodes().some((node) => node.tag === 'table'));
  assert.ok(f.nodes().some((node) => node.attributes.href === 'https://example.com'));
  f.next(502, { error: { code: 'upstream_failed' }, trace: { attempts: [], excluded: [] } });
  await f.say('Again');
  assert.match(f.text(), /No provider could answer/u);
});

test('Markdown becomes a plain tree: no HTML, no unsafe links', () => {
  const blocks = parsePlaygroundMarkdown(
    [
      '# Title',
      '',
      'Text with `code`, **bold**, *soft* and [site](https://example.com/a).',
      '[bad](javascript:alert(1)) <img src=x onerror=alert(1)>',
      '',
      '- one',
      '  - nested',
      '- two',
      '',
      '3. three',
      '4. four',
      '',
      '> quoted',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '```ts',
      'const a = "**not bold**";',
      '```',
      '---',
      '```',
      'unclosed',
    ].join('\n'),
  );
  assert.deepEqual(
    blocks.map((block: PlaygroundBlock) => block.type),
    ['heading', 'paragraph', 'list', 'list', 'quote', 'table', 'code', 'rule', 'code'],
  );
  const json = JSON.stringify(blocks);
  assert.ok(json.includes('{"type":"link","text":"site","href":"https://example.com/a"}'));
  assert.equal(json.match(/"type":"link"/gu)?.length, 1);
  assert.ok(json.includes('<img src=x onerror=alert(1)>'));
  assert.ok(json.includes('"start":3'));
  assert.ok(json.includes('const a = \\"**not bold**\\";'));
});

test('hostile Markdown stays fast', () => {
  const started = performance.now();
  for (const text of ['*', '`', '**', '[', '[a](', '| ', '> ', '- ', '#'])
    parsePlaygroundMarkdown(text.repeat(Math.floor(200000 / text.length)));
  parsePlaygroundMarkdown('```\n'.repeat(20000));
  assert.ok(performance.now() - started < 3000);
});

test('Playground refuses malformed execution eligibility instead of offering a stale target', async () => {
  const f = fixture({
    models: [
      model('one', {
        execution: {
          liveEndpoint: '/v1/embeddings',
          canActivate: true,
          requiresConfirmation: false,
          routingEligibility: 'eligible',
        },
      }),
    ],
    callable: ['one'],
  });
  await flush();
  if (f.find('target')) f.click('target');
  assert.equal(f.find('target:one'), undefined);
  assert.match(f.text(), /server did not answer as expected/u);
});

test('Playground exposes only strictly chat models and drops non-chat, unknown, and heuristic non-chat targets', async () => {
  const f = fixture({
    models: [
      model('chat-1', { modality: 'chat', classificationSource: 'provider' }),
      model('img-1', { modality: 'image', classificationSource: 'provider' }),
      model('vid-1', { modality: 'video', classificationSource: 'provider' }),
      model('unk-1', { modality: 'unknown', classificationSource: 'unknown' }),
      model('heur-1', { modality: 'video', classificationSource: 'heuristic' }),
      model('missing-modality', { modality: undefined, classificationSource: undefined }),
    ],
    routers: [router('router/only-image', ['img-1']), router('router/mixed', ['img-1', 'chat-1'])],
    callable: [
      'chat-1',
      'img-1',
      'vid-1',
      'unk-1',
      'heur-1',
      'missing-modality',
      'router/only-image',
      'router/mixed',
    ],
  });
  await flush();
  f.click('target');
  assert.ok(f.find('target:router/mixed'));
  assert.ok(f.find('target:chat-1'));
  assert.match(f.text(), /Live API: Chat completions/u);
  assert.doesNotMatch(f.text(), /Unclassified/u);
  for (const id of ['img-1', 'vid-1', 'unk-1', 'heur-1', 'missing-modality', 'router/only-image'])
    assert.equal(f.find(`target:${id}`), undefined, id);
});

test('THE-263: Playground renders bounded EN/KO Jev shortlist counts and reason safely without leaking untrusted values', async () => {
  const serializedMount = new Function(
    `'use strict'; return (${mountPlaygroundPanel});`,
  )() as typeof mountPlaygroundPanel;
  const f = fixture({
    routers: [router('router/custom-1', ['one', 'two'], { strategy: 'jev', maxAttempts: 32 })],
    locale: 'en',
    mount: serializedMount,
  });
  await flush();
  f.choose('router/custom-1');
  f.next(
    200,
    answer('Shortlisted reply', {
      selectedModel: 'two',
      trace: {
        requestId: 'req-shortlist-1',
        strategy: 'jev',
        maxAttempts: 32,
        jev: {
          outcome: 'selected',
          choice: 'two',
          shortlist: {
            eligibleCount: 2124,
            shortlistedCount: 218,
            omittedCount: 1906,
            reason: 'candidate-and-state-limit',
          },
        },
        attempts: [
          attempt('one', {
            status: 'failed',
            httpStatus: 404,
            errorClass: 'model-not-found',
            disposition: 'failover',
            possiblyBilled: false,
          }),
          attempt('two', { attemptNumber: 2, latencyMs: 35 }),
        ],
        excluded: [],
      },
    }),
  );
  await f.say('Hello');
  assert.match(
    f.text(),
    /Jev shortlisted 218 of 2124 eligible candidates \(candidate and state caps\)/u,
  );
  assert.doesNotMatch(f.text(), /255-candidate|32,768/u);

  f.setLocale('ko');
  assert.match(f.text(), /Jev 후보 2124개 중 218개 선별 \(후보 수·상태 한도\)/u);
  assert.deepEqual(f.missing, []);

  // Unknown shortlist reason never leaks raw text into DOM
  f.setLocale('en');
  f.next(200, {
    ...answer('Fallback'),
    trace: {
      requestId: 'req-shortlist-bad',
      strategy: 'jev',
      maxAttempts: 32,
      jev: {
        outcome: 'selected',
        choice: 'one',
        shortlist: {
          eligibleCount: 300,
          shortlistedCount: 255,
          omittedCount: 45,
          reason: 'raw-secret-reason-xyz',
        },
      },
      attempts: [attempt('one')],
      excluded: [],
    },
  });
  await f.say('Check');
  f.click('details:3');
  assert.doesNotMatch(f.text(), /raw-secret-reason-xyz/u);
});

test('#1223: Playground shows a copyable external curl example that follows selection, supports EN/KO, and uses placeholder-only auth', async () => {
  const alone = <T>(source: T): T => new Function(`'use strict'; return (${source});`)() as T;
  const f = fixture({
    mount: alone(mountPlaygroundPanel),
    parseMarkdown: alone(parsePlaygroundMarkdown),
    session: alone(createPlaygroundSession)(),
    models: [model('one', { displayName: 'Model One' }), model('two')],
    routers: [router('router/priority', ['one', 'two'], { displayName: 'Priority Router' })],
  });
  await flush();

  const expectedRouterCurl = `curl 'https://llm.sanhouse.kr/v1/chat/completions' -H 'Authorization: Bearer <proxy-token>' -H 'Content-Type: application/json' --data '${JSON.stringify({ model: 'router/priority', messages: [{ role: 'user', content: 'Hello' }], stream: false })}'`;
  const pre = f.get('api-example');
  assert.equal(pre.tag, 'pre');
  const initialPreText = pre.textContent ?? '';
  assert.ok(initialPreText.includes('Base URL: https://llm.sanhouse.kr/v1'));
  assert.ok(initialPreText.includes('Authorization: Bearer <proxy-token>'));
  assert.ok(initialPreText.includes(expectedRouterCurl));
  assert.doesNotMatch(initialPreText, /Priority Router/u);
  assert.doesNotMatch(initialPreText, /\bogp_[A-Za-z0-9_-]+/u);

  const enPage = f.text();
  assert.match(enPage, /External API access/u);
  assert.match(enPage, /llm:InvokeModel/u);
  assert.match(enPage, /llm:UseProvider/u);
  assert.match(enPage, /Proxy Tokens/u);
  assert.match(enPage, /Administrator status does not bypass inference IAM/u);
  assert.match(enPage, /\/v1/u);
  assert.match(enPage, /\/api\/v1/u);
  assert.match(enPage, /Authelia/u);

  f.click('copy-api-example');
  await flush();
  assert.deepEqual(f.copied, [expectedRouterCurl]);
  assert.match(f.text(), /API example copied\./u);

  f.choose('two');
  const expectedModelCurl = `curl 'https://llm.sanhouse.kr/v1/chat/completions' -H 'Authorization: Bearer <proxy-token>' -H 'Content-Type: application/json' --data '${JSON.stringify({ model: 'two', messages: [{ role: 'user', content: 'Hello' }], stream: false })}'`;
  const updatedPreText = f.get('api-example').textContent ?? '';
  assert.ok(updatedPreText.includes(expectedModelCurl));
  assert.doesNotMatch(updatedPreText, /router\/priority/u);

  f.click('copy-api-example');
  await flush();
  assert.deepEqual(f.copied, [expectedRouterCurl, expectedModelCurl]);

  f.setLocale('ko');
  const koPage = f.text();
  assert.match(koPage, /외부 API 접근/u);
  assert.match(koPage, /llm:InvokeModel/u);
  assert.match(koPage, /llm:UseProvider/u);
  assert.match(koPage, /프록시 토큰/u);
  assert.match(koPage, /관리자도 추론 IAM을 우회할 수 없습니다/u);
  assert.match(koPage, /API 예제 복사/u);
  assert.ok((f.get('api-example').textContent ?? '').includes(expectedModelCurl));
  assert.deepEqual(f.missing, []);
});

test('#1223: external curl example safely escapes untrusted target IDs and handles copy failure and non-ready states', async () => {
  const hostileId = `bad'"><img src=x onerror=alert(1)>$(whoami)\nline2`;
  const f = fixture({
    models: [model(hostileId)],
    copy: async () => {
      throw new Error('clipboard denied');
    },
  });
  await flush();

  assert.equal(
    f.nodes().some((node) => node.tag === 'img' || node.tag === 'script'),
    false,
  );
  const preText = f.get('api-example').textContent ?? '';
  const escapedPayload = JSON.stringify({
    model: hostileId,
    messages: [{ role: 'user', content: 'Hello' }],
    stream: false,
  }).replaceAll("'", "'\\''");
  const expectedCurl = `curl 'https://llm.sanhouse.kr/v1/chat/completions' -H 'Authorization: Bearer <proxy-token>' -H 'Content-Type: application/json' --data '${escapedPayload}'`;
  assert.ok(preText.includes(expectedCurl));
  // The curl line itself remains single-line even when the target ID contains a newline.
  assert.equal(preText.split('\n').length, 3);

  f.click('copy-api-example');
  await flush();
  assert.match(f.text(), /Could not copy/u);

  const syncThrow = fixture({
    models: [model('one')],
    copy: () => {
      throw new TypeError('Cannot read properties of undefined (reading writeText)');
    },
  });
  await flush();
  assert.doesNotThrow(() => syncThrow.click('copy-api-example'));
  await flush();
  assert.match(syncThrow.text(), /Could not copy/u);
  const liveStatus = syncThrow.nodes().find((node) => node.attributes.role === 'status');
  assert.equal(liveStatus?.textContent, en['playground.copyFailed']);

  const nonReadyCases: Parameters<typeof fixture>[0][] = [
    { canSend: false },
    { models: [] },
    { status: { models: 403 } },
  ];
  for (const options of nonReadyCases) {
    const nonReady = fixture(options);
    await flush();
    assert.equal(nonReady.find('api-example'), undefined);
    assert.equal(nonReady.find('copy-api-example'), undefined);
  }

  assert.match(playgroundStylesheet, /\.pg-api-pre\s*\{[^}]*white-space:\s*pre-wrap/u);
  assert.match(playgroundStylesheet, /\.pg-api-pre\s*\{[^}]*overflow-wrap:\s*anywhere/u);
  assert.doesNotMatch(playgroundStylesheet, /#[0-9a-f]{3,8}\b/iu);
});

test('structured Playground timeout and bare proxy HTTP 504 use distinct EN/KO guidance', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const dictionary = locale === 'en' ? en : ko;
    const structured = fixture({ locale, routers: [router('router/p', ['one', 'two'])] });
    await flush();
    structured.choose('router/p');
    structured.next(504, {
      error: {
        code: 'playground_timeout',
        message: 'The Playground request exceeded its time limit.',
      },
      request_id: 'req-timeout-structured',
      trace: {
        requestId: 'req-timeout-structured',
        strategy: 'priority',
        maxAttempts: 2,
        totalTimeoutMs: 16000,
        totalDurationMs: 16000,
        excluded: [],
        attempts: [
          attempt('one', {
            status: 'failed',
            errorClass: 'timeout',
            disposition: 'stop',
            fallbackReason: 'deadline-exceeded',
            diagnosticReason: 'timeout',
            retryBlockedBy: 'deadline',
            latencyMs: 7000,
            contentDelivered: false,
          }),
        ],
      },
    });
    await structured.say('Hi');
    const structuredText = structured.text();
    assert.ok(structuredText.includes(dictionary['playground.error.timeout']), locale);
    assert.ok(structuredText.includes(dictionary['playground.error.timeout.next']), locale);
    assert.ok(structuredText.includes('req-timeout-structured'), locale);
    assert.ok(structuredText.includes(dictionary['playground.attempt.timeout']), locale);
    assert.equal(
      structuredText.includes(dictionary['playground.error.proxyTimeout']),
      false,
      locale,
    );
    assert.deepEqual(structured.missing, []);

    const bare = fixture({ locale, routers: [router('router/p', ['one', 'two'])] });
    await flush();
    bare.choose('router/p');
    bare.next(504, new Error('<html>504 Gateway Time-out</html>'));
    await bare.say('Hi');
    const bareText = bare.text();
    assert.ok(bareText.includes(dictionary['playground.error.proxyTimeout']), locale);
    assert.ok(bareText.includes(dictionary['playground.error.proxyTimeout.next']), locale);
    assert.equal(bareText.includes(dictionary['playground.error.timeout']), false, locale);
    assert.doesNotMatch(bareText, /Request ID:|req-timeout-structured/iu);
    assert.equal(bare.find('retry'), undefined, locale);
    assert.deepEqual(bare.missing, []);
  }
});

test('#1306 session memory is off by default and writes nothing until opt-in', async () => {
  const storage = new Map<string, string>();
  const f = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.equal(f.get('memory-toggle').attributes.role, 'switch');
  f.choose('two');
  f.click('sampling:temperature:switch');
  f.type('sampling:temperature', '0.3');
  f.type('system', 'Private rules');
  await f.say('Remember nothing');
  assert.equal(storage.size, 0);
  f.controller.dispose();
  const again = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.doesNotMatch(again.text(), /Remember nothing/u);
  assert.match(again.text(), /Send a message to start/u);
  assert.equal(again.get('memory-toggle').attributes['aria-checked'], 'false');
});

test('#1306 opt-in persists conversations and restores them on reload', async () => {
  const storage = new Map<string, string>();
  const f = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  f.click('memory-toggle');
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'true');
  assert.equal(storage.size, 1);
  f.choose('two');
  await f.say('Hello memory');
  assert.match(f.text(), /Hello memory/u);
  assert.ok([...storage.values()].some((value) => value.includes('Hello memory')));
  f.controller.dispose();
  const again = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.equal(again.get('memory-toggle').attributes['aria-checked'], 'true');
  assert.match(again.text(), /Hello memory/u);
  assert.match(again.text(), /Reply 1/u);
  assert.ok(again.find('open:c1'));
  await again.say('Next turn');
  assert.equal(again.sent[0]?.body.model, 'two');
  assert.deepEqual(again.history(), [
    ['user', 'Hello memory'],
    ['assistant', 'Reply 1'],
    ['user', 'Next turn'],
  ]);
  assert.deepEqual(again.missing, []);
});

test('#1306 opt-out, clear/delete, explicit memory delete and sign-out wipe stored memory immediately', async () => {
  const storage = new Map<string, string>();
  const f = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  f.click('memory-toggle');
  await f.say('Toggle me off');
  assert.equal(storage.size, 1);
  f.click('memory-toggle');
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.equal(storage.size, 0);

  f.click('memory-toggle');
  await f.say('Clear me');
  assert.equal(storage.size, 1);
  f.click('clear');
  f.click('clear');
  assert.equal(f.session.conversations.length, 0);
  assert.equal(storage.size, 0);
  f.controller.dispose();

  const second = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  second.click('memory-toggle');
  await second.say('Delete saved');
  assert.equal(storage.size, 1);
  second.click('memory-clear');
  assert.equal(second.session.conversations.length, 0);
  assert.equal(storage.size, 0);
  assert.equal(second.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.match(second.text(), /Send a message to start/u);

  second.click('memory-toggle');
  await second.say('Logout me');
  assert.equal(storage.size, 1);
  second.session.clear();
  assert.equal(storage.size, 0);
});

test('#1306 principal and origin scope keys isolate stored conversations', async () => {
  const storage = new Map<string, string>();
  const alice = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  alice.click('memory-toggle');
  await alice.say('Alice private');
  assert.equal(storage.size, 1);
  const aliceKey = [...storage.keys()][0] ?? '';
  assert.match(aliceKey, /alice/u);
  assert.match(aliceKey, /fixture\.example/u);
  alice.controller.dispose();

  const bob = fixture({ storage, session: createPlaygroundSession('bob') });
  await flush();
  assert.equal(bob.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.doesNotMatch(bob.text(), /Alice private/u);
  bob.click('memory-toggle');
  await bob.say('Bob private');
  assert.equal(storage.size, 2);
  const bobKey = [...storage.keys()].find((key) => key !== aliceKey) ?? '';
  assert.match(bobKey, /bob/u);
  bob.controller.dispose();

  const aliceAgain = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.match(aliceAgain.text(), /Alice private/u);
  assert.doesNotMatch(aliceAgain.text(), /Bob private/u);
  aliceAgain.controller.dispose();

  const otherOrigin = fixture({
    storage,
    session: createPlaygroundSession('alice'),
    origin: 'https://other.example',
  });
  await flush();
  assert.equal(otherOrigin.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.doesNotMatch(otherOrigin.text(), /Alice private/u);
});

test('#1306 stored memory excludes secrets, auth headers and provider blobs', async () => {
  const storage = new Map<string, string>();
  const f = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  f.click('memory-toggle');
  await f.say('Safe prompt');
  const key = [...storage.keys()][0] ?? '';
  const saved = JSON.parse(storage.get(key) ?? '{}') as {
    apiKey?: string;
    authorization?: string;
    conversations?: { turns?: Record<string, unknown>[] }[];
  };
  saved.apiKey = 'top-level-secret-key';
  saved.authorization = 'Bearer top-level-secret';
  const turns = saved.conversations?.[0]?.turns ?? [];
  if (turns[0]) {
    turns[0].apiKey = 'turn-secret-key';
    turns[0].authorization = 'Bearer turn-secret';
    turns[0].cookie = 'session=turn-secret';
    turns[0].headers = { authorization: 'Bearer header-secret' };
  }
  if (turns[1]) turns[1].thoughtSignature = 'provider-blob-secret';
  storage.set(key, JSON.stringify(saved));
  f.controller.dispose();

  const again = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.match(again.text(), /Safe prompt/u);
  await again.say('Next');
  await flush();
  const raw = JSON.stringify([...storage]);
  for (const secret of [
    'top-level-secret-key',
    'top-level-secret',
    'turn-secret-key',
    'turn-secret',
    'header-secret',
    'provider-blob-secret',
  ])
    assert.ok(!raw.includes(secret), secret);
  assert.deepEqual(
    again.sent[0]?.body.messages.map((message) => Object.keys(message).sort()),
    [
      ['content', 'role'],
      ['content', 'role'],
      ['content', 'role'],
    ],
  );
  assert.ok(!JSON.stringify(again.sent[0]?.body).includes('secret'));
});

test('#1306 malformed and oversized stored payloads are discarded safely', async () => {
  const storage = new Map<string, string>();
  const first = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  first.click('memory-toggle');
  const key = [...storage.keys()][0] ?? '';
  first.controller.dispose();

  storage.set(key, '{broken-json');
  const broken = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.equal(broken.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.equal(broken.session.conversations.length, 0);
  assert.equal(storage.has(key), false);
  assert.match(broken.text(), /Send a message to start/u);
  broken.controller.dispose();

  storage.set(
    key,
    JSON.stringify({
      optIn: true,
      target: 'one',
      conversations: [
        {
          id: 'c1',
          title: 'Bad role',
          target: 'one',
          systemPrompt: '',
          turns: [{ role: 'system', text: 'do evil' }],
        },
      ],
    }),
  );
  const badRole = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.equal(badRole.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.equal(badRole.session.conversations.length, 0);
  assert.equal(storage.has(key), false);
  assert.doesNotMatch(badRole.text(), /do evil/u);
  await badRole.say('Safe after bad');
  assert.deepEqual(badRole.history(), [['user', 'Safe after bad']]);
  badRole.controller.dispose();

  storage.set(
    key,
    JSON.stringify({
      optIn: true,
      target: 'one',
      conversations: [
        {
          id: 'c1',
          title: 'Huge',
          target: 'one',
          systemPrompt: '',
          turns: [{ role: 'user', text: 'x'.repeat(600000) }],
        },
      ],
    }),
  );
  const huge = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  assert.equal(huge.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.equal(huge.session.conversations.length, 0);
  assert.equal(storage.has(key), false);
  assert.match(huge.text(), /Send a message to start/u);
});

test('#1306 restored history replays only chat messages across model switches', async () => {
  const storage = new Map<string, string>();
  const f = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  f.click('memory-toggle');
  f.choose('one');
  await f.say('First prompt');
  f.choose('two');
  await f.say('Second prompt');
  assert.equal(f.sent[1]?.body.model, 'two');
  for (const message of f.sent[1]?.body.messages ?? [])
    assert.deepEqual(Object.keys(message).sort(), ['content', 'role']);
  assert.doesNotMatch(
    JSON.stringify([...storage]),
    /thoughtSignature|providerMetadata|requestId|"trace"/u,
  );
  f.controller.dispose();

  const again = fixture({ storage, session: createPlaygroundSession('alice') });
  await flush();
  again.choose('one');
  await again.say('Third prompt');
  assert.equal(again.sent[0]?.body.model, 'one');
  assert.deepEqual(
    again.sent[0]?.body.messages.map((message) => message.role),
    ['user', 'assistant', 'user', 'assistant', 'user'],
  );
  for (const message of again.sent[0]?.body.messages ?? [])
    assert.deepEqual(Object.keys(message).sort(), ['content', 'role']);
});

test('#1306 oversize context fails clearly with zero extra model calls', async () => {
  const storage = new Map<string, string>();
  const f = fixture({
    storage,
    session: createPlaygroundSession('alice'),
    models: [model('one', { maxInputTokens: 700, maxOutputTokens: 100 })],
  });
  await flush();
  f.click('memory-toggle');
  await f.say('Short');
  assert.equal(f.sent.length, 1);
  f.type('input', 'x'.repeat(1000));
  f.click('send');
  await flush();
  assert.equal(f.sent.length, 1);
  assert.match(f.text(), /too long for one/u);
  assert.deepEqual(
    f.calls.filter((path) => path.includes('playground')),
    ['/management/v1/playground/test'],
  );
});

test('#1306 memory controls render concise matching EN/KO labels', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const dictionary = locale === 'en' ? en : ko;
    const f = fixture({ locale, session: createPlaygroundSession('alice') });
    await flush();
    assert.ok(f.text().includes(dictionary['playground.memory']));
    assert.ok(f.text().includes(dictionary['playground.memoryNote']));
    assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
    f.click('memory-toggle');
    assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'true');
    assert.ok(f.text().includes(dictionary['playground.memoryClear']));
    assert.deepEqual(f.missing, []);
  }
});

for (const renew of [false, true]) {
  test(`#1306 stale panel cannot save after opt-out (renewed=${renew})`, async () => {
    const a = fixture();
    await flush();
    a.click('memory-toggle');
    await a.say('First');
    const b = fixture({ storage: a.storage });
    await flush();
    a.click('memory-toggle');
    if (renew) a.click('memory-toggle');
    const before = [...a.storage];
    if (renew) b.click('sampling:temperature:switch');
    else b.choose('two');
    assert.deepEqual([...a.storage], before);
    assert.equal(b.get('memory-toggle').attributes['aria-checked'], 'false');
  });
}

for (const dispose of [false, true]) {
  test(`#1306 clear blocks pending saves (dispose=${dispose})`, async () => {
    const f = fixture();
    await flush();
    f.click('memory-toggle');
    const release = f.hold();
    await f.say('Pending');
    f.session.clear();
    if (dispose) f.controller.dispose();
    release(answer('Late'));
    await flush();
    assert.equal(f.storage.size, 0);
  });
}

test('#1306 deletion removes old text even if rewriting survivors fails', async () => {
  const f = fixture();
  await flush();
  f.click('memory-toggle');
  await f.say('Delete this');
  f.click('new-chat');
  await f.say('Keep this');
  f.storage.set = () => {
    throw new Error('quota');
  };
  f.click('delete:c1');
  f.click('delete:c1');
  assert.equal(f.storage.size, 0);
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.match(f.text(), /storage unavailable/i);
  assert.match(f.text(), /Keep this/u);
});

test('#1306 a missing principal cannot opt in or write', async () => {
  const f = fixture({ session: createPlaygroundSession('') });
  await flush();
  f.click('memory-toggle');
  await f.say('Tab only');
  assert.equal(f.storage.size, 0);
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
});

test('#1306 unavailable storage cannot show enabled memory', async () => {
  const f = fixture();
  await flush();
  f.storage.set = () => f.storage;
  f.click('memory-toggle');
  assert.equal(f.storage.size, 0);
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.match(f.text(), /storage unavailable/i);
});

test('#1306 losing storage access turns off memory with a notice', async () => {
  const f = fixture();
  await flush();
  f.click('memory-toggle');
  f.storage.get = () => {
    throw new Error('disabled');
  };
  f.choose('two');
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
  assert.match(f.text(), /memory is off/i);
});

for (const [field, marker] of [
  ['title', 'sk-example-placeholder'],
  ['title', 'apiKey: EXAMPLE_PLACEHOLDER'],
  ['message', 'API_KEY=EXAMPLE_PLACEHOLDER'],
  ['attachment', 'api_key=EXAMPLE_PLACEHOLDER'],
  ['system', 'apiKey: EXAMPLE_PLACEHOLDER'],
  ['message', 'Authorization: Bearer placeholder'],
  ['message', 'Bearer placeholder'],
  ['attachment', 'x-api-key: placeholder'],
  ['attachment', 'AIzaExamplePlaceholder'],
  ['system', 'Cookie: example=value'],
  ['system', 'Set-Cookie: example=value'],
] as const) {
  test(`#1306 skips whole chat with ${marker} in ${field}`, async () => {
    const f = fixture();
    await flush();
    f.click('memory-toggle');
    await f.say('First question');
    if (field === 'title') {
      f.click('rename:c1');
      f.type('title:c1', marker);
      f.get('title:c1').fire('keydown', { key: 'Enter' });
    }
    if (field === 'attachment') {
      drop(f, file('notes.txt', marker));
      await flush();
    }
    if (field === 'system') f.type('system', marker);
    await f.say(field === 'message' ? marker : 'Next question');
    assert.equal(f.sent.length, 2);
    const history = JSON.stringify(f.history());
    assert.ok(history.includes('First question'));
    if (field !== 'title') assert.ok(history.includes(marker));
    const raw = JSON.stringify([...f.storage]);
    assert.ok(!raw.includes(marker));
    assert.ok(!raw.includes('First question'));
    assert.match(f.text(), /credentials/i);
  });
}

test('#1306 remount preserves the active chat and its draft', async () => {
  const f = fixture();
  await flush();
  f.click('memory-toggle');
  await f.say('Saved');
  f.type('input', 'Still editing');
  f.controller.dispose();
  const again = fixture({ session: f.session, storage: f.storage });
  await flush();
  assert.equal(again.get('input').value, 'Still editing');
  assert.match(again.text(), /Saved/u);
});

for (const action of ['memory-toggle', 'delete:c1', 'memory-clear', 'session clear']) {
  for (const writable of [true, false]) {
    test(`#1306 verifies ${action} when removal is ignored (writable=${writable})`, async () => {
      const f = fixture();
      await flush();
      f.click('memory-toggle');
      await f.say('Saved text');
      f.storage.delete = () => false;
      if (!writable) f.storage.set = () => f.storage;
      if (action === 'session clear') f.session.clear();
      else {
        f.click(action);
        if (action === 'delete:c1') f.click(action);
      }
      if (!writable) {
        assert.match(f.text(), /could not confirm/i);
        assert.match(JSON.stringify([...f.storage]), /Saved text/u);
        if (action === 'delete:c1') assert.ok(f.find('open:c1'));
        return;
      }
      assert.doesNotMatch(JSON.stringify([...f.storage]), /Saved text|optIn/u);
      const again = fixture({ storage: f.storage });
      await flush();
      assert.equal(again.get('memory-toggle').attributes['aria-checked'], 'false');
      again.click('memory-toggle');
      assert.equal(again.get('memory-toggle').attributes['aria-checked'], 'true');
    });
  }
}

test('#1306 conflicting delete keeps the chat visible until reload and retry', async () => {
  const a = fixture();
  await flush();
  a.click('memory-toggle');
  await a.say('Saved text');
  const b = fixture({ storage: a.storage });
  await flush();
  a.choose('two');
  const newer = [...a.storage];
  b.click('delete:c1');
  b.click('delete:c1');
  assert.deepEqual([...a.storage], newer);
  assert.ok(b.find('open:c1'));
  assert.match(b.text(), /delete failed/i);
  b.click('memory-reload');
  assert.equal(b.session.active()?.target, 'two');
  assert.deepEqual([...a.storage], newer);
  b.click('delete:c1');
  b.click('delete:c1');
  assert.equal(a.storage.size, 0);
  b.click('memory-toggle');
  assert.equal(b.get('memory-toggle').attributes['aria-checked'], 'true');
});

test('#1306 model changes refresh the skip notice in both directions', async () => {
  const f = fixture();
  await flush();
  f.click('memory-toggle');
  await f.say('Safe chat');
  f.type('system', 'Cookie: example=value');
  f.choose('two');
  assert.doesNotMatch(JSON.stringify([...f.storage]), /Safe chat/u);
  assert.match(f.text(), /credentials/i);
  f.type('system', 'Safe instructions');
  f.choose('one');
  assert.match(JSON.stringify([...f.storage]), /Safe chat/u);
  assert.doesNotMatch(f.text(), /credentials/i);
});

test('#1306 re-enabling cannot overwrite a revision that became unreadable', async () => {
  const f = fixture();
  await flush();
  f.click('memory-toggle');
  await f.say('Saved text');
  const newer = [...f.storage];
  f.storage.get = () => {
    throw new Error('blocked');
  };
  f.choose('two');
  f.click('memory-toggle');
  assert.deepEqual([...f.storage], newer);
  assert.equal(f.get('memory-toggle').attributes['aria-checked'], 'false');
});

test('#1306 blocked readback still attempts an empty replacement and warns', async () => {
  const f = fixture();
  await flush();
  f.click('memory-toggle');
  await f.say('Saved text');
  f.storage.delete = () => false;
  f.storage.get = () => {
    throw new Error('blocked');
  };
  f.click('memory-toggle');
  assert.doesNotMatch(JSON.stringify([...f.storage]), /Saved text/u);
  assert.match(f.text(), /could not confirm/i);
});
