import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';
import { invokeOwnedRoute, type OwnedCandidate } from '../src/routing/owned-route.ts';
import { createJevStrategy } from '../src/routing/owned-strategy.ts';
import { planRoute } from '../src/routing/plan-route.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
import { createRoutingTargetStateStore } from '../src/routing/target-state.ts';
import { createNativeChatReplay } from './helpers/native-replay-invokers.ts';

const candidateZ: OwnedCandidate = {
  id: 'z',
  upstreamModelId: 'gpt',
  providerId: 'openai',
  registrationId: 'direct',
  priority: 1,
  capabilityEligible: true,
  healthy: true,
  quotaEligible: true,
};
const candidateA: OwnedCandidate = { ...candidateZ, id: 'a' };
const candidates = [candidateZ, candidateA];

test('THE-255 large Jev fallback preserves explicit plans, contacts, 404 stops and accounting', async () => {
  const large = Array.from({ length: 2218 }, (_, index) => ({
    ...candidateZ,
    id: index === 0 ? 'model/nvidia/bigcode/starcoder2-15b' : `model/routeway/fixture-${index}`,
    providerId: index === 0 ? 'freellmapi-10-nvidia' : 'freellmapi-14-routeway',
    registrationId: index === 0 ? 'nvidia' : 'routeway',
    upstreamModelId: index === 0 ? 'bigcode/starcoder2-15b' : `fixture-${index}`,
    priority: index,
  }));
  for (const maxAttempts of [1, 2, 32]) {
    for (const httpStatus of [404, 503]) {
      for (const possiblyBilled of [false, true]) {
        let jevCalls = 0;
        const contacted: string[] = [];
        const traces = createRoutingTraceStore();
        const f = fixture({
          candidates: large,
          registrations: [
            { id: 'nvidia', providerId: 'freellmapi-10-nvidia', kind: 'direct' },
            { id: 'routeway', providerId: 'freellmapi-14-routeway', kind: 'direct' },
          ],
          routeStrategy: 'jev',
          maxAttempts,
          traceStore: traces,
          strategy: createJevStrategy({
            enabled: true,
            environment: 'research',
            fetchDecision: async () => {
              jevCalls++;
              throw new Error('mock only');
            },
          }),
        });
        const result = await invokeOwnedRoute({
          ...f.input,
          ports: {
            ...f.input.ports,
            invokeDirect: async (candidate) => {
              contacted.push(candidate.id);
              if (contacted.length === 1)
                throw new DirectProviderFailure(
                  httpStatus === 503 ? 'server-error' : 'other',
                  true,
                  possiblyBilled,
                  undefined,
                  httpStatus,
                );
              return 'healthy mock backup';
            },
          },
        });
        const shouldContinue = httpStatus === 503 && maxAttempts > 1;
        assert.equal(result.status, shouldContinue ? 'invoked' : 'failed');
        assert.equal(jevCalls, 1);
        assert.deepEqual(
          contacted,
          large.slice(0, shouldContinue ? 2 : 1).map((c) => c.id),
        );
        const trace = traces.get('request');
        assert.ok(trace);
        assert.equal(trace.jev?.fallbackReason, 'jev-error');
        assert.equal(trace.jev?.shortlist?.eligibleCount, 2218);
        assert.ok(
          (trace.jev?.shortlist?.shortlistedCount ?? 0) >= 2 &&
            (trace.jev?.shortlist?.shortlistedCount ?? 0) <= 8,
        );
        assert.equal(
          trace.jev?.shortlist?.omittedCount,
          2218 - (trace.jev?.shortlist?.shortlistedCount ?? 0),
        );
        assert.equal(trace.jev?.shortlist?.reason, 'candidate-and-state-limit');
        assert.equal(trace.maxAttempts, maxAttempts);
        assert.equal(trace.plannedCandidates.length, maxAttempts);
        // The existing trace store retains at most 128 exclusions; the plan itself retains all.
        assert.equal(trace.excluded.filter((c) => c.reason === 'attempt-limit').length, 128);
        const plan = planRoute({
          candidates: large.map((c) => ({
            ...c,
            stage: c.priority,
            transportProviderId: c.registrationId,
          })),
          authorizedIds: new Set(large.map((c) => c.id)),
          strategy: 'jev',
          jevDecision: trace.jev,
          maxAttempts,
          now: 0,
        });
        assert.equal(plan.excluded.length, 2218 - maxAttempts);
        assert.equal(trace.attempts.length, contacted.length);
        assert.equal(trace.attempts[0]?.possiblyBilled, possiblyBilled);
        assert.equal(trace.attempts[0]?.providerId, 'freellmapi-10-nvidia');
        if (shouldContinue) assert.equal(trace.attempts[1]?.providerId, 'freellmapi-14-routeway');
        assert.equal(trace.attempts[0]?.disposition, httpStatus === 404 ? 'stop' : 'failover');
        assert.equal(f.usage.length, contacted.length);
        assert.ok(f.audit.some((event) => (event as { kind: string }).kind === 'owned-selection'));
      }
    }
  }
});

