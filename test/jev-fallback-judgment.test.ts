import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ManagementJevChoicePort } from '../src/gateway/builtin-management-jev-custody.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import {
  createDirectChatInvoker,
  failNonOpenAi404,
  isExplicitHardQuotaOrPaymentBody,
} from '../src/providers/direct-chat.ts';
import {
  type ClassifyRoutingFailureInput,
  classifyRoutingFailure,
} from '../src/routing/failure-disposition.ts';
import {
  DirectProviderFailure,
  invokeManagedRoute,
} from '../src/routing/invoke-jev-managed-route.ts';
import { estimateJevCompactTokens, measureJevPromptBudget } from '../src/routing/jev-limits.ts';
import type { JevOptionEvidence } from '../src/routing/jev-request-state.ts';
import {
  createJevStrategy,
  JEV_REPLY_JUDGMENT_INSTRUCTION,
  judgeJevReply,
  mapJevReplyDescriptors,
  type StrategyCandidate,
} from '../src/routing/owned-strategy.ts';
import { serializeJevDecisionWireBody } from '../src/routing/sanhouse-choice.ts';
import { projectGatewayAuditEvent } from '../src/shared/audit/event-projection.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];
const generatedOutputMetadata = [
  'generated_outputs',
  'generated_messages',
  'generated_contents',
  'assistant_messages',
  'generated_images',
  'generated_audios',
  'generated_videos',
  'generated_files',
  'outputs',
  'artifacts',
  'attachments',
  'file',
  'output_file_path',
].map((key) => ({ [key]: ['partial'] }));
let testSeq = 0;

function response404(body: string, contentType = 'application/json'): Response {
  return new Response(body, { status: 404, headers: { 'content-type': contentType } });
}

test('compatible non-OpenAI 404 accepts unknown unique JSON wrappers regardless of MIME and rejects forbidden evidence', async () => {
  for (const body of [
    JSON.stringify({
      type: 'gateway_error',
      status: 'NOT_FOUND',
      request_id: 'req_46aeaaeb',
      path: '/v1/chat/completions',
      timestamp: '2026-12-29T00:00:00Z',
      error_code: 'model_not_found',
    }),
    JSON.stringify({ error: { message: 'not found' }, metadata: { trace: 'abc' } }),
    '{}',
    '',
    'Not Found',
    '404 page not found',
  ]) {
    await assert.rejects(
      failNonOpenAi404(response404(body, 'text/plain'), new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof DirectProviderFailure);
        assert.equal(error.nonUsageHttp404Fallback, true, body);
        assert.equal(error.diagnosticReason, 'non-openai-no-usage-404', body);
        assert.equal(error.possiblyBilled, true);
        assert.equal(error.httpStatus, 404);
        assert.equal(error.contentDelivered, false);
        assert.equal(error.verifiedNonbillableModelMissing, false);
        return true;
      },
    );
  }

  for (const [body, reason] of [
    [JSON.stringify({ receipt: { n: 1 } }), 'usage-present'],
    [JSON.stringify({ meta: { 'amount\u2013paid': '1' } }), 'usage-present'],
    [JSON.stringify({ debit: 0 }), 'usage-present'],
    [JSON.stringify({ error: { metadata: { generated_output: 'partial' } } }), 'content-present'],
    [JSON.stringify({ role: 'assistant', content: 'hi' }), 'content-present'],
    [JSON.stringify({ status: 200, message: 'ok' }), 'unrecognized-envelope'],
    [JSON.stringify({ error: { status: 'QUOTA_EXCEEDED' } }), 'billing-or-quota-error'],
    [JSON.stringify({ errors: ['billing:disabled'] }), 'billing-or-quota-error'],
    [JSON.stringify({ errors: ['invalid_api_key'] }), 'unrecognized-envelope'],
    [JSON.stringify({ nested: { output: 'partial' } }), 'content-present'],
    [JSON.stringify({ usage: { total_tokens: 0 } }), 'usage-present'],
    [JSON.stringify({ tokens: 0 }), 'usage-present'],
    ['insufficient quota for this key', 'billing-or-quota-error'],
    ['Not Found.', 'non-json'],
    ['[1,2]', 'unrecognized-envelope'],
    ['"scalar"', 'unrecognized-envelope'],
    ['{"error":', 'invalid-json'],
    [
      '{"error":{"type":"invalid_request_error","code":"model_not_found","code":"model_not_found"}}',
      'duplicate-json-key',
    ],
    ['data: {"choices":[{"delta":{"content":"hi"}}]}', 'stream-data-present'],
  ] as const) {
    await assert.rejects(
      failNonOpenAi404(response404(body, 'text/plain'), new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof DirectProviderFailure);
        assert.equal(error.nonUsageHttp404Fallback, false, body);
        assert.equal(error.diagnosticReason, reason, body);
        return true;
      },
    );
  }
});

test('direct OpenAI strict 404 contract remains unchanged for valid model_not_found and unknown wrappers', async () => {
  const valid = JSON.stringify({
    error: {
      message: 'The model `gpt-retired` does not exist or you do not have access to it.',
      type: 'invalid_request_error',
      param: 'model',
      code: 'model_not_found',
    },
  });
  let calls = 0;
  const invoker = createDirectChatInvoker({
    registrations: [
      {
        providerId: 'openai',
        kind: 'openai',
        credentialRef: 'secret/openai',
        authoritativeModelNotFoundContract: 'openai-direct',
      },
    ],
    resolveSecret: async () => 'synthetic',
    fetcher: async () => {
      calls++;
      return response404(valid);
    },
  });
  await assert.rejects(
    invoker(
      { id: 'a', kind: 'managed', providerId: 'openai', upstreamModelId: 'gpt-retired' },
      { model: 'chat', messages: [{ role: 'user', content: 'hi' }] },
    ),
    (error: unknown) => {
      assert.ok(error instanceof DirectProviderFailure);
      assert.equal(error.verifiedNonbillableModelMissing, true);
      assert.equal(error.possiblyBilled, false);
      assert.equal(error.nonUsageHttp404Fallback, false);
      return true;
    },
  );
  assert.equal(calls, 1);
  const unknownWrapper = createDirectChatInvoker({
    registrations: [
      {
        providerId: 'openai',
        kind: 'openai',
        credentialRef: 'secret/openai',
        authoritativeModelNotFoundContract: 'openai-direct',
      },
    ],
    resolveSecret: async () => 'synthetic',
    fetcher: async () => response404(JSON.stringify({ type: 'gateway', status: 'NOT_FOUND' })),
  });
  await assert.rejects(
    unknownWrapper(
      { id: 'a', kind: 'managed', providerId: 'openai', upstreamModelId: 'gpt-retired' },
      { model: 'chat', messages: [{ role: 'user', content: 'hi' }] },
    ),
    (error: unknown) => {
      assert.ok(error instanceof DirectProviderFailure);
      assert.equal(error.verifiedNonbillableModelMissing, false);
      assert.equal(error.possiblyBilled, true);
      assert.equal(error.nonUsageHttp404Fallback, false);
      return true;
    },
  );
});

test('hard quota/payment 429 veto and transient 429 failover through real runtime', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/priority',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:429', ALLOW_ALL);
    const run = async (body: string) => {
      const calls: string[] = [];
      const runtime = createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(({ body: wire }) => {
          const model = (JSON.parse(wire) as { model: string }).model;
          calls.push(model);
          if (model === 'claude/primary') return { status: 429, body };
          return {
            body: JSON.stringify({
              id: 'r',
              object: 'chat.completion',
              created: 1,
              model,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'ok' },
                  finish_reason: 'stop',
                },
              ],
            }),
          };
        }),
      });
      const result = await runtime.playground(
        principal,
        { model: 'router/priority', messages: [{ role: 'user', content: 'hi' }] },
        new AbortController().signal,
        `req-hard-${calls.length}-${testSeq++}`,
      );
      return { calls, result };
    };
    assert.equal(
      isExplicitHardQuotaOrPaymentBody(
        Buffer.from('{"error":{"code":"insufficient_quota"}}'),
        true,
      ),
      true,
    );
    assert.equal(
      isExplicitHardQuotaOrPaymentBody(
        Buffer.from('{"error":{"code":"rate_limit_exceeded"}}'),
        true,
      ),
      false,
    );
    const hard = await run(JSON.stringify({ error: { code: 'insufficient_quota' } }));
    assert.equal(hard.calls.length, 1);
    assert.notEqual(hard.result.status, 200);
    const transient = await run(JSON.stringify({ error: { code: 'rate_limit_exceeded' } }));
    assert.equal(transient.calls.length, 2);
    assert.equal(transient.result.status, 200);
    const audit = await f.connection.query(
      `SELECT details FROM gateway_audit_events WHERE kind='attempt' ORDER BY event_id`,
      [],
    );
    const hardFail = (audit.rows as { details: Record<string, unknown> }[]).find(
      (row) => row.details.outcome === 'failed' && row.details.httpStatus === 429,
    );
    assert.ok(hardFail);
  } finally {
    await f.close();
  }
});

