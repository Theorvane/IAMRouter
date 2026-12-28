import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createJevStrategy, selectJevShortlist } from '../src/routing/owned-strategy.ts';
import {
  createSanhouseTransport,
  createValidatedJevTransport,
  DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES,
  decodeSanhouseResearchChoice,
  executeJevConnectionTest,
  MAX_JEV_WIRE_STATE_CHARS,
  serializeJevDecisionWireBody,
  validateSanhouseEndpoint,
} from '../src/routing/sanhouse-choice.ts';

// Infra's historical, nonidentifying observation; this is a consumer contract, not server OpenAPI.
const observed = {
  model: 'dhtocks/malkuth-2b',
  revision: '37ae1672eebcf9ee5417418bd0be49f2e53d9087',
  index: 0,
  choice: 'a',
  probabilities: [0.9977489113807678, 0.002251051366329193],
  inference_ms: 85.34099599637557,
  server_ms: 86.99600599356927,
  queue_ms: 0.0007320049917325377,
  input_tokens: [32],
  state_tokens: 11,
  temperature: 1.1755479062836087,
  truncated: false,
  gpu_allocated_bytes: 3784908800,
  gpu_reserved_bytes: 4116709376,
  license: 'CC-BY-NC-4.0',
  commercial_use_authorized: false,
  action_authorization: false,
  probabilities_calibrated: false,
};
const candidates = ['a', 'b'].map((id) => ({
  id,
  priority: 1,
  providerId: 'openai',
  upstreamModelId: 'gpt',
}));
test('disabled and production-gated composed transport never resolves credentials or calls HTTP', async () => {
  let secrets = 0;
  let network = 0;
  const fetchDecision = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => {
      secrets++;
      return 'fixture-key';
    },
    fetcher: async () => {
      network++;
      return new Response('{}');
    },
  });
  for (const config of [
    {},
    { enabled: false, environment: 'research' as const },
    { enabled: true, environment: 'production' as const },
  ]) {
    assert.equal(
      await createJevStrategy({ ...config, fetchDecision }).select(candidates),
      undefined,
    );
  }
  assert.equal(secrets, 0);
  assert.equal(network, 0);
});
test('observed Sanhouse response is decoded only with consistent index choice and probabilities', () => {
  assert.equal(decodeSanhouseResearchChoice(observed, ['a', 'b']), 'a');
  for (const patch of [
    { index: 1 },
    { index: -1 },
    { index: 0.5 },
    { choice: 'forbidden' },
    { probabilities: [1] },
    { probabilities: [NaN, 0] },
    { probabilities: [1.1, -0.1] },
    { probabilities: [0.5, 0.5] },
    { probabilities: [0.9, 0.9] },
    { truncated: true },
    { commercial_use_authorized: true },
    { probabilities_calibrated: true },
    { action_authorization: true },
    { license: 'unknown' },
  ])
    assert.equal(decodeSanhouseResearchChoice({ ...observed, ...patch }, ['a', 'b']), undefined);
  assert.equal(decodeSanhouseResearchChoice({ response: observed }, ['a', 'b']), undefined);
});
test('Jev default shares no prompt and explicit research decoder can select an eligible ID', async () => {
  let calls = 0;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    promptText: 'private',
    decode: decodeSanhouseResearchChoice,
    fetchDecision: async (request) => {
      calls++;
      assert.deepEqual(Object.keys(request).sort(), ['instruction', 'options', 'state']);
      assert.equal(JSON.stringify(request).includes('private'), false);
      assert.deepEqual(request.options, ['a', 'b']);
      return observed;
    },
  });
  assert.deepEqual(await strategy.select(candidates), { candidateId: 'a' });
  assert.equal(calls, 1);
  const shared = createJevStrategy({
    enabled: true,
    environment: 'research',
    sharePrompt: true,
    promptText: 'explicit',
    fetchDecision: async (request) => {
      assert.equal(request.state.prompt, 'explicit');
      return observed;
    },
    decode: decodeSanhouseResearchChoice,
  });
  assert.deepEqual(await shared.select(candidates), { candidateId: 'a' });
});
test('Jev malformed failure uncertainty and noncooperative timeout produce deterministic fallback signal', async () => {
  for (const fetchDecision of [
    async () => null,
    async () => {
      throw new Error('secret');
    },
    async () => ({ ...observed, probabilities: [0.51, 0.49] }),
  ]) {
    assert.equal(
      await createJevStrategy({
        enabled: true,
        environment: 'research',
        fetchDecision,
        decode: decodeSanhouseResearchChoice,
      }).select(candidates),
      undefined,
    );
  }
  let signal: AbortSignal | undefined;
  assert.equal(
    await createJevStrategy({
      enabled: true,
      environment: 'research',
      timeoutMs: 5,
      fetchDecision: async (_request, current) => {
        signal = current;
        return new Promise(() => {});
      },
    }).select(candidates),
    undefined,
  );
  assert.equal(signal?.aborted, true);
});
test('Sanhouse transport fixes endpoint rejects redirects and sanitizes failed responses', async () => {
  let calls = 0;
  const transport = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async (ref) => {
      assert.equal(ref, 'secret/jev');
      return 'fixture-key';
    },
    fetcher: async (url, init) => {
      calls++;
      assert.equal(url, 'https://jev.sanhouse.kr/v1/decisions');
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-key');
      return new Response(JSON.stringify(observed));
    },
  });
  const request = { state: { candidates }, instruction: 'Choose', options: ['a', 'b'] };
  assert.deepEqual(await transport(request, new AbortController().signal), observed);
  assert.equal(calls, 1);
  const failure = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => undefined,
    fetcher: async () => {
      throw new Error('unexpected');
    },
  });
  await assert.rejects(failure(request, new AbortController().signal), {
    message: 'Jev decision unavailable',
  });
});

