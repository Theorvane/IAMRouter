import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatHandler } from '../src/gateway/chat-handler.ts';
import { probabilityTools } from './nonstream-logprobs-fixture.ts';
import {
  sessionFixture,
  sessionPrivacy,
  sessionRequest,
  suppliedSession,
} from './session-identifiers-fixture.ts';
import { resultInput } from './tool-result-cache-control-fixture.ts';

const bases = ['/v1', '/api/v1'];
const ids = [
  undefined,
  '',
  '  CaseSensitive session  ',
  suppliedSession,
  'x'.repeat(256),
  '😀'.repeat(256),
  'a\u0301'.repeat(128),
];
for (const stream of [false, true])
  for (const mode of ['text', 'refusal', 'function'] as const) {
    const controls = { stream, ...(mode === 'function' ? { tools: probabilityTools } : {}) };
    test(`${mode} stream=${stream}: retired exact session inputs remain intact and cannot execute on either base`, async () => {
      for (const base of bases)
        for (const session_id of ids) {
          const f = sessionFixture('openrouter', { stream, mode });
          const fields = { ...controls, ...(session_id === undefined ? {} : { session_id }) };
          const before = structuredClone(fields);
          const r = await f.handler(f.request(base, fields));
          assert.equal(r.status, 503);
          assert.doesNotMatch(await r.text(), /supplied session|CaseSensitive session|\[DONE\]/u);
          assert.deepEqual(fields, before);
          assert.equal(f.counts().secrets, 0);
          assert.deepEqual(f.sent, []);
          assert.deepEqual(f.records, []);
          sessionPrivacy(f);
        }
      const f = sessionFixture('openrouter', { stream, mode });
      await assert.rejects(() =>
        stream
          ? f.stream(mode === 'function', { ...controls, session_id: suppliedSession })
          : f.call({ ...controls, session_id: suppliedSession }),
      );
      assert.equal(f.counts().secrets, 0);
      assert.deepEqual(f.sent, []);
    });
    test(`${mode} stream=${stream}: selected body/header values obey precedence and invalidity`, async () => {
      for (const base of bases)
        for (const [field, header, status] of [
          [{}, 'private header session', 503],
          [{}, '', 503],
          [{}, 'private'.repeat(50), 400],
          [{ session_id: 'private body session' }, 'private header session', 503],
          [{ session_id: '' }, 'private'.repeat(50), 503],
          [{ session_id: null }, 'private valid header', 400],
          [{ session_id: 'x'.repeat(257) }, 'private valid header', 400],
        ] as const) {
          const f = sessionFixture('openrouter', { stream, mode });
          const r = await f.handler(sessionRequest(f, base, { ...controls, ...field }, header));
          assert.equal(r.status, status);
          await r.text();
          assert.equal(f.counts().routes, status === 400 ? 0 : 1);
          assert.equal(f.counts().secrets, 0);
          assert.deepEqual(f.sent, []);
          assert.deepEqual(f.records, []);
          sessionPrivacy(f);
        }
    });
    test(`${mode} stream=${stream}: body and header sessions retain all auth/IAM/limits/persistence gates`, async () => {
      for (const source of ['body', 'header'])
        for (const base of bases)
          for (const [gate, status] of [
            ['auth', 401],
            ['implicit', 403],
            ['model', 403],
            ['provider', 403],
            ['limit', 503],
            ['selection', 503],
            ['audit', 503],
            ['usage', 503],
          ] as const) {
            const f = sessionFixture('openrouter', { stream, mode, gate });
            const r = await f.handler(
              sessionRequest(
                f,
                base,
                { ...controls, ...(source === 'body' ? { session_id: suppliedSession } : {}) },
                source === 'header' ? 'private supplied session' : undefined,
              ),
            );
            assert.equal(r.status, status);
            assert.doesNotMatch(await r.text(), /supplied session|fixture-.*key|\[DONE\]/u);
            assert.equal(f.counts().secrets, 0);
            assert.deepEqual(f.sent, []);
            assert.deepEqual(f.records, []);
            sessionPrivacy(f);
          }
    });
    test(`${mode} stream=${stream}: sessions never supply missing token usage`, async () => {
      const f = sessionFixture('openrouter', { stream, mode, missingUsage: true });
      const r = await f.handler(f.request('/api/v1', { ...controls, session_id: suppliedSession }));
      assert.equal(r.status, 503);
      await r.text();
      assert.equal(f.counts().secrets, 0);
      assert.deepEqual(f.sent, []);
      assert.deepEqual(f.records, []);
      sessionPrivacy(f);
    });
  }