test('client abort propagates into managed classification and hard veto matrix stops failover', async () => {
  const base = {
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-veto',
    routeVersion: 'v1',
    principalActive: true,
    modelAlias: 'chat',
    statements: [{ effect: 'Allow' as const, actions: ['llm:*'], resources: ['*'] }],
    candidates: [
      { id: 'one', kind: 'managed' as const, providerId: 'p', upstreamModelId: 'm1' },
      { id: 'two', kind: 'managed' as const, providerId: 'p', upstreamModelId: 'm2' },
    ],
  };
  const run = async (
    failure: DirectProviderFailure,
    extra: { readonly clientSignal?: AbortSignal; readonly deadlineAtMs?: number } = {},
  ) => {
    const called: string[] = [];
    const result = await invokeManagedRoute<string>({
      ...base,
      ...extra,
      ports: {
        checkLimit: async () => true,
        resolveSecret: async () => 'secret',
        writeAudit: async () => {},
        writeUsage: async () => {},
        invokeDirect: async (candidate) => {
          called.push(candidate.id);
          if (candidate.id === 'one') throw failure;
          return 'ok';
        },
      },
    });
    return { called, result };
  };
  const abort = new AbortController();
  abort.abort();
  const aborted = await run(new DirectProviderFailure('other', true, true, undefined, 429, false), {
    clientSignal: abort.signal,
  });
  assert.deepEqual(aborted.called, ['one']);
  assert.equal(aborted.result.status, 'failed');
  const transient = await run(
    new DirectProviderFailure('other', true, true, undefined, 429, false),
  );
  assert.deepEqual(transient.called, ['one', 'two']);
  assert.equal(transient.result.status, 'invoked');
  const delivered = await run(
    new DirectProviderFailure('server-error', true, true, undefined, 503, true),
  );
  assert.deepEqual(delivered.called, ['one']);
  const hardQuota = await run(
    new DirectProviderFailure(
      'other',
      true,
      true,
      undefined,
      429,
      false,
      false,
      false,
      false,
      undefined,
      false,
      true,
    ),
  );
  assert.deepEqual(hardQuota.called, ['one']);
  const expired = await run(new DirectProviderFailure('other', true, true, undefined, 429, false), {
    deadlineAtMs: 1,
  });
  assert.deepEqual(expired.called, ['one']);
  const classification = classifyRoutingFailure({
    category: 'other',
    httpStatus: 429,
    hardQuotaOrPayment: true,
  } satisfies ClassifyRoutingFailureInput);
  assert.equal(classification.disposition, 'stop');
  const nonAnswer = classifyRoutingFailure({
    category: 'other',
    httpStatus: 200,
    nonAnswer: true,
    possiblyBilled: true,
  });
  assert.equal(nonAnswer.disposition, 'failover');
  assert.equal(nonAnswer.billingGuarantee, 'unverified');
});

test('failed numeric httpStatus projection accepts observed 100-599 on failed attempts and keeps succeeded strictly 200', () => {
  const base = {
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [],
    kind: 'attempt' as const,
    requestId: 'req-status',
    routeVersion: 'v1',
    modelAlias: 'chat',
    candidateId: 'one',
  };
  for (const status of [200, 404, 429, 503] as const) {
    const projected = projectGatewayAuditEvent(
      { ...base, outcome: 'failed', httpStatus: status },
      1000,
    );
    assert.equal(projected.details.httpStatus, status);
  }
  assert.throws(
    () => projectGatewayAuditEvent({ ...base, outcome: 'failed', httpStatus: '200' }, 1000),
    { name: 'InvalidGatewayAuditEvent' },
  );
  assert.throws(
    () => projectGatewayAuditEvent({ ...base, outcome: 'failed', httpStatus: 99 }, 1000),
    { name: 'InvalidGatewayAuditEvent' },
  );
  assert.equal(
    projectGatewayAuditEvent({ ...base, outcome: 'succeeded', httpStatus: 200 }, 1000).details
      .httpStatus,
    200,
  );
  assert.throws(
    () => projectGatewayAuditEvent({ ...base, outcome: 'succeeded', httpStatus: 404 }, 1000),
    { name: 'InvalidGatewayAuditEvent' },
  );
  assert.throws(
    () =>
      projectGatewayAuditEvent(
        {
          ...base,
          outcome: 'failed',
          httpStatus: 200,
          diagnosticReason: 'usage-present',
        },
        1000,
      ),
    { name: 'InvalidGatewayAuditEvent' },
  );
});

test('non-answer 200 failover preserves failed 200 status, unverified liability, and possibleDuplicate', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    // Disabled semantic retry: a service-error 200 is preserved, not replayed.
    const preservedCalls: string[] = [];
    const jevPreserved: ManagementJevChoicePort = {
      origin: 'https://jev.example.com',
      decide: async ({ candidates }) => ({
        outcome: 'selected',
        choice: candidates[0]?.id ?? null,
        fallbackStrategy: 'priority',
      }),
      judgeReply: async () => ({
        outcome: 'service_error_only',
        selectedProbability: 0.96,
        margin: 0.92,
        minProbability: 0.9,
        minMargin: 0.8,
        topProbability: 0.96,
        latencyMs: 4,
        httpStatus: 200,
      }),
    };
    const principal = await f.principal('user:nonanswer', ALLOW_ALL);
    const serviceErrorBody = JSON.stringify({
      id: 'r',
      object: 'chat.completion',
      created: 1,
      model: 'claude/primary',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Sorry, the service is temporarily unavailable.' },
          finish_reason: 'stop',
        },
      ],
    });
    const preservedRuntime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice: jevPreserved,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        preservedCalls.push(model);
        return { status: 200, body: serviceErrorBody.replace('claude/primary', model) };
      }),
    });
    const preserved = await preservedRuntime.playground(
      principal,
      { model: 'router/jev', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-judgment-preserved',
    );
    assert.equal(preserved.status, 200);
    assert.deepEqual(preservedCalls, ['claude/primary']);
    const preservedTrace = (
      preserved.body as {
        trace?: {
          attempts?: readonly { jevJudgment?: { outcome?: string; retryTriggered?: boolean } }[];
        };
      }
    ).trace;
    assert.equal(preservedTrace?.attempts?.[0]?.jevJudgment?.outcome, 'service_error_only');
    assert.equal(preservedTrace?.attempts?.[0]?.jevJudgment?.retryTriggered, false);
    const judgedAudit = await f.connection.query(
      `SELECT details FROM gateway_audit_events WHERE kind='attempt' ORDER BY event_id`,
      [],
    );
    assert.equal(
      JSON.stringify(judgedAudit.rows).includes('Sorry, the service is temporarily unavailable.'),
      false,
    );

    // Opt-in semantic retry turns the same 200 into typed nonAnswer failover.
    await f.connection.query('DELETE FROM gateway_audit_events', []);
    await f.connection.query('DELETE FROM usage_records', []);
    const retryCalls: string[] = [];
    const retryRuntime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice: jevPreserved,
      allowSemanticNonAnswerRetry: true,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        retryCalls.push(model);
        if (model === 'claude/primary') return { status: 200, body: serviceErrorBody };
        return {
          status: 200,
          body: JSON.stringify({
            id: 'ok',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Backup answer' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        };
      }),
    });
    const retried = await retryRuntime.playground(
      principal,
      { model: 'router/jev', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-judgment-retried',
    );
    assert.equal(retried.status, 200);
    assert.deepEqual(retryCalls, ['claude/primary', 'claude/backup']);
    const retryTrace = (
      retried.body as {
        trace?: {
          attempts?: readonly {
            status?: string;
            httpStatus?: number;
            possiblyBilled?: boolean;
            disposition?: string;
            jevJudgment?: { retryTriggered?: boolean; outcome?: string };
          }[];
        };
      }
    ).trace;
    assert.equal(retryTrace?.attempts?.[0]?.status, 'failed');
    assert.equal(retryTrace?.attempts?.[0]?.httpStatus, 200);
    assert.equal(retryTrace?.attempts?.[0]?.possiblyBilled, true);
    assert.equal(retryTrace?.attempts?.[0]?.disposition, 'failover');
    assert.equal(retryTrace?.attempts?.[0]?.jevJudgment?.retryTriggered, true);
    const usageRows = await f.connection.query(
      `SELECT record FROM usage_records WHERE request_id='req-judgment-retried' ORDER BY attempt_id`,
      [],
    );
    const records = (
      usageRows.rows as {
        record: { possiblyBilled: boolean; possibleDuplicate: boolean; outcome: string };
      }[]
    ).map((row) => row.record);
    assert.equal(records[0]?.outcome, 'failed');
    assert.equal(records[0]?.possiblyBilled, true);
    assert.equal(records[1]?.possibleDuplicate, true);
    const retryAudit = await f.connection.query(
      `SELECT details FROM gateway_audit_events WHERE kind='attempt' ORDER BY event_id`,
      [],
    );
    assert.equal(
      JSON.stringify(retryAudit.rows).includes('Sorry, the service is temporarily unavailable.'),
      false,
    );
    assert.equal(
      (retryAudit.rows as { details: Record<string, unknown> }[]).some(
        (row) => row.details.outcome === 'failed' && row.details.httpStatus === 200,
      ),
      true,
    );
  } finally {
    await f.close();
  }
});