test('Sanhouse endpoint validator rejects non-HTTPS, credentials, query, fragment, and foreign hosts', () => {
  assert.equal(
    validateSanhouseEndpoint('https://jev.sanhouse.kr/v1/decisions'),
    'https://jev.sanhouse.kr/v1/decisions',
  );
  for (const bad of [
    'http://jev.sanhouse.kr/v1/decisions',
    'https://user:pass@jev.sanhouse.kr/v1/decisions',
    'https://@jev.sanhouse.kr/v1/decisions',
    'https://jev.sanhouse.kr:443/v1/decisions',
    'https://jev.sanhouse.kr/v1/../v1/decisions',
    'https://jev.sanhouse.kr/v1/decisions?foo=1',
    'https://jev.sanhouse.kr/v1/decisions#frag',
    'https://evil.example/v1/decisions',
    'not-a-url',
  ]) {
    assert.throws(() => validateSanhouseEndpoint(bad));
  }
});

test('Sanhouse transport enforces bounded 64 KiB response size cap before parsing JSON', async () => {
  const chunk = new TextEncoder().encode(
    'a'.repeat(Math.ceil(DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES * 0.6)),
  );
  let pulls = 0;
  let cancelled = false;
  const transport = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => 'fixture-key',
    fetcher: async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls++;
          controller.enqueue(chunk);
          if (pulls >= 5) controller.close();
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const request = { state: { candidates }, instruction: 'Choose', options: ['a', 'b'] };
  await assert.rejects(transport(request, new AbortController().signal), {
    message: 'Jev decision unavailable',
  });
  assert.equal(cancelled, true);
  assert.equal(pulls < 5, true);
});

test('decodeSanhouseResearchChoice supports configurable concentration and margin thresholds', () => {
  const moderate = { ...observed, probabilities: [0.62, 0.38] };
  assert.equal(decodeSanhouseResearchChoice(moderate, ['a', 'b']), undefined);
  assert.equal(
    decodeSanhouseResearchChoice(moderate, ['a', 'b'], { minProbability: 0.6, minMargin: 0.2 }),
    'a',
  );
  assert.equal(
    decodeSanhouseResearchChoice(moderate, ['a', 'b'], { minProbability: 0.6, minMargin: 0.3 }),
    undefined,
  );
  assert.equal(
    decodeSanhouseResearchChoice(moderate, ['a', 'b'], { minProbability: -0.1, minMargin: 0.2 }),
    undefined,
  );
});

test('createJevStrategy short-circuits single candidate and tool-continuation turns with zero network or secret calls', async () => {
  let secrets = 0;
  let calls = 0;
  const fetchDecision = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => {
      secrets++;
      return 'fixture-key';
    },
    fetcher: async () => {
      calls++;
      return new Response(JSON.stringify(observed));
    },
  });
  const single = createJevStrategy({
    enabled: true,
    environment: 'research',
    fetchDecision,
    decode: decodeSanhouseResearchChoice,
  });
  const firstCandidate = candidates[0];
  assert.ok(firstCandidate);
  assert.equal(await single.select([firstCandidate]), undefined);
  assert.equal(secrets, 0);
  assert.equal(calls, 0);

  const continuation = createJevStrategy({
    enabled: true,
    environment: 'research',
    requestState: {
      signals: {
        hasTools: true,
        hasImage: false,
        messageCount: 3,
        estimatedContextTokens: 50,
        isToolContinuation: true,
      },
    },
    fetchDecision,
    decode: decodeSanhouseResearchChoice,
  });
  assert.equal(await continuation.select(candidates), undefined);
  assert.equal(secrets, 0);
  assert.equal(calls, 0);
});

