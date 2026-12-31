import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  createSelfServiceRuntime,
  createSoftCooldownStore,
  MAX_SOFT_COOLDOWNS,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { classifyRoutingFailure } from '../src/routing/failure-disposition.ts';
import { createModelHealthStore } from '../src/storage/model-health-store.ts';
import {
  actor,
  selfServiceFixture,
  syntheticUpstream,
  type UpstreamReply,
} from './helpers/self-service-fixture.ts';

type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;
const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];
const healthSql = await readFile(
  new URL('../contracts/sql/model-health.sql', import.meta.url),
  'utf8',
);
const chatUpstream = (id: string) => `claude/${id}`;
function model(id: string, accountId: string, upstreamModelId = chatUpstream(id)) {
  return { id, accountId, upstreamModelId };
}
function okCompletion(modelName: string) {
  return JSON.stringify({
    id: 'response',
    object: 'chat.completion',
    created: 1,
    model: modelName,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: `Answer ${modelName}` },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  });
}
const paymentRequired: UpstreamReply = {
  status: 402,
  body: JSON.stringify({ error: { message: 'payment required secret body' } }),
};
let requestSeq = 0;
function runtimeFor(
  f: Fixture,
  reply: (modelId: string) => UpstreamReply,
  options: {
    readonly now?: () => number;
    readonly connection?: SelfServiceRuntimePorts['connection'];
  } = {},
) {
  return createSelfServiceRuntime({
    connection: options.connection ?? f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: options.now ?? (() => 1_750_000_000_000),
    random: () => 0.99,
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticUpstream(({ body }) => {
      const raw = (JSON.parse(body) as { model: string }).model;
      const modelId = raw.startsWith('claude/') ? raw.slice('claude/'.length) : raw;
      return reply(modelId);
    }),
  });
}
async function chat(
  runtime: ReturnType<typeof createSelfServiceRuntime>,
  principal: Awaited<ReturnType<Fixture['principal']>>,
  modelId: string,
  requestId = `http-402-${++requestSeq}`,
  signal: AbortSignal = new AbortController().signal,
  deadlineAtMs?: number,
) {
  return runtime.playground(
    principal,
    { model: modelId, messages: [{ role: 'user', content: 'synthetic private prompt' }] },
    signal,
    requestId,
    deadlineAtMs,
  );
}
async function invokeOwnedDirect(
  runtime: ReturnType<typeof createSelfServiceRuntime>,
  principal: Awaited<ReturnType<Fixture['principal']>>,
  modelId: string,
  requestId: string,
) {
  const route = await runtime.resolveRoute(modelId, principal);
  assert.ok(route !== undefined);
  return runtime.invokeOwned({
    route,
    principal,
    requestId,
    request: { model: modelId, messages: [{ role: 'user', content: 'Hello' }] },
    signal: new AbortController().signal,
  });
}
function traceOf(body: unknown):
  | {
      readonly plannedCandidates?: readonly { readonly candidateId: string }[];
      readonly attempts?: readonly {
        readonly candidateId: string;
        readonly status: string;
        readonly httpStatus?: number;
        readonly errorClass?: string;
        readonly disposition?: string;
        readonly possiblyBilled?: boolean;
        readonly fallbackReason?: string;
        readonly contentDelivered?: boolean;
        readonly billingGuarantee?: string;
      }[];
    }
  | undefined {
  if (typeof body !== 'object' || body === null || !('trace' in body)) return undefined;
  return (body as { readonly trace?: ReturnType<typeof traceOf> }).trace;
}
function recordOf(raw: unknown): Record<string, unknown> {
  return typeof raw === 'string'
    ? (JSON.parse(raw) as Record<string, unknown>)
    : (raw as Record<string, unknown>);
}

test('classifyRoutingFailure fails over on complete pre-delivery HTTP 402 only when opted in and keeps vetoes and generic 4xx terminal', () => {
  const defaultStop = classifyRoutingFailure({
    category: 'other',
    httpStatus: 402,
    contentDelivered: false,
    possiblyBilled: true,
  });
  assert.equal(defaultStop.disposition, 'stop');
  assert.equal(defaultStop.cause, 'client-error');
  assert.equal(defaultStop.healthSignal, 'none');
  assert.equal(defaultStop.httpStatus, 402);

  const payment = classifyRoutingFailure({
    category: 'other',
    httpStatus: 402,
    contentDelivered: false,
    possiblyBilled: true,
    allowPaymentFailover: true,
  });
  assert.equal(payment.disposition, 'failover');
  assert.equal(payment.httpStatus, 402);
  assert.equal(payment.billingGuarantee, 'unverified');
  assert.equal(payment.healthSignal, 'cooldown');

  for (const veto of [
    { clientAborted: true },
    { contentDelivered: true },
    { hardQuotaOrPayment: true },
  ]) {
    const stopped = classifyRoutingFailure({
      category: 'other',
      httpStatus: 402,
      contentDelivered: false,
      possiblyBilled: true,
      allowPaymentFailover: true,
      ...veto,
    });
    assert.equal(stopped.disposition, 'stop', JSON.stringify(veto));
  }
  for (const status of [400, 401, 403, 404, 422]) {
    const generic = classifyRoutingFailure({
      category: 'other',
      httpStatus: status,
      contentDelivered: false,
      possiblyBilled: true,
      allowPaymentFailover: true,
    });
    assert.equal(generic.disposition, 'stop', `HTTP ${status}`);
    assert.equal(generic.cause, 'client-error', `HTTP ${status}`);
    assert.equal(generic.healthSignal, 'none', `HTTP ${status}`);
  }
});