test('THE-255 pre-dispatch skips consume no contact ordinal and authorization stays before Jev', async () => {
  const traces = createRoutingTraceStore();
  let jevCalls = 0;
  const f = fixture({
    routeStrategy: 'jev',
    maxAttempts: 2,
    traceStore: traces,
    candidates: [
      { ...candidateZ, id: 'first', priority: 0 },
      { ...candidateZ, id: 'backup', priority: 1 },
      { ...candidateZ, id: 'ineligible', priority: 2, capabilityEligible: false },
    ],
    strategy: createJevStrategy({
      enabled: true,
      environment: 'research',
      fetchDecision: async () => {
        jevCalls++;
        return {};
      },
    }),
  });
  const result = await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      beforeAttempt: async (candidate) =>
        candidate.id === 'first' ? { allowed: false, reason: 'cooldown' } : { allowed: true },
    },
  });
  assert.equal(result.status, 'invoked');
  assert.equal(jevCalls, 1);
  assert.deepEqual(f.calls, ['reserve', 'backup', 'complete']);
  assert.deepEqual(
    traces.get('request')?.attempts.map((a) => [a.status, a.attemptNumber]),
    [
      ['skipped', 0],
      ['succeeded', 1],
    ],
  );
  assert.ok(
    traces
      .get('request')
      ?.excluded.some((c) => c.candidateId === 'ineligible' && c.reason === 'capability'),
  );
  const denied = fixture({
    principalActive: false,
    ...(f.input.strategy ? { strategy: f.input.strategy } : {}),
  });
  assert.equal((await invokeOwnedRoute(denied.input)).status, 'denied');
  assert.equal(jevCalls, 1);
  assert.deepEqual(denied.calls, []);
});

