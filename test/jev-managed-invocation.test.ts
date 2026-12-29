import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DirectProviderFailure,
  invokeJevManagedRoute,
} from '../src/routing/invoke-jev-managed-route.ts';

const base = {
  principalId: 'user-1',
  credentialId: 'credential-1',
  policyVersions: [{ id: 'policy-1', version: 'v3' }],
  requestId: 'request-1',
  routeVersion: 'route-v1',
  principalActive: true,
  modelAlias: 'chat',
  candidates: [
    { id: 'openai', kind: 'managed' as const, upstreamModelId: 'gpt', providerId: 'openai' },
    {
      id: 'anthropic',
      kind: 'managed' as const,
      upstreamModelId: 'claude',
      providerId: 'anthropic',
    },
  ],
  statements: [
    { effect: 'Allow' as const, actions: ['llm:InvokeModel'], resources: ['model:chat'] },
    { effect: 'Allow' as const, actions: ['llm:UseProvider'], resources: ['provider:openai'] },
    { effect: 'Deny' as const, actions: ['llm:UseProvider'], resources: ['provider:anthropic'] },
  ],
  jev: { credentialRef: 'secret/jev', minimumConfidence: 0.6, sendPrompt: false },
  promptText: 'private content',
};

const allowBoth = [
  { effect: 'Allow' as const, actions: ['llm:InvokeModel'], resources: ['model:chat'] },
  { effect: 'Allow' as const, actions: ['llm:UseProvider'], resources: ['provider:openai'] },
  { effect: 'Allow' as const, actions: ['llm:UseProvider'], resources: ['provider:backup-1'] },
];
const { jev: _jev, ...baseWithoutJev } = base;

