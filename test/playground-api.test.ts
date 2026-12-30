import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import {
  actor,
  chatCompletion,
  selfServiceFixture,
  syntheticUpstream,
} from './helpers/self-service-fixture.ts';

const origin = 'https://management.example.com';

async function playgroundFixture(
  models: readonly string[],
  options: {
    readonly timeoutMs?: number;
    readonly maxAttempts?: number;
    readonly totalTimeoutMs?: number;
    readonly upstream: Parameters<typeof syntheticUpstream>[0];
  },
) {
  const f = await selfServiceFixture();
  await f.addAccount({ accountId: 'synthetic' });
  await f.service.writeModel(actor, {
    action: 'activate',
    models: models.map((id) => ({
      id,
      accountId: 'synthetic',
      upstreamModelId: `gpt-4o-${id}`,
      timeoutMs: options.timeoutMs ?? 500,
    })),
  });
  await f.service.saveRouters(actor, {
    expectedGeneration: 0,
    routers: [
      {
        id: 'router/p',
        strategy: 'priority',
        enabled: true,
        candidates: models.map((id, priority) => ({ modelId: id, priority, weight: 1 })),
        maxAttempts: options.maxAttempts ?? models.length,
        totalTimeoutMs: options.totalTimeoutMs ?? 60_000,
      },
    ],
  });
  const principal = await f.principal('user:playground', [
    { effect: 'Allow', actions: ['*'], resources: ['*'] },
  ]);
  const clock = { value: 1_000 };
  const runtime = createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => clock.value,
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    httpsRequest: syntheticUpstream((context) => {
      const body = context.body.replace(/"model":"gpt-4o-([^"]+)"/u, '"model":"$1"');
      return options.upstream({ ...context, body });
    }),
  });
  const ask = (requestId: string, deadlineAtMs?: number, signal?: AbortSignal) =>
    runtime.playground(
      principal,
      { model: 'router/p', messages: [{ role: 'user', content: 'Hello' }] },
      signal ?? new AbortController().signal,
      requestId,
      deadlineAtMs,
    );
  return { ...f, clock, runtime, principal, ask };
}

type PlaygroundFailure = {
  readonly error?:
    | string
    | {
        readonly code?: string;
        readonly message?: string;
      };
  readonly request_id?: string;
  readonly trace?: {
    readonly requestId?: string;
    readonly attempts: readonly {
      readonly candidateId?: string;
      readonly status?: string;
      readonly httpStatus?: number;
      readonly errorClass?: string;
      readonly disposition?: string;
      readonly fallbackReason?: string;
      readonly diagnosticReason?: string;
      readonly retryBlockedBy?: string;
      readonly possiblyBilled?: boolean;
      readonly contentDelivered?: boolean;
      readonly billingGuarantee?: string;
    }[];
  };
};

function failureCode(body: PlaygroundFailure): string | undefined {
  return typeof body.error === 'string' ? body.error : body.error?.code;
}

test('Playground caps a stalled pre-header attempt and still records one usage and audit row per attempt', async (t) => {
  const timeout = AbortSignal.timeout;
  const caps: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    if (ms === 7000) caps.push(ms);
    return timeout(ms === 7000 ? 500 : ms);
  });
  const calls: string[] = [];
  const f = await playgroundFixture(['a', 'b'], {
    timeoutMs: 30_000,
    upstream: ({ body }) => {
      const model = (JSON.parse(body) as { model: string }).model;
      calls.push(model);
      if (model === 'a') return { hang: true };
      return { status: 200, body: chatCompletion(model) };
    },
  });
  try {
    const result = await f.ask('req-stall');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const body = result.body as {
      selectedModel: string;
      trace: NonNullable<PlaygroundFailure['trace']>;
    };
    assert.equal(body.selectedModel, 'b');
    assert.ok(caps.length >= 2);
    assert.deepEqual(calls, ['a', 'b']);
    const stalled = body.trace.attempts[0];
    assert.equal(stalled?.candidateId, 'a');
    assert.equal(stalled?.status, 'failed');
    assert.equal(stalled?.errorClass, 'timeout');
    assert.equal(stalled?.diagnosticReason, 'timeout');
    assert.equal(stalled?.retryBlockedBy, 'none');
    assert.equal(stalled?.possiblyBilled, true);
    assert.equal(stalled?.contentDelivered, false);
    assert.equal(body.trace.attempts[1]?.status, 'succeeded');
    const usage = await f.connection.query(
      'SELECT attempt_id FROM usage_records WHERE request_id=$1 ORDER BY attempt_id',
      ['req-stall'],
    );
    assert.deepEqual(usage.rows, [
      { attempt_id: 'req-stall/managed/1' },
      { attempt_id: 'req-stall/managed/2' },
    ]);
    const audits = await f.connection.query(
      "SELECT details->>'diagnosticReason' AS diagnostic_reason, details->>'retryBlockedBy' AS retry_blocked_by FROM gateway_audit_events WHERE request_id=$1 AND kind='attempt' ORDER BY event_id",
      ['req-stall'],
    );
    assert.deepEqual(audits.rows, [
      { diagnostic_reason: 'timeout', retry_blocked_by: 'none' },
      { diagnostic_reason: null, retry_blocked_by: null },
    ]);
  } finally {
    await f.close();
  }
});