test('timeout -> upstream 402 -> healthy account succeeds preserving 402, possible billing, duplicate exposure and sent-attempt accounting', async () => {
  const f = await selfServiceFixture();
  try {
    for (const accountId of ['slow', 'pay', 'good']) await f.addAccount({ accountId });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [
        { ...model('t0', 'slow'), timeoutMs: 500 },
        model('p1', 'pay'),
        model('p1sib', 'pay'),
        model('h1', 'good'),
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/timeout-402',
          strategy: 'priority',
          maxAttempts: 4,
          totalTimeoutMs: 60_000,
          candidates: [
            { modelId: 't0', priority: 0, weight: 1 },
            { modelId: 'p1', priority: 1, weight: 1 },
            { modelId: 'p1sib', priority: 2, weight: 1 },
            { modelId: 'h1', priority: 3, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:timeout-402', ALLOW_ALL);
    const calls: string[] = [];
    const runtime = runtimeFor(f, (modelId) => {
      calls.push(modelId);
      if (modelId === 't0') return { hang: true };
      if (modelId === 'p1') return paymentRequired;
      return { body: okCompletion(modelId) };
    });
    const requestId = 'timeout-402-request';
    const response = await chat(runtime, principal, 'router/timeout-402', requestId);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(calls, ['t0', 'p1', 'h1']);
    const trace = traceOf(response.body);
    assert.deepEqual(
      trace?.plannedCandidates?.map((candidate) => candidate.candidateId),
      ['t0', 'p1', 'h1', 'p1sib'],
    );
    const paymentAttempt = trace?.attempts?.find((attempt) => attempt.candidateId === 'p1');
    assert.equal(paymentAttempt?.status, 'failed');
    assert.equal(paymentAttempt?.httpStatus, 402);
    assert.equal(paymentAttempt?.disposition, 'failover');
    assert.equal(paymentAttempt?.errorClass, 'client-error');
    assert.equal(paymentAttempt?.possiblyBilled, true);
    assert.equal(paymentAttempt?.contentDelivered, false);
    assert.equal(paymentAttempt?.billingGuarantee, 'unverified');
    assert.equal(
      trace?.attempts?.some(
        (attempt) => attempt.status === 'aborted' || attempt.errorClass === 'aborted',
      ),
      false,
    );
    assert.equal(
      trace?.attempts?.some((attempt) => attempt.candidateId === 'p1sib'),
      false,
    );
    const usageRows = (
      await f.connection.query(
        'SELECT attempt_id, record FROM usage_records WHERE request_id=$1 ORDER BY attempt_id',
        [requestId],
      )
    ).rows as { attempt_id: string; record: unknown }[];
    const usageByAttempt = new Map(
      usageRows.map((row) => [row.attempt_id, recordOf(row.record)] as const),
    );
    const paymentUsage = usageByAttempt.get(`${requestId}/managed/2`);
    assert.equal(paymentUsage?.outcome, 'failed');
    assert.equal(paymentUsage?.possiblyBilled, true);
    assert.equal(paymentUsage?.possibleDuplicate, true);
    assert.equal(paymentUsage?.estimatedCost, null);
    assert.equal(paymentUsage?.upstreamBilledCost, null);
    assert.equal(JSON.stringify(usageRows).includes('payment required secret body'), false);
    const liabilities = (
      await f.connection.query(
        'SELECT model_id, provider_id FROM self_service_attempt_liabilities WHERE request_id=$1 ORDER BY attempt_id',
        [requestId],
      )
    ).rows as { model_id: string; provider_id: string }[];
    assert.deepEqual(
      liabilities.map((row) => [row.model_id, row.provider_id]),
      [
        ['t0', 'slow'],
        ['p1', 'pay'],
        ['h1', 'good'],
      ],
    );
  } finally {
    await f.close();
  }
});

test('same-account sibling is skipped after 402 within one request and on subsequent requests while cooldown is active', async () => {
  const f = await selfServiceFixture();
  try {
    for (const accountId of ['pay', 'good']) await f.addAccount({ accountId });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('p1', 'pay'), model('p1sib', 'pay'), model('h1', 'good')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/sibling',
          strategy: 'priority',
          maxAttempts: 3,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'p1sib', priority: 1, weight: 1 },
            { modelId: 'h1', priority: 2, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:402-sibling', ALLOW_ALL);
    const clock = 1_750_000_000_000;
    let healthyReply: UpstreamReply = { status: 503, body: '{}' };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        if (modelId === 'p1') return paymentRequired;
        if (modelId === 'p1sib') return { body: okCompletion('p1sib') };
        return healthyReply;
      },
      { now: () => clock },
    );
    const first = await chat(runtime, principal, 'router/sibling');
    assert.equal(first.status, 502, JSON.stringify(first.body));
    assert.deepEqual(calls, ['p1', 'h1']);
    const trace = traceOf(first.body);
    const skipped = trace?.attempts?.find((attempt) => attempt.candidateId === 'p1sib');
    assert.equal(skipped?.status, 'skipped');
    assert.equal(skipped?.fallbackReason, 'cooldown');
    const liabilities = (
      await f.connection.query(
        'SELECT model_id FROM self_service_attempt_liabilities ORDER BY attempt_id',
        [],
      )
    ).rows as { model_id: string }[];
    assert.deepEqual(
      liabilities.map((row) => row.model_id),
      ['p1', 'h1'],
    );

    calls.length = 0;
    healthyReply = { body: okCompletion('h1') };
    const second = await chat(runtime, principal, 'router/sibling');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(calls, ['h1']);
    assert.equal(
      traceOf(second.body)?.attempts?.some((attempt) => attempt.candidateId === 'p1sib'),
      false,
    );
  } finally {
    await f.close();
  }
});

test('the same upstream model on a different healthy accountId stays eligible and succeeds', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'pay' });
    await f.addAccount({ accountId: 'good' });
    const shared = 'claude/shared/upstream-model';
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('sharedA', 'pay', shared), model('sharedB', 'good', shared)],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/shared-account',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'sharedA', priority: 0, weight: 1 },
            { modelId: 'sharedB', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:402-shared-model', ALLOW_ALL);
    let calls = 0;
    const runtime = runtimeFor(f, () => {
      calls++;
      return calls === 1 ? paymentRequired : { body: okCompletion('sharedB') };
    });
    const first = await chat(runtime, principal, 'router/shared-account');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(calls, 2);
    const firstTrace = traceOf(first.body);
    assert.deepEqual(
      firstTrace?.attempts?.map((attempt) => attempt.candidateId),
      ['sharedA', 'sharedB'],
    );
    assert.equal(firstTrace?.attempts?.[0]?.httpStatus, 402);
    assert.equal(firstTrace?.attempts?.[0]?.disposition, 'failover');
    const second = await chat(runtime, principal, 'router/shared-account');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(calls, 3);
    assert.equal(traceOf(second.body)?.attempts?.[0]?.candidateId, 'sharedB');
  } finally {
    await f.close();
  }
});