test('native dispatch carries the exact selected slot across reordered registrations and fallback', async () => {
  const selected: unknown[] = [];
  const f = fixture({
    candidates: [
      { ...candidateZ, id: 'a', providerId: 'transport-one', registrationId: 'one', priority: 1 },
      { ...candidateZ, id: 'b', providerId: 'transport-two', registrationId: 'two', priority: 0 },
    ],
    registrations: [
      {
        id: 'one',
        providerId: 'transport-one',
        kind: 'direct',
      },
      {
        id: 'two',
        providerId: 'transport-two',
        kind: 'direct',
      },
    ],
  });
  const invoke = async (candidate: { readonly id: string }) => {
    selected.push(candidate.id);
    if (selected.length === 1) throw new DirectProviderFailure('timeout', false, false);
    return 'fixture response';
  };
  const result = await invokeOwnedRoute({
    ...f.input,
    ports: { ...f.input.ports, invokeDirect: invoke },
  });
  assert.equal(result.status, 'invoked');
  assert.deepEqual(selected, ['b', 'a']);
  assert.deepEqual(
    f.usage.map((row) => (row as { selectedCandidateId: string }).selectedCandidateId),
    ['b', 'a'],
  );
  assert.deepEqual(
    f.usage.map((row) => (row as { attemptId: string }).attemptId),
    ['request/managed/1', 'request/managed/2'],
  );
});
function fixture(overrides: Partial<Parameters<typeof invokeOwnedRoute<string>>[0]> = {}) {
  const calls: string[] = [];
  const usage: unknown[] = [];
  const audit: unknown[] = [];
  const input: Parameters<typeof invokeOwnedRoute<string>>[0] = {
    principalId: 'user',
    credentialId: 'token',
    policyVersions: [],
    requestId: 'request',
    routeVersion: 'v1',
    modelAlias: 'chat',
    principalActive: true,
    statements: [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }],
    registrations: [{ id: 'direct', providerId: 'openai', kind: 'direct' }],
    candidates,
    ports: {
      reserve: async () => {
        calls.push('reserve');
        return {
          complete: async () => {
            calls.push('complete');
          },
        };
      },
      writeAudit: async (event) => {
        audit.push(event);
      },
      writeUsage: async (record) => {
        usage.push(record);
      },
      invokeDirect: async (candidate) => {
        calls.push(candidate.id);
        return 'ok';
      },
      invokeOpenRouter: async () => {
        throw new Error('unexpected OpenRouter');
      },
    },
    ...overrides,
  };
  return { input, calls, usage, audit };
}
test('owned routing uses priority then stable ID and accounts the attempt', async () => {
  const f = fixture();
  assert.equal((await invokeOwnedRoute(f.input)).status, 'invoked');
  assert.deepEqual(f.calls, ['reserve', 'a', 'complete']);
  assert.equal(f.usage.length, 1);
  const priority = fixture({
    candidates: candidates.map((c) => ({ ...c, priority: c.id === 'z' ? 0 : 1 })),
  });
  await invokeOwnedRoute(priority.input);
  assert.deepEqual(priority.calls, ['reserve', 'z', 'complete']);
});
test('default Deny and capability health quota exclusions precede reservation and strategy', async () => {
  for (const override of [
    { statements: [] },
    { principalActive: false },
    ...(['capabilityEligible', 'healthy', 'quotaEligible'] as const).map((flag) => ({
      candidates: candidates.map((c) => ({ ...c, [flag]: false })),
    })),
  ]) {
    const f = fixture(override);
    assert.equal((await invokeOwnedRoute(f.input)).status, 'denied');
    assert.deepEqual(f.calls, []);
  }
});
test('OpenRouter needs transport and final-provider permission and uses a singleton bound', async () => {
  const f = fixture({
    candidates: [{ ...candidateZ, registrationId: 'router', providerSlug: 'OpenAI' }],
    registrations: [
      {
        id: 'router',
        providerId: 'openrouter',
        kind: 'openrouter',
        credentialRef: 'secret/router',
      },
    ],
  });
  for (const resource of ['provider:openai', 'provider:openrouter']) {
    const denied = await invokeOwnedRoute({
      ...f.input,
      statements: [
        ...f.input.statements,
        { effect: 'Deny', actions: ['llm:UseProvider'], resources: [resource] },
      ],
    });
    assert.equal(denied.status, 'denied');
  }
  assert.deepEqual(f.calls, []);
  let attempts = 0;
  const result = await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      invokeOpenRouter: async (ref, attempt) => {
        attempts++;
        assert.equal(ref, 'secret/router');
        assert.deepEqual(attempt, { upstreamModelId: 'gpt', authorizedProviderSlugs: ['OpenAI'] });
        return 'router';
      },
    },
  });
  assert.equal(result.status, 'denied');
  assert.equal(attempts, 0);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.usage, []);
});
test('reservation denial failure and reconciliation failure are explicit and fail closed', async () => {
  for (const reserve of [
    async () => undefined,
    async () => {
      throw new Error('secret');
    },
  ]) {
    const f = fixture();
    assert.equal(
      (await invokeOwnedRoute({ ...f.input, ports: { ...f.input.ports, reserve } })).status,
      'denied',
    );
    assert.deepEqual(f.calls, []);
  }
  const f = fixture();
  const result = await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      reserve: async () => ({
        complete: async () => {
          throw new Error('secret');
        },
      }),
    },
  });
  assert.deepEqual(result, {
    status: 'failed',
    reason: 'reservation-reconciliation',
    possiblyBilled: true,
  });
});
test('untyped composition cannot silently omit required usage accounting', async () => {
  const f = fixture();
  const ports = { ...f.input.ports, writeUsage: undefined } as unknown as typeof f.input.ports;
  assert.deepEqual(await invokeOwnedRoute({ ...f.input, ports }), {
    status: 'denied',
    reason: 'configuration',
  });
  assert.deepEqual(f.calls, []);
});
test('fallback records each attempt and stops at response start or usage failure', async () => {
  for (const responseStarted of [false, true]) {
    const f = fixture();
    let attempts = 0;
    const result = await invokeOwnedRoute({
      ...f.input,
      ports: {
        ...f.input.ports,
        invokeDirect: async () => {
          if (++attempts === 1) throw new DirectProviderFailure('timeout', responseStarted, true);
          return 'ok';
        },
      },
    });
    assert.equal(attempts, responseStarted ? 1 : 2);
    assert.equal(result.status, responseStarted ? 'failed' : 'invoked');
    assert.equal(f.usage.length, responseStarted ? 1 : 2);
  }
  const f = fixture();
  let attempts = 0;
  await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      writeUsage: async () => {
        throw new Error('ledger');
      },
      invokeDirect: async () => {
        attempts++;
        throw new DirectProviderFailure('timeout', false, true);
      },
    },
  });
  assert.equal(attempts, 1);
});
test('owned execution records even explicitly unbilled failed attempts', async () => {
  const f = fixture();
  let attempts = 0;
  await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      invokeDirect: async () => {
        if (++attempts === 1) throw new DirectProviderFailure('timeout', false, false);
        return 'ok';
      },
    },
  });
  assert.equal(attempts, 2);
  assert.equal(f.usage.length, 2);
});
test('required pre-selection audit failure prevents external selection and inference', async () => {
  const f = fixture();
  let decisions = 0;
  const result = await invokeOwnedRoute({
    ...f.input,
    strategy: {
      id: 'fixture',
      select: async () => {
        decisions++;
        return { candidateId: 'a' };
      },
    },
    ports: {
      ...f.input.ports,
      writeAudit: async () => {
        throw new Error('audit');
      },
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(decisions, 0);
  assert.deepEqual(f.calls, ['reserve', 'complete']);
});
test('Jev disabled and production gates make zero network calls; invalid answers fall back', async () => {
  let calls = 0;
  for (const config of [
    {},
    { enabled: true, environment: 'production' as const },
    { enabled: true, environment: 'research' as const },
  ]) {
    const f = fixture({
      strategy: createJevStrategy({
        ...config,
        fetchDecision: async () => {
          calls++;
          return {};
        },
      }),
    });
    await invokeOwnedRoute(f.input);
    assert.equal(f.calls.includes('a'), true);
  }
  assert.equal(calls, 1);
  const f = fixture({
    strategy: { id: 'untrusted', select: async () => ({ candidateId: 'forbidden' }) },
  });
  await invokeOwnedRoute(f.input);
  assert.equal(f.calls.includes('a'), true);
});
test('strategy receives only eligible metadata and may select a nondefault destination once', async () => {
  const f = fixture({
    candidates: [...candidates, { ...candidateZ, id: 'forbidden', healthy: false }],
  });
  let decisions = 0;
  await invokeOwnedRoute({
    ...f.input,
    strategy: {
      id: 'fixture',
      select: async (metadata) => {
        decisions++;
        assert.deepEqual(
          metadata.map((c) => c.id),
          ['a', 'z'],
        );
        assert.equal(JSON.stringify(metadata).includes('registrationId'), false);
        assert.equal(Object.isFrozen(metadata), true);
        return { candidateId: 'z' };
      },
    },
  });
  assert.equal(decisions, 1);
  assert.deepEqual(f.calls, ['reserve', 'z', 'complete']);
  assert.deepEqual(
    f.audit.find((event) => (event as { kind: string }).kind === 'owned-selection'),
    {
      principalId: 'user',
      credentialId: 'token',
      policyVersions: [],
      requestId: 'request',
      routeVersion: 'v1',
      modelAlias: 'chat',
      kind: 'owned-selection',
      candidateId: 'z',
      selection: 'strategy',
      strategy: 'custom',
    },
  );
});
test('native transport fallback composes the real adapter and records distinct attempts', async () => {
  const f = fixture({
    candidates: [
      candidateA,
      {
        ...candidateZ,
        registrationId: 'router',
        upstreamModelId: 'openai/gpt',
        providerId: 'backup',
      },
    ],
    registrations: [
      { id: 'direct', providerId: 'openai', kind: 'direct' },
      {
        id: 'router',
        providerId: 'backup',
        kind: 'direct',
      },
    ],
  });
  let calls = 0;
  const response = {
    id: 'generation',
    object: 'chat.completion',
    created: 1,
    model: 'openai/gpt',
    choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
  };
  const result = await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      invokeDirect: async (candidate) => {
        if (candidate.id === candidateA.id)
          throw new DirectProviderFailure('timeout', false, false);
        const completion = await createNativeChatReplay({
          credentialRef: 'secret/native',
          resolveSecret: async () => 'fixture-key',
          fetcher: async (url, init) => {
            calls++;
            assert.equal(url, 'https://api.openai.com/v1/chat/completions');
            const body = JSON.parse(String(init?.body));
            assert.equal(body.provider, undefined);
            assert.equal(body.models, undefined);
            return new Response(JSON.stringify(response));
          },
        })(candidate, { model: 'chat', messages: [{ role: 'user', content: 'fixture prompt' }] });
        assert.equal(completion.choices[0]?.message.content, 'Hi');
        return 'fixture response';
      },
    },
  });
  assert.equal(result.status, 'invoked');
  assert.equal(calls, 1);
  assert.equal(f.usage.length, 2);
  assert.deepEqual(
    f.usage.map((record) => (record as { attemptId: string }).attemptId),
    ['request/managed/1', 'request/managed/2'],
  );
  assert.equal(JSON.stringify(f.audit).includes('fixture-key'), false);
  assert.equal(JSON.stringify(f.audit).includes('fixture prompt'), false);
});