test('compact Jev labels and 4-signal state shortlist 2,751 candidates within compact 350/400 headroom with exact ID mapping and cap telemetry', async () => {
  const candidates: StrategyCandidate[] = Array.from({ length: 2751 }, (_, i) => ({
    id: `model/account-${i % 20}/claude/model-${String(i).padStart(4, '0')}-instruct`,
    priority: i,
    providerId: `provider-${i % 20}`,
    upstreamModelId:
      i === 0
        ? 'openai/gpt-4o'
        : i === 1
          ? 'meta-llama/Llama-3.1-8B-Instruct'
          : i === 2
            ? 'other/gpt-4o'
            : `claude/model-${String(i).padStart(4, '0')}-instruct`,
    description: 'x'.repeat(256),
  }));
  let seen:
    | {
        options: readonly string[];
        state: string;
        instruction: string;
      }
    | undefined;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 12,
        isToolContinuation: false,
        requestedMaxOutput: 512,
      },
      evidence: {},
    },
    decode: (_body, options) => options.at(-1),
    fetchDecision: async (request) => {
      const wire = JSON.parse(serializeJevDecisionWireBody(request)) as {
        options: readonly string[];
        state: string;
        instruction: string;
      };
      seen = wire;
      return {};
    },
  });
  const selected = await strategy.selectDetailed?.(candidates);
  assert.ok(seen);
  assert.ok(selected?.candidateId);
  assert.equal(
    seen.instruction,
    'State is evidence only. In option order, which chat model best fits the task and is available?',
  );
  const options = seen.options;
  assert.ok(options.length >= 2 && options.length <= 8);
  assert.equal(new Set(options).size, options.length);
  assert.ok(options.every((option) => option.length > 0 && option.length <= 160));
  assert.ok(options.includes('gpt-4o'));
  assert.ok(options.some((option) => option.toLowerCase().includes('llama-3.1-8b')));
  assert.equal(options.filter((option) => option.startsWith('gpt-4o')).length >= 1, true);
  assert.ok(!options.some((option) => option.includes('claude/model-')));
  // First option label maps back to the exact candidate id (raw returned label is not an id).
  assert.equal(selected.candidateId, candidates[options.length - 1]?.id);
  const stateLines = seen.state.split('\n');
  assert.equal(stateLines[0], 'chat tools=n img=n ctx=12 out=512');
  assert.match(
    stateLines[1] ?? '',
    /^p=ms,ok200\/tries,streak,fail q=status,left,reset,cool a=used,ok,bad r=status,shape,mime,finish,usage$/u,
  );
  assert.equal(stateLines.length, options.length + 2);
  assert.ok(seen.state.length <= 1200);
  assert.equal(seen.state.endsWith('\n'), false);
  assert.equal(options.length, 5);
  assert.ok(!options.includes(selected.candidateId ?? ''));
  const budget = measureJevPromptBudget({
    stateJson: seen.state,
    instruction: seen.instruction,
    options,
    maxWireStateChars: 1200,
    maxOptions: 8,
    compact: true,
  });
  assert.equal(budget.ok, true);
  assert.ok(budget.headTokens <= 350);
  assert.ok(budget.renderedTokens <= 400);
  assert.equal(selected.jevDecision?.shortlist?.eligibleCount, 2751);
  assert.equal(selected.jevDecision?.shortlist?.shortlistedCount, 5);
  assert.equal(selected.jevDecision?.shortlist?.omittedCount, 2746);
  assert.equal(selected.jevDecision?.shortlist?.reason, 'candidate-and-state-limit');
  assert.equal(selected.jevDecision?.budgetCap, 'rendered');
  assert.equal(selected.jevDecision?.firstRejectedCount, 6);

  // Never trust raw returned IDs: raw candidate id is not an option label and must be rejected.
  const rawIdStrategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    decode: () => candidates[0]?.id,
    fetchDecision: async () => ({}),
  });
  const rawResult = await rawIdStrategy.selectDetailed?.(candidates.slice(0, 3));
  assert.equal(rawResult?.candidateId, undefined);
  assert.equal(rawResult?.jevDecision?.outcome, 'error');
  assert.equal(rawResult?.jevDecision?.fallbackReason, 'invalid-response');
});

test('compact Jev stress estimator charges letter runs, every other ASCII char, and UTF-8 bytes', () => {
  assert.equal(estimateJevCompactTokens(''), 0);
  assert.equal(estimateJevCompactTokens('model'), 2);
  assert.equal(estimateJevCompactTokens('model-0000'), 7);
  assert.equal(estimateJevCompactTokens('a 1-2/x=y,z\n'), 12);
  assert.equal(estimateJevCompactTokens('é中😀'), 9);
});

test('compact Jev budget measurement reports exact caps and keeps legacy defaults unchanged', () => {
  const eight = Array.from({ length: 8 }, (_, i) => `m${i}`);
  const nine = [...eight, 'm8'];
  const base = { instruction: '', maxWireStateChars: 1200, maxOptions: 8 };
  const stateChars = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(1201),
    options: eight,
    compact: true,
  });
  assert.equal(stateChars.ok, false);
  assert.equal(stateChars.cap, 'state-chars');
  const head = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(311),
    options: eight,
    compact: true,
  });
  assert.equal(head.ok, false);
  assert.equal(head.cap, 'head');
  assert.equal(head.headTokens, 351);
  const longLabels = eight.map((label) => `${label}-${'x'.repeat(40)}`);
  const rendered = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(300),
    options: longLabels,
    compact: true,
  });
  assert.equal(rendered.ok, false);
  assert.equal(rendered.cap, 'rendered');
  assert.equal(rendered.headTokens, 340);
  const eightFit = measureJevPromptBudget({
    ...base,
    stateJson: '1',
    options: eight,
    compact: true,
  });
  assert.equal(eightFit.ok, true);
  const ninthRejected = measureJevPromptBudget({
    ...base,
    stateJson: '1',
    options: nine,
    compact: true,
  });
  assert.equal(ninthRejected.ok, false);
  assert.equal(ninthRejected.cap, 'options');
  assert.equal(ninthRejected.optionCount, 9);
  const legacy = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(311),
    options: eight,
  });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.headTokens, 118);
});

test('compact Jev budget treats the 350 head and 400 rendered caps as inclusive', () => {
  const base = { instruction: '', maxWireStateChars: 1200, maxOptions: 8, compact: true };
  const options41 = ['1'.repeat(41), '2'];
  const options42 = ['1'.repeat(42), '2'];
  const options43 = ['1'.repeat(43), '2'];

  const accepted = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(310),
    options: options42,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.cap, undefined);
  assert.equal(accepted.headTokens, 350);
  assert.equal(accepted.renderedTokens, 400);

  const headRejected = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(311),
    options: options41,
  });
  assert.equal(headRejected.ok, false);
  assert.equal(headRejected.cap, 'head');
  assert.equal(headRejected.headTokens, 351);
  assert.equal(headRejected.renderedTokens, 400);

  const renderedRejected = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(310),
    options: options43,
  });
  assert.equal(renderedRejected.ok, false);
  assert.equal(renderedRejected.cap, 'rendered');
  assert.equal(renderedRejected.headTokens, 350);
  assert.equal(renderedRejected.renderedTokens, 401);

  const bothRejected = measureJevPromptBudget({
    ...base,
    stateJson: '1'.repeat(311),
    options: options42,
  });
  assert.equal(bothRejected.ok, false);
  assert.equal(bothRejected.cap, 'head');
  assert.equal(bothRejected.headTokens, 351);
  assert.equal(bothRejected.renderedTokens, 401);
});