test('missing durable health tables skip the 402 accountId within and across requests, expire, and keep an alternate account with the same model eligible', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'pay' });
    await f.addAccount({ accountId: 'good' });
    const shared = 'claude/shared/upstream-model';
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [
        model('p1', 'pay', shared),
        model('p1sib', 'pay', chatUpstream('p1sib')),
        model('zhealthy', 'good', shared),
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/missing-health',
          strategy: 'latency',
          maxAttempts: 3,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'p1sib', priority: 0, weight: 1 },
            { modelId: 'zhealthy', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:402-missing-health', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let firstSharedReply: UpstreamReply = paymentRequired;
    let sharedCalls = 0;
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        if (modelId === 'shared/upstream-model') {
          sharedCalls++;
          return sharedCalls === 1 ? firstSharedReply : { body: okCompletion('zhealthy') };
        }
        if (modelId === 'p1sib') return { body: okCompletion('p1sib') };
        return { body: okCompletion('zhealthy') };
      },
      { now: () => clock },
    );
    sharedCalls = 0;
    const first = await chat(runtime, principal, 'router/missing-health');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(
      calls.every((entry) => entry === 'shared/upstream-model'),
      JSON.stringify(calls),
    );
    const firstTrace = traceOf(first.body);
    assert.deepEqual(
      firstTrace?.attempts?.map((attempt) => attempt.candidateId),
      ['p1', 'p1sib', 'zhealthy'],
    );
    assert.equal(firstTrace?.attempts?.[0]?.httpStatus, 402);
    assert.equal(firstTrace?.attempts?.[0]?.disposition, 'failover');
    const skipped = firstTrace?.attempts?.find((attempt) => attempt.candidateId === 'p1sib');
    assert.equal(skipped?.status, 'skipped');
    assert.equal(skipped?.fallbackReason, 'cooldown');

    calls.length = 0;
    clock += 29_999;
    sharedCalls = 0;
    firstSharedReply = { body: okCompletion('zhealthy') };
    const cooled = await chat(runtime, principal, 'router/missing-health');
    assert.equal(cooled.status, 200, JSON.stringify(cooled.body));
    assert.deepEqual(calls, ['shared/upstream-model']);
    assert.deepEqual(
      traceOf(cooled.body)?.plannedCandidates?.map((c) => c.candidateId),
      ['zhealthy'],
    );

    calls.length = 0;
    clock += 1;
    sharedCalls = 0;
    firstSharedReply = { body: okCompletion('p1') };
    const recovered = await chat(runtime, principal, 'router/missing-health');
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.deepEqual(
      traceOf(recovered.body)?.attempts?.map((attempt) => attempt.candidateId),
      ['p1'],
    );
  } finally {
    await f.close();
  }
});