test('managed invocation does not admit a retry when the deadline expires during audit', async () => {
  let clock = 999;
  const calls: string[] = [];
  const admissions: string[] = [];
  const result = await invokeJevManagedRoute({
    ...baseWithoutJev,
    statements: [
      ...allowBoth,
      { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:anthropic'] },
    ],
    deadlineAtMs: 1_000,
    ports: {
      now: () => clock,
      checkLimit: async () => true,
      resolveSecret: async () => {
        throw new Error('unexpected secret resolution');
      },
      writeAudit: async (event) => {
        if (event.kind === 'attempt') {
          calls.push(`audit:${event.candidateId}`);
          clock = 1000;
        }
      },
      writeUsage: async () => {
        calls.push('usage');
      },
      beforeAttempt: async (candidate) => {
        admissions.push(candidate.id);
        return { allowed: true };
      },
      invokeDirect: async (candidate) => {
        calls.push(`provider:${candidate.id}`);
        throw new DirectProviderFailure('timeout', false, false);
      },
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'provider-failed');
  assert.deepEqual(admissions, ['openai']);
  assert.deepEqual(calls, ['provider:openai', 'audit:openai']);
});

test('a disconnect during audit vetoes replay without changing the attempt timeout', async () => {
  const client = new AbortController();
  const sends: string[] = [];
  const result = await invokeJevManagedRoute({
    ...baseWithoutJev,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    clientSignal: client.signal,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => undefined,
      writeUsage: async () => {},
      writeAudit: async (event) => {
        if (event.kind === 'attempt') {
          assert.equal(event.diagnosticReason, 'timeout');
          client.abort();
        }
      },
      invokeDirect: async (candidate) => {
        sends.push(candidate.id);
        throw new DirectProviderFailure('timeout', false, true);
      },
    },
  });
  assert.equal(result.status, 'failed');
  assert.deepEqual(sends, ['openai']);
});

test('managed invocation stops cleanly when runtime admission reports a deadline', async () => {
  const calls: string[] = [];
  const outcome: string[] = [];
  const result = await invokeJevManagedRoute({
    ...baseWithoutJev,
    statements: allowBoth,
    deadlineAtMs: 2_000,
    ports: {
      now: () => 1_000,
      checkLimit: async () => true,
      resolveSecret: async () => {
        throw new Error('unexpected secret resolution');
      },
      writeAudit: async (event) => {
        if (event.kind === 'attempt') calls.push(`audit:${event.candidateId}`);
      },
      writeUsage: async () => {
        calls.push('usage');
      },
      beforeAttempt: async () => ({ allowed: false, reason: 'deadline' }),
      onAttemptOutcome: (entry) => {
        outcome.push(`${entry.candidate.id}:${entry.status}`);
      },
      invokeDirect: async (candidate) => {
        calls.push(`provider:${candidate.id}`);
        return { content: 'unexpected' };
      },
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'provider-failed');
  assert.deepEqual(calls, []);
  assert.deepEqual(outcome, []);
});

test('managed invocation projects narrow timeout and abort diagnostics without changing billing or content vetoes', async () => {
  const cases = [
    {
      name: 'attempt-timeout',
      abortCause: 'attempt-timeout' as const,
      candidates: 2,
      reason: 'timeout',
      blockedBy: 'none',
      cause: 'timeout',
      disposition: 'failover',
    },
    {
      name: 'deadline',
      abortCause: 'deadline' as const,
      candidates: 2,
      reason: 'timeout',
      blockedBy: 'deadline',
      cause: 'timeout',
      disposition: 'stop',
    },
    {
      name: 'client-abort',
      abortCause: 'client-abort' as const,
      candidates: 2,
      reason: 'aborted',
      blockedBy: 'client-abort',
      cause: 'aborted',
      disposition: 'stop',
    },
    {
      name: 'attempt-limit',
      abortCause: 'attempt-timeout' as const,
      candidates: 1,
      reason: 'timeout',
      blockedBy: 'attempt-limit',
      cause: 'timeout',
      disposition: 'failover',
    },
  ];
  for (const entry of cases) {
    const audit: unknown[] = [];
    const outcomes: {
      classification?: {
        diagnosticReason?: string;
        retryBlockedBy?: string;
        disposition?: string;
      };
    }[] = [];
    const failure = new DirectProviderFailure(
      'other',
      false,
      true,
      undefined,
      undefined,
      false,
      true,
    );
    failure.abortCause = entry.abortCause;
    const result = await invokeJevManagedRoute({
      ...baseWithoutJev,
      statements: allowBoth,
      deadlineAtMs: 2_000,
      candidates: Array.from({ length: entry.candidates }, (_, index) => ({
        id: index === 0 ? 'openai' : `backup-${index}`,
        kind: 'managed' as const,
        upstreamModelId: index === 0 ? 'gpt' : `backup-${index}`,
        providerId: index === 0 ? 'openai' : `backup-${index}`,
      })),
      ports: {
        now: () => 1_000,
        checkLimit: async () => true,
        resolveSecret: async () => {
          throw new Error('unexpected secret resolution');
        },
        writeAudit: async (event) => {
          audit.push(event);
        },
        writeUsage: async () => {},
        invokeDirect: async () => {
          throw failure;
        },
        onAttemptOutcome: (outcome) => {
          outcomes.push(outcome);
        },
      },
    });
    assert.equal(result.status, 'failed', entry.name);
    const attempt = audit.find(
      (event): event is Record<string, unknown> =>
        typeof event === 'object' &&
        event !== null &&
        (event as { kind?: string }).kind === 'attempt',
    );
    assert.ok(attempt, entry.name);
    assert.equal(attempt.diagnosticReason, entry.reason, entry.name);
    assert.equal(attempt.retryBlockedBy, entry.blockedBy, entry.name);
    assert.equal(attempt.failureCategory, 'other', entry.name);
    assert.equal(attempt.possiblyBilled, true, entry.name);
    const classification = outcomes[0]?.classification;
    assert.equal(classification?.diagnosticReason, entry.reason, entry.name);
    assert.equal(classification?.retryBlockedBy, entry.blockedBy, entry.name);
    assert.equal(classification?.disposition, entry.disposition, entry.name);
    assert.equal(
      (classification as { cause?: string } | undefined)?.cause,
      entry.cause,
      entry.name,
    );
  }
});

test('managed invocation checks limits, records decision, then calls only the selected direct adapter', async () => {
  const calls: string[] = [];
  const audit: unknown[] = [];
  const result = await invokeJevManagedRoute({
    ...base,
    ports: {
      checkLimit: async () => {
        calls.push('limit');
        return true;
      },
      resolveSecret: async (ref) => {
        calls.push(`secret:${ref}`);
        return 'test-key';
      },
      writeAudit: async (event) => {
        calls.push(`audit:${event.kind}`);
        audit.push(event);
      },
      invokeDirect: async (candidate) => {
        calls.push(`provider:${candidate.id}`);
        return { content: 'response body' };
      },
      fetchJev: async (_url, init) => {
        calls.push('jev');
        const body = JSON.parse(init.body) as {
          questions: { route: { criteria: Record<string, string> } };
        };
        assert.deepEqual(Object.keys(body.questions.route.criteria), ['openai']);
        return {
          ok: true,
          json: async () => ({
            model: 'jev-1',
            answers: { route: { type: 'choice', choice: 'openai', confidence: 0.9 } },
          }),
        };
      },
    },
  });
  assert.equal(result.status, 'invoked');
  assert.deepEqual(calls, [
    'limit',
    'secret:secret/jev',
    'audit:selection-started',
    'jev',
    'audit:decision',
    'provider:openai',
    'audit:attempt',
  ]);
  assert.equal(JSON.stringify(audit).includes('private content'), false);
  assert.equal(JSON.stringify(audit).includes('test-key'), false);
  assert.equal(JSON.stringify(audit).includes('response body'), false);
});

test('IAM denial does not reach limits, secret store, Jev, or direct adapter', async () => {
  const calls: string[] = [];
  const result = await invokeJevManagedRoute({
    ...base,
    principalActive: false,
    ports: {
      checkLimit: async () => {
        calls.push('limit');
        return true;
      },
      resolveSecret: async () => {
        calls.push('secret');
        return 'key';
      },
      writeAudit: async (event) => {
        calls.push(`audit:${event.kind}`);
      },
      invokeDirect: async () => {
        calls.push('provider');
        return {};
      },
      fetchJev: async () => {
        calls.push('jev');
        throw new Error('unexpected');
      },
    },
  });
  assert.deepEqual(result, { status: 'denied', reason: 'no-candidates' });
  assert.deepEqual(calls, ['audit:denied']);
});

test('limit rejection and missing Jev secret stop before upstream calls', async () => {
  for (const failure of ['limit', 'secret'] as const) {
    const calls: string[] = [];
    const result = await invokeJevManagedRoute({
      ...base,
      ports: {
        checkLimit: async () => {
          calls.push('limit');
          return failure !== 'limit';
        },
        resolveSecret: async () => {
          calls.push('secret');
          return failure === 'secret' ? undefined : 'key';
        },
        writeAudit: async (event) => {
          calls.push(`audit:${event.kind}`);
        },
        invokeDirect: async () => {
          calls.push('provider');
          return {};
        },
        fetchJev: async () => {
          calls.push('jev');
          throw new Error('unexpected');
        },
      },
    });
    assert.equal(result.status, 'denied');
    assert.equal(calls.includes('jev'), false);
    assert.equal(calls.includes('provider'), false);
  }
});

test('decision audit failure prevents direct invocation', async () => {
  let invoked = false;
  let calledJev = false;
  const result = await invokeJevManagedRoute({
    ...base,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'key',
      writeAudit: async () => {
        throw new Error('audit database unavailable');
      },
      invokeDirect: async () => {
        invoked = true;
        return {};
      },
      fetchJev: async () => {
        calledJev = true;
        return {
          ok: true,
          json: async () => ({
            model: 'jev-1',
            answers: { route: { type: 'choice', choice: 'openai', confidence: 0.9 } },
          }),
        };
      },
    },
  });
  assert.deepEqual(result, { status: 'failed', reason: 'audit-unavailable' });
  assert.equal(invoked, false);
  assert.equal(calledJev, false);
});

test('direct adapter failure records a nonsecret attempt failure', async () => {
  const audit: unknown[] = [];
  const result = await invokeJevManagedRoute({
    ...base,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'key',
      writeAudit: async (event) => {
        audit.push(event);
      },
      invokeDirect: async () => {
        throw new Error('sensitive provider response');
      },
      fetchJev: async () => ({
        ok: true,
        json: async () => ({
          model: 'jev-1',
          answers: { route: { type: 'choice', choice: 'openai', confidence: 0.9 } },
        }),
      }),
    },
  });
  assert.deepEqual(result, { status: 'failed', reason: 'provider-failed' });
  assert.equal(JSON.stringify(audit).includes('sensitive provider response'), false);
  assert.equal(JSON.stringify(audit).includes('"outcome":"failed"'), true);
});

test('post-invocation audit failure reports possible billing without replaying the provider', async () => {
  let directCalls = 0;
  const result = await invokeJevManagedRoute({
    ...base,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'key',
      writeAudit: async (event) => {
        if (event.kind === 'attempt') throw new Error('audit write failed');
      },
      invokeDirect: async () => {
        directCalls++;
        return { content: 'response body' };
      },
      fetchJev: async () => ({
        ok: true,
        json: async () => ({
          model: 'jev-1',
          answers: { route: { type: 'choice', choice: 'openai', confidence: 0.9 } },
        }),
      }),
    },
  });
  assert.deepEqual(result, {
    status: 'failed',
    reason: 'outcome-audit-unavailable',
    possiblyBilled: true,
  });
  assert.equal(directCalls, 1);
});

const twoAllowed = {
  ...base,
  statements: [
    { effect: 'Allow' as const, actions: ['llm:InvokeModel'], resources: ['model:chat'] },
    { effect: 'Allow' as const, actions: ['llm:UseProvider'], resources: ['provider:openai'] },
    { effect: 'Allow' as const, actions: ['llm:UseProvider'], resources: ['provider:anthropic'] },
  ],
};

function jevSelectsOpenAi() {
  return {
    ok: true,
    json: async () => ({
      model: 'jev-1',
      answers: { route: { type: 'choice', choice: 'openai', confidence: 0.9 } },
    }),
  };
}

test('pre-response timeout falls back to next authorized managed candidate once', async () => {
  const attempted: string[] = [];
  const audit: unknown[] = [];
  let jevCalls = 0;
  const result = await invokeJevManagedRoute({
    ...twoAllowed,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'key',
      writeAudit: async (event) => {
        audit.push(event);
      },
      invokeDirect: async (candidate) => {
        attempted.push(candidate.id);
        if (candidate.id === 'openai') {
          throw new DirectProviderFailure('timeout', false, true);
        }
        return { content: 'from backup' };
      },
      fetchJev: async () => {
        jevCalls++;
        return jevSelectsOpenAi();
      },
    },
  });
  assert.equal(result.status, 'invoked');
  if (result.status === 'invoked') assert.equal(result.candidate.id, 'anthropic');
  assert.deepEqual(attempted, ['openai', 'anthropic']);
  assert.equal(jevCalls, 1);
  assert.deepEqual(
    audit
      .filter((event) => (event as { kind: string }).kind === 'attempt')
      .map((event) => ({
        candidateId: (event as { candidateId: string }).candidateId,
        outcome: (event as { outcome: string }).outcome,
      })),
    [
      { candidateId: 'openai', outcome: 'failed' },
      { candidateId: 'anthropic', outcome: 'succeeded' },
    ],
  );
  for (const event of audit) {
    assert.equal((event as { principalId?: string }).principalId, 'user-1');
    assert.equal((event as { credentialId?: string }).credentialId, 'credential-1');
    assert.deepEqual((event as { policyVersions?: unknown }).policyVersions, [
      { id: 'policy-1', version: 'v3' },
    ]);
  }
});