for (const kind of ['openai', 'anthropic', 'google', 'openrouter'] as const)
  for (const stream of [false, true])
    test(`${kind} stream=${stream}: malformed or overlong selected body identifiers reject before routes/credentials`, async () => {
      for (const session_id of [
        null,
        false,
        0,
        [],
        {},
        'x'.repeat(257),
        '😀'.repeat(257),
        'a\u0301'.repeat(129),
      ]) {
        for (const base of bases) {
          const f = sessionFixture(kind, { stream });
          const r = await f.handler(f.request(base, { session_id, stream }));
          assert.equal(r.status, 400);
          assert.deepEqual(f.counts(), { secrets: 0, routes: 0 });
          assert.doesNotMatch(await r.text(), /supplied session|fixture-.*key/u);
        }
        const f = sessionFixture(kind, { stream });
        await assert.rejects(() =>
          stream ? f.stream(false, { session_id }) : f.call({ session_id }),
        );
        assert.equal(f.counts().secrets, 0);
      }
      for (const session_id of [new String('private session'), Symbol('private'), NaN]) {
        const f = sessionFixture(kind, { stream });
        await assert.rejects(() =>
          stream ? f.stream(false, { session_id }) : f.call({ session_id }),
        );
        assert.equal(f.counts().secrets, 0);
      }
    });
for (const kind of ['openai', 'anthropic', 'google'] as const)
  for (const stream of [false, true])
    test(`${kind} stream=${stream}: valid supplied session preferences reject pre-secret without inequivalent mappings`, async () => {
      for (const session_id of ['', suppliedSession]) {
        const f = sessionFixture(kind, { stream });
        await assert.rejects(() =>
          stream ? f.stream(false, { session_id }) : f.call({ session_id }),
        );
        assert.equal(f.counts().secrets, 0);
        assert.equal(f.sent.length, 0);
      }
    });
for (const stream of [false, true]) {
  test(`stream=${stream}: direct session getter is captured once before credential mutation`, async () => {
    let reads = 0;
    const fields = {
      get session_id() {
        reads++;
        return suppliedSession;
      },
    };
    const f = sessionFixture('openrouter', {
      stream,
      mutate: () => assert.fail('retired credential read'),
    });
    await assert.rejects(() => (stream ? f.stream(false, fields) : f.call(fields)));
    assert.equal(reads, 1);
    assert.equal(f.counts().secrets, 0);
    assert.deepEqual(f.sent, []);
    sessionPrivacy(f);
  });
  test(`stream=${stream}: throwing session getter has safe fixed error before secrets`, async () => {
    for (const kind of ['openai', 'anthropic', 'google', 'openrouter'] as const) {
      const f = sessionFixture(kind, { stream });
      const fields = {
        get session_id() {
          throw Error('private supplied session failure');
        },
      };
      await assert.rejects(
        () => (stream ? f.stream(false, fields) : f.call(fields)),
        (e: unknown) => {
          assert.ok(e instanceof Error);
          assert.doesNotMatch(e.message, /private|session failure/u);
          return true;
        },
      );
      assert.equal(f.counts().secrets, 0);
    }
  });
  test(`stream=${stream}: independent attribution/key/metadata/cache/tool history remain exact across repeated sessions`, async () => {
    const f = sessionFixture('openrouter', { stream });
    const fields = {
      ...resultInput,
      stream,
      session_id: suppliedSession,
      user: 'private separate user',
      prompt_cache_key: 'private separate key',
      metadata: { session_id: 'private metadata session' },
    };
    const before = structuredClone(fields);
    for (const base of bases) {
      const r = await f.handler(f.request(base, fields));
      assert.equal(r.status, 503);
      await r.text();
      assert.deepEqual(fields, before);
    }
    assert.equal(f.counts().secrets, 0);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.records, []);
    sessionPrivacy(f);
  });
  test(`stream=${stream}: retired sessions never open a failing provider or create billing records`, async () => {
    const f = sessionFixture('openrouter', { stream, transportFails: true });
    const r = await f.handler(f.request('/api/v1', { session_id: suppliedSession, stream }));
    assert.equal(r.status, 503);
    assert.doesNotMatch(await r.text(), /supplied session|fixture-.*key/u);
    assert.equal(f.counts().secrets, 0);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.records, []);
    sessionPrivacy(f);
  });
}
test('session preference preserves the complete HTTP body size limit', async () => {
  for (const base of bases) {
    const f = sessionFixture('openrouter');
    const r = await f.handler(
      f.request(base, {
        session_id: 'private supplied session',
        messages: [{ role: 'user', content: 'private'.repeat(150000) }],
      }),
    );
    assert.equal(r.status, 400);
    assert.deepEqual(f.counts(), { secrets: 0, routes: 0 });
  }
});
test('retired function stream cancellation cannot create provider work or accounting', {
  timeout: 3000,
}, async () => {
  const f = sessionFixture('openrouter', { stream: true, mode: 'function' }),
    controller = new AbortController();
  const request = f.request('/api/v1', {
    session_id: suppliedSession,
    stream: true,
    tools: probabilityTools,
  });
  const r = await f.handler(new Request(request, { signal: controller.signal }));
  assert.equal(r.status, 503);
  controller.abort();
  await r.body?.cancel();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.counts().secrets, 0);
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.records, []);
  assert.deepEqual(
    f.audits.map((e) => (e as { kind: string }).kind),
    ['delegated-denied'],
  );
  sessionPrivacy(f);
});

