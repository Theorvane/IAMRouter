import assert from 'node:assert/strict';
import type { ReadableStreamReadResult } from 'node:stream/web';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { allow, fixture } from './helpers/owned-gemini-signed-fixture.ts';

const signature = 'SYNTHETIC_SIGNATURE+/==';
const startBody = () => ({
  model: 'chat',
  max_tokens: 8,
  tools: [{ type: 'function', function: { name: 'weather', parameters: { type: 'object' } } }],
  messages: [{ role: 'user', content: 'SYNTHETIC QUESTION' }],
});
function native(stream: boolean, first: boolean) {
  const value = {
    responseId: 'fixture',
    modelVersion: 'gemini-fixture',
    candidates: [
      {
        index: 0,
        content: {
          role: 'model',
          parts: first
            ? [
                {
                  functionCall: { id: 'prior', name: 'weather', args: {} },
                  thoughtSignature: signature,
                },
              ]
            : [{ text: 'SYNTHETIC ANSWER' }],
        },
        finishReason: 'STOP',
      },
    ],
    usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 },
  };
  return stream
    ? new Response(`data: ${JSON.stringify(value)}\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      })
    : Response.json(value);
}
for (const base of ['/v1', '/api/v1'])
  for (const stream of [false, true]) {
    test(`owned Gemini authentication and exact capability barriers ${base} stream=${stream}`, async () => {
      const f = await fixture({ functions: true, stream });
      try {
        install(f, stream);
        const body = { ...startBody(), messages: history(), ...(stream ? { stream: true } : {}) };
        assert.equal(
          (await f.call(`${base}/chat/completions`, body, undefined, 'invalid-synthetic-token'))
            .status,
          401,
        );
        for (const capability of [
          'nonstream-text-v1',
          'text-stream-v1',
          stream ? 'nonstream-function-v1' : 'function-stream-v1',
        ]) {
          f.updateApproval((approval) => {
            for (const entry of approval.entries as Record<string, unknown>[])
              entry.capability = capability;
          });
          assert.equal((await f.call(`${base}/chat/completions`, body)).status, 400);
        }
        assert.equal(f.contacts.length, 0);
        assert.equal(f.secrets.length, 0);
        assert.equal(
          (await f.db.query('SELECT request_id FROM routing_reservations')).rows.length,
          0,
        );
      } finally {
        await f.close();
      }
    });
  }
for (const base of ['/v1', '/api/v1']) {
  test(`owned Gemini fresh Deny on signed continuation ${base}`, async () => {
    const f = await fixture({ functions: true });
    try {
      install(f, false);
      assert.equal((await f.call(`${base}/chat/completions`, startBody())).status, 200);
      await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
        JSON.stringify([
          ...allow,
          { effect: 'Deny', actions: ['llm:*'], resources: ['model:chat'] },
        ]),
      ]);
      const response = await f.call(`${base}/chat/completions`, {
        ...startBody(),
        messages: history(),
      });
      assert.notEqual(response.status, 200);
      assert.equal(f.contacts.length, 1);
      assert.equal(f.secrets.length, 1);
    } finally {
      await f.close();
    }
  });
  for (const action of ['handoff', 'completed'])
    test(`owned Gemini signed stream mandatory ${base} ${action}`, async () => {
      const f = await fixture({ functions: true, stream: true });
      try {
        install(f, true);
        f.failAudit(undefined, action);
        const response = await f.call(`${base}/chat/completions`, {
          ...startBody(),
          stream: true,
          stream_options: { include_usage: true },
        });
        const wire = await response.text();
        assert.match(wire, /error/);
        assert.doesNotMatch(wire, /\[DONE\]|prompt_tokens/);
        assert.equal(f.contacts.length, 1);
      } finally {
        await f.close();
      }
    });
  test(`owned Gemini signed stream cancellation ${base}`, { timeout: 60000 }, async (context) => {
    const f = await fixture({ functions: true, stream: true });
    try {
      // Migration/setup has its own outer budget; bound the actual operation separately.
      await context.test(
        'cancel delivered signed call and persist uncertainty',
        { timeout: 15000 },
        async () => {
          let cancelled = false;
          f.setFetcher(async (url, init) => {
            f.contacts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
            const event = {
              responseId: 'fixture',
              modelVersion: 'gemini-fixture',
              candidates: [
                {
                  index: 0,
                  content: {
                    role: 'model',
                    parts: [
                      {
                        functionCall: { id: 'prior', name: 'weather', args: {} },
                        thoughtSignature: signature,
                      },
                    ],
                  },
                },
              ],
            };
            return new Response(
              new ReadableStream({
                start(c) {
                  c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          });
          const cancellation = new AbortController();
          const response = await f.call(
            `${base}/chat/completions`,
            { ...startBody(), stream: true },
            cancellation.signal,
          );
          const reader = response.body?.getReader();
          assert.ok(reader);
          const decoder = new TextDecoder();
          let pending = '';
          type CallDelta = { function?: { name?: string }; extra_content?: unknown };
          let signedCall: CallDelta | undefined;
          // HTTP reads may split or coalesce SSE frames, including the initial role frame.
          // The enclosing operation deadline also bounds waiting for the signed call.
          while (!signedCall) {
            const chunk: ReadableStreamReadResult<Uint8Array> = await reader.read();
            assert.equal(chunk.done, false, 'stream ended before the signed tool call');
            pending += decoder.decode(chunk.value, { stream: true });
            for (;;) {
              const boundary = /\r?\n\r?\n/u.exec(pending);
              if (!boundary) break;
              const frame = pending.slice(0, boundary.index);
              pending = pending.slice(boundary.index + boundary[0].length);
              const data = frame
                .split(/\r?\n/u)
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trimStart())
                .join('\n');
              if (!data) continue;
              assert.notEqual(data, '[DONE]', 'stream completed before cancellation');
              const event = JSON.parse(data) as {
                choices?: { delta?: { tool_calls?: CallDelta[] } }[];
              };
              signedCall ??= event.choices
                ?.flatMap((choice) => choice.delta?.tool_calls ?? [])
                .find(
                  (call) => call.function?.name === 'weather' && call.extra_content !== undefined,
                );
            }
          }
          assert.deepEqual(signedCall.extra_content, {
            google: { thought_signature: signature },
          });
          cancellation.abort();
          await reader.cancel().catch(() => {});
          for (
            let i = 0;
            i < 100 && !(await f.db.query('SELECT record FROM usage_records')).rows.length;
            i++
          )
            await delay(10);
          const rows = (await f.db.query('SELECT record FROM usage_records')).rows as {
            record: {
              requestId: string;
              attemptId: string;
              outcome: string;
              possiblyBilled: boolean;
              usage: unknown;
            };
          }[];
          assert.equal(rows.length, 1);
          assert.equal(rows[0]?.record.requestId, 'request-1');
          assert.equal(rows[0]?.record.attemptId, 'request-1/managed/1');
          assert.equal(rows[0]?.record.outcome, 'unknown');
          assert.equal(rows[0]?.record.possiblyBilled, true);
          assert.deepEqual(rows[0]?.record.usage, {
            status: 'missing',
            promptTokens: null,
            completionTokens: null,
            totalTokens: null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
          });
          for (
            let i = 0;
            i < 100 &&
            (
              await f.db.query(
                'SELECT request_id FROM routing_reservations WHERE owner_token IS NOT NULL',
              )
            ).rows.length;
            i++
          )
            await delay(10);
          await assertLifecycle(f, ['request-1']);
          assert.equal(f.contacts.length, 1);
          assert.equal(cancelled, true);
        },
      );
    } finally {
      await f.close();
    }
  });
}
async function assertLifecycle(f: Awaited<ReturnType<typeof fixture>>, requestIds: string[]) {
  assert.deepEqual(
    (
      await f.db.query(
        'SELECT request_id,owner_token FROM routing_reservations ORDER BY request_id',
      )
    ).rows,
    requestIds.map((request_id) => ({ request_id, owner_token: null })),
  );
  // Reported tokens are not billing evidence: retain the contacted liability,
  // close execution authority and release only each untouched fallback candidate.
  assert.deepEqual(
    (
      await f.db.query(
        'SELECT request_id,candidate_id,attempt_id,handed_off,allow_fallback,liability::text,debit::text FROM routing_reservation_attempts ORDER BY request_id,candidate_id',
      )
    ).rows,
    requestIds.flatMap((request_id) => [
      {
        request_id,
        candidate_id: 'direct-slot',
        attempt_id: `${request_id}/managed/1`,
        handed_off: true,
        allow_fallback: false,
        liability: '2',
        debit: null,
      },
      {
        request_id,
        candidate_id: 'router-slot',
        attempt_id: null,
        handed_off: false,
        allow_fallback: false,
        liability: '3',
        debit: '0',
      },
    ]),
  );
  assert.deepEqual(
    (
      await f.db.query(
        "SELECT request_id,details->>'action' AS action,details->>'attemptId' AS attempt_id FROM gateway_audit_events WHERE kind='reservation' ORDER BY event_id",
      )
    ).rows,
    requestIds.flatMap((request_id) => [
      { request_id, action: 'admitted', attempt_id: null },
      { request_id, action: 'intent', attempt_id: `${request_id}/managed/1` },
      { request_id, action: 'handoff', attempt_id: `${request_id}/managed/1` },
      { request_id, action: 'completed', attempt_id: null },
    ]),
  );
}
function install(f: Awaited<ReturnType<typeof fixture>>, stream: boolean) {
  f.setFetcher(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    f.contacts.push({ url: String(url), body });
    assert.match(String(url), /^https:\/\/generativelanguage.googleapis.com\//);
    assert.equal(init?.signal?.aborted, false);
    const first = body.contents.length === 1;
    if (!first) assert.equal(body.contents[1].parts[0].thoughtSignature, signature);
    return native(stream, first);
  });
}
const history = (signatureValue = signature) => [
  ...startBody().messages,
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'prior',
        type: 'function',
        function: { name: 'weather', arguments: '{}' },
        extra_content: { google: { thought_signature: signatureValue } },
      },
    ],
  },
  { role: 'tool', tool_call_id: 'prior', content: 'SYNTHETIC RESULT' },
];
for (const base of ['/v1', '/api/v1'])
  for (const stream of [false, true]) {
    test(`owned Gemini exact signed Gemini round trip ${base} stream=${stream}`, async () => {
      const f = await fixture({ functions: true, stream });
      try {
        install(f, stream);
        const options = stream ? { stream: true, stream_options: { include_usage: true } } : {};
        const first = await f.call(`${base}/chat/completions`, { ...startBody(), ...options });
        assert.equal(first.status, 200);
        const wire = await first.text();
        const calls = stream
          ? wire
              .split('\n')
              .filter((line) => line.startsWith('data: {'))
              .flatMap((line) =>
                JSON.parse(line.slice(6)).choices.flatMap(
                  (choice: { delta: { tool_calls?: { extra_content?: unknown }[] } }) =>
                    choice.delta.tool_calls ?? [],
                ),
              )
          : JSON.parse(wire).choices[0].message.tool_calls;
        const signedCalls = calls.filter(
          (call: { extra_content?: unknown }) => call.extra_content !== undefined,
        );
        assert.equal(signedCalls.length, 1);
        assert.deepEqual(signedCalls[0].extra_content, {
          google: { thought_signature: signature },
        });
        if (stream) assert.ok(wire.includes('[DONE]'));
        const next = await f.call(`${base}/chat/completions`, {
          ...startBody(),
          ...options,
          messages: history(signedCalls[0].extra_content.google.thought_signature),
        });
        assert.equal(next.status, 200);
        const result = await next.text();
        assert.match(result, /SYNTHETIC ANSWER/);
        if (stream) assert.match(result, /\[DONE\]/);
        assert.equal(f.contacts.length, 2);
        assert.deepEqual(f.secrets, ['secret:direct', 'secret:direct']);
        const usage = (await f.db.query('SELECT record FROM usage_records ORDER BY request_id'))
          .rows;
        assert.deepEqual(
          (
            await f.db.query(
              "SELECT request_id,attempt_id,record->>'requestId' AS record_request_id,record->>'attemptId' AS record_attempt_id,record->>'outcome' AS outcome,record->>'selectedCandidateId' AS candidate_id,record->'usage' AS usage,record->'upstreamBilledCost' AS billed FROM usage_records ORDER BY request_id",
            )
          ).rows,
          ['request-1', 'request-2'].map((request_id) => ({
            request_id,
            attempt_id: `${request_id}/managed/1`,
            record_request_id: request_id,
            record_attempt_id: `${request_id}/managed/1`,
            outcome: 'succeeded',
            candidate_id: 'direct-slot',
            usage: {
              status: 'reported',
              promptTokens: 2,
              completionTokens: 3,
              totalTokens: 5,
              cacheReadTokens: null,
              cacheWriteTokens: null,
            },
            billed: null,
          })),
        );
        await assertLifecycle(f, ['request-1', 'request-2']);
        const audit = JSON.stringify({
          audit: (await f.db.query('SELECT * FROM gateway_audit_events')).rows,
          usage,
        });
        for (const privateValue of [
          signature,
          'SYNTHETIC QUESTION',
          'SYNTHETIC RESULT',
          'SYNTHETIC ANSWER',
          'PRIVATE PROVIDER SECRET',
        ])
          assert.ok(!audit.includes(privateValue));
      } finally {
        await f.close();
      }
    });
  }
for (const base of ['/v1', '/api/v1'])
  for (const gate of [
    'model-deny',
    'provider-deny',
    'default-deny',
    'expiry',
    'quota',
    'audit',
    'usage',
    'malformed',
  ]) {
    test(`owned Gemini signed history barrier ${base} ${gate}`, async () => {
      const f = await fixture({ functions: true });
      try {
        install(f, false);
        if (gate === 'model-deny' || gate === 'provider-deny' || gate === 'default-deny')
          await f.client.query('UPDATE iam_policies SET statements=$1::jsonb', [
            JSON.stringify(
              gate === 'default-deny'
                ? []
                : [
                    ...allow,
                    {
                      effect: 'Deny',
                      actions: ['llm:*'],
                      resources:
                        gate === 'model-deny'
                          ? ['model:chat']
                          : ['provider:direct', 'provider:router', 'provider:final-openai'],
                    },
                  ],
            ),
          ]);
        if (gate === 'expiry') f.setNow(10001);
        if (gate === 'quota') await f.db.exec('UPDATE reservation_principals SET request_limit=0');
        if (gate === 'audit') f.failAudit('reservation');
        if (gate === 'usage') f.failAudit('usage');
        const messages = history(gate === 'malformed' ? '' : signature);
        const response = await f.call(`${base}/chat/completions`, { ...startBody(), messages });
        const wire = await response.text();
        const expectedStatus =
          gate === 'malformed'
            ? 400
            : gate === 'quota'
              ? 429
              : ['model-deny', 'provider-deny', 'default-deny'].includes(gate)
                ? 403
                : 503;
        assert.equal(response.status, expectedStatus);
        assert.ok(!wire.includes(signature));
        assert.equal(f.contacts.length, gate === 'usage' ? 1 : 0, 'no uncertain replay');
        assert.equal(f.secrets.length, gate === 'usage' ? 1 : 0);
      } finally {
        await f.close();
      }
    });
  }
