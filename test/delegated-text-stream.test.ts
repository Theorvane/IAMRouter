import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatRequest } from '../src/gateway/chat-handler.ts';
import type { ManagedRouteAuditEvent } from '../src/routing/invoke-jev-managed-route.ts';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';
import { invokeDelegatedTextStream } from '../src/streaming/invoke-delegated-text-stream.ts';
import { invokeManagedTextStream } from '../src/streaming/invoke-managed-text-stream.ts';
import type { UsageRecord } from '../src/usage/record-usage.ts';

const request: ChatRequest = {
  model: 'approved-chat',
  messages: [{ role: 'user', content: 'private prompt' }],
};
const candidates = [
  {
    id: 'allowed',
    kind: 'managed' as const,
    upstreamModelId: 'openai/example',
    providerId: 'openai',
  },
  {
    id: 'denied',
    kind: 'managed' as const,
    upstreamModelId: 'openai/example',
    providerId: 'other',
  },
];
const statements = [
  { effect: 'Allow' as const, actions: ['llm:InvokeModel'], resources: ['model:approved-chat'] },
  { effect: 'Allow' as const, actions: ['llm:UseProvider'], resources: ['provider:openai'] },
];

function fixture() {
  const order: string[] = [];
  const frames: string[] = [];
  const usage: UsageRecord[] = [];
  const audit: ManagedRouteAuditEvent[] = [];
  const input: Parameters<typeof invokeManagedTextStream>[0] = {
    principalId: 'principal-1',
    credentialId: 'proxy-credential',
    policyVersions: [],
    principalActive: true,
    modelAlias: 'approved-chat',
    requestId: 'req-1',
    routeVersion: 'v1',
    candidates,
    statements,
    request,
    onFrame: async (frame) => {
      order.push('frame');
      frames.push(frame);
    },
    ports: {
      resolveSecret: async () => assert.fail('unexpected selector credential'),
      checkLimit: async () => {
        order.push('limit');
        return true;
      },
      writeAudit: async (event) => {
        order.push(`audit:${event.kind}`);
        audit.push(event);
      },
      writeUsage: async (record) => {
        order.push('usage');
        usage.push(record);
      },
      invokeDirectTextStream: async (attempt, chat, onDelta) => {
        order.push('invoke');
        assert.deepEqual(attempt, candidates[0]);
        assert.deepEqual(chat, request);
        await onDelta({
          kind: 'delta',
          id: 'gen-1',
          created: 42,
          model: 'approved-chat',
          role: 'assistant',
          content: 'private answer\n\ndata: forged',
          finishReason: null,
        });
        await onDelta({
          kind: 'delta',
          id: 'gen-1',
          created: 42,
          model: 'approved-chat',
          finishReason: 'stop',
        });
        return {
          status: 'complete',
          id: 'gen-1',
          model: 'approved-chat',
          finishReason: 'stop',
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        };
      },
    },
  };
  return { input, order, frames, usage, audit };
}

test('passes authorized text through IAM, limit, usage and audit before final frames', async () => {
  const f = fixture();
  const result = await invokeManagedTextStream(f.input);
  assert.equal(result.status, 'invoked');
  if (result.status !== 'invoked') return;
  assert.deepEqual(f.order, [
    'limit',
    'audit:selection-started',
    'audit:decision',
    'invoke',
    'frame',
    'frame',
    'usage',
    'audit:attempt',
  ]);
  assert.equal(f.frames.length, 2);
  assert.equal(f.frames[0]?.includes('approved-chat'), true);
  assert.equal(f.frames[0]?.includes('openai/example'), false);
  assert.equal(f.frames[0]?.match(/\ndata:/g), null);
  assert.equal(f.usage[0]?.outcome, 'succeeded');
  assert.deepEqual(f.usage[0]?.usage, {
    status: 'reported',
    promptTokens: 3,
    completionTokens: 2,
    totalTokens: 5,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  });
  assert.equal(f.audit[2]?.kind, 'attempt');
  assert.deepEqual(
    result.finalFrames.map((frame) => (frame.startsWith('data: [DONE]') ? '[DONE]' : 'usage')),
    ['usage', '[DONE]'],
  );
  assert.deepEqual(JSON.parse(result.finalFrames[0]?.slice(6, -2) ?? '{}').usage, {
    prompt_tokens: 3,
    completion_tokens: 2,
    total_tokens: 5,
  });
  assert.equal(JSON.stringify({ audit: f.audit, usage: f.usage }).includes('private'), false);
});

test('model/provider IAM and limit denials send no frames or upstream calls', async () => {
  for (const variant of ['model', 'provider', 'limit'] as const) {
    const f = fixture();
    const input = {
      ...f.input,
      statements:
        variant === 'model'
          ? statements.slice(1)
          : variant === 'provider'
            ? statements.slice(0, 1)
            : statements,
      ports:
        variant === 'limit' ? { ...f.input.ports, checkLimit: async () => false } : f.input.ports,
    };
    const result = await invokeManagedTextStream(input);
    assert.equal(result.status, 'denied');
    assert.equal(f.frames.length, 0);
    assert.equal(f.usage.length, 0);
    assert.equal(f.order.includes('invoke'), false);
  }
});