test('unclassified or post-response failure does not fall back', async () => {
  for (const failure of [
    new Error('sensitive upstream error'),
    new DirectProviderFailure('server-error', true, true),
    new DirectProviderFailure('other', false, false),
  ]) {
    const attempted: string[] = [];
    const result = await invokeJevManagedRoute({
      ...twoAllowed,
      ports: {
        checkLimit: async () => true,
        resolveSecret: async () => 'key',
        writeAudit: async () => {},
        invokeDirect: async (candidate) => {
          attempted.push(candidate.id);
          throw failure;
        },
        fetchJev: async () => jevSelectsOpenAi(),
      },
    });
    assert.equal(result.status, 'failed');
    assert.deepEqual(attempted, ['openai']);
  }
});

test('exhausted retryable candidates stop without repeating any route', async () => {
  const attempted: string[] = [];
  const result = await invokeJevManagedRoute({
    ...twoAllowed,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'key',
      writeAudit: async () => {},
      invokeDirect: async (candidate) => {
        attempted.push(candidate.id);
        throw new DirectProviderFailure('timeout', false, true);
      },
      fetchJev: async () => jevSelectsOpenAi(),
    },
  });
  assert.equal(result.status, 'failed');
  assert.deepEqual(attempted, ['openai', 'anthropic']);
});