async function runCompactShortlist(
  evidence: JevOptionEvidence | undefined,
  labelSuffix: string,
  candidateCount = 9,
) {
  const candidates: StrategyCandidate[] = Array.from({ length: candidateCount }, (_, i) => ({
    id: `candidate-${i}`,
    priority: i,
    providerId: `provider-${i}`,
    upstreamModelId: `claude/model-${String(i).padStart(4, '0')}${labelSuffix}`,
  }));
  const evidenceMap: Record<string, JevOptionEvidence> = {};
  if (evidence !== undefined) {
    for (const candidate of candidates) evidenceMap[candidate.id] = evidence;
  }
  let seenWire:
    | {
        options: readonly string[];
        state: string;
        instruction: string;
      }
    | undefined;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 12,
        isToolContinuation: false,
        requestedMaxOutput: 512,
      },
      evidence: evidenceMap,
    },
    decode: (_body, options) => options.at(-1),
    fetchDecision: async (request) => {
      const wire = JSON.parse(serializeJevDecisionWireBody(request)) as {
        options: readonly string[];
        state: string;
        instruction: string;
      };
      seenWire = wire;
      return {};
    },
  });
  const selected = await strategy.selectDetailed?.(candidates);
  assert.ok(seenWire);
  assert.equal(seenWire.state.split('\n').length, seenWire.options.length + 2);
  const budget = measureJevPromptBudget({
    stateJson: seenWire.state,
    instruction: seenWire.instruction,
    options: seenWire.options,
    maxWireStateChars: 1200,
    maxOptions: 8,
    compact: true,
  });
  assert.equal(budget.ok, true);
  assert.ok(budget.headTokens <= 350);
  assert.ok(budget.renderedTokens <= 400);
  return { candidates, selected, seenWire };
}

test('compact Jev shortlist admits dense, mixed, cold, and long-suffix whole prefixes with exact caps and ID mapping', async () => {
  const dense: JevOptionEvidence = {
    latencyMs: 966,
    ok200: 3,
    tries: 5,
    streak: 2,
    failures: 2,
    quota: { status: 'ok', left: 900, resetMs: 720000, cooldownMs: 300000 },
    ages: {
      usedMs: 420000,
      okMs: 420000,
      badMs: 720000,
      usedKnown: true,
      okKnown: true,
      badKnown: true,
    },
    response: { status: 200, shape: 'obj', mime: 'json', finish: 'stop', usage: true },
  };
  const mixed: JevOptionEvidence = {
    latencyMs: 154,
    ok200: 2,
    tries: 3,
    streak: 1,
    failures: 1,
    quota: { status: 'ok', left: 90, resetMs: 720000 },
    ages: { usedMs: 45000, okMs: 45000, usedKnown: true, okKnown: true },
    response: { status: 200, shape: 'obj', mime: 'json', finish: 'stop', usage: true },
  };
  const denseDigits: JevOptionEvidence = {
    latencyMs: 123456789,
    ok200: 12345,
    tries: 12345,
    streak: 1234,
    failures: 1234,
    quota: { status: 'lim', left: 123456789, resetMs: 987654321, cooldownMs: 123456789 },
    ages: {
      usedMs: 123456789,
      okMs: 123456789,
      badMs: 123456789,
      usedKnown: true,
      okKnown: true,
      badKnown: true,
    },
    response: {
      status: 422,
      shape: 'invalid',
      mime: 'json',
      finish: 'content_filter',
      usage: true,
    },
  };

  const denseRun = await runCompactShortlist(dense, '');
  assert.deepEqual(denseRun.seenWire.options, [
    'model-0000',
    'model-0001',
    'model-0002',
    'model-0003',
  ]);
  assert.equal(denseRun.selected?.candidateId, denseRun.candidates[3]?.id);
  assert.equal(denseRun.selected?.jevDecision?.budgetCap, 'head');
  assert.equal(denseRun.selected?.jevDecision?.firstRejectedCount, 5);
  assert.deepEqual(denseRun.selected?.jevDecision?.shortlist, {
    eligibleCount: 9,
    shortlistedCount: 4,
    omittedCount: 5,
    reason: 'candidate-and-state-limit',
  });

  const mixedRun = await runCompactShortlist(mixed, '');
  assert.deepEqual(mixedRun.seenWire.options, [
    'model-0000',
    'model-0001',
    'model-0002',
    'model-0003',
  ]);
  assert.equal(mixedRun.selected?.candidateId, mixedRun.candidates[3]?.id);
  assert.equal(mixedRun.selected?.jevDecision?.budgetCap, 'head');
  assert.equal(mixedRun.selected?.jevDecision?.firstRejectedCount, 5);

  const coldRun = await runCompactShortlist(undefined, '');
  assert.deepEqual(coldRun.seenWire.options, [
    'model-0000',
    'model-0001',
    'model-0002',
    'model-0003',
    'model-0004',
  ]);
  assert.equal(coldRun.selected?.candidateId, coldRun.candidates[4]?.id);
  assert.equal(coldRun.selected?.jevDecision?.budgetCap, 'rendered');
  assert.equal(coldRun.selected?.jevDecision?.firstRejectedCount, 6);
  assert.deepEqual(coldRun.selected?.jevDecision?.shortlist, {
    eligibleCount: 9,
    shortlistedCount: 5,
    omittedCount: 4,
    reason: 'candidate-and-state-limit',
  });

  const digitsRun = await runCompactShortlist(denseDigits, '');
  assert.deepEqual(digitsRun.seenWire.options, ['model-0000', 'model-0001']);
  assert.equal(digitsRun.selected?.candidateId, digitsRun.candidates[1]?.id);
  assert.equal(digitsRun.selected?.jevDecision?.budgetCap, 'head');
  assert.equal(digitsRun.selected?.jevDecision?.firstRejectedCount, 3);

  const suffix = `-${'x'.repeat(70)}`;
  const suffixRun = await runCompactShortlist(undefined, suffix);
  assert.deepEqual(
    suffixRun.seenWire.options,
    ['model-0000', 'model-0001', 'model-0002'].map((label) => `${label}${suffix}`),
  );
  assert.equal(suffixRun.selected?.candidateId, suffixRun.candidates[2]?.id);
  assert.equal(suffixRun.selected?.jevDecision?.budgetCap, 'rendered');
  assert.equal(suffixRun.selected?.jevDecision?.firstRejectedCount, 4);
});

test('compact Jev skips before network when fewer than two whole rows fit the stress budget', async () => {
  const huge: JevOptionEvidence = {
    latencyMs: Number.MAX_VALUE,
    ok200: Number.MAX_SAFE_INTEGER,
    tries: Number.MAX_SAFE_INTEGER,
    streak: Number.MAX_SAFE_INTEGER,
    failures: Number.MAX_SAFE_INTEGER,
    quota: { status: 'lim', left: Number.MAX_SAFE_INTEGER, resetMs: Number.MAX_VALUE },
    ages: {
      usedMs: Number.MAX_VALUE,
      okMs: Number.MAX_VALUE,
      badMs: Number.MAX_VALUE,
      usedKnown: true,
      okKnown: true,
      badKnown: true,
    },
    response: {
      status: 422,
      shape: 'invalid',
      mime: 'json',
      finish: 'content_filter',
      usage: true,
    },
  };
  let fetchCalls = 0;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 12,
        isToolContinuation: false,
        requestedMaxOutput: 512,
      },
      evidence: { a: huge, b: huge },
    },
    decode: (_body, options) => options[0],
    fetchDecision: async () => {
      fetchCalls++;
      return {};
    },
  });
  const skipped = await strategy.selectDetailed?.([
    { id: 'a', priority: 0, providerId: 'p0', upstreamModelId: 'claude/model-a' },
    { id: 'b', priority: 1, providerId: 'p1', upstreamModelId: 'claude/model-b' },
  ]);
  assert.equal(skipped?.candidateId, undefined);
  assert.equal(skipped?.jevDecision?.outcome, 'error');
  assert.equal(skipped?.jevDecision?.fallbackReason, 'state-limit');
  assert.equal(skipped?.jevDecision?.budgetCap, 'head');
  assert.equal(skipped?.jevDecision?.firstRejectedCount, 1);
  assert.equal(fetchCalls, 0);
});

test('compact decodeDecision remaps sorted score labels to exact candidate IDs', async () => {
  const candidates: StrategyCandidate[] = [
    { id: 'cand-a', priority: 0, providerId: 'p1', upstreamModelId: 'claude/alpha' },
    { id: 'cand-b', priority: 1, providerId: 'p2', upstreamModelId: 'claude/beta' },
  ];
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    decodeDecision: (_body, options) => ({
      outcome: 'selected',
      choice: options[1] ?? null,
      options: [
        { candidateId: options[1] ?? '', probability: 0.9 },
        { candidateId: options[0] ?? '', probability: 0.1 },
      ],
      margin: 0.8,
      latencyMs: 1,
      fallbackStrategy: 'priority',
      probabilities_calibrated: false,
    }),
    fetchDecision: async (request) => {
      assert.deepEqual(request.options, ['alpha', 'beta']);
      return { choice: 'beta' };
    },
  });
  const result = await strategy.selectDetailed?.(candidates);
  assert.equal(result?.candidateId, 'cand-b');
  assert.equal(result?.jevDecision?.choice, 'cand-b');
  assert.deepEqual(result?.jevDecision?.options, [
    { candidateId: 'cand-b', probability: 0.9 },
    { candidateId: 'cand-a', probability: 0.1 },
  ]);
  assert.equal(result?.jevDecision?.selectedProbability, 0.9);
  assert.equal(result?.jevDecision?.topProbability, 0.9);
});