test('quality-only exhaustion is distinct internally while IAM, health, quota, runtime, and generic capability denials stay no-candidates', async () => {
  const quality: OwnedCandidate = {
    ...candidateZ,
    id: 'quality',
    capabilityEligible: false,
    qualityEligible: false,
  };
  const { qualityEligible: _qualityEligible, ...genericCapability } = quality;
  const cases: readonly [
    string,
    Partial<Parameters<typeof invokeOwnedRoute<string>>[0]>,
    string,
  ][] = [
    ['quality', { candidates: [quality] }, 'no-eligible-model'],
    ['iam', { candidates: [quality], statements: [] }, 'no-candidates'],
    ['inactive principal', { candidates: [quality], principalActive: false }, 'no-candidates'],
    ['quota', { candidates: [{ ...quality, quotaEligible: false }] }, 'no-candidates'],
    ['health', { candidates: [{ ...quality, healthy: false }] }, 'no-candidates'],
    ['generic capability', { candidates: [genericCapability] }, 'no-candidates'],
  ];
  for (const [label, override, reason] of cases) {
    const traces = createRoutingTraceStore();
    const f = fixture({ ...override, traceStore: traces });
    const result = await invokeOwnedRoute(f.input);
    assert.deepEqual(result, { status: 'denied', reason }, label);
    assert.deepEqual(f.calls, [], label);
    assert.equal(
      f.audit.some(
        (event) =>
          (event as { kind: string; reason?: string }).kind === 'owned-denied' &&
          (event as { reason?: string }).reason === 'no-candidates',
      ),
      true,
      label,
    );
    assert.equal(traces.get('request')?.outcome, 'denied', label);
    assert.equal(
      traces
        .get('request')
        ?.excluded.some(
          (entry) => entry.candidateId === 'quality' && entry.reason === 'capability',
        ),
      label !== 'iam' && label !== 'inactive principal',
      label,
    );
  }

  const targetStateStore = createRoutingTargetStateStore({ failureThreshold: 1 });
  targetStateStore.recordFailure('quality', { cause: 'server-error' }, 1000);
  const blocked = fixture({ candidates: [quality], targetStateStore });
  const blockedResult = await invokeOwnedRoute({
    ...blocked.input,
    ports: { ...blocked.input.ports, now: () => 1000 },
  });
  assert.deepEqual(blockedResult, { status: 'denied', reason: 'no-candidates' });
  assert.deepEqual(blocked.calls, []);
});

