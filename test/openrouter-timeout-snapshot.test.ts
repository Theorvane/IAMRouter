import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';
import {
  createNativeChatReplay,
  type NativeReplayPorts,
} from './helpers/native-replay-invokers.ts';

const attempt = { upstreamModelId: 'openai/gpt', authorizedProviderSlugs: ['OpenAI'] };
const request = { model: 'chat', messages: [{ role: 'user' as const, content: 'Hello' }] };
const completion = {
  id: 'generation',
  created: 100,
  model: 'openai/gpt',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
};

for (const initial of [undefined, 30_000]) {
  test(`retains ${initial === undefined ? 'default' : 'supplied'} timeout across secret lookup`, async () => {
    let secrets = 0;
    let fetches = 0;
    const ports: NativeReplayPorts & { timeoutMs?: number } = {
      credentialRef: 'fixture-ref',
      ...(initial === undefined ? {} : { timeoutMs: initial }),
      resolveSecret: async () => {
        secrets++;
        await Promise.resolve();
        ports.timeoutMs = -1;
        return 'fixture-key';
      },
      fetcher: async (_url, init) => {
        fetches++;
        assert.ok(init?.signal instanceof AbortSignal);
        assert.equal(init.signal.aborted, false);
        return Response.json(completion);
      },
    };
    const invoke = createNativeChatReplay(ports);
    assert.equal((await invoke(attempt, request)).choices[0].message.content, 'Hi');
    assert.equal(secrets, 1);
    assert.equal(fetches, 1);
    await assert.rejects(invoke(attempt, request), (error: unknown) => {
      assert.ok(error instanceof DirectProviderFailure);
      assert.equal(error.category, 'other');
      assert.equal(error.responseStarted, false);
      assert.equal(error.possiblyBilled, false);
      assert.equal(error.message, 'Direct provider attempt failed');
      return true;
    });
    assert.equal(secrets, 1);
    assert.equal(fetches, 1);
  });
}

test('initially invalid delegated timeout performs no credential or network work', async () => {
  let calls = 0;
  const invoke = createNativeChatReplay({
    credentialRef: 'fixture-ref',
    timeoutMs: -1,
    resolveSecret: async () => {
      calls++;
      return 'fixture-key';
    },
    fetcher: async () => {
      calls++;
      return Response.json(completion);
    },
  });
  await assert.rejects(
    invoke(attempt, request),
    (error: unknown) =>
      error instanceof DirectProviderFailure &&
      error.category === 'other' &&
      !error.possiblyBilled &&
      !error.responseStarted,
  );
  assert.equal(calls, 0);
});