test('reply descriptor mapping and typed judgment stay descriptor-only with thresholds, timeout, and no raw leak', async () => {
  const descriptors = mapJevReplyDescriptors(
    'Sorry, the service is temporarily unavailable. Please try again later.',
  );
  assert.deepEqual(descriptors, [
    'apology',
    'temporary',
    'unavailable',
    'retry',
    'later',
    'service',
  ]);
  assert.equal(
    mapJevReplyDescriptors('Here is your private answer about paragraph two.'),
    undefined,
  );
  assert.equal(
    mapJevReplyDescriptors('Service unavailable 401 https://private.example'),
    undefined,
  );

  let requestBody:
    | { state: unknown; instruction: string; options: string[]; keys?: string[] }
    | undefined;
  const observedResponse = {
    license: 'CC-BY-NC-4.0',
    commercial_use_authorized: false,
    action_authorization: false,
    probabilities_calibrated: false,
    truncated: false,
    index: 1,
    choice: 'service_error_only',
    probabilities: [0.05, 0.95],
  };
  const judgement = await judgeJevReply({
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 12,
        isToolContinuation: false,
        requestedMaxOutput: 512,
      },
      evidence: {
        selected: {
          latencyMs: 966,
          ok200: 3,
          tries: 5,
          streak: 2,
          failures: 2,
          quota: { status: 'ok', left: 90, resetMs: 720000, cooldownMs: 0 },
          ages: {
            usedMs: 45000,
            okMs: 45000,
            badMs: 720000,
            usedKnown: true,
            okKnown: true,
            badKnown: true,
          },
          response: { status: 200, shape: 'obj', mime: 'json', finish: 'stop', usage: true },
        },
      },
    },
    selectedCandidateId: 'selected',
    replyDescriptors: descriptors ?? [],
    now: () => 1000,
    fetchDecision: async (request, _signal, onHttpStatus) => {
      requestBody = {
        state: request.state,
        instruction: request.instruction,
        options: [...request.options],
      };
      onHttpStatus?.(200);
      return observedResponse;
    },
  });
  assert.ok(requestBody);
  assert.deepEqual(Object.keys(requestBody).sort(), ['instruction', 'options', 'state']);
  assert.equal(requestBody.instruction, JEV_REPLY_JUDGMENT_INSTRUCTION);
  assert.deepEqual(requestBody.options, ['answered', 'service_error_only']);
  assert.equal(typeof requestBody.state, 'string');
  const state = requestBody.state as string;
  assert.ok(state.includes('\nreply=apology,temporary,unavailable,retry,later,service'));
  assert.ok(state.includes(' n\n'));
  assert.equal(state.includes('Sorry'), false);
  assert.equal(state.includes('temporarily'), false);
  assert.equal(judgement.outcome, 'service_error_only');
  assert.equal(judgement.selectedProbability, 0.95);
  assert.ok(Math.abs((judgement.margin ?? 0) - 0.9) < 1e-9);
  assert.equal(judgement.httpStatus, 200);
  assert.equal(judgement.minProbability, 0.9);
  assert.equal(judgement.minMargin, 0.8);

  const low = await judgeJevReply({
    routeEnabled: true,
    replyDescriptors: descriptors ?? [],
    fetchDecision: async (_request, _signal, onHttpStatus) => {
      onHttpStatus?.(200);
      return {
        ...observedResponse,
        index: 1,
        choice: 'service_error_only',
        probabilities: [0.2, 0.8],
      };
    },
  });
  assert.equal(low.outcome, 'unknown');
  assert.equal(low.reason, 'below-threshold');
  assert.equal(low.selectedProbability, 0.8);
  assert.ok(Math.abs((low.margin ?? 0) - 0.6) < 1e-9);

  const invalid = await judgeJevReply({
    routeEnabled: true,
    replyDescriptors: descriptors ?? [],
    fetchDecision: async (_request, _signal, onHttpStatus) => {
      onHttpStatus?.(200);
      return { ...observedResponse, truncated: true };
    },
  });
  assert.equal(invalid.outcome, 'unknown');
  assert.equal(invalid.reason, 'invalid-response');
  assert.equal(invalid.httpStatus, 200);

  const started = Date.now();
  const timedOut = await judgeJevReply({
    routeEnabled: true,
    replyDescriptors: descriptors ?? [],
    timeoutMs: 20,
    fetchDecision: () => new Promise(() => {}),
  });
  assert.equal(timedOut.outcome, 'unknown');
  assert.equal(timedOut.reason, 'timeout');
  assert.ok(Date.now() - started < 1000);
});

test('runtime compact Jev wire and missing model_health degrade gracefully with evidence only', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/model-a' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/model-b' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const { createConfiguredJevChoiceClient } = await import(
      '../src/gateway/builtin-management-jev-custody.ts'
    );
    let seenWire: { options: string[]; state: string; instruction: string } | undefined;
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_input, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          options: string[];
          state: string;
          instruction: string;
        };
        seenWire = parsed;
        return Response.json({
          license: 'CC-BY-NC-4.0',
          commercial_use_authorized: false,
          action_authorization: false,
          probabilities_calibrated: false,
          truncated: false,
          index: 0,
          choice: parsed.options[0],
          probabilities: parsed.options.map((_option, index) =>
            index === 0 ? 0.9 : 0.1 / (parsed.options.length - 1),
          ),
        });
      },
    });
    const principal = await f.principal('user:compact', ALLOW_ALL);
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        return {
          status: 200,
          body: JSON.stringify({
            id: 'r',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'answer' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        };
      }),
    });
    const result = await runtime.playground(
      principal,
      { model: 'router/jev', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-compact-runtime',
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.ok(seenWire);
    assert.deepEqual(seenWire.options, ['model-a', 'model-b']);
    assert.match(seenWire.state, /^chat tools=n img=n ctx=2 out=-/u);
    assert.ok(seenWire.state.includes('\nprimary') === false);
    // Missing model_health table degrades read-only and emits no writes/DDL.
    const tables = await f.connection.query(
      "SELECT to_regclass('model_health_state') AS present",
      [],
    );
    assert.equal((tables.rows[0] as { present: string | null }).present, null);
    const trace = (result.body as { trace?: { jev?: { httpStatus?: number; outcome?: string } } })
      .trace;
    assert.equal(trace?.jev?.outcome, 'selected');
    assert.equal(trace?.jev?.httpStatus, 200);
  } finally {
    await f.close();
  }
});

