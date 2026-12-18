import assert from 'node:assert/strict';
import test from 'node:test';
import type { Statement } from '../src/policy/evaluate.ts';
import { createFreeLlmApiGoogleTextInvoker } from '../src/providers/freellmapi-google-text.ts';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';
import { invokeOwnedRoute, type OwnedCandidate } from '../src/routing/owned-route.ts';

// Synthetic cases derived from the pinned source modules, not recorded upstream fixtures.
const binding = {
  sourceCredentialRowRef: 'credential-row-7',
  sourceModelRowRef: 'models-2',
  upstreamModelId: 'gemini-2.5-flash',
  providerId: 'google',
  candidateId: 'google-slot',
  clientModelAlias: 'destination-google-text',
  credentialRef: 'secret:synthetic-google',
  maxOutputTokens: 32,
  timeoutMs: 1000,
};
const candidate = {
  id: binding.candidateId,
  kind: 'managed' as const,
  providerId: binding.providerId,
  upstreamModelId: binding.upstreamModelId,
};
const request = {
  model: binding.clientModelAlias,
  messages: [
    { role: 'system' as const, content: 'First instruction' },
    { role: 'system' as const, content: 'Second instruction' },
    { role: 'user' as const, content: 'Synthetic question' },
    { role: 'assistant' as const, content: 'Synthetic history' },
    { role: 'user' as const, content: 'Synthetic followup' },
  ],
  max_tokens: 16,
  temperature: 0.25,
  top_p: 0.8,
  stop: ['END'],
};
const responseBody = {
  candidates: [
    {
      content: { role: 'model', parts: [{ text: 'Synthetic ' }, { text: 'answer' }] },
      finishReason: 'STOP',
    },
  ],
  usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 },
};
function setup(
  options: { response?: unknown; status?: number; fetcher?: typeof fetch; timeoutMs?: number } = {},
) {
  const refs: string[] = [];
  const calls: RequestInit[] = [];
  const invoke = createFreeLlmApiGoogleTextInvoker(
    { ...binding, timeoutMs: options.timeoutMs ?? 1000 },
    {
      resolveSecret: async (ref) => {
        refs.push(ref);
        return 'synthetic-google-key';
      },
      fetcher:
        options.fetcher ??
        (async (url, init) => {
          assert.equal(
            String(url),
            'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
          );
          calls.push(init ?? {});
          return new Response(JSON.stringify(options.response ?? responseBody), {
            status: options.status ?? 200,
          });
        }),
    },
  );
  return { invoke, refs, calls };
}