test('quality-only exhaustion preserves audit failure semantics before returning denial', async () => {
  const quality: OwnedCandidate = {
    ...candidateZ,
    id: 'quality',
    capabilityEligible: false,
    qualityEligible: false,
  };
  const f = fixture({ candidates: [quality] });
  const result = await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      writeAudit: async () => {
        throw new Error('audit outage');
      },
    },
  });
  assert.deepEqual(result, { status: 'failed', reason: 'audit-unavailable' });
  assert.deepEqual(f.calls, []);
});

test('invalid or timed-out Jev decisions cannot restore quality-excluded candidates', async () => {
  const eligible: OwnedCandidate = { ...candidateZ, id: 'eligible' };
  const excluded: OwnedCandidate = {
    ...candidateZ,
    id: 'excluded',
    capabilityEligible: false,
    qualityEligible: false,
  };
  for (const mode of ['invalid-choice', 'timeout'] as const) {
    const contacted: string[] = [];
    let seen: string[] = [];
    const f = fixture({
      candidates: [excluded, eligible],
      routeStrategy: 'jev',
      maxAttempts: 2,
      strategy: {
        id: 'fixture',
        select: async () => undefined,
        selectDetailed: async (metadata) => {
          seen = metadata.map((candidate) => candidate.id);
          if (mode === 'timeout') throw new Error('synthetic Jev timeout');
          return {
            candidateId: 'excluded',
            jevDecision: {
              outcome: 'selected',
              choice: 'excluded',
              fallbackStrategy: 'priority',
            },
          };
        },
      },
    });
    const result = await invokeOwnedRoute({
      ...f.input,
      ports: {
        ...f.input.ports,
        invokeDirect: async (candidate) => {
          contacted.push(candidate.id);
          return 'ok';
        },
      },
    });
    assert.equal(result.status, 'invoked', mode);
    assert.deepEqual(seen, ['eligible'], mode);
    assert.deepEqual(contacted, ['eligible'], mode);
  }
});