test('durable active 402 health rows block all models on that accountId until cooldown expiry and then recover', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'pay' });
    await f.addAccount({ accountId: 'good' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('p1', 'pay'), model('p1sib', 'pay'), model('h1', 'good')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/durable-402',
          strategy: 'priority',
          maxAttempts: 3,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'p1sib', priority: 1, weight: 1 },
            { modelId: 'h1', priority: 2, weight: 1 },
          ],
        },
      ],
    });
    await f.exec(healthSql);
    const principal = await f.principal('user:402-durable', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let paymentReply: UpstreamReply = paymentRequired;
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'p1' ? paymentReply : { body: okCompletion(modelId) };
      },
      { now: () => clock },
    );
    const first = await chat(runtime, principal, 'router/durable-402');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['p1', 'h1']);
    const health = (await createModelHealthStore(f.connection).getHealthMap(['pay'])).get(
      `pay\0${chatUpstream('p1')}`,
    );
    assert.equal(health?.status, 'error');
    assert.equal(health?.httpStatus, 402);
    assert.equal(health?.reasonCode, 'unknown_error');
    assert.equal(health?.cooldownUntilMs, clock + 30_000);

    calls.length = 0;
    clock += 29_999;
    const cooled = await chat(runtime, principal, 'router/durable-402');
    assert.equal(cooled.status, 200, JSON.stringify(cooled.body));
    assert.deepEqual(calls, ['h1']);

    calls.length = 0;
    clock += 2;
    paymentReply = { body: okCompletion('p1') };
    const recovered = await chat(runtime, principal, 'router/durable-402');
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.deepEqual(calls, ['p1']);
  } finally {
    await f.close();
  }
});

test('failed health-map SELECTs degrade to the account soft cooldown while normal SELECT reads and expiry recovery work', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'pay' });
    await f.addAccount({ accountId: 'good' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('p1', 'pay'), model('p1sib', 'pay'), model('h1', 'good')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/faulted-select-402',
          strategy: 'latency',
          maxAttempts: 3,
          totalTimeoutMs: 120_000,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'p1sib', priority: 0, weight: 1 },
            { modelId: 'h1', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    await f.exec(healthSql);
    const principal = await f.principal('user:402-faulted-select', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let paymentReply: UpstreamReply = paymentRequired;
    const calls: string[] = [];
    const reply = (modelId: string): UpstreamReply => {
      calls.push(modelId);
      if (modelId === 'p1') return paymentReply;
      if (modelId === 'p1sib') return { body: okCompletion('p1sib') };
      return { body: okCompletion('h1') };
    };
    const healthMapSelect = (sql: string) =>
      /^\s*SELECT/iu.test(sql) && sql.includes('FROM model_health_state');
    const wrappedConnection: SelfServiceRuntimePorts['connection'] = {
      query: (sql, params) =>
        healthMapSelect(sql)
          ? Promise.reject(new Error('health map SELECT failed'))
          : f.connection.query(sql, params),
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          const wrappedTx: typeof tx = {
            exec: (sql) => tx.exec(sql),
            query: (sql, params) =>
              healthMapSelect(sql)
                ? Promise.reject(new Error('health map SELECT failed'))
                : tx.query(sql, params),
            ...(tx.optional
              ? {
                  optional: (inner) =>
                    tx.optional?.(inner) ?? Promise.reject(new Error('optional')),
                }
              : {}),
          };
          return callback(wrappedTx);
        }),
    };
    const faultedRuntime = runtimeFor(f, reply, {
      now: () => clock,
      connection: wrappedConnection,
    });
    const normalRuntime = runtimeFor(f, reply, { now: () => clock });
    const first = await chat(faultedRuntime, principal, 'router/faulted-select-402');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['p1', 'h1']);
    const skipped = traceOf(first.body)?.attempts?.find(
      (attempt) => attempt.candidateId === 'p1sib',
    );
    assert.equal(skipped?.status, 'skipped');
    assert.equal(skipped?.fallbackReason, 'cooldown');
    assert.deepEqual(
      (
        await f.connection.query(
          "SELECT http_status FROM model_health_state WHERE account_id='pay'",
          [],
        )
      ).rows,
      [{ http_status: 402 }],
    );

    calls.length = 0;
    clock += 29_999;
    const normal = await chat(normalRuntime, principal, 'router/faulted-select-402');
    assert.equal(normal.status, 200, JSON.stringify(normal.body));
    assert.deepEqual(calls, ['h1']);
    calls.length = 0;
    const cooled = await chat(faultedRuntime, principal, 'router/faulted-select-402');
    assert.equal(cooled.status, 200, JSON.stringify(cooled.body));
    assert.deepEqual(calls, ['h1']);

    calls.length = 0;
    clock += 1;
    paymentReply = { body: okCompletion('p1') };
    const recovered = await chat(faultedRuntime, principal, 'router/faulted-select-402');
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.deepEqual(calls, ['p1']);
  } finally {
    await f.close();
  }
});

test('scoped takeover survives ordering guard eviction and fences delayed handoff', () => {
  const store = createSoftCooldownStore();
  const seq = store.observe();
  store.awaitDurableTakeover('pay', undefined, seq);
  store.recordAccount('pay', 30_000, 0, seq);
  for (let i = 0; i < MAX_SOFT_COOLDOWNS; i++) store.clear('other', String(i));
  store.takeOver('other');
  assert.equal(store.isAccountCooled('pay', 1), true);
  store.takeOver('pay');
  assert.equal(store.isAccountCooled('pay', 1), false);

  const pending = store.observe();
  store.awaitDurableTakeover('pay', 'p1', pending);
  store.takeOver('pay', 'p1');
  store.record('pay', 'p1', 30_000, 1, pending);
  assert.equal(store.isCooled('pay', 'p1', 2), false);
});