test('createJevStrategy forwards candidate descriptions and sanitized requestState into Jev state', async () => {
  let seen: unknown;
  const [first, second] = candidates;
  assert.ok(first && second);
  const described = [
    { ...first, description: 'Fast cheap model for simple edits.' },
    { ...second, description: 'Strong reasoning model for debugging.' },
  ];
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    sharePrompt: true,
    requestState: {
      signals: {
        hasTools: true,
        hasImage: false,
        messageCount: 2,
        estimatedContextTokens: 120,
        isToolContinuation: false,
        requestedMaxOutput: 1024,
      },
      messages: [{ role: 'user', text: 'Debug a race condition' }],
    },
    fetchDecision: async (request) => {
      seen = request;
      return observed;
    },
    decode: decodeSanhouseResearchChoice,
  });
  assert.deepEqual(await strategy.select(described), { candidateId: 'a' });
  assert.deepEqual((seen as { state: { candidates: unknown } }).state.candidates, described);
  assert.deepEqual((seen as { state: { messages: unknown } }).state.messages, [
    { role: 'user', text: 'Debug a race condition' },
  ]);
  assert.deepEqual((seen as { state: { signals: unknown } }).state.signals, {
    hasTools: true,
    hasImage: false,
    messageCount: 2,
    estimatedContextTokens: 120,
    isToolContinuation: false,
    requestedMaxOutput: 1024,
  });
});

test('Sanhouse transport skips resolveSecret when pre-aborted, cancels stalled mid-body streams on abort, and cancels on invalid UTF-8', async () => {
  const request = { state: { candidates }, instruction: 'Choose', options: ['a', 'b'] };

  // 1. Pre-aborted signal must not call resolveSecret or fetcher
  let secrets = 0;
  let fetches = 0;
  const preAborted = new AbortController();
  preAborted.abort();
  const preAbortTransport = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => {
      secrets++;
      return 'fixture-key';
    },
    fetcher: async () => {
      fetches++;
      return new Response(JSON.stringify(observed));
    },
  });
  await assert.rejects(preAbortTransport(request, preAborted.signal), {
    message: 'Jev decision unavailable',
  });
  assert.equal(secrets, 0);
  assert.equal(fetches, 0);

  // 2. Stalled mid-body stream must cancel immediately when signal aborts
  let stallCancelled = false;
  const stallController = new AbortController();
  const stallTransport = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => 'fixture-key',
    fetcher: async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"partial":'));
        },
        cancel() {
          stallCancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  setTimeout(() => stallController.abort(), 15);
  await assert.rejects(stallTransport(request, stallController.signal), {
    message: 'Jev decision unavailable',
  });
  assert.equal(stallCancelled, true);

  // 3. Invalid UTF-8 mid-stream must cancel remaining stream before releasing lock
  let utf8Cancelled = false;
  let utf8Pulls = 0;
  const utf8Transport = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => 'fixture-key',
    fetcher: async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          utf8Pulls++;
          if (utf8Pulls === 1) {
            controller.enqueue(new Uint8Array([0xff, 0xfe, 0xfd]));
          } else {
            controller.enqueue(new TextEncoder().encode('more'));
          }
        },
        cancel() {
          utf8Cancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  await assert.rejects(utf8Transport(request, new AbortController().signal), {
    message: 'Jev decision unavailable',
  });
  assert.equal(utf8Cancelled, true);
});

test('decodeSanhouseResearchChoice conservatively fails closed at IEEE-754 margin boundary [0.6, 0.4] with minMargin 0.2', () => {
  assert.equal(
    decodeSanhouseResearchChoice({ ...observed, probabilities: [0.6, 0.4] }, ['a', 'b'], {
      minProbability: 0.6,
      minMargin: 0.2,
    }),
    undefined,
  );
  assert.equal(
    decodeSanhouseResearchChoice({ ...observed, probabilities: [0.61, 0.39] }, ['a', 'b'], {
      minProbability: 0.6,
      minMargin: 0.2,
    }),
    'a',
  );
});

