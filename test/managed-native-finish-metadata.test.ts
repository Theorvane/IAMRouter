import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatRequest } from '../src/gateway/chat-handler.ts';
import type { RouteCandidate } from '../src/routing/authorize-candidates.ts';
import { invokeManagedFunctionStream } from '../src/streaming/invoke-managed-function-stream.ts';
import { invokeManagedTextStream } from '../src/streaming/invoke-managed-text-stream.ts';
import type { UsageRecord } from '../src/usage/record-usage.ts';

type Delta = Readonly<{
  kind: 'delta';
  id: string;
  model: string;
  created: number;
  finishReason: 'stop';
}>;
for (const field of ['nativeFinishReason', 'serviceTier', 'systemFingerprint'] as const)
  for (const functions of [false, true])
    for (const value of [
      undefined,
      null,
      '',
      'private-native-finish',
      true,
      7,
      { private: 'native' },
    ])
      test(`managed ${functions ? 'function' : 'text'} final ${field} metadata ${JSON.stringify(value)} is captured and validated`, async () => {
        const usage: UsageRecord[] = [],
          audits: unknown[] = [],
          frames: string[] = [];
        let reads = 0;
        const invoke = async (
          _candidate: RouteCandidate,
          _request: ChatRequest,
          onDelta: (delta: Delta) => void | Promise<void>,
        ) => {
          await onDelta({
            kind: 'delta',
            id: 'completion',
            model: 'chat',
            created: 42,
            finishReason: 'stop',
          });
          return {
            status: 'complete' as const,
            id: 'completion',
            model: 'chat',
            finishReason: 'stop' as const,
            toolCalls: [],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
            get [field]() {
              reads++;
              return value as string | null | undefined;
            },
          };
        };
        const input = {
          principalId: 'user',
          credentialId: 'credential',
          policyVersions: [],
          principalActive: true,
          requestId: 'request',
          routeVersion: 'v1',
          modelAlias: 'chat',
          candidates: [
            {
              id: 'one',
              kind: 'managed' as const,
              providerId: 'provider',
              upstreamModelId: 'upstream',
            },
          ],
          statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
          request: { model: 'chat', messages: [{ role: 'user' as const, content: 'fixture' }] },
          onFrame: (frame: string) => {
            frames.push(frame);
          },
          ports: {
            resolveSecret: async () => assert.fail('unexpected routing secret'),
            checkLimit: async () => true,
            writeUsage: async (record: UsageRecord) => {
              usage.push(record);
            },
            writeAudit: async (event: unknown) => {
              audits.push(event);
            },
            invokeDirectTextStream: invoke,
            invokeDirectFunctionStream: invoke,
          },
        };
        const result = await (functions ? invokeManagedFunctionStream : invokeManagedTextStream)(
          input,
        );
        const valid = value === undefined || value === null || typeof value === 'string';
        assert.equal(result.status, valid ? 'invoked' : 'failed');
        assert.equal(reads, 1);
        assert.equal(usage.length, 1);
        assert.equal(usage[0]?.outcome, valid ? 'succeeded' : 'failed');
        assert.doesNotMatch(
          JSON.stringify([usage, audits]),
          /private-native|nativeFinishReason|native_finish_reason/u,
        );
        if (result.status === 'invoked') {
          const final = JSON.parse(result.finalFrames[0]?.slice(6) ?? '{}');
          const key =
            field === 'nativeFinishReason'
              ? 'native_finish_reason'
              : field === 'serviceTier'
                ? 'service_tier'
                : 'system_fingerprint';
          const container = field === 'nativeFinishReason' ? final.choices[0] : final;
          assert.equal(container[key], value);
          assert.equal(Object.hasOwn(container, key), value !== undefined);
          assert.equal(result.finalFrames.at(-1), 'data: [DONE]\n\n');
        } else {
          assert.equal(usage[0]?.possiblyBilled, true);
          assert.equal(frames.length, 1);
        }
      });