test('configured Jev custody judgeReply sends exact three-key gateway body and captures status before JSON parse', async () => {
  const { createConfiguredJevChoiceClient } = await import(
    '../src/gateway/builtin-management-jev-custody.ts'
  );
  const bodies: Record<string, unknown>[] = [];
  const client = createConfiguredJevChoiceClient({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    model: 'configured/model-should-not-be-sent-to-judge',
    resolveToken: async () => 'synthetic-token',
    fetcher: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      bodies.push(body);
      if (bodies.length === 1) {
        return Response.json({
          license: 'CC-BY-NC-4.0',
          commercial_use_authorized: false,
          action_authorization: false,
          probabilities_calibrated: false,
          truncated: false,
          index: 1,
          choice: 'service_error_only',
          probabilities: [0.03, 0.97],
        });
      }
      return new Response('{"broken":', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const route = {
    id: 'router/jev',
    alias: 'router/jev',
    strategy: 'jev' as const,
    candidates: [],
    research: { enabled: true, sharePrompt: false },
  };
  const first = await client.judgeReply?.({
    route,
    replyDescriptors: ['temporary', 'unavailable', 'service'],
    signal: new AbortController().signal,
    now: () => 1000,
  });
  assert.equal(first?.outcome, 'service_error_only');
  assert.equal(first?.httpStatus, 200);
  assert.deepEqual(Object.keys(bodies[0] ?? {}).sort(), ['instruction', 'options', 'state']);
  assert.equal(Object.hasOwn(bodies[0] ?? {}, 'model'), false);
  const second = await client.judgeReply?.({
    route,
    replyDescriptors: ['temporary', 'unavailable', 'service'],
    signal: new AbortController().signal,
    now: () => 1000,
  });
  assert.equal(second?.outcome, 'unknown');
  assert.equal(second?.httpStatus, 200);
});

test('HTTP 200 retries require a clean empty completion or affirmative service error', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:wrapper-veto', ALLOW_ALL);
    let primaryBody = '';
    const calls: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.example.com',
      decide: async ({ candidates }) => ({
        outcome: 'selected',
        choice: candidates[0]?.id ?? null,
        fallbackStrategy: 'priority',
      }),
    };
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        calls.push(model);
        if (model === 'claude/primary') return { status: 200, body: primaryBody };
        return {
          status: 200,
          body: JSON.stringify({
            id: 'backup',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'backup answer' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        };
      }),
    });
    const empty = {
      id: 'r',
      object: 'chat.completion',
      created: 1,
      model: 'claude/primary',
      choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
    };
    const run = async (body: string) => {
      primaryBody = body;
      calls.length = 0;
      return runtime.playground(
        principal,
        { model: 'router/jev', messages: [{ role: 'user', content: 'Hello' }] },
        new AbortController().signal,
        `req-wrapper-veto-${testSeq++}`,
      );
    };
    for (const body of [
      JSON.stringify(empty),
      JSON.stringify({ error: { message: 'Service unavailable' } }),
      JSON.stringify({ error_code: 'server_error' }),
    ]) {
      await t.test(body, async () => {
        assert.equal((await run(body)).status, 200);
        assert.deepEqual(calls, ['claude/primary', 'claude/backup']);
      });
    }
    for (const body of [
      JSON.stringify({
        ...empty,
        choices: [
          {
            ...empty.choices[0],
            message: {
              role: 'assistant',
              content: null,
              audio: { id: 'aud1', data: 'YWJj', transcript: 'The answer is seven.' },
            },
          },
        ],
      }),
      ...generatedOutputMetadata.map((meta) => JSON.stringify({ ...empty, meta })),
      JSON.stringify({ ...empty, meta: { generated_image: 'partial' } }),
      JSON.stringify({ ...empty, meta: [{ attachments: [{ id: 'file1' }] }] }),
      JSON.stringify({ error: { message: 'Service unavailable', video: 'partial' } }),
      JSON.stringify({ ...empty, meta: { paid: true } }),
      JSON.stringify({
        ...empty,
        error: { usage: { total_tokens: 12 }, generated_output: 'partial' },
      }),
      JSON.stringify({
        ...empty,
        choices: [{ ...empty.choices[0], meta: { chunks: ['partial'] } }],
      }),
      JSON.stringify({ ...empty, meta: { success: true } }),
      JSON.stringify({ ...empty, meta: { generated_content: 'partial' } }),
      JSON.stringify({ ...empty, error: { code: '403' } }),
      JSON.stringify(empty).replace(
        '"choices":',
        '"choices":[{"message":{"role":"assistant","content":"real answer"}}],"choices":',
      ),
      JSON.stringify({ error_code: null }),
      JSON.stringify({ error: { metadata: { request_id: 'x' } } }),
      JSON.stringify({ error: { code: 402 } }),
      JSON.stringify({ error: { status: '403' } }),
      JSON.stringify({ error: { message: 'Service unavailable', code: '402' } }),
      JSON.stringify({ error: { message: 'Service unavailable', status_code: 422 } }),
      JSON.stringify({ success: false, errorCode: '400' }),
      JSON.stringify({ error: { message: 'Service unavailable', usage: { total_tokens: 0 } } }),
      JSON.stringify({ error: { message: 'Service unavailable', billing: { amount: 0 } } }),
      JSON.stringify({ error: { message: 'Service unavailable', generated_output: 'partial' } }),
      JSON.stringify({ error: { message: 'Service unavailable', success: true } }),
      JSON.stringify({ error: { message: 'Service unavailable', status: 200 } }),
      '{"error":{"message":"Service unavailable"},"error":{"message":"Service unavailable"}}',
      '{"error":{"usage":{"total_tokens":0},"usage":{"total_tokens":0}}}',
    ]) {
      await t.test(body, async () => {
        const result = await run(body);
        assert.deepEqual(calls, ['claude/primary']);
        assert.notEqual(result.status, 200);
      });
    }
  } finally {
    await f.close();
  }
});

test('compatible 404 contradictory statuses, payment, stream, and success stop with one contact', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/priority',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:404-nested', ALLOW_ALL);
    let primaryBody = '';
    const calls: string[] = [];
    const makeRuntime = () =>
      createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(({ body }) => {
          const model = (JSON.parse(body) as { model: string }).model;
          calls.push(model);
          if (model === 'claude/primary') return { status: 404, body: primaryBody };
          return {
            status: 200,
            body: JSON.stringify({
              id: 'backup',
              object: 'chat.completion',
              created: 1,
              model,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'ok' },
                  finish_reason: 'stop',
                },
              ],
            }),
          };
        }),
      });
    for (const body of [
      JSON.stringify({ error: { status: '403' } }),
      JSON.stringify({ error: { http_status: '401' } }),
      JSON.stringify({ error: { status: 400 } }),
      JSON.stringify({ error: { status: 422 } }),
      JSON.stringify({ status_code: '500' }),
      JSON.stringify({ status: 404, error: [{ httpStatusCode: '422' }] }),
      ...generatedOutputMetadata.map((meta) => JSON.stringify({ meta })),
      JSON.stringify({ meta: { generated_content: 'partial' } }),
      JSON.stringify({ meta: { assistant_message: 'partial' } }),
      JSON.stringify({ meta: [{ generatedImage: 'partial' }] }),
      JSON.stringify({ meta: { paid: true } }),
      JSON.stringify({ meta: { stream: true, chunks: ['partial'] } }),
      JSON.stringify({ meta: { success: true } }),
    ]) {
      await t.test(body, async () => {
        primaryBody = body;
        calls.length = 0;
        const result = await makeRuntime().playground(
          principal,
          { model: 'router/priority', messages: [{ role: 'user', content: 'Hello' }] },
          new AbortController().signal,
          `req-404-nested-${testSeq++}`,
        );
        assert.notEqual(result.status, 200, body);
        assert.deepEqual(calls, ['claude/primary'], body);
      });
    }
  } finally {
    await f.close();
  }
});

test('Jev collision labels never leak private account identifiers into serialized body', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'tenant-private' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        {
          id: 'm-one',
          accountId: 'tenant-private',
          upstreamModelId: 'gemini/GEMINI-model-a-instruct',
        },
        { id: 'm-two', accountId: 'tenant-private', upstreamModelId: 'gemma/model-a' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: [
            { modelId: 'm-one', priority: 0, weight: 1 },
            { modelId: 'm-two', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const { createConfiguredJevChoiceClient } = await import(
      '../src/gateway/builtin-management-jev-custody.ts'
    );
    let serialized = '';
    let seenOptions: string[] = [];
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_input, init) => {
        serialized = String(init?.body ?? '');
        const parsed = JSON.parse(serialized) as { options: string[] };
        seenOptions = parsed.options;
        return Response.json({
          license: 'CC-BY-NC-4.0',
          commercial_use_authorized: false,
          action_authorization: false,
          probabilities_calibrated: false,
          truncated: false,
          index: 0,
          choice: parsed.options[0],
          probabilities: parsed.options.map((_option, index) =>
            index === 0 ? 0.95 : 0.05 / Math.max(1, parsed.options.length - 1),
          ),
        });
      },
    });
    const principal = await f.principal('user:collision', ALLOW_ALL);
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        return {
          status: 200,
          body: JSON.stringify({
            id: 'r',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'ok' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        };
      }),
    });
    const result = await runtime.playground(
      principal,
      { model: 'router/jev', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      `req-collision-${testSeq++}`,
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(seenOptions, ['model-a', 'model-a--gemma']);
    assert.equal(new Set(seenOptions).size, 2);
    assert.equal(serialized.includes('tenant-private'), false);
    assert.equal(serialized.includes('m-one'), false);
    assert.equal(serialized.includes('m-two'), false);
  } finally {
    await f.close();
  }
});

test('benign vendor 404 code/reason/status still walks to backup while strict OpenRouter remains closed', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/priority',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:benign-404', ALLOW_ALL);
    let primaryBody = '';
    const calls: string[] = [];
    const makeRuntime = () =>
      createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(({ body }) => {
          const model = (JSON.parse(body) as { model: string }).model;
          calls.push(model);
          if (model === 'claude/primary') return { status: 404, body: primaryBody };
          return {
            status: 200,
            body: JSON.stringify({
              id: 'backup',
              object: 'chat.completion',
              created: 1,
              model,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'ok' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
          };
        }),
      });
    for (const body of [
      ...['source_file', 'filename', 'file_path', 'file_name', 'config_file'].map((key) =>
        JSON.stringify({ error: { code: 'deployment_not_found', [key]: 'gateway.py', line: 42 } }),
      ),
      JSON.stringify({
        error: {
          code: 'deployment_not_found',
          message: 'Deployment not found',
          http_status: '404',
        },
      }),
      JSON.stringify({
        error: {
          code: 'deployment_not_found',
          reason: 'deployment_not_found',
          status: 'deployment_not_found',
          message: 'Deployment not found',
        },
      }),
    ]) {
      primaryBody = body;
      calls.length = 0;
      const result = await makeRuntime().playground(
        principal,
        { model: 'router/priority', messages: [{ role: 'user', content: 'Hello' }] },
        new AbortController().signal,
        `req-benign-404-${testSeq++}`,
      );
      assert.equal(result.status, 200, body);
      assert.deepEqual(calls, ['claude/primary', 'claude/backup'], body);
    }
  } finally {
    await f.close();
  }
});