test('createJevStrategy bounds legacy promptText length and evaluates resolveRequestState lazily only when active', async () => {
  let resolved = 0;
  const lazyDisabled = createJevStrategy({
    enabled: false,
    environment: 'research',
    resolveRequestState: () => {
      resolved++;
      return {
        signals: {
          hasTools: false,
          hasImage: false,
          messageCount: 1,
          estimatedContextTokens: 1,
          isToolContinuation: false,
        },
      };
    },
    fetchDecision: async () => observed,
    decode: decodeSanhouseResearchChoice,
  });
  assert.equal(await lazyDisabled.select(candidates), undefined);
  assert.equal(resolved, 0);

  let legacyCalls = 0;
  const boundedLegacy = createJevStrategy({
    enabled: true,
    environment: 'research',
    sharePrompt: true,
    promptText: 'x'.repeat(20_000),
    fetchDecision: async () => {
      legacyCalls++;
      return observed;
    },
    decode: decodeSanhouseResearchChoice,
  });
  const legacyResult = await boundedLegacy.selectDetailed?.(candidates);
  assert.equal(legacyResult?.candidateId, undefined);
  assert.equal(legacyResult?.jevDecision?.outcome, 'error');
  assert.equal(legacyResult?.jevDecision?.fallbackReason, 'state-limit');
  assert.equal(legacyCalls, 0);
});