test('failed attempt audit write stops fallback before the next provider', async () => {
  const attempted: string[] = [];
  const result = await invokeJevManagedRoute({
    ...twoAllowed,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'key',
      writeAudit: async (event) => {
        if (event.kind === 'attempt') throw new Error('audit failed');
      },
      invokeDirect: async (candidate) => {
        attempted.push(candidate.id);
        throw new DirectProviderFailure('server-error', false, true);
      },
      fetchJev: async () => jevSelectsOpenAi(),
    },
  });
  assert.equal(result.status, 'failed');
  assert.deepEqual(attempted, ['openai']);
});

test('Jev outage begins with the authorized first route and still permits provider fallback', async () => {
  const attempted: string[] = [];
  let jevCalls = 0;
  const result = await invokeJevManagedRoute({
    ...twoAllowed,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => 'key',
      writeAudit: async () => {},
      invokeDirect: async (candidate) => {
        attempted.push(candidate.id);
        if (candidate.id === 'openai') {
          throw new DirectProviderFailure('timeout', false, true);
        }
        return { content: 'backup response' };
      },
      fetchJev: async () => {
        jevCalls++;
        return { ok: false, json: async () => ({}) };
      },
    },
  });
  assert.equal(result.status, 'invoked');
  if (result.status === 'invoked') {
    assert.equal(result.candidate.id, 'anthropic');
    assert.equal(result.decision.source, 'fallback');
    assert.equal(result.possiblyBilled, true);
  }
  assert.deepEqual(attempted, ['openai', 'anthropic']);
  assert.equal(jevCalls, 1);
});