for (const scenario of [
  'transient probe failure',
  'read-only until writable probe',
  'B-only read with scoped SELECT failure',
  'B-only read with unsafe bigint',
  'account takeover',
  'pair takeover',
] as const) {
  test(`soft cooldown survives unreadable writable health maps: ${scenario}`, async () => {
    const f = await selfServiceFixture();
    try {
      const pair = scenario === 'pair takeover';
      const transient = scenario === 'transient probe failure';
      const scoped = scenario === 'B-only read with scoped SELECT failure';
      const unsafe = scenario === 'B-only read with unsafe bigint';
      const crossRoute = scoped || unsafe;
      const start = 1_750_000_000_000;
      let clock = start;
      await f.addAccount({ accountId: 'pay' });
      await f.addAccount({ accountId: 'good' });
      await f.service.writeModel(actor, {
        action: 'activate',
        models: [
          model('p1', 'pay'),
          model('p2', 'pay'),
          model('h1', 'good', crossRoute ? chatUpstream('p1') : chatUpstream('h1')),
        ],
      });
      const route = (id: string, ...ids: string[]) => ({
        id: `router/${id}`,
        strategy: 'priority' as const,
        maxAttempts: ids.length,
        candidates: ids.map((modelId, priority) => ({ modelId, priority, weight: 1 })),
      });
      await f.service.saveRouters(actor, {
        expectedGeneration: 0,
        routers: [
          route('initial', 'p1', 'h1'),
          route('backup', 'h1'),
          route('sibling', 'p2', 'h1'),
          route('only', 'p2'),
        ],
      });
      await f.exec(healthSql);
      await f.exec(
        'CREATE ROLE health_reader; GRANT SELECT ON model_health_state TO health_reader',
      );
      if (unsafe) {
        await f.exec(`INSERT INTO model_health_state
          (account_id, model_id, status, last_checked_at_ms, updated_at_ms)
          VALUES ('pay', 'other', 'unverified', 9223372036854775807, 0)`);
        await assert.rejects(
          createModelHealthStore(f.connection).getHealthMap(['pay']),
          /Invalid integer column/,
        );
      }
      const principal = await f.principal('user:health-transition', ALLOW_ALL);
      let mode: 'read-only' | 'probe-error' | 'writable' =
        transient || crossRoute ? 'writable' : 'read-only';
      let readable = !transient;
      const mapReads: unknown[] = [];
      const connection: SelfServiceRuntimePorts['connection'] = {
        transaction: (callback) => f.connection.transaction(callback),
        query: (sql, params) => {
          if (sql.includes("has_table_privilege(current_user, 'model_health_state'")) {
            if (mode === 'probe-error') return Promise.reject(new Error('probe failed'));
            if (mode === 'read-only') {
              return f.connection.transaction(async (tx) => {
                await tx.exec('SET LOCAL ROLE health_reader');
                return tx.query(sql, params);
              });
            }
          }
          if (/^\s*SELECT/iu.test(sql) && sql.includes('FROM model_health_state')) {
            const accounts = params[0];
            mapReads.push(accounts);
            if (!readable || (scoped && Array.isArray(accounts) && accounts.includes('pay')))
              return Promise.reject(new Error('health map SELECT failed'));
          }
          return f.connection.query(sql, params);
        },
      };
      const calls: string[] = [];
      const runtime = runtimeFor(
        f,
        (id) => {
          calls.push(id);
          if (clock === start && id === 'p1' && calls.length === 1)
            return pair
              ? { status: 404, body: JSON.stringify({ detail: 'Not Found' }) }
              : paymentRequired;
          return { body: okCompletion(id) };
        },
        { now: () => clock, connection },
      );
      const first = await chat(runtime, principal, 'router/initial');
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.deepEqual(calls.splice(0), ['p1', crossRoute ? 'p1' : 'h1']);
      assert.deepEqual(
        (
          await f.connection.query(
            "SELECT http_status, cooldown_until_ms::text AS expiry FROM model_health_state WHERE account_id='pay' AND model_id='claude/p1'",
            [],
          )
        ).rows,
        transient || crossRoute ? [{ http_status: 402, expiry: String(start + 30_000) }] : [],
      );

      if (scenario !== 'read-only until writable probe') {
        clock = start + 100;
        mode = transient ? 'probe-error' : 'writable';
        mapReads.length = 0;
        assert.equal((await chat(runtime, principal, 'router/backup')).status, 200);
        assert.deepEqual(calls.splice(0), [crossRoute ? 'p1' : 'h1']);
        if (!transient) assert.deepEqual(mapReads, [['good'], ['good']]);
      }
      mode = 'writable';
      readable = crossRoute;
      const mixed = pair ? 'router/initial' : 'router/sibling';
      for (const elapsed of [101, 29_999]) {
        clock = start + elapsed;
        if (!crossRoute) {
          const cooled = await chat(runtime, principal, mixed);
          assert.equal(cooled.status, 200, JSON.stringify(cooled.body));
          assert.deepEqual(calls.splice(0), ['h1']);
        }
        if (!pair) {
          const blocked = await chat(runtime, principal, 'router/only');
          assert.equal(blocked.status, 403, JSON.stringify(blocked.body));
          assert.deepEqual(calls, []);
          assert.deepEqual(
            (
              await f.connection.query(
                "SELECT model_id FROM self_service_attempt_liabilities WHERE provider_id='pay'",
                [],
              )
            ).rows,
            [{ model_id: 'p1' }],
          );
        }
      }
      if (scenario === 'account takeover' || pair) readable = true;
      else clock = start + 30_000;
      const recovered = await chat(runtime, principal, crossRoute ? 'router/only' : mixed);
      assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
      assert.deepEqual(calls, [pair ? 'p1' : 'p2']);
    } finally {
      await f.close();
    }
  });
}