test('Sanhouse and validated Jev transports serialize state as bounded JSON string with exact 3 keys when model is blank (#1192)', async () => {
  const strictSanhouseBodies: Record<string, unknown>[] = [];
  const strictSanhouseFetcher: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    strictSanhouseBodies.push(body);
    const keys = Object.keys(body).sort();
    // Mirror live https://jev.sanhouse.kr/v1/decisions validation: exact 3 keys + string state
    if (
      keys.length !== 3 ||
      keys[0] !== 'instruction' ||
      keys[1] !== 'options' ||
      keys[2] !== 'state' ||
      typeof body.state !== 'string' ||
      body.state.length === 0 ||
      typeof body.instruction !== 'string' ||
      !Array.isArray(body.options)
    ) {
      return new Response(
        JSON.stringify({ detail: 'exactly bounded state, instruction, distinct options required' }),
        { status: 422, headers: { 'content-type': 'application/json' } },
      );
    }
    const opts = body.options as string[];
    return new Response(
      JSON.stringify({
        ...observed,
        model: 'dhtocks/malkuth-2b',
        index: 0,
        choice: opts[0],
        probabilities: [0.95, 0.05],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  // 1. createSanhouseTransport
  const sanhouseTransport = createSanhouseTransport({
    credentialRef: 'secret/jev',
    resolveSecret: async () => 'fixture-key',
    fetcher: strictSanhouseFetcher,
  });
  const sanhouseRes = (await sanhouseTransport(
    { state: { candidates }, instruction: 'Choose', options: ['a', 'b'] },
    new AbortController().signal,
  )) as { choice: string };
  assert.equal(sanhouseRes.choice, 'a');
  assert.equal(typeof strictSanhouseBodies[0]?.state, 'string');
  assert.deepEqual(Object.keys(strictSanhouseBodies[0] ?? {}).sort(), [
    'instruction',
    'options',
    'state',
  ]);
  assert.deepEqual(
    (JSON.parse(String(strictSanhouseBodies[0]?.state)) as { candidates: unknown[] }).candidates
      .length,
    2,
  );

  // 2. createValidatedJevTransport with blank model
  const validatedTransport = createValidatedJevTransport({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    resolveSecret: async () => 'fixture-key',
    fetcher: strictSanhouseFetcher,
  });
  const validatedRes = (await validatedTransport(
    { state: { candidates }, instruction: 'Choose', options: ['a', 'b'] },
    new AbortController().signal,
  )) as { choice: string };
  assert.equal(validatedRes.choice, 'a');
  assert.equal(typeof strictSanhouseBodies[1]?.state, 'string');
  assert.deepEqual(Object.keys(strictSanhouseBodies[1] ?? {}).sort(), [
    'instruction',
    'options',
    'state',
  ]);

  // 3. executeJevConnectionTest with blank model returns ok: true + upstream response.model in modelUsed
  const testRes = await executeJevConnectionTest({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    token: 'fixture-key',
    model: '   ',
    timeoutMs: 2000,
    fetcher: strictSanhouseFetcher,
  });
  assert.equal(testRes.ok, true);
  assert.equal(testRes.status, 200);
  assert.equal(testRes.modelUsed, 'dhtocks/malkuth-2b');
  assert.equal(testRes.error, null);
  assert.equal(typeof strictSanhouseBodies[2]?.state, 'string');
  assert.deepEqual(Object.keys(strictSanhouseBodies[2] ?? {}).sort(), [
    'instruction',
    'options',
    'state',
  ]);

  // 4. Explicit model override sends top-level model alongside stringified state (for custom Jev servers)
  const customBodies: Record<string, unknown>[] = [];
  const customRes = await executeJevConnectionTest({
    endpointUrl: 'https://jev.custom.example/v1/decisions',
    token: 'fixture-key',
    model: 'custom/jev-override-v1',
    timeoutMs: 2000,
    fetcher: async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      customBodies.push(body);
      return new Response(
        JSON.stringify({
          ...observed,
          model: String(body.model),
          index: 0,
          choice: 'probe-fast',
          probabilities: [0.95, 0.05],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  assert.equal(customRes.ok, true);
  assert.equal(customRes.modelUsed, 'custom/jev-override-v1');
  assert.equal(typeof customBodies[0]?.state, 'string');
  assert.deepEqual(Object.keys(customBodies[0] ?? {}).sort(), [
    'instruction',
    'model',
    'options',
    'state',
  ]);
  assert.equal(customBodies[0]?.model, 'custom/jev-override-v1');

  // 5. Explicit model override against a strict 3-key endpoint honestly surfaces HTTP 422
  const strictWithModel = await executeJevConnectionTest({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    token: 'fixture-key',
    model: 'custom/jev-override-v1',
    timeoutMs: 2000,
    fetcher: strictSanhouseFetcher,
  });
  assert.equal(strictWithModel.ok, false);
  assert.equal(strictWithModel.status, 422);
  assert.equal(strictWithModel.error, 'upstream_http_422');

  // 6. Direct serializer preserves already-stringified state without double-encoding and bounds oversized state safely
  const preSerialized = JSON.parse(
    serializeJevDecisionWireBody({
      state: 'already-serialized-state',
      instruction: 'Choose',
      options: ['a', 'b'],
      model: undefined,
    }),
  ) as Record<string, unknown>;
  assert.equal(preSerialized.state, 'already-serialized-state');
  assert.deepEqual(Object.keys(preSerialized).sort(), ['instruction', 'options', 'state']);

  const oversized = JSON.parse(
    serializeJevDecisionWireBody({
      state: `${'x'.repeat(MAX_JEV_WIRE_STATE_CHARS - 1)}😀tail`,
      instruction: 'Choose',
      options: ['a', 'b'],
    }),
  ) as { state: string };
  assert.equal(oversized.state.length, MAX_JEV_WIRE_STATE_CHARS - 1);
});

test('THE-263: Jev deterministically shortlists >255 and large-state pools preserving explicit priority, stable IDs, prompt-sharing consent, and bounded shortlist metadata', async () => {
  const [baseFirst, baseSecond] = candidates;
  assert.ok(baseFirst && baseSecond);
  const seenRequests: { options: readonly string[]; wireState: string }[] = [];
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    decode: (_body, options) => options.at(-1),
    fetchDecision: async (request) => {
      const wire = JSON.parse(serializeJevDecisionWireBody(request)) as { state: string };
      seenRequests.push({ options: request.options, wireState: wire.state });
      return {};
    },
  });

  // 1. 2,124 / 2,218 candidate catalogue preserving strict explicit priority + stable ASCII ID order
  const accounts = Array.from({ length: 20 }, (_, idx) =>
    idx === 0
      ? 'freellmapi-10-nvidia'
      : idx === 1
        ? 'freellmapi-14-routeway'
        : `freellmapi-${String(idx + 20).padStart(2, '0')}-acct`,
  );
  const catalogue = Array.from({ length: 2124 }, (_, i) => {
    const providerId =
      i < 27
        ? (accounts[0] ?? 'freellmapi-10-nvidia')
        : i < 193
          ? (accounts[1] ?? 'freellmapi-14-routeway')
          : (accounts[2 + ((i - 193) % (accounts.length - 2))] ?? 'freellmapi-22-acct');
    const upstreamModelId =
      i === 0 ? 'bigcode/starcoder2-15b' : `org/model-${String(i).padStart(4, '0')}`;
    return {
      id: `model/${providerId}/${upstreamModelId}`,
      priority: i,
      providerId,
      upstreamModelId,
    };
  });

  const forward = await strategy.selectDetailed?.(catalogue);
  const reversed = await strategy.selectDetailed?.([...catalogue].reverse());
  assert.ok(forward?.candidateId);
  assert.equal(forward?.candidateId, reversed?.candidateId, 'shortlist must be order-independent');
  assert.equal(seenRequests.length, 2);
  assert.deepEqual(seenRequests[0]?.options, seenRequests[1]?.options);
  const count = seenRequests[0]?.options.length ?? 0;
  assert.ok(count >= 2 && count <= 8);
  assert.ok(
    seenRequests[0]?.options.every((opt) => opt.length > 0 && opt.length <= 160),
    'shortlisted options must be nonempty and <= 160 chars',
  );
  assert.ok((seenRequests[0]?.wireState.length ?? Infinity) <= MAX_JEV_WIRE_STATE_CHARS);
  // Strict explicit-priority prefix: exact first `count` candidates by administratorOrder (no priority inversion!)
  assert.deepEqual(
    seenRequests[0]?.options,
    catalogue.slice(0, count).map((c) => c.id),
  );
  assert.deepEqual(forward?.jevDecision?.shortlist, {
    eligibleCount: 2124,
    shortlistedCount: count,
    omittedCount: 2124 - count,
    reason: 'candidate-and-state-limit',
  });

  // 1b. Live-shaped 214-candidate pool enforces 2..8 distinct <= 160-char options
  const pool214 = catalogue.slice(0, 214);
  const res214 = await strategy.selectDetailed?.(pool214);
  assert.ok(res214?.candidateId);
  const count214 = seenRequests[2]?.options.length ?? 0;
  assert.ok(count214 >= 2 && count214 <= 8);
  assert.equal(new Set(seenRequests[2]?.options).size, count214);
  assert.ok(seenRequests[2]?.options.every((opt) => opt.length > 0 && opt.length <= 160));
  assert.deepEqual(
    seenRequests[2]?.options,
    pool214.slice(0, count214).map((c) => c.id),
  );

  // 2. Count-only cap (300 tiny candidates with short custom instruction -> exact top 8, reason='candidate-limit')
  const shortSeen: { options: readonly string[]; wireState: string }[] = [];
  const shortStrategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    question: 'Pick id',
    decode: (_body, options) => options[0],
    fetchDecision: async (request) => {
      const wire = JSON.parse(serializeJevDecisionWireBody(request)) as { state: string };
      shortSeen.push({ options: request.options, wireState: wire.state });
      return {};
    },
  });
  const shortPool = Array.from({ length: 300 }, (_, i) => ({
    id: `c-${String(i).padStart(3, '0')}`,
    priority: Math.floor(i / 10),
    providerId: 'p',
    upstreamModelId: `m${i}`,
  }));
  const countCapRes = await shortStrategy.selectDetailed?.([...shortPool].reverse());
  assert.ok(countCapRes?.candidateId);
  assert.equal(shortSeen[0]?.options.length, 8);
  assert.deepEqual(
    shortSeen[0]?.options,
    shortPool.slice(0, 8).map((c) => c.id),
  );
  assert.deepEqual(countCapRes?.jevDecision?.shortlist, {
    eligibleCount: 300,
    shortlistedCount: 8,
    omittedCount: 292,
    reason: 'candidate-limit',
  });

  // 3. Over-160-char option IDs are excluded cleanly; fewer than 2 valid options skips Jev with 0 network calls
  let invalidOptCalls = 0;
  const noNetStrategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    decode: (_body, options) => options[0],
    fetchDecision: async () => {
      invalidOptCalls++;
      return observed;
    },
  });
  const long = Array.from({ length: 100 }, (_, i) => ({
    ...baseFirst,
    id: `candidate-${String(i).padStart(3, '0')}`.padEnd(256, 'x'),
    priority: i,
    upstreamModelId: 'm'.repeat(256),
  }));
  const longResult = await noNetStrategy.selectDetailed?.(long);
  assert.equal(longResult?.candidateId, undefined);
  assert.equal(longResult?.jevDecision?.outcome, 'error');
  assert.equal(invalidOptCalls, 0);
  assert.ok(
    longResult?.jevDecision?.fallbackReason === 'invalid-options' ||
      longResult?.jevDecision?.fallbackReason === 'state-limit',
  );

  // 4. State-only cap (<8 long-description candidates -> bounded prefix within 512 tokens / 384 head, reason='state-limit')
  const stateLimitedPool = Array.from({ length: 6 }, (_, i) => ({
    id: `s-${i}`,
    priority: i,
    providerId: 'p',
    upstreamModelId: `m-${i}`,
    description: 'fast model '.repeat(12),
  }));
  const stateCapRes = await shortStrategy.selectDetailed?.(stateLimitedPool);
  assert.ok(stateCapRes?.candidateId);
  const stateCapCount = shortSeen[1]?.options.length ?? 0;
  assert.ok(stateCapCount >= 2 && stateCapCount < 6);
  assert.deepEqual(stateCapRes?.jevDecision?.shortlist, {
    eligibleCount: 6,
    shortlistedCount: stateCapCount,
    omittedCount: 6 - stateCapCount,
    reason: 'state-limit',
  });

  // 5. Prompt-sharing consent respected during shortlisting: huge shared prompt skips Jev cleanly (0 calls)
  const sharedStates: string[] = [];
  const sharedStrategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    sharePrompt: true,
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 1500,
        isToolContinuation: false,
      },
      messages: [{ role: 'user', text: 'hello '.repeat(1000).trim() }],
    },
    decode: (_body, options) => options[0],
    fetchDecision: async (request) => {
      sharedStates.push(JSON.parse(serializeJevDecisionWireBody(request)).state as string);
      return {};
    },
  });
  const sharedRes = await sharedStrategy.selectDetailed?.(catalogue);
  assert.equal(sharedRes?.candidateId, undefined);
  assert.equal(sharedRes?.jevDecision?.outcome, 'error');
  assert.equal(sharedRes?.jevDecision?.fallbackReason, 'state-limit');
  assert.equal(sharedStates.length, 0);

  // Small shared prompt fits within token/head limits and strictly narrows the shortlist
  const smallSharedStates: string[] = [];
  const smallSharedStrategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    sharePrompt: true,
    requestState: {
      signals: {
        hasTools: false,
        hasImage: false,
        messageCount: 1,
        estimatedContextTokens: 20,
        isToolContinuation: false,
      },
      messages: [{ role: 'user', text: 'hi there summarize this quickly' }],
    },
    decode: (_body, options) => options[0],
    fetchDecision: async (request) => {
      smallSharedStates.push(JSON.parse(serializeJevDecisionWireBody(request)).state as string);
      return {};
    },
  });
  const smallSharedRes = await smallSharedStrategy.selectDetailed?.(catalogue);
  assert.ok(smallSharedRes?.candidateId);
  assert.ok((smallSharedStates[0]?.length ?? Infinity) <= MAX_JEV_WIRE_STATE_CHARS);
  assert.ok((smallSharedRes?.jevDecision?.shortlist?.shortlistedCount ?? 8) <= count);

  // 6. Raw wire serializer still strictly rejects oversized raw object state without truncating JSON
  assert.throws(
    () =>
      serializeJevDecisionWireBody({
        state: { candidates: long },
        instruction: 'Choose',
        options: long.map((c) => c.id),
      }),
    /Jev state exceeds limit/u,
  );

  // 7. Fewer than 2 complete candidates fitting fails closed with state-limit and 0 network calls
  let failClosedCalls = 0;
  const failClosed = createJevStrategy({
    enabled: true,
    environment: 'research',
    fetchDecision: async () => {
      failClosedCalls++;
      return observed;
    },
  });
  const huge = [
    { ...baseFirst, id: 'huge-0', description: 'd'.repeat(20_000) },
    { ...baseSecond, id: 'huge-1', description: 'd'.repeat(20_000) },
  ];
  const hugeRes = await failClosed.selectDetailed?.(huge);
  assert.equal(hugeRes?.jevDecision?.outcome, 'error');
  assert.equal(hugeRes?.jevDecision?.fallbackReason, 'state-limit');
  assert.equal(failClosedCalls, 0);

  // 8. Duplicate IDs still fail closed with invalid-options and 0 network calls
  const dupRes = await failClosed.selectDetailed?.([baseFirst, baseFirst]);
  assert.equal(dupRes?.jevDecision?.outcome, 'error');
  assert.equal(dupRes?.jevDecision?.fallbackReason, 'invalid-options');
  assert.equal(failClosedCalls, 0);
});