test('source-bound Google plain text preserves source transforms with one isolated credential', async () => {
  const f = setup();
  const result = await f.invoke(candidate, request);
  assert.deepEqual(f.refs, ['secret:synthetic-google']);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]?.redirect, 'error');
  assert.equal(f.calls[0]?.method, 'POST');
  assert.equal(new Headers(f.calls[0]?.headers).get('x-goog-api-key'), 'synthetic-google-key');
  assert.equal(new Headers(f.calls[0]?.headers).get('authorization'), null);
  assert.deepEqual(JSON.parse(String(f.calls[0]?.body)), {
    systemInstruction: { parts: [{ text: 'First instruction\n\nSecond instruction' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Synthetic question' }] },
      { role: 'model', parts: [{ text: 'Synthetic history' }] },
      { role: 'user', parts: [{ text: 'Synthetic followup' }] },
    ],
    generationConfig: { maxOutputTokens: 16, temperature: 0.25, topP: 0.8, stopSequences: ['END'] },
  });
  assert.equal(result.model, binding.clientModelAlias);
  assert.equal(result.choices[0].message.content, 'Synthetic answer');
  assert.deepEqual(result.usage, { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  assert.equal(JSON.stringify(result).includes('synthetic-google-key'), false);
});

test('binding rejects other source/model/origin/credential fields before any contact', () => {
  for (const change of [
    { sourceCredentialRowRef: 'credential-row-6' },
    { sourceModelRowRef: 'models-3' },
    { upstreamModelId: 'Gemini-2.5-flash' },
    { origin: 'https://caller.invalid' },
    { apiKey: 'synthetic-secret' },
    { timeoutMs: 0 },
    { maxOutputTokens: 0 },
  ])
    assert.throws(() =>
      createFreeLlmApiGoogleTextInvoker(
        { ...binding, ...change },
        {
          resolveSecret: async () => {
            throw Error('must not resolve');
          },
        },
      ),
    );
});

test('rejects exact alias/model mismatches and unsupported controls before secret access', async () => {
  const f = setup();
  for (const changedCandidate of [
    { ...candidate, upstreamModelId: 'gemini-2.5-flash-lite' },
    { ...candidate, upstreamModelId: '../models/gemini-2.5-flash?key=synthetic-secret' },
    { ...candidate, providerId: 'other-google' },
    { ...candidate, id: 'other-slot' },
    { ...candidate, origin: 'https://caller.invalid' },
  ])
    await assert.rejects(f.invoke(changedCandidate, request), DirectProviderFailure);
  for (const change of [
    { model: 'Destination-google-text' },
    { max_tokens: 33 },
    { max_tokens: undefined },
    { tools: [] },
    { stream: true },
    { reasoning_effort: 'low' },
    { base_url: 'http://127.0.0.1' },
    { provider: { order: ['other'] } },
    { messages: [{ role: 'user', content: [{ type: 'text', text: 'Synthetic' }] }] },
    { messages: [{ role: 'developer', content: 'Synthetic' }] },
    { messages: [{ role: 'user', content: '' }] },
  ])
    await assert.rejects(f.invoke(candidate, { ...request, ...change }), DirectProviderFailure);
  assert.equal(f.refs.length, 0);
  assert.equal(f.calls.length, 0);
});

test('missing or partial usage remains unknown, never fabricated zero', async () => {
  assert.equal(
    (await setup({ response: { candidates: responseBody.candidates } }).invoke(candidate, request))
      .usage,
    undefined,
  );
  assert.deepEqual(
    (
      await setup({
        response: {
          candidates: responseBody.candidates,
          usageMetadata: { promptTokenCount: 7 },
        },
      }).invoke(candidate, request)
    ).usage,
    { prompt_tokens: 7 },
  );
});

test('source-supported finish reasons map narrowly and unknown response semantics fail closed', async () => {
  const length = setup({
    response: {
      candidates: [
        {
          content: { parts: [{ text: 'Synthetic truncated answer' }] },
          finishReason: 'MAX_TOKENS',
        },
      ],
    },
  });
  assert.equal((await length.invoke(candidate, request)).choices[0].finish_reason, 'length');
  const safety = setup({ response: { candidates: [{ finishReason: 'SAFETY' }] } });
  assert.equal(
    (await safety.invoke(candidate, request)).choices[0].finish_reason,
    'content_filter',
  );
  for (const response of [
    { candidates: [{ content: { parts: [{ text: 'Synthetic' }] }, finishReason: 'RECITATION' }] },
    {
      candidates: [
        { content: { parts: [{ text: 'Synthetic', thought: true }] }, finishReason: 'STOP' },
      ],
    },
  ])
    await assert.rejects(setup({ response }).invoke(candidate, request), DirectProviderFailure);
});

test('missing/failing credential resolution is isolated and exposes no secret or resolver cause', async () => {
  for (const resolveSecret of [
    async () => undefined,
    async () => {
      throw Error('synthetic-secret resolver error');
    },
  ]) {
    let contacted = false;
    const invoke = createFreeLlmApiGoogleTextInvoker(binding, {
      resolveSecret,
      fetcher: async () => {
        contacted = true;
        throw Error('unexpected');
      },
    });
    await assert.rejects(invoke(candidate, request), (error: unknown) => {
      assert.ok(error instanceof DirectProviderFailure);
      assert.equal(error.possiblyBilled, false);
      assert.equal(error.responseStarted, false);
      assert.equal(error.cause, undefined);
      assert.equal(error.message.includes('synthetic-secret'), false);
      return true;
    });
    assert.equal(contacted, false);
  }
});

test('HTTP, redirect, malformed and unsupported tool responses never expose bodies or retry', async () => {
  for (const [status, response] of [
    [302, { error: 'synthetic-google-key' }],
    [429, { error: 'synthetic-google-key' }],
    [503, { error: 'synthetic-google-key' }],
    [200, { candidates: [] }],
    [
      200,
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'unsafe', args: {} } }] },
            finishReason: 'STOP',
          },
        ],
      },
    ],
  ] as const) {
    const f = setup({ status, response });
    await assert.rejects(f.invoke(candidate, request), (error: unknown) => {
      assert.ok(error instanceof DirectProviderFailure);
      assert.equal(error.responseStarted, true);
      assert.equal(error.possiblyBilled, true);
      assert.equal(error.message.includes('synthetic-google-key'), false);
      return true;
    });
    assert.equal(f.calls.length, 1);
  }
});

test('pre-cancellation resolves no credentials and body cancellation settles promptly', async () => {
  const controller = new AbortController();
  controller.abort('synthetic-secret');
  const f = setup();
  await assert.rejects(f.invoke(candidate, request, controller.signal), DirectProviderFailure);
  assert.equal(f.refs.length, 0);
  const bodyController = new AbortController();
  const slow = setup({
    fetcher: async () => {
      const response = new Response();
      Object.defineProperty(response, 'json', {
        value: async () => {
          bodyController.abort('synthetic-secret');
          return new Promise(() => {});
        },
      });
      return response;
    },
  });
  const result = await Promise.race([
    slow.invoke(candidate, request, bodyController.signal).catch((error: unknown) => error),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 100)),
  ]);
  assert.ok(result instanceof DirectProviderFailure);
  assert.equal(result.responseStarted, true);
  assert.equal(result.possiblyBilled, true);
});