test('degraded durable health writes still skip siblings in-route and use the account soft cooldown across requests, recovering after expiry', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'pay' });
    await f.addAccount({ accountId: 'good' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('p1', 'pay'), model('p1sib', 'pay'), model('h1', 'good')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/degraded-402',
          strategy: 'latency',
          maxAttempts: 3,
          totalTimeoutMs: 120_000,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'p1sib', priority: 0, weight: 1 },
            { modelId: 'h1', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    await f.exec(healthSql);
    const principal = await f.principal('user:402-degraded-write', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    const wrappedConnection: SelfServiceRuntimePorts['connection'] = {
      query: (sql, params) =>
        sql.includes('INSERT INTO model_health_state')
          ? Promise.reject(new Error('durable write failed'))
          : f.connection.query(sql, params),
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          const wrappedTx: typeof tx = {
            exec: (sql) => tx.exec(sql),
            query: (sql, params) =>
              sql.includes('INSERT INTO model_health_state')
                ? Promise.reject(new Error('durable write failed'))
                : tx.query(sql, params),
            ...(tx.optional
              ? {
                  optional: (inner) =>
                    tx.optional?.(inner) ?? Promise.reject(new Error('optional')),
                }
              : {}),
          };
          return callback(wrappedTx);
        }),
    };
    let paymentReply: UpstreamReply = paymentRequired;
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        if (modelId === 'p1') return paymentReply;
        if (modelId === 'p1sib') return { body: okCompletion('p1sib') };
        return { body: okCompletion('h1') };
      },
      { now: () => clock, connection: wrappedConnection },
    );
    const first = await chat(runtime, principal, 'router/degraded-402');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(calls, ['p1', 'h1']);
    const skipped = traceOf(first.body)?.attempts?.find(
      (attempt) => attempt.candidateId === 'p1sib',
    );
    assert.equal(skipped?.status, 'skipped');
    assert.equal(skipped?.fallbackReason, 'cooldown');
    assert.deepEqual(
      (await f.connection.query('SELECT count(*)::int AS count FROM model_health_state', []))
        .rows[0],
      { count: 0 },
    );

    calls.length = 0;
    clock += 29_999;
    const cooled = await chat(runtime, principal, 'router/degraded-402');
    assert.equal(cooled.status, 200, JSON.stringify(cooled.body));
    assert.deepEqual(calls, ['h1']);
    calls.length = 0;
    clock += 1;
    paymentReply = { body: okCompletion('p1') };
    const recovered = await chat(runtime, principal, 'router/degraded-402');
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.deepEqual(calls, ['p1']);
  } finally {
    await f.close();
  }
});

test('request-local failed-account skip holds for the rest of the route after cooldown expiry and recovers on the next request', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'pay' });
    await f.addAccount({ accountId: 'good' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('p1', 'pay'), model('p1sib', 'pay'), model('h1', 'good')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/in-route-expiry',
          strategy: 'latency',
          maxAttempts: 3,
          totalTimeoutMs: 120_000,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'p1sib', priority: 0, weight: 1 },
            { modelId: 'h1', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:402-in-route-expiry', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let advanced = false;
    const requestId = 'in-route-expiry-request';
    const wrappedConnection: SelfServiceRuntimePorts['connection'] = {
      query: async (sql, params) => {
        const result = await f.connection.query(sql, params);
        if (
          !advanced &&
          sql.includes('INSERT INTO gateway_audit_events') &&
          params[1] === 'attempt' &&
          params[2] === requestId
        ) {
          advanced = true;
          clock += 30_001;
        }
        return result;
      },
      transaction: (callback) =>
        f.connection.transaction(async (tx) => {
          const wrappedTx: typeof tx = {
            exec: (sql) => tx.exec(sql),
            query: (sql, params) => tx.query(sql, params),
            ...(tx.optional
              ? {
                  optional: (inner) =>
                    tx.optional?.(inner) ?? Promise.reject(new Error('optional')),
                }
              : {}),
          };
          return callback(wrappedTx);
        }),
    };
    let paymentReply: UpstreamReply = paymentRequired;
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        if (modelId === 'p1') return paymentReply;
        if (modelId === 'p1sib') return { body: okCompletion('p1sib') };
        return { body: okCompletion('h1') };
      },
      { now: () => clock, connection: wrappedConnection },
    );
    const first = await invokeOwnedDirect(runtime, principal, 'router/in-route-expiry', requestId);
    assert.equal(first.status, 'invoked');
    assert.deepEqual(calls, ['p1', 'h1']);

    calls.length = 0;
    paymentReply = { body: okCompletion('p1') };
    const recovered = await invokeOwnedDirect(
      runtime,
      principal,
      'router/in-route-expiry',
      'in-route-expiry-next',
    );
    assert.equal(recovered.status, 'invoked');
    assert.deepEqual(calls, ['p1']);
  } finally {
    await f.close();
  }
});