for (const status of [200, 429]) {
  test(`Playground stops after an interrupted HTTP ${status} body and disallows reservation fallback`, async (t) => {
    const timeout = AbortSignal.timeout;
    const cap = new AbortController();
    let armed = false;
    t.mock.method(AbortSignal, 'timeout', (ms: number) => {
      if (ms !== 7000 || armed) return timeout(ms);
      armed = true;
      return cap.signal;
    });
    const calls: string[] = [];
    const f = await playgroundFixture(['a', 'b'], {
      timeoutMs: 30_000,
      upstream: ({ body }) => {
        const { model } = JSON.parse(body);
        calls.push(model);
        if (model === 'b') return { status: 200, body: chatCompletion(model) };
        return {
          status,
          body:
            status === 200
              ? chatCompletion(model)
              : JSON.stringify({ error: { code: 'insufficient_quota' } }),
          beforeEnd: () => cap.abort(),
        };
      },
    });
    try {
      await f.connection.query(
        "INSERT INTO reservation_principals(principal_id,version,currency,window_ms,request_limit,budget,valid_until_ms) VALUES($1,'v1','USD',60000,100,10,100000)",
        [f.principal.id],
      );
      const requestId = `interrupted-${status}`;
      const result = await f.ask(requestId);
      assert.deepEqual(calls, ['a']);
      assert.equal(result.status, 502);
      const attempt = (result.body as PlaygroundFailure).trace?.attempts[0];
      assert.equal(attempt?.httpStatus, status);
      assert.equal(attempt?.disposition, 'stop');
      assert.equal(attempt?.possiblyBilled, true);
      if (status === 200) assert.equal(attempt?.contentDelivered, true);
      const usage = await f.connection.query(
        'SELECT attempt_id FROM usage_records WHERE request_id=$1',
        [requestId],
      );
      assert.deepEqual(usage.rows, [{ attempt_id: `${requestId}/managed/1` }]);
      const reservation = await f.connection.query(
        'SELECT allow_fallback FROM routing_reservation_attempts WHERE request_id=$1 AND handed_off',
        [requestId],
      );
      assert.deepEqual(reservation.rows, [{ allow_fallback: false }]);
      assert.doesNotMatch(JSON.stringify(result.body), /Answer a|insufficient_quota/);
    } finally {
      await f.close();
    }
  });
}

test('Playground still retries a complete transient 429', async () => {
  const calls: string[] = [];
  const f = await playgroundFixture(['a', 'b'], {
    upstream: ({ body }) => {
      const { model } = JSON.parse(body);
      calls.push(model);
      return model === 'a'
        ? {
            status: 429,
            body: JSON.stringify({
              error: { code: 'rate_limit_exceeded', message: 'Retry in 5s' },
            }),
          }
        : { status: 200, body: chatCompletion(model) };
    },
  });
  try {
    assert.equal((await f.ask('req-transient')).status, 200);
    assert.deepEqual(calls, ['a', 'b']);
  } finally {
    await f.close();
  }
});