test('retired coordinator without trusted invoker denies before provider work', async () => {
  const f = fixture();
  const result = await invokeDelegatedTextStream({
    ...f.input,
    credentialRef: 'secret/retired',
    candidates: candidates.map((c) => ({ ...c, kind: 'delegated' as const })),
    ports: {
      checkLimit: async () => assert.fail('retired quota'),
      resolveVerifiedProviderSlug: async () => assert.fail('retired mapping'),
      writeUsage: async () => assert.fail('retired usage'),
      writeAudit: async () => {},
    },
  });
  assert.deepEqual(result, { status: 'denied', reason: 'configuration' });
  assert.deepEqual(f.frames, []);
  assert.deepEqual(f.usage, []);
  assert.equal(f.order.includes('invoke'), false);
});

test('upstream and output failures keep a failed possibly billed record without final frames', async () => {
  for (const variant of ['upstream', 'output'] as const) {
    const f = fixture();
    const result = await invokeManagedTextStream({
      ...f.input,
      ...(variant === 'output'
        ? {
            onFrame: async () => {
              throw new Error('private writer');
            },
          }
        : {}),
      ports:
        variant === 'upstream'
          ? {
              ...f.input.ports,
              invokeDirectTextStream: async () => {
                throw new DirectProviderFailure('other', true, true);
              },
            }
          : f.input.ports,
    });
    assert.deepEqual(result, { status: 'failed', reason: 'provider-failed', possiblyBilled: true });
    assert.equal(f.usage[0]?.outcome, 'failed');
    assert.equal(f.usage[0]?.possiblyBilled, true);
    assert.equal(f.audit.at(-1)?.kind, 'attempt');
  }
});

test('usage or success-audit handoff failure never returns terminal success frames', async () => {
  for (const variant of ['usage', 'audit'] as const) {
    const f = fixture();
    const result = await invokeManagedTextStream({
      ...f.input,
      ports: {
        ...f.input.ports,
        ...(variant === 'usage'
          ? {
              writeUsage: async () => {
                throw new Error('private ledger');
              },
            }
          : {
              writeAudit: async (event) => {
                if (event.kind === 'attempt') throw new Error('private audit');
                f.audit.push(event);
              },
            }),
      },
    });
    assert.equal(result.status, 'failed');
    assert.equal(f.frames.length, 2);
    assert.equal(JSON.stringify(result).includes('private'), false);
  }
});

test('inconsistent trusted stream outcome cannot be accounted as success', async () => {
  const f = fixture();
  const result = await invokeManagedTextStream({
    ...f.input,
    ports: {
      ...f.input.ports,
      invokeDirectTextStream: async () => ({
        status: 'complete',
        id: 'gen-1',
        model: 'approved-chat',
        finishReason: 'stop',
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(f.usage[0]?.outcome, 'failed');
});

test('missing final usage remains missing in the ledger and sends only DONE', async () => {
  const f = fixture();
  const result = await invokeManagedTextStream({
    ...f.input,
    ports: {
      ...f.input.ports,
      invokeDirectTextStream: async (_attempt, _request, onDelta) => {
        await onDelta({
          kind: 'delta',
          id: 'gen-1',
          created: 42,
          model: 'approved-chat',
          finishReason: 'stop',
        });
        return {
          status: 'complete',
          id: 'gen-1',
          model: 'approved-chat',
          finishReason: 'stop',
          usage: undefined,
        };
      },
    },
  });
  assert.equal(result.status, 'invoked');
  if (result.status !== 'invoked') return;
  assert.deepEqual(result.finalFrames, ['data: [DONE]\n\n']);
  assert.deepEqual(f.usage[0]?.usage, {
    status: 'missing',
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  });
});

test('frame callbacks receive frozen identity-only metadata', async () => {
  const f = fixture();
  const identities: unknown[] = [];
  const result = await invokeManagedTextStream({
    ...f.input,
    onFrame: async (frame, identity) => {
      assert.equal(Object.isFrozen(identity), true);
      assert.deepEqual(Object.keys(identity).sort(), ['created', 'id', 'model']);
      const payload = JSON.parse(frame.slice(6));
      assert.deepEqual(identity, {
        id: payload.id,
        created: payload.created,
        model: payload.model,
      });
      identities.push(identity);
    },
  });
  assert.equal(result.status, 'invoked');
  assert.equal(identities.length, 2);
  assert.equal(JSON.stringify(identities).includes('private'), false);
});

test('stream tier final handoff captures once and keeps callback identity/accounting metadata clean', async () => {
  const f = fixture(),
    original = f.input.ports.invokeDirectTextStream;
  assert.ok(original);
  let reads = 0;
  const result = await invokeManagedTextStream({
    ...f.input,
    onFrame: async (frame, identity) => {
      assert.equal(Object.isFrozen(identity), true);
      assert.deepEqual(Object.keys(identity).sort(), ['created', 'id', 'model']);
      assert.equal(JSON.parse(frame.slice(6)).service_tier, 'private-delta-tier');
    },
    ports: {
      ...f.input.ports,
      invokeDirectTextStream: async (attempt, chat, onDelta, signal) => {
        const outcome = await original(
          attempt,
          chat,
          (delta) => onDelta({ ...delta, serviceTier: 'private-delta-tier' }),
          signal,
        );
        return Object.defineProperty({ ...outcome }, 'serviceTier', {
          get: () => {
            reads++;
            return reads === 1 ? 'private-final-tier' : { invalid: true };
          },
        });
      },
    },
  });
  assert.equal(result.status, 'invoked');
  if (result.status !== 'invoked') assert.fail('fixture');
  assert.equal(
    JSON.parse(result.finalFrames[0]?.slice(6) ?? '{}').service_tier,
    'private-final-tier',
  );
  assert.equal(reads, 1);
  assert.doesNotMatch(JSON.stringify([f.usage, f.audit]), /tier/u);
});