function startedTimeoutFailure(started: boolean): DirectProviderFailure {
  const failure = new DirectProviderFailure('timeout', false, true);
  failure.abortCause = 'attempt-timeout';
  (failure as { requestStarted?: boolean }).requestStarted = started;
  return failure;
}

function nonUsage404Failure(): DirectProviderFailure {
  const failure = new DirectProviderFailure(
    'other',
    true,
    true,
    undefined,
    404,
    false,
    false,
    false,
    true,
  );
  (failure as { requestStarted?: boolean }).requestStarted = true;
  return failure;
}

function verifiedNonbillable404Failure(): DirectProviderFailure {
  const failure = new DirectProviderFailure(
    'other',
    true,
    false,
    undefined,
    404,
    false,
    false,
    true,
    false,
    'openai-model-not-found',
  );
  (failure as { requestStarted?: boolean }).requestStarted = true;
  return failure;
}

function serverFailure(): DirectProviderFailure {
  const failure = new DirectProviderFailure('server-error', true, true, undefined, 503, false);
  (failure as { requestStarted?: boolean }).requestStarted = true;
  return failure;
}

async function runDeferral(input: {
  readonly ids: string[];
  readonly providerByIndex: (index: number) => string;
  readonly groupByIndex?: (index: number) => string;
  readonly failureFor: (id: string, index: number) => DirectProviderFailure;
}) {
  const attempted: string[] = [];
  const outcomes: string[] = [];
  const candidates = input.ids.map((id, index) => ({
    id,
    kind: 'managed' as const,
    upstreamModelId: `model-${index}`,
    providerId: input.providerByIndex(index),
  }));
  const groups = new Map(
    input.ids.map((id, index) => [id, input.groupByIndex?.(index) ?? 'tier-0']),
  );
  const result = await invokeJevManagedRoute({
    ...baseWithoutJev,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    candidates,
    ports: {
      checkLimit: async () => true,
      resolveSecret: async () => undefined,
      writeAudit: async () => {},
      writeUsage: async () => {},
      candidateGroup: (candidateId) => groups.get(candidateId),
      invokeDirect: async (candidate) => {
        const index = input.ids.indexOf(candidate.id);
        attempted.push(candidate.id);
        throw input.failureFor(candidate.id, index);
      },
      onAttemptOutcome: (outcome) => {
        outcomes.push(`${outcome.candidate.id}:${outcome.status}:${outcome.attemptNumber}`);
      },
    },
  });
  return { result, attempted, outcomes };
}

test('managed invocation defers a timed-out account behind untried peers within the same tier group', async () => {
  const run = await runDeferral({
    ids: ['a1', 'b1', 'c1', 'a2', 'b2', 'a3'],
    providerByIndex: (index) => ['a', 'b', 'c', 'a', 'b', 'a'][index] ?? 'a',
    failureFor: (_id, index) => (index === 0 ? startedTimeoutFailure(true) : serverFailure()),
  });
  assert.equal(run.result.status, 'failed');
  assert.deepEqual(run.attempted, ['a1', 'b1', 'c1', 'b2', 'a2', 'a3']);
  assert.deepEqual(run.outcomes, [
    'a1:failed:1',
    'b1:failed:2',
    'c1:failed:3',
    'b2:failed:4',
    'a2:failed:5',
    'a3:failed:6',
  ]);
  assert.equal(
    run.outcomes.some((entry) => entry.includes(':skipped:')),
    false,
  );
});