test('429 distinguishes transient short-window quota pressure from exhausted credits or hard limits', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/priority',
          strategy: 'priority',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:429-split', ALLOW_ALL);
    let primaryBody = '';
    const calls: string[] = [];
    const makeRuntime = () =>
      createSelfServiceRuntime({
        connection: f.connection,
        models: f.service,
        wrappingKeyFile: f.keyFile,
        now: () => 1000,
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
        httpsRequest: syntheticUpstream(({ body }) => {
          const model = (JSON.parse(body) as { model: string }).model;
          calls.push(model);
          if (model === 'claude/primary') return { status: 429, body: primaryBody };
          return {
            status: 200,
            body: JSON.stringify({
              id: 'backup',
              object: 'chat.completion',
              created: 1,
              model,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'ok' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
          };
        }),
      });
    const message = 'Quota exceeded for requests per minute. Retry in 5 seconds.';
    const retry = { code: 'quota_exceeded', retry_after_seconds: 5 };
    for (const error of [
      { message },
      { message, code: 'quota_exceeded' },
      { code: 'quota_exceeded', message: 'Retry in 5s' },
      retry,
      { ...retry, credits_exhausted: false },
      { ...retry, billing_disabled: false },
      { ...retry, credit_balance: 0.5 },
      { ...retry, credit_balance: 1e-7 },
      { ...retry, creditBalance: '0.5' },
      { code: 'quota_exceeded', message: 'Retry in 0.5 seconds.' },
      { code: 'quota_exceeded', retryAfterSeconds: 0.5, balance: 0.5 },
    ]) {
      await t.test(JSON.stringify(error), async () => {
        primaryBody = JSON.stringify({ error });
        calls.length = 0;
        const transient = await makeRuntime().playground(
          principal,
          { model: 'router/priority', messages: [{ role: 'user', content: 'Hello' }] },
          new AbortController().signal,
          `req-429-transient-${testSeq++}`,
        );
        assert.equal(transient.status, 200, JSON.stringify(transient.body));
        assert.deepEqual(calls, ['claude/primary', 'claude/backup']);
      });
    }
    for (const hardBody of [
      JSON.stringify({ error: { ...retry, credits_exhausted: true } }),
      JSON.stringify({ error: { ...retry, billing_disabled: true } }),
      JSON.stringify({ error: { ...retry, credit_balance: 0 } }),
      JSON.stringify({ error: { ...retry, credit_balance: -0.5 } }),
      JSON.stringify({
        error: { ...retry, credits_exhausted: true, billing_disabled: false, credit_balance: 1 },
      }),
      JSON.stringify({ error: { credits: 'exhausted', message: 'Retry in 5 seconds.' } }),
      JSON.stringify({ error: { balance: 0, retry_after_seconds: 5 } }),
      JSON.stringify({ error: { billing: 'disabled', message: 'Retry in 0.5 seconds.' } }),
      JSON.stringify({ error: { code: 'quota_exceeded' } }),
      JSON.stringify({ error: { message, code: 'billing_disabled' } }),
      JSON.stringify({ error: { message, details: ['Billing is disabled'] } }),
      JSON.stringify({ error: { message, code: 'credits_exhausted' } }),
      JSON.stringify({ error: { message, code: 'hard_spending_cap' } }),
      JSON.stringify({ error: { code: 'insufficient_funds', message } }),
      JSON.stringify({
        error: {
          message: 'Your credits are exhausted. Add funds to continue.',
          code: 'insufficient_quota',
        },
      }),
      JSON.stringify({
        error: { message: 'You have reached your billing hard limit.' },
      }),
    ]) {
      await t.test(hardBody, async () => {
        primaryBody = hardBody;
        calls.length = 0;
        const hard = await makeRuntime().playground(
          principal,
          { model: 'router/priority', messages: [{ role: 'user', content: 'Hello' }] },
          new AbortController().signal,
          `req-429-hard-${testSeq++}`,
        );
        assert.notEqual(hard.status, 200, hardBody);
        assert.deepEqual(calls, ['claude/primary'], hardBody);
        assert.equal(isExplicitHardQuotaOrPaymentBody(Buffer.from(hardBody), true), true);
      });
    }
  } finally {
    await f.close();
  }
});

test('descriptor extraction rejects prototype names and non-ASCII substantive text without judging or crashing', async () => {
  assert.equal(mapJevReplyDescriptors('constructor'), undefined);
  assert.equal(mapJevReplyDescriptors('Service unavailable. 정답은 서울입니다.'), undefined);
  assert.deepEqual(mapJevReplyDescriptors('Service unavailable.'), ['unavailable', 'service']);

  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:descriptor-text', ALLOW_ALL);
    let primaryContent = '';
    let judgeCalls = 0;
    const calls: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.example.com',
      decide: async ({ candidates }) => ({
        outcome: 'selected',
        choice: candidates[0]?.id ?? null,
        fallbackStrategy: 'priority',
      }),
      judgeReply: async () => {
        judgeCalls++;
        return {
          outcome: 'service_error_only',
          selectedProbability: 0.96,
          margin: 0.94,
          minProbability: 0.9,
          minMargin: 0.8,
        };
      },
    };
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      allowSemanticNonAnswerRetry: true,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        calls.push(model);
        return {
          status: 200,
          body: JSON.stringify({
            id: 'r',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: primaryContent },
                finish_reason: 'stop',
              },
            ],
          }),
        };
      }),
    });
    for (const content of ['constructor', 'Service unavailable. 정답은 서울입니다.']) {
      primaryContent = content;
      calls.length = 0;
      const result = await runtime.playground(
        principal,
        { model: 'router/jev', messages: [{ role: 'user', content: 'Hello' }] },
        new AbortController().signal,
        `req-descriptor-${testSeq++}`,
      );
      assert.equal(result.status, 200, `${content}: ${JSON.stringify(result.body)}`);
      assert.equal(judgeCalls, 0, content);
      assert.deepEqual(calls, ['claude/primary'], content);
    }
  } finally {
    await f.close();
  }
});

test('optional judgment preserves a valid 200 across route deadline boundaries', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: 'primary', accountId: 'one', upstreamModelId: 'claude/primary' },
        { id: 'backup', accountId: 'one', upstreamModelId: 'claude/backup' },
      ],
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/jev',
          strategy: 'jev',
          maxAttempts: 2,
          totalTimeoutMs: 500,
          candidates: [
            { modelId: 'primary', priority: 0, weight: 1 },
            { modelId: 'backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const principal = await f.principal('user:judgment-deadline', ALLOW_ALL);
    let now = 1000;
    let selectionMs = 0;
    let judgeCalls = 0;
    const calls: string[] = [];
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.example.com',
      decide: async ({ candidates }) => {
        now += selectionMs;
        return {
          outcome: 'selected',
          choice: candidates[0]?.id ?? null,
          fallbackStrategy: 'priority',
        };
      },
      judgeReply: () => {
        judgeCalls++;
        return new Promise(() => {});
      },
    };
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => now,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const model = (JSON.parse(body) as { model: string }).model;
        calls.push(model);
        return {
          status: 200,
          body: JSON.stringify({
            id: 'r',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: 'Sorry, the service is temporarily unavailable.',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        };
      }),
    });
    const run = async (elapsedMs: number) => {
      selectionMs = elapsedMs;
      judgeCalls = 0;
      calls.length = 0;
      const result = await runtime.playground(
        principal,
        { model: 'router/jev', messages: [{ role: 'user', content: 'Hello' }] },
        new AbortController().signal,
        `req-judgment-deadline-${testSeq++}`,
      );
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.deepEqual(calls, ['claude/primary']);
      const trace = (
        result.body as {
          trace?: {
            attempts?: readonly {
              jevJudgment?: { outcome?: string; reason?: string; latencyMs?: number };
            }[];
          };
        }
      ).trace;
      return trace?.attempts?.[0]?.jevJudgment;
    };
    await t.test('300 ms selection leaves time for a measured judge timeout', async () => {
      const judgment = await run(300);
      assert.equal(judgeCalls, 1);
      assert.equal(judgment?.outcome, 'unknown');
      assert.equal(judgment?.reason, 'timeout');
      assert.ok((judgment?.latencyMs ?? 0) > 0, JSON.stringify(judgment));
    });
    await t.test('415 ms selection leaves less than 100 ms and skips judgment', async () => {
      assert.equal(await run(415), undefined);
      assert.equal(judgeCalls, 0);
    });
  } finally {
    await f.close();
  }
});