test('preferredCandidateId ties final priority planning after admitted filtering and preserves preplan order', async () => {
  const traces = createRoutingTraceStore();
  const reserved: string[][] = [];
  const f = fixture({
    routeStrategy: 'priority',
    preferredCandidateId: 'z',
    sessionDigest: 'SYNTHETIC-SESSION-DIGEST-SENTINEL',
    maxAttempts: 1,
    traceStore: traces,
  });
  const result = await invokeOwnedRoute({
    ...f.input,
    ports: {
      ...f.input.ports,
      reserve: async (request) => {
        f.calls.push('reserve');
        reserved.push(request.candidates.map((candidate) => candidate.id));
        return {
          complete: async () => {
            f.calls.push('complete');
          },
        };
      },
    },
  });
  assert.equal(result.status, 'invoked');
  assert.deepEqual(reserved, [['a', 'z']], 'preplan reservation order stays preference-free');
  assert.deepEqual(f.calls, ['reserve', 'z', 'complete']);
  const trace = traces.get('request');
  assert.ok(trace);
  assert.deepEqual(
    trace.plannedCandidates.map((candidate) => candidate.candidateId),
    ['z'],
  );
  const serialized = JSON.stringify({ audit: f.audit, trace, result });
  assert.equal(serialized.includes('SYNTHETIC-SESSION-DIGEST-SENTINEL'), false);
  assert.equal(serialized.includes('preferredCandidateId'), false);

  const admitted = fixture({
    routeStrategy: 'priority',
    preferredCandidateId: 'z',
    maxAttempts: 1,
  });
  const limited = await invokeOwnedRoute({
    ...admitted.input,
    ports: {
      ...admitted.input.ports,
      reserve: async () => {
        admitted.calls.push('reserve');
        return {
          admittedCandidateIds: ['a'],
          complete: async () => {
            admitted.calls.push('complete');
          },
        };
      },
    },
  });
  assert.equal(limited.status, 'invoked');
  assert.deepEqual(admitted.calls, ['reserve', 'a', 'complete']);

  const excluded = fixture({
    routeStrategy: 'priority',
    preferredCandidateId: 'z',
    maxAttempts: 1,
    candidates: [{ ...candidateZ, capabilityEligible: false }, candidateA],
  });
  const excludedResult = await invokeOwnedRoute(excluded.input);
  assert.equal(excludedResult.status, 'invoked');
  assert.deepEqual(excluded.calls, ['reserve', 'a', 'complete']);
});