test('managed invocation defers only the failing account rows inside its own tier group', async () => {
  const run = await runDeferral({
    ids: ['a1', 'b1', 'x1', 'a2'],
    providerByIndex: (index) => ['a', 'b', 'x', 'a'][index] ?? 'a',
    groupByIndex: (index) => (index === 2 ? 'tier-1' : 'tier-0'),
    failureFor: (_id, index) => (index === 0 ? startedTimeoutFailure(true) : serverFailure()),
  });
  assert.deepEqual(run.attempted, ['a1', 'b1', 'x1', 'a2']);
});

test('managed invocation defers on two consecutive non-usage 404s; other accounts do not reset the streak', async () => {
  const run = await runDeferral({
    ids: ['a1', 'b1', 'a2', 'a3', 'b2', 'c1'],
    providerByIndex: (index) => ['a', 'b', 'a', 'a', 'b', 'c'][index] ?? 'a',
    failureFor: (id, _index) =>
      ['a1', 'a2', 'a3'].includes(id) ? nonUsage404Failure() : serverFailure(),
  });
  assert.deepEqual(run.attempted, ['a1', 'b1', 'a2', 'c1', 'b2', 'a3']);
});

test('managed invocation resets a same-account 404 streak on another sent outcome', async () => {
  const run = await runDeferral({
    ids: ['a1', 'a2', 'a3', 'a4', 'b1'],
    providerByIndex: (index) => ['a', 'a', 'a', 'a', 'b'][index] ?? 'a',
    failureFor: (_id, index) =>
      index === 0 || index === 2 ? nonUsage404Failure() : serverFailure(),
  });
  assert.deepEqual(run.attempted, ['a1', 'a2', 'a3', 'a4', 'b1']);
});

test('managed invocation never defers when the timeout did not start or a hard veto fired', async () => {
  const notStarted = await runDeferral({
    ids: ['a1', 'a2', 'a3', 'b1'],
    providerByIndex: (index) => (index === 3 ? 'b' : 'a'),
    failureFor: (_id, index) => (index === 0 ? startedTimeoutFailure(false) : serverFailure()),
  });
  assert.deepEqual(notStarted.attempted, ['a1', 'a2', 'a3', 'b1']);

  for (const failure of [
    (() => {
      const item = new DirectProviderFailure(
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
      );
      (item as { requestStarted?: boolean }).requestStarted = true;
      return item;
    })(),
    (() => {
      const item = startedTimeoutFailure(true);
      item.abortCause = 'deadline';
      return item;
    })(),
    (() => {
      const item = new DirectProviderFailure('server-error', true, true, undefined, 200, true);
      (item as { requestStarted?: boolean }).requestStarted = true;
      return item;
    })(),
    (() => {
      const item = startedTimeoutFailure(true);
      item.abortCause = 'client-abort';
      return item;
    })(),
  ]) {
    const attempted: string[] = [];
    const result = await invokeJevManagedRoute({
      ...baseWithoutJev,
      statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
      candidates: ['a1', 'a2', 'b1'].map((id) => ({
        id,
        kind: 'managed' as const,
        upstreamModelId: id,
        providerId: id.startsWith('a') ? 'a' : 'b',
      })),
      ports: {
        checkLimit: async () => true,
        resolveSecret: async () => undefined,
        writeAudit: async () => {},
        writeUsage: async () => {},
        candidateGroup: () => 'tier-0',
        invokeDirect: async (candidate) => {
          attempted.push(candidate.id);
          if (candidate.id === 'a1') throw failure;
          return { content: 'unexpected' };
        },
      },
    });
    assert.equal(result.status, 'failed');
    assert.deepEqual(attempted, ['a1']);
  }
});

test('managed invocation defers after two interleaved verified-nonbillable 404s and keeps the tail row last', async () => {
  const run = await runDeferral({
    ids: ['a1', 'b1', 'a2', 'b2', 'a3', 'b3'],
    providerByIndex: (index) => (index % 2 === 0 ? 'a' : 'b'),
    failureFor: (id) => (id.startsWith('a') ? verifiedNonbillable404Failure() : serverFailure()),
  });
  assert.equal(run.result.status, 'failed');
  assert.deepEqual(run.attempted, ['a1', 'b1', 'a2', 'b2', 'b3', 'a3']);
});