for (const first of ['deadline', 'client-abort'] as const) {
  test(`Playground preserves the first cancellation cause when ${first} fires first`, async (t) => {
    const client = new AbortController();
    const deadlineFirst = first === 'deadline';
    let sends = 0;
    const f = await playgroundFixture(['a', 'b'], {
      timeoutMs: 30_000,
      upstream: () => {
        sends++;
        if (!deadlineFirst) client.abort();
        t.mock.timers.tick(24_000);
        if (deadlineFirst) client.abort();
        return { hang: true };
      },
    });
    try {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const requestId = `race-${first}`;
      const result = await f.ask(requestId, undefined, client.signal);
      const body = result.body as PlaygroundFailure;
      assert.equal(sends, 1);
      assert.equal(result.status, deadlineFirst ? 504 : 502);
      assert.equal(failureCode(body), deadlineFirst ? 'playground_timeout' : 'upstream_failed');
      assert.equal(body.request_id, requestId);
      const reason = deadlineFirst ? 'timeout' : 'aborted';
      assert.equal(body.trace?.attempts[0]?.diagnosticReason, reason);
      assert.equal(body.trace?.attempts[0]?.retryBlockedBy, first);
      const audit = await f.connection.query(
        "SELECT details->>'diagnosticReason' AS reason, details->>'retryBlockedBy' AS blocker FROM gateway_audit_events WHERE request_id=$1 AND kind='attempt'",
        [requestId],
      );
      assert.deepEqual(audit.rows, [{ reason, blocker: first }]);
    } finally {
      t.mock.timers.reset();
      await f.close();
    }
  });
}

test('Playground keeps an attempt timeout when the caller disconnects before rejection', async (t) => {
  const client = new AbortController();
  const cap = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => (ms === 7000 ? cap.signal : timeout(ms)));
  let sends = 0;
  const f = await playgroundFixture(['a', 'b'], {
    timeoutMs: 30_000,
    upstream: () => {
      sends++;
      cap.abort();
      client.abort();
      return { hang: true };
    },
  });
  try {
    const result = await f.ask('attempt-before-disconnect', undefined, client.signal);
    assert.equal(result.status, 502);
    assert.equal(sends, 1);
    assert.equal(
      (result.body as PlaygroundFailure).trace?.attempts[0]?.diagnosticReason,
      'timeout',
    );
  } finally {
    await f.close();
  }
});

test('Playground walks 404, 404, a bounded stalled attempt, then success', async () => {
  const calls: string[] = [];
  const f = await playgroundFixture(['a', 'b', 'c', 'd'], {
    upstream: ({ body }) => {
      const model = (JSON.parse(body) as { model: string }).model;
      calls.push(model);
      if (model === 'a' || model === 'b') return { status: 404, body: '' };
      if (model === 'c') return { hang: true };
      return { status: 200, body: chatCompletion(model) };
    },
  });
  try {
    const result = await f.ask('req-walk');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const body = result.body as {
      selectedModel: string;
      trace: NonNullable<PlaygroundFailure['trace']>;
    };
    assert.equal(body.selectedModel, 'd');
    assert.deepEqual(calls, ['a', 'b', 'c', 'd']);
    assert.deepEqual(
      body.trace.attempts.map((attempt) => attempt.status),
      ['failed', 'failed', 'failed', 'succeeded'],
    );
    assert.equal(body.trace.attempts[0]?.diagnosticReason, 'non-openai-no-usage-404');
    assert.equal(body.trace.attempts[0]?.possiblyBilled, true);
    assert.equal(body.trace.attempts[0]?.billingGuarantee, 'unverified');
    assert.equal(body.trace.attempts[1]?.diagnosticReason, 'non-openai-no-usage-404');
    assert.equal(body.trace.attempts[2]?.errorClass, 'timeout');
    assert.equal(body.trace.attempts[2]?.diagnosticReason, 'timeout');
    assert.equal(body.trace.attempts[2]?.possiblyBilled, true);
  } finally {
    await f.close();
  }
});

test('Playground maps internal expiry to structured 504 with no post-deadline send', async () => {
  const calls: string[] = [];
  const f = await playgroundFixture(['a', 'b'], {
    upstream: ({ body }) => {
      const model = (JSON.parse(body) as { model: string }).model;
      calls.push(model);
      if (model === 'a') {
        f.clock.value += 24_000;
        return { status: 503, body: '' };
      }
      return { status: 200, body: chatCompletion(model) };
    },
  });
  try {
    const result = await f.ask('req-expire');
    assert.equal(result.status, 504, JSON.stringify(result.body));
    const body = result.body as PlaygroundFailure;
    assert.equal(failureCode(body), 'playground_timeout');
    assert.equal(body.request_id, 'req-expire');
    assert.equal(body.trace?.requestId, 'req-expire');
    assert.equal(body.trace?.attempts.length, 1);
    assert.equal(body.trace?.attempts[0]?.candidateId, 'a');
    assert.equal(body.trace?.attempts[0]?.httpStatus, 503);
    assert.equal(body.trace?.attempts[0]?.fallbackReason, 'deadline-exceeded');
    assert.deepEqual(calls, ['a']);
    const usage = await f.connection.query(
      'SELECT attempt_id FROM usage_records WHERE request_id=$1',
      ['req-expire'],
    );
    assert.deepEqual(usage.rows, [{ attempt_id: 'req-expire/managed/1' }]);
    const liabilities = await f.connection.query(
      'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1',
      ['req-expire'],
    );
    assert.deepEqual(liabilities.rows, [{ model_id: 'a' }]);
    const audits = await f.connection.query(
      "SELECT count(*)::int AS count FROM gateway_audit_events WHERE request_id=$1 AND kind='attempt'",
      ['req-expire'],
    );
    assert.deepEqual(audits.rows, [{ count: 1 }]);

    calls.length = 0;
    const beforeAdmission = await f.ask('req-expired-ingress', f.clock.value);
    assert.equal(beforeAdmission.status, 504, JSON.stringify(beforeAdmission.body));
    const expiredBody = beforeAdmission.body as PlaygroundFailure;
    assert.equal(failureCode(expiredBody), 'playground_timeout');
    assert.equal(expiredBody.request_id, 'req-expired-ingress');
    assert.deepEqual(calls, []);
    const noAttempts = await f.connection.query(
      'SELECT model_id FROM self_service_attempt_liabilities WHERE request_id=$1',
      ['req-expired-ingress'],
    );
    assert.deepEqual(noAttempts.rows, []);
  } finally {
    await f.close();
  }
});