test('Jev HTTP 422 surfaces sanitized invalid-request reason and status without leaking body or secret', async () => {
  const secretBody = '{"detail":"options must have at most 8 items","token":"sk-secret-value-123"}';
  const transport = createSanhouseTransport({
    credentialRef: 'jev-secret',
    resolveSecret: async () => 'super-secret-jev-token',
    fetcher: async () =>
      new Response(secretBody, {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
  });
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    fetchDecision: transport,
  });
  const res = await strategy.selectDetailed?.(candidates);
  assert.equal(res?.candidateId, undefined);
  assert.equal(res?.jevDecision?.outcome, 'error');
  assert.equal(res?.jevDecision?.fallbackReason, 'invalid-request');
  assert.equal(res?.jevDecision?.httpStatus, 422);
  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes('at most 8 items'), false);
  assert.equal(serialized.includes('sk-secret-value-123'), false);
  assert.equal(serialized.includes('super-secret-jev-token'), false);

  const validated = createValidatedJevTransport({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    resolveSecret: async () => 'super-secret-jev-token',
    fetcher: async () =>
      new Response(secretBody, {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
  });
  const validatedStrategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    fetchDecision: validated,
  });
  const validatedRes = await validatedStrategy.selectDetailed?.(candidates);
  assert.equal(validatedRes?.jevDecision?.outcome, 'error');
  assert.equal(validatedRes?.jevDecision?.fallbackReason, 'invalid-request');
  assert.equal(validatedRes?.jevDecision?.httpStatus, 422);
  assert.equal(JSON.stringify(validatedRes).includes('sk-secret-value-123'), false);
});