test('preferredCandidateId non-plan branch applies only without an explicit winner before slicing', async () => {
  const preferred = fixture({ preferredCandidateId: 'z', maxAttempts: 1 });
  assert.equal((await invokeOwnedRoute(preferred.input)).status, 'invoked');
  assert.deepEqual(preferred.calls, ['reserve', 'z', 'complete']);

  const explicit = fixture({
    preferredCandidateId: 'z',
    maxAttempts: 1,
    strategy: {
      id: 'fixture',
      select: async () => ({ candidateId: 'a' }),
    },
  });
  assert.equal((await invokeOwnedRoute(explicit.input)).status, 'invoked');
  assert.deepEqual(explicit.calls, ['reserve', 'a', 'complete']);

  const explicitPlan = fixture({
    routeStrategy: 'priority',
    preferredCandidateId: 'z',
    maxAttempts: 1,
    strategy: {
      id: 'fixture',
      select: async () => ({ candidateId: 'a' }),
    },
  });
  assert.equal((await invokeOwnedRoute(explicitPlan.input)).status, 'invoked');
  assert.deepEqual(explicitPlan.calls, ['reserve', 'a', 'complete']);
});

test('preferredCandidateId skips weighted latency and valid Jev winners while supporting priority fallback', async () => {
  const weighted = fixture({
    routeStrategy: 'weighted',
    preferredCandidateId: 'z',
    maxAttempts: 1,
    random: () => 0,
    candidates: [
      { ...candidateZ, weight: 1 },
      { ...candidateA, weight: 100 },
    ],
  });
  assert.equal((await invokeOwnedRoute(weighted.input)).status, 'invoked');
  assert.deepEqual(weighted.calls, ['reserve', 'a', 'complete']);

  const targetStates = createRoutingTargetStateStore();
  for (let index = 0; index < 5; index++) {
    targetStates.recordSuccess('a', 10, 1000);
    targetStates.recordSuccess('z', 500, 1000);
  }
  const latency = fixture({
    routeStrategy: 'latency',
    preferredCandidateId: 'z',
    maxAttempts: 1,
    targetStateStore: targetStates,
    random: () => 0.5,
  });
  assert.equal((await invokeOwnedRoute(latency.input)).status, 'invoked');
  assert.deepEqual(latency.calls, ['reserve', 'a', 'complete']);

  const jevWinner = fixture({
    routeStrategy: 'jev',
    jevFallbackStrategy: 'priority',
    preferredCandidateId: 'z',
    maxAttempts: 1,
    strategy: {
      id: 'jev-research',
      select: async () => ({ candidateId: 'a' }),
      selectDetailed: async () => ({
        candidateId: 'a',
        jevDecision: { outcome: 'selected', choice: 'a', fallbackStrategy: 'priority' },
      }),
    },
  });
  assert.equal((await invokeOwnedRoute(jevWinner.input)).status, 'invoked');
  assert.deepEqual(jevWinner.calls, ['reserve', 'a', 'complete']);

  const jevFallback = fixture({
    routeStrategy: 'jev',
    jevFallbackStrategy: 'priority',
    preferredCandidateId: 'z',
    maxAttempts: 1,
    strategy: {
      id: 'jev-research',
      select: async () => undefined,
      selectDetailed: async () => ({
        jevDecision: { outcome: 'error', choice: null, fallbackStrategy: 'priority' },
      }),
    },
  });
  assert.equal((await invokeOwnedRoute(jevFallback.input)).status, 'invoked');
  assert.deepEqual(jevFallback.calls, ['reserve', 'z', 'complete']);
});