test('deadline bounds a stalled response body, without replay', async () => {
  const f = setup({
    timeoutMs: 10,
    fetcher: async () => {
      const response = new Response();
      Object.defineProperty(response, 'json', { value: async () => new Promise(() => {}) });
      return response;
    },
  });
  const result = await Promise.race([
    f.invoke(candidate, request).catch((error: unknown) => error),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 100)),
  ]);
  assert.ok(result instanceof DirectProviderFailure);
  assert.equal(result.category, 'timeout');
  assert.equal(result.responseStarted, true);
});

function owned(invoke: ReturnType<typeof setup>['invoke']) {
  const attempts: string[] = [];
  const usage: unknown[] = [];
  const audit: unknown[] = [];
  const selected: OwnedCandidate = {
    id: candidate.id,
    providerId: 'google',
    registrationId: 'registered-google',
    upstreamModelId: candidate.upstreamModelId,
    priority: 0,
    capabilityEligible: true,
    healthy: true,
    quotaEligible: true,
  };
  const input: Parameters<typeof invokeOwnedRoute>[0] = {
    requestId: 'synthetic-request',
    routeVersion: 'synthetic-v1',
    principalId: 'synthetic-user',
    credentialId: 'synthetic-token',
    policyVersions: [],
    modelAlias: binding.clientModelAlias,
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    candidates: [selected, { ...selected, id: 'fallback-slot', priority: 1 }],
    registrations: [{ id: 'registered-google', providerId: 'google', kind: 'direct' }],
    ports: {
      reserve: async () => ({ complete: async () => {} }),
      writeAudit: async (event) => {
        audit.push(event);
      },
      writeUsage: async (record) => {
        usage.push(record);
      },
      invokeDirect: async (candidate) => {
        attempts.push(candidate.id);
        return invoke(candidate, request);
      },
      invokeOpenRouter: async () => {
        throw Error('unexpected transport');
      },
    },
  };
  return { input, attempts, usage, audit };
}

test('owned composition retains model and shared direct transport/final-provider IAM and eligibility gates', async () => {
  for (const statements of [
    [],
    [{ effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['*'] }],
    [
      { effect: 'Allow', actions: ['llm:*'], resources: ['*'] },
      { effect: 'Deny', actions: ['llm:UseProvider'], resources: ['provider:google'] },
    ],
    [{ effect: 'Allow', actions: ['llm:UseProvider'], resources: ['*'] }],
  ] satisfies Statement[][]) {
    const f = setup();
    const o = owned(f.invoke);
    assert.equal((await invokeOwnedRoute({ ...o.input, statements })).status, 'denied');
    assert.equal(f.refs.length, 0);
    assert.ok(o.audit.length > 0);
  }
  for (const field of ['capabilityEligible', 'healthy', 'quotaEligible'] as const) {
    const f = setup();
    const o = owned(f.invoke);
    assert.equal(
      (
        await invokeOwnedRoute({
          ...o.input,
          candidates: o.input.candidates.map((c) => ({ ...c, [field]: false })),
        })
      ).status,
      'denied',
    );
    assert.equal(f.refs.length, 0);
  }
});

test('owned composition requires reservation, audit and per-attempt usage and never replays response-started failure', async () => {
  const success = owned(setup().invoke);
  assert.equal((await invokeOwnedRoute(success.input)).status, 'invoked');
  assert.equal(success.usage.length, 1);
  assert.ok(success.audit.length > 0);
  for (const failure of ['reserve', 'writeAudit', 'writeUsage'] as const) {
    const f = setup();
    const o = owned(f.invoke);
    const result = await invokeOwnedRoute({
      ...o.input,
      ports: {
        ...o.input.ports,
        [failure]: async () => {
          throw Error('synthetic failure');
        },
      },
    });
    assert.notEqual(result.status, 'invoked');
    assert.equal(o.attempts.length, failure === 'writeUsage' ? 1 : 0);
  }
  // Owner approval bb31ad4d: 503 fails over across authorized candidates; 400 stops immediately.
  const failed503 = owned(setup({ status: 503, response: { error: 'synthetic-secret' } }).invoke);
  assert.notEqual((await invokeOwnedRoute(failed503.input)).status, 'invoked');
  assert.deepEqual(failed503.attempts, [candidate.id, 'fallback-slot']);
  assert.equal(failed503.usage.length, 2);

  const failed400 = owned(setup({ status: 400, response: { error: 'synthetic-secret' } }).invoke);
  assert.notEqual((await invokeOwnedRoute(failed400.input)).status, 'invoked');
  assert.deepEqual(failed400.attempts, [candidate.id]);
  assert.equal(failed400.usage.length, 1);
});