test('Jev forwards up to 8 supported options with complete structured candidate state under Malkuth-2B bounds', async () => {
  const baseCandidate = candidates[0];
  assert.ok(baseCandidate);
  const entries = Array.from({ length: 8 }, (_, i) => ({
    id: `s${i}`,
    priority: baseCandidate.priority,
    providerId: 'p',
    upstreamModelId: `m${i}`,
  }));
  let calls = 0;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    question: 'Pick id',
    decode: (_body, options) => options.at(-1),
    fetchDecision: async (request) => {
      calls++;
      assert.deepEqual(
        request.options,
        entries.map((c) => c.id),
      );
      const wire = JSON.parse(serializeJevDecisionWireBody(request)) as { state: string };
      assert.equal((JSON.parse(wire.state) as { candidates: unknown[] }).candidates.length, 8);
      return {};
    },
  });
  assert.equal((await strategy.selectDetailed?.(entries))?.candidateId, entries.at(-1)?.id);
  assert.equal(calls, 1);
});

test('review 6525512379 P3: selectJevShortlist and transports reject invalid caps and option counts before secret resolution', async () => {
  const tiny = Array.from({ length: 9 }, (_, i) => ({
    id: `t${i}`,
    priority: i,
    providerId: 'p',
    upstreamModelId: `m${i}`,
  }));
  for (const badMax of [0, 1, 9, Number.NaN, Number.POSITIVE_INFINITY, '9' as unknown as number]) {
    assert.throws(() => selectJevShortlist(tiny, {}, badMax), RangeError);
  }
  for (const badStateCap of [0, -1, 1201, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => selectJevShortlist(tiny, {}, 8, badStateCap), RangeError);
  }

  let secretCalls = 0;
  let fetchCalls = 0;
  const transport = createSanhouseTransport({
    credentialRef: 'jev-secret',
    resolveSecret: async () => {
      secretCalls++;
      return 'synthetic-token';
    },
    fetcher: async () => {
      fetchCalls++;
      return new Response('{}');
    },
  });
  const validatedTransport = createValidatedJevTransport({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    resolveSecret: async () => {
      secretCalls++;
      return 'synthetic-token';
    },
    fetcher: async () => {
      fetchCalls++;
      return new Response('{}');
    },
  });
  for (const badOptions of [
    [],
    ['only-one'],
    Array.from({ length: 9 }, (_, i) => `o${i}`),
    ['dup', 'dup'],
    ['', 'valid'],
    ['x'.repeat(161), 'valid'],
  ]) {
    for (const fn of [transport, validatedTransport]) {
      await assert.rejects(
        fn(
          {
            state: { candidates: [] },
            instruction: 'Pick',
            options: badOptions,
          },
          new AbortController().signal,
        ),
        (err: unknown) =>
          err instanceof Error &&
          err.name === 'JevTransportError' &&
          (err as { reason?: string }).reason === 'invalid-request',
      );
    }
  }
  assert.equal(secretCalls, 0);
  assert.equal(fetchCalls, 0);
});