test('Playground deadline aborts a stalled send without blaming the caller or retrying', async (t) => {
  let sends = 0;
  const f = await playgroundFixture(['a', 'b'], {
    timeoutMs: 30_000,
    upstream: () => {
      sends++;
      t.mock.timers.tick(24_000);
      return { hang: true };
    },
  });
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const result = await f.ask('req-stalled-deadline');
    assert.equal(result.status, 504);
    const body = result.body as PlaygroundFailure;
    assert.equal(failureCode(body), 'playground_timeout');
    assert.equal(body.trace?.attempts[0]?.diagnosticReason, 'timeout');
    assert.equal(body.trace?.attempts[0]?.retryBlockedBy, 'deadline');
    assert.equal(body.trace?.attempts[0]?.possiblyBilled, true);
    assert.equal(body.trace?.attempts[0]?.httpStatus, undefined);
    assert.equal(sends, 1);
  } finally {
    t.mock.timers.reset();
    await f.close();
  }
});

test('Playground caller abort stays distinct from internal deadline', async () => {
  let contacted = () => {};
  const arrived = new Promise<void>((resolve) => {
    contacted = resolve;
  });
  const f = await playgroundFixture(['a'], {
    upstream: () => {
      contacted();
      return { hang: true };
    },
  });
  try {
    const abort = new AbortController();
    const pending = f.ask('req-client-abort', undefined, abort.signal);
    await arrived;
    abort.abort();
    const result = await pending;
    assert.notEqual(result.status, 504);
    const body = result.body as PlaygroundFailure;
    assert.notEqual(failureCode(body), 'playground_timeout');
    assert.equal(body.trace?.attempts[0]?.diagnosticReason, 'aborted');
    assert.equal(body.trace?.attempts[0]?.retryBlockedBy, 'client-abort');
    assert.equal(body.trace?.attempts[0]?.errorClass, 'aborted');
  } finally {
    await f.close();
  }
});

test('Playground never turns a valid completed 200 into a timeout', async () => {
  const f = await playgroundFixture(['a'], {
    upstream: ({ body }) => {
      const model = (JSON.parse(body) as { model: string }).model;
      f.clock.value += 20_000;
      return { status: 200, body: chatCompletion(model) };
    },
  });
  try {
    const result = await f.ask('req-completed');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const body = result.body as {
      selectedModel: string;
      response: { choices: { message: { content: string } }[] };
    };
    assert.equal(body.selectedModel, 'a');
    assert.equal(body.response.choices[0]?.message.content, 'Answer a');
  } finally {
    await f.close();
  }
});