for (const kind of ['openai', 'anthropic', 'google'] as const) {
  test(`${kind}: bounded advisory session headers are not native body preferences`, async () => {
    for (const base of bases)
      for (const header of ['', 'private client session', 'é'.repeat(256)]) {
        const f = sessionFixture(kind);
        const r = await f.handler(sessionRequest(f, base, {}, header));
        assert.equal(r.status, 200);
        await r.text();
        assert.equal(f.sent.length, 1);
        assert.equal(Object.hasOwn(f.sent[0] ?? {}, 'session_id'), false);
        assert.equal(f.records[0]?.outcome, 'succeeded');
        assert.equal(f.records[0]?.usage.promptTokens, 2);
        assert.equal(f.records[0]?.usage.completionTokens, 1);
        sessionPrivacy(f);
      }
    for (const base of bases)
      for (const session_id of ['', 'private supplied session']) {
        const f = sessionFixture(kind);
        const r = await f.handler(sessionRequest(f, base, { session_id }, 'x'.repeat(257)));
        assert.equal(r.status, 502);
        assert.doesNotMatch(await r.text(), /private|session_id/u);
        assert.equal(f.counts().secrets, 0);
        assert.equal(f.sent.length, 0);
        assert.equal(f.records.length, 0);
        sessionPrivacy(f);
      }
  });
  test(`${kind}: header-only calls retain denial and persistence gates`, async () => {
    for (const base of bases)
      for (const [gate, status] of [
        ['auth', 401],
        ['implicit', 403],
        ['model', 403],
        ['provider', 403],
        ['limit', 429],
        ['selection', 503],
        ['audit', 503],
        ['usage', 503],
      ] as const) {
        const f = sessionFixture(kind, { gate });
        const r = await f.handler(sessionRequest(f, base, {}, 'private client session'));
        assert.equal(r.status, status);
        assert.doesNotMatch(await r.text(), /private|session_id/u);
        assert.equal(f.counts().secrets, gate === 'audit' || gate === 'usage' ? 1 : 0);
        assert.ok(f.sent.every((body) => !Object.hasOwn(body, 'session_id')));
        sessionPrivacy(f);
      }
    for (const options of [{ transportFails: true }, { missingUsage: true }]) {
      const f = sessionFixture(kind, {
        ...options,
        ...(!options.transportFails
          ? {
              reply: () =>
                Response.json(
                  kind === 'anthropic'
                    ? {
                        id: 'completion',
                        stop_reason: 'end_turn',
                        content: [{ type: 'text', text: 'reply' }],
                      }
                    : kind === 'google'
                      ? {
                          responseId: 'completion',
                          candidates: [
                            { content: { parts: [{ text: 'reply' }] }, finishReason: 'STOP' },
                          ],
                        }
                      : {
                          id: 'completion',
                          created: 42,
                          model: 'upstream-model',
                          choices: [
                            {
                              index: 0,
                              message: { role: 'assistant', content: 'reply' },
                              finish_reason: 'stop',
                            },
                          ],
                        },
                ),
            }
          : {}),
      });
      const r = await f.handler(sessionRequest(f, '/api/v1', {}, 'private client session'));
      assert.equal(r.status, options.transportFails ? 502 : 200);
      await r.text();
      assert.equal(f.records[0]?.outcome, options.transportFails ? 'failed' : 'succeeded');
      assert.equal(f.records[0]?.usage.status, 'missing');
      if (options.transportFails) assert.equal(f.records[0]?.possiblyBilled, true);
      sessionPrivacy(f);
    }
  });
  test(`${kind}: selected malformed session header still rejects before route lookup`, async () => {
    for (const base of bases) {
      const f = sessionFixture(kind);
      const r = await f.handler(sessionRequest(f, base, {}, 'x'.repeat(257)));
      assert.equal(r.status, 400);
      await r.text();
      assert.deepEqual(f.counts(), { routes: 0, secrets: 0 });
      sessionPrivacy(f);
    }
  });
}
for (const kind of ['openai', 'anthropic', 'google', 'openrouter'] as const)
  test(`${kind}: header source is captured before asynchronous route mutation`, async () => {
    const f = sessionFixture(kind);
    const request = sessionRequest(f, '/api/v1', {}, 'private supplied session');
    const handler = createChatHandler({
      ...f.ports,
      resolveRoute: async (alias) => {
        request.headers.set('x-session-id', 'private changed session');
        return f.ports.resolveRoute(alias);
      },
    });
    const response = await handler(request);
    if (kind === 'openrouter') {
      assert.equal(response.status, 503);
      await response.text();
      assert.equal(f.counts().secrets, 0);
      assert.deepEqual(f.sent, []);
      assert.deepEqual(f.records, []);
      sessionPrivacy(f);
      return;
    }
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(f.sent[0]?.session_id, undefined);
    sessionPrivacy(f);
  });