test('all candidates on 402-blocked accounts terminate cleanly with zero plan expansion and no repeated calls', async () => {
  const f = await selfServiceFixture();
  try {
    for (const accountId of ['payA', 'payB']) await f.addAccount({ accountId });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('p1', 'payA'), model('p2', 'payB'), model('p1sib', 'payA')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/all-402',
          strategy: 'latency',
          maxAttempts: 3,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'p1sib', priority: 0, weight: 1 },
            { modelId: 'p2', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:402-all-blocked', ALLOW_ALL);
    let clock = 1_750_000_000_000;
    let allPayment = true;
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        if (!allPayment) return { body: okCompletion(modelId) };
        return paymentRequired;
      },
      { now: () => clock },
    );
    const first = await chat(runtime, principal, 'router/all-402');
    assert.equal(first.status, 502, JSON.stringify(first.body));
    assert.deepEqual(calls, ['p1', 'p2']);
    const trace = traceOf(first.body);
    assert.deepEqual(
      trace?.plannedCandidates?.map((candidate) => candidate.candidateId),
      ['p1', 'p1sib', 'p2'],
    );
    assert.equal(
      trace?.attempts?.find((attempt) => attempt.candidateId === 'p1sib')?.status,
      'skipped',
    );
    const liabilities = (
      await f.connection.query(
        'SELECT model_id FROM self_service_attempt_liabilities ORDER BY attempt_id',
        [],
      )
    ).rows as { model_id: string }[];
    assert.deepEqual(
      liabilities.map((row) => row.model_id),
      ['p1', 'p2'],
    );

    calls.length = 0;
    allPayment = false;
    const blocked = await chat(runtime, principal, 'router/all-402');
    assert.equal(blocked.status, 403, JSON.stringify(blocked.body));
    assert.deepEqual(calls, []);
    clock += 30_000;
    const expired = await chat(runtime, principal, 'router/all-402');
    assert.equal(expired.status, 200, JSON.stringify(expired.body));
    assert.equal(calls.length, 1);
  } finally {
    await f.close();
  }
});