/** Real socket: the bridge rejects a body before any handler sees it. */
async function send(path: string, bytes: number, sentBytes = bytes) {
  let handled = 0;
  const server = createBuiltinManagementServer(
    origin,
    async (request) => {
      handled = (await request.arrayBuffer()).byteLength;
      return Response.json({ ok: true });
    },
    () => true,
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const body = sentBytes === 2 ? '{}' : JSON.stringify({ text: 'x'.repeat(sentBytes - 11) });
  assert.equal(body.length, sentBytes);
  try {
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path,
          method: 'POST',
          headers: {
            host: 'management.example.com',
            'content-type': 'application/json',
            'content-length': bytes,
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
    return { status, handled };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('the Playground accepts a 256 KiB conversation and nothing larger', async () => {
  const path = '/management/v1/playground/test';
  assert.deepEqual(await send(path, 262144), { status: 200, handled: 262144 });
  assert.deepEqual(await send(path, 262145), { status: 403, handled: 0 });
  assert.equal((await send('/management/v1/provider-accounts/discover-models', 32769)).status, 403);
});

test('model writes retain 256 KiB while router writes admit an editable 4 MiB envelope', async () => {
  for (const { name, limit } of [
    { name: 'registered-models/write', limit: 262144 },
    { name: 'router-models/save', limit: 4194304 },
  ]) {
    const path = `/management/v1/${name}`;
    assert.deepEqual(await send(path, limit), { status: 200, handled: limit }, name);
    assert.deepEqual(await send(path, limit + 1, 2), { status: 403, handled: 0 }, name);
  }
});

test('unauthenticated management uploads share a 16 MiB reservation cap and release it on failure', async () => {
  const large = 4 * 1024 * 1024;
  let handled = 0;
  let seen = 0;
  let sawFour = () => {};
  const opened = new Promise<void>((resolve) => {
    sawFour = resolve;
  });
  const server = createBuiltinManagementServer(
    origin,
    async (request) => {
      const size = (await request.arrayBuffer()).byteLength;
      handled++;
      if (size === large) throw new Error('synthetic handler failure');
      return Response.json({ ok: true });
    },
    () => true,
  );
  server.on('request', () => {
    if (++seen === 4) sawFour();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const start = (size: number) => {
    let resolveResponse: (result: { status: number; text: string }) => void = () => {};
    let rejectResponse: (error: Error) => void = () => {};
    const response = new Promise<{ status: number; text: string }>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });
    void response.catch(() => {});
    const request = httpRequest(
      {
        hostname: '127.0.0.1',
        port: address.port,
        path: '/management/v1/routing-configurations/create',
        method: 'POST',
        agent: false,
        headers: {
          host: 'management.example.com',
          'content-type': 'application/json',
          'content-length': size,
        },
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        incoming.on('error', rejectResponse);
        incoming.on('end', () =>
          resolveResponse({
            status: incoming.statusCode ?? 0,
            text: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    request.on('error', rejectResponse);
    request.flushHeaders();
    return { request, response };
  };
  const held = Array.from({ length: 4 }, () => start(large));
  try {
    await opened;
    assert.equal(4 * large, 16 * 1024 * 1024);
    const refused = start(2);
    refused.request.end('{}');
    assert.equal((await refused.response).status, 403);
    assert.equal(handled, 0);
    assert.ok(held[0]);
    held[0].request.end(Buffer.alloc(large, 32));
    const failed = await held[0].response;
    assert.equal(failed.status, 503);
    assert.doesNotMatch(failed.text, /synthetic handler/u);
    const recovered = start(2);
    recovered.request.end('{}');
    assert.equal((await recovered.response).status, 200);
    assert.equal(handled, 2);
  } finally {
    for (const entry of held) entry.request.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.allSettled(held.map((entry) => entry.response));
  }
});

test('Playground uses a 24s deadline, 25s response guard, and 7s per-attempt cap', async () => {
  const runtime = await import('../src/gateway/self-service-runtime.ts');
  assert.equal(runtime.PLAYGROUND_DEADLINE_MS, 24_000);
  assert.equal(runtime.PLAYGROUND_RESPONSE_GUARD_MS, 25_000);
  assert.equal(runtime.PLAYGROUND_RESPONSE_GUARD_MS, runtime.PLAYGROUND_DEADLINE_MS + 1_000);
  assert.equal(runtime.PLAYGROUND_ATTEMPT_TIMEOUT_MS, 7_000);
});

test('Playground keeps a 20s failed attempt under the 24s deadline before the 25s guard', async () => {
  const f = await playgroundFixture(['a', 'b'], {
    upstream: ({ body }) => {
      const model = (JSON.parse(body) as { model: string }).model;
      if (model === 'a') {
        f.clock.value += 20_000;
        return { status: 503, body: '{}' };
      }
      return { status: 503, body: '{}' };
    },
  });
  try {
    const result = await f.ask('req-20s-failure');
    assert.equal(result.status, 502, JSON.stringify(result.body));
    const body = result.body as PlaygroundFailure;
    assert.equal(failureCode(body), 'upstream_failed');
    assert.deepEqual(
      body.trace?.attempts.map((attempt) => attempt.candidateId),
      ['a', 'b'],
    );
  } finally {
    await f.close();
  }
});