test('low-confidence selection carries selectedProbability through strategy, trace, and audit', async () => {
  const response = {
    license: 'CC-BY-NC-4.0',
    commercial_use_authorized: false,
    action_authorization: false,
    probabilities_calibrated: false,
    truncated: false,
    index: 0,
    choice: 'cand-a',
    probabilities: [0.55, 0.45],
  };
  const { decodeSanhouseResearchDecision } = await import('../src/routing/sanhouse-choice.ts');
  const decoded = decodeSanhouseResearchDecision(response, ['cand-a', 'cand-b'], {
    minProbability: 0.7,
    minMargin: 0.2,
  });
  assert.equal(decoded.outcome, 'low-confidence');
  assert.equal(decoded.choice, null);
  assert.equal(decoded.selectedProbability, 0.55);

  const { createRoutingTraceStore } = await import('../src/routing/routing-trace.ts');
  const { invokeOwnedRoute } = await import('../src/routing/owned-route.ts');
  const traceStore = createRoutingTraceStore();
  const audits: ReturnType<typeof projectGatewayAuditEvent>[] = [];
  const candidates = [
    {
      id: 'cand-a',
      registrationId: 'p1',
      providerId: 'p1',
      upstreamModelId: 'm-a',
      priority: 0,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    },
    {
      id: 'cand-b',
      registrationId: 'p1',
      providerId: 'p1',
      upstreamModelId: 'm-b',
      priority: 1,
      capabilityEligible: true,
      healthy: true,
      quotaEligible: true,
    },
  ];
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    decodeDecision: (body, options) =>
      decodeSanhouseResearchDecision(body, options, { minProbability: 0.7, minMargin: 0.2 }),
    fetchDecision: async () => response,
  });
  const strategyResult = await strategy.selectDetailed?.(candidates);
  assert.equal(strategyResult?.candidateId, undefined);
  assert.equal(strategyResult?.jevDecision?.outcome, 'low-confidence');
  assert.equal(strategyResult?.jevDecision?.choice, null);
  assert.equal(strategyResult?.jevDecision?.selectedProbability, 0.55);
  const result = await invokeOwnedRoute<string>({
    principalId: 'user-1',
    credentialId: 'cred-1',
    policyVersions: [{ id: 'p1', version: 'v1' }],
    requestId: 'req-low-confidence',
    routeVersion: 'v1',
    modelAlias: 'router/jev',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations: [{ id: 'p1', providerId: 'p1', kind: 'direct' }],
    candidates,
    strategy,
    routeStrategy: 'jev',
    traceStore,
    ports: {
      now: () => 1000,
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async (event) => {
        audits.push(projectGatewayAuditEvent(event, 1000));
      },
      writeUsage: async () => {},
      invokeDirect: async () => 'ok',
    },
  });
  assert.equal(result.status, 'invoked');
  assert.equal(traceStore.get('req-low-confidence')?.jev?.selectedProbability, 0.55);
  const selection = audits.find((event) => event.kind === 'owned-selection');
  assert.equal(
    selection && typeof selection.details.selectedProbability === 'number'
      ? selection.details.selectedProbability
      : undefined,
    0.55,
  );
});

test('compact Jev shortlist round-robins distinct accounts and skips invalid bases before counting', async () => {
  const candidates: StrategyCandidate[] = [
    { id: 'cand-invalid', priority: 0, providerId: 'acct-a', upstreamModelId: 'vendor/bad leaf' },
    { id: 'cand-a1', priority: 1, providerId: 'acct-a', upstreamModelId: 'vendor/model-a' },
    { id: 'cand-a2', priority: 2, providerId: 'acct-a', upstreamModelId: 'vendor/model-a-2' },
    { id: 'cand-b1', priority: 3, providerId: 'acct-b', upstreamModelId: 'vendor/model-b' },
    { id: 'cand-c1', priority: 4, providerId: 'acct-c', upstreamModelId: 'vendor/model-c' },
  ];
  let wire: { options: string[]; state: string } | undefined;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    decode: (_body, options) => options[0],
    fetchDecision: async (request) => {
      const parsed = JSON.parse(serializeJevDecisionWireBody(request)) as {
        options: string[];
        state: string;
      };
      wire = parsed;
      return {};
    },
  });
  const selected = await strategy.selectDetailed?.(candidates);
  assert.ok(wire);
  assert.deepEqual(wire.options, ['model-a', 'model-b', 'model-c', 'model-a-2']);
  assert.equal(selected?.candidateId, 'cand-a1');
  const serialized = JSON.stringify(wire);
  for (const privateId of ['acct-a', 'acct-b', 'acct-c', 'cand-a1', 'cand-b1', 'cand-invalid']) {
    assert.equal(serialized.includes(privateId), false, privateId);
  }
});

test('self-service priority 0..3 on one account spreads Jev shortlist and attempts 1..3 across distinct accounts', async () => {
  const f = await selfServiceFixture();
  try {
    const accounts = ['freellmapi-10-nvidia', 'freellmapi-14-routeway', 'freellmapi-15-cohere'];
    for (const accountId of accounts) await f.addAccount({ accountId });
    const models = [
      {
        id: 'cand-nv-0',
        accountId: accounts[0],
        upstreamModelId: 'nvidia/gemma-3-12b-it',
        priority: 0,
      },
      {
        id: 'cand-nv-1',
        accountId: accounts[0],
        upstreamModelId: 'nvidia/gemma-3-4b-it',
        priority: 1,
      },
      {
        id: 'cand-nv-2',
        accountId: accounts[0],
        upstreamModelId: 'nvidia/minimax-m3.1-flash',
        priority: 2,
      },
      {
        id: 'cand-nv-3',
        accountId: accounts[0],
        upstreamModelId: 'nvidia/kimi-k3.1-pro',
        priority: 3,
      },
      {
        id: 'cand-rw-4',
        accountId: accounts[1],
        upstreamModelId: 'routeway/gemma-3-12b-it',
        priority: 4,
      },
      {
        id: 'cand-co-5',
        accountId: accounts[2],
        upstreamModelId: 'cohere/command-r',
        priority: 5,
      },
    ];
    await f.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: models.map(({ id, accountId, upstreamModelId }) => ({
        id,
        accountId,
        upstreamModelId,
      })),
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: 'router/custom-1',
          strategy: 'jev',
          maxAttempts: 6,
          totalTimeoutMs: 60_000,
          candidates: models.map(({ id, priority }) => ({ modelId: id, priority, weight: 1 })),
        },
      ],
    });
    const { createConfiguredJevChoiceClient } = await import(
      '../src/gateway/builtin-management-jev-custody.ts'
    );
    let wireText = '';
    let seenWire: { options: string[] } | undefined;
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_input, init) => {
        wireText = String(init?.body ?? '');
        const parsed = JSON.parse(wireText) as { options: string[] };
        seenWire = parsed;
        return Response.json({
          license: 'CC-BY-NC-4.0',
          commercial_use_authorized: false,
          action_authorization: false,
          probabilities_calibrated: false,
          truncated: false,
          index: 0,
          choice: parsed.options[0],
          probabilities: parsed.options.map((_option, index) =>
            index === 0 ? 0.9 : 0.1 / Math.max(1, parsed.options.length - 1),
          ),
        });
      },
    });
    const principal = await f.principal('user:live-40701495', ALLOW_ALL);
    const upstreamToAccount = new Map(
      models.map((model) => [model.upstreamModelId, model.accountId]),
    );
    const contacted: string[] = [];
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.service,
      wrappingKeyFile: f.keyFile,
      now: () => 1000,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      jevChoice,
      httpsRequest: syntheticUpstream(({ body }) => {
        const upstreamModel = (JSON.parse(body) as { model: string }).model;
        contacted.push(upstreamModel);
        if (contacted.length <= 2) return { status: 503, body: '{"error":"busy"}' };
        return {
          status: 200,
          body: JSON.stringify({
            id: 'r',
            object: 'chat.completion',
            created: 1,
            model: upstreamModel,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'ok' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        };
      }),
    });
    const result = await runtime.playground(
      principal,
      { model: 'router/custom-1', messages: [{ role: 'user', content: 'Hello' }] },
      new AbortController().signal,
      'req-40701495-regression',
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.ok(seenWire);
    assert.equal(seenWire.options.length, 5);
    assert.deepEqual(seenWire.options.slice(0, 3), [
      'gemma-3-12b-it',
      'gemma-3-12b-it--routeway',
      'command-r',
    ]);
    assert.deepEqual(
      contacted.map((upstream) => upstreamToAccount.get(upstream)),
      [accounts[0], accounts[1], accounts[2]],
    );
    for (const privateId of [...accounts, ...models.map((model) => model.id)]) {
      assert.equal(wireText.includes(privateId), false, privateId);
    }
    const trace = (
      result.body as unknown as {
        trace?: {
          readonly plannedCandidates: readonly {
            readonly candidateId: string;
            readonly providerId: string;
          }[];
          readonly attempts: readonly {
            readonly candidateId: string;
            readonly providerId: string;
          }[];
          readonly jev?: { readonly shortlist?: { readonly shortlistedCount?: number } };
        };
      }
    ).trace;
    assert.ok(trace);
    assert.equal(trace.jev?.shortlist?.shortlistedCount, 5);
    assert.deepEqual(
      trace.plannedCandidates.slice(0, 3).map((candidate) => candidate.providerId),
      accounts,
    );
    assert.deepEqual(
      trace.attempts.slice(0, 3).map((attempt) => attempt.providerId),
      accounts,
    );
  } finally {
    await f.close();
  }
});