test('402 failover keeps hard/incomplete 429, incomplete 2xx, client abort, overall deadline, usage/audit failure and exhaustion terminal', async (t) => {
  type Mode =
    | 'hard-429'
    | 'incomplete-429'
    | 'incomplete-2xx'
    | 'client-abort'
    | 'deadline'
    | 'usage-failure'
    | 'audit-failure'
    | 'exhaustion';
  for (const mode of [
    'hard-429',
    'incomplete-429',
    'incomplete-2xx',
    'client-abort',
    'deadline',
    'usage-failure',
    'audit-failure',
    'exhaustion',
  ] as const satisfies readonly Mode[]) {
    await t.test(mode, async () => {
      const f = await selfServiceFixture();
      try {
        await f.addAccount({ accountId: 'pay' });
        await f.addAccount({ accountId: 'good' });
        await f.service.writeModel(actor, {
          action: 'activate',
          models: [{ ...model('p1', 'pay'), timeoutMs: 500 }, model('h1', 'good')],
        });
        await f.service.saveRouters(actor, {
          expectedGeneration: 0,
          routers: [
            {
              id: 'router/veto',
              strategy: 'latency',
              maxAttempts: 2,
              totalTimeoutMs: 60_000,
              candidates: [
                { modelId: 'p1', priority: 0, weight: 1 },
                { modelId: 'h1', priority: 1, weight: 1 },
              ],
            },
          ],
        });
        const principal = await f.principal(`user:402-veto-${mode}`, ALLOW_ALL);
        let clock = 1_750_000_000_000;
        const controller = new AbortController();
        let firstAttempt = true;
        let pReply: UpstreamReply = paymentRequired;
        const calls: string[] = [];
        let faultAvailable = mode === 'usage-failure' || mode === 'audit-failure';
        const shouldFail = (sql: string, params: readonly unknown[]) => {
          if (!faultAvailable) return false;
          const match =
            (mode === 'usage-failure' && sql.includes('INSERT INTO usage_records')) ||
            (mode === 'audit-failure' &&
              sql.includes('INSERT INTO gateway_audit_events') &&
              params[1] === 'attempt');
          if (!match) return false;
          faultAvailable = false;
          return true;
        };
        const wrappedConnection: SelfServiceRuntimePorts['connection'] | undefined =
          mode === 'usage-failure' || mode === 'audit-failure'
            ? {
                query: (sql, params) =>
                  shouldFail(sql, params)
                    ? Promise.reject(new Error('handoff failed'))
                    : f.connection.query(sql, params),
                transaction: (callback) =>
                  f.connection.transaction(async (tx) => {
                    const wrappedTx: typeof tx = {
                      exec: (sql) => tx.exec(sql),
                      query: (sql, params) =>
                        shouldFail(sql, params)
                          ? Promise.reject(new Error('handoff failed'))
                          : tx.query(sql, params),
                      ...(tx.optional
                        ? {
                            optional: (inner) =>
                              tx.optional?.(inner) ?? Promise.reject(new Error('optional')),
                          }
                        : {}),
                    };
                    return callback(wrappedTx);
                  }),
              }
            : undefined;
        const runtime = runtimeFor(
          f,
          (modelId) => {
            calls.push(modelId);
            if (modelId === 'h1') return { body: okCompletion('h1') };
            if (!firstAttempt) return { body: okCompletion('p1') };
            firstAttempt = false;
            if (mode === 'hard-429')
              return {
                status: 429,
                body: JSON.stringify({ error: { code: 'insufficient_quota' } }),
              };
            if (mode === 'incomplete-429')
              return {
                status: 429,
                body: JSON.stringify({ error: { code: 'rate_limit_exceeded' } }),
                closeBeforeEnd: true,
              };
            if (mode === 'incomplete-2xx')
              return { status: 200, body: okCompletion('p1'), closeBeforeEnd: true };
            if (mode === 'client-abort') {
              controller.abort();
              return pReply;
            }
            if (mode === 'deadline') {
              clock += 2_000;
              return paymentRequired;
            }
            if (mode === 'exhaustion') {
              pReply = paymentRequired;
              return pReply;
            }
            return paymentRequired;
          },
          { now: () => clock, ...(wrappedConnection ? { connection: wrappedConnection } : {}) },
        );
        if (mode === 'exhaustion') {
          await f.service.saveRouters(actor, {
            expectedGeneration: 1,
            routers: [
              {
                id: 'router/veto',
                strategy: 'latency',
                maxAttempts: 2,
                totalTimeoutMs: 60_000,
                candidates: [
                  { modelId: 'p1', priority: 0, weight: 1 },
                  { modelId: 'h1', priority: 0, weight: 1 },
                ],
              },
            ],
          });
          calls.length = 0;
          const runtime2 = runtimeFor(
            f,
            (modelId) => {
              calls.push(modelId);
              return paymentRequired;
            },
            { now: () => clock },
          );
          const exhausted = await chat(runtime2, principal, 'router/veto');
          assert.equal(exhausted.status, 502, JSON.stringify(exhausted.body));
          assert.deepEqual([...calls].sort(), ['h1', 'p1']);
          return;
        }
        const requestId = `veto-${mode}`;
        const response = await chat(
          runtime,
          principal,
          'router/veto',
          requestId,
          controller.signal,
          mode === 'deadline' ? clock + 500 : undefined,
        );
        assert.notEqual(response.status, 200, JSON.stringify(response.body));
        assert.deepEqual(calls, ['p1']);
        assert.deepEqual(
          (
            await f.connection.query(
              'SELECT count(*)::int AS count FROM self_service_attempt_liabilities WHERE request_id=$1',
              [requestId],
            )
          ).rows[0],
          { count: 1 },
        );
        assert.deepEqual(
          (
            await f.connection.query(
              'SELECT count(*)::int AS count FROM usage_records WHERE request_id=$1',
              [requestId],
            )
          ).rows[0],
          { count: mode === 'usage-failure' ? 0 : 1 },
        );

        calls.length = 0;
        const next = await chat(runtime, principal, 'router/veto');
        assert.equal(next.status, 200, JSON.stringify(next.body));
        assert.deepEqual(calls, ['p1']);
      } finally {
        await f.close();
      }
    });
  }
});

test('generic non-402 4xx responses remain terminal and never create an account cooldown', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'pay' });
    await f.addAccount({ accountId: 'good' });
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [model('p1', 'pay'), model('h1', 'good')],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/generic-4xx',
          strategy: 'latency',
          maxAttempts: 2,
          candidates: [
            { modelId: 'p1', priority: 0, weight: 1 },
            { modelId: 'h1', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:402-generic-4xx', ALLOW_ALL);
    const clock = 1_750_000_000_000;
    let pReply: UpstreamReply = { status: 400, body: '{}' };
    const calls: string[] = [];
    const runtime = runtimeFor(
      f,
      (modelId) => {
        calls.push(modelId);
        return modelId === 'p1' ? pReply : { body: okCompletion('h1') };
      },
      { now: () => clock },
    );
    for (const status of [400, 401, 403, 422]) {
      pReply = { status, body: '{}' };
      calls.length = 0;
      const rejected = await chat(runtime, principal, 'router/generic-4xx');
      assert.equal(rejected.status, 502, `HTTP ${status}: ${JSON.stringify(rejected.body)}`);
      assert.deepEqual(calls, ['p1'], `HTTP ${status}`);
      const attempt = traceOf(rejected.body)?.attempts?.[0];
      assert.equal(attempt?.httpStatus, status);
      assert.equal(attempt?.disposition, 'stop');
      assert.equal(attempt?.errorClass, 'client-error');

      calls.length = 0;
      pReply = { body: okCompletion('p1') };
      const fresh = await chat(runtime, principal, 'router/generic-4xx');
      assert.equal(fresh.status, 200, `HTTP ${status}: ${JSON.stringify(fresh.body)}`);
      assert.deepEqual(calls, ['p1'], `HTTP ${status}`);
    }
  } finally {
    await f.close();
  }
});
