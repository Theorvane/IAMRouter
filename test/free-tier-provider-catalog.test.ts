import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createOpenAiCompatibleProviderAdapter,
  isSafePublicHttpsOrigin,
  isValidCloudflareCombinedCredential,
  parseRateLimitObservation,
} from '../src/providers/free-tier-openai-compat.ts';
import {
  computeNextResetMs,
  computeQuotaWindowStartMs,
  evaluateQuotaStatus,
  getProviderCatalogEntry,
  isProviderAccountKind,
  isTokenQuotaUnit,
  listProviderCatalog,
  PROVIDER_ACCOUNT_KINDS,
  PROVIDER_CATALOG,
  QUOTA_UNITS,
} from '../src/providers/provider-catalog.ts';
import { DirectProviderFailure } from '../src/routing/invoke-jev-managed-route.ts';

test('native provider catalog includes core and FreeLLMAPI free-tier providers with strict HTTPS origins', () => {
  assert.ok(PROVIDER_CATALOG.length >= 35, 'catalog must cover core and free-tier providers');
  assert.equal(PROVIDER_ACCOUNT_KINDS.length, PROVIDER_CATALOG.length + 1);

  for (const required of [
    'openai',
    'anthropic',
    'google',
    'groq',
    'cerebras',
    'nvidia',
    'mistral',
    'cohere',
    'cloudflare',
    'huggingface',
    'ollama',
    'zhipu',
    'puter',
    'pollinations',
    'kilo',
    'ovh',
    'aihorde',
    'llm7',
    'routeway',
    'requesty',
    'navy',
    'xkiro',
    'sealion',
    'iteracompute',
    'onomeo',
    'siliconflow',
    'longcat',
    'modelscope',
    'unorouter',
    'orcarouter',
    'opencode',
    'codex',
    'custom',
  ]) {
    assert.equal(isProviderAccountKind(required), true, `missing provider kind ${required}`);
    const entry = getProviderCatalogEntry(required);
    assert.ok(entry, `missing catalog entry for ${required}`);
    if (required !== 'custom') {
      const url = new URL(entry.defaultOrigin);
      assert.equal(url.protocol, 'https:');
      assert.equal(url.origin, entry.defaultOrigin);
      assert.equal(url.username, '');
      assert.equal(url.password, '');
    }
  }

  // Verify auth mechanisms and special properties
  assert.equal(getProviderCatalogEntry('cloudflare')?.authMechanism, 'account_id_token');
  assert.equal(getProviderCatalogEntry('cloudflare')?.requiresAccountId, true);
  assert.equal(getProviderCatalogEntry('kilo')?.keylessAllowed, true);
  assert.equal(getProviderCatalogEntry('ovh')?.keylessAllowed, true);
  assert.equal(getProviderCatalogEntry('aihorde')?.keylessAllowed, true);
  assert.equal(getProviderCatalogEntry('custom')?.keylessAllowed, true);
  assert.equal(getProviderCatalogEntry('custom')?.authMechanism, 'keyless_or_api_key');
  assert.ok((QUOTA_UNITS as readonly string[]).includes('TPM'));
  assert.equal(isTokenQuotaUnit('TPM' as never), true);
  assert.equal(getProviderCatalogEntry('nvidia')?.forceSingleToolCall, true);
  assert.equal(getProviderCatalogEntry('google')?.defaultQuota?.resetPolicy, 'midnight_pt');
  assert.equal(isProviderAccountKind('openrouter'), true);
  assert.equal(getProviderCatalogEntry('openrouter'), undefined);
  assert.equal(
    listProviderCatalog().some((row) => String(row.kind) === 'openrouter'),
    false,
  );
  assert.equal(getProviderCatalogEntry('groq')?.defaultQuota?.limit, 1000);
  assert.equal(getProviderCatalogEntry('openai')?.billingTier, 'payg');
  assert.equal(getProviderCatalogEntry('openai')?.defaultQuota, null);

  const freeOnly = listProviderCatalog({ freeOnly: true });
  assert.ok(freeOnly.length >= 25);
  assert.ok(
    freeOnly.every((item) => item.billingTier === 'free' || item.billingTier === 'account'),
  );
});

test('quota reset windows and status evaluation handle UTC midnight, Pacific midnight, rolling windows, and cooldowns', () => {
  // 2026-12-18T10:00:00Z (winter PST = UTC-8 => 02:00 PST)
  const winterNow = Date.UTC(2026, 11, 18, 10, 0, 0);
  assert.equal(computeNextResetMs('midnight_utc', winterNow), Date.UTC(2026, 11, 19, 0, 0, 0));
  assert.equal(
    computeQuotaWindowStartMs('midnight_utc', winterNow),
    Date.UTC(2026, 11, 18, 0, 0, 0),
  );
  // Next midnight Pacific in PST (UTC-8) is 2026-12-19T08:00:00Z
  assert.equal(computeNextResetMs('midnight_pt', winterNow), Date.UTC(2026, 11, 19, 8, 0, 0));
  assert.equal(
    computeQuotaWindowStartMs('midnight_pt', winterNow),
    Date.UTC(2026, 11, 18, 8, 0, 0),
  );
  // Rolling 5h window
  assert.equal(computeNextResetMs('rolling_5h', winterNow), winterNow + 5 * 3_600_000);
  assert.equal(computeQuotaWindowStartMs('rolling_5h', winterNow), winterNow - 5 * 3_600_000);

  // Status evaluation: ok (>25%), warn (<=25%), out (0 remaining or active cooldown)
  assert.deepEqual(
    evaluateQuotaStatus({ used: 260, limit: 1500, cooldownUntilMs: null, nowMs: winterNow }),
    {
      remaining: 1240,
      remainingPct: 83,
      status: 'ok',
    },
  );
  assert.deepEqual(
    evaluateQuotaStatus({ used: 820, limit: 1000, cooldownUntilMs: null, nowMs: winterNow }),
    {
      remaining: 180,
      remainingPct: 18,
      status: 'warn',
    },
  );
  assert.deepEqual(
    evaluateQuotaStatus({ used: 50, limit: 50, cooldownUntilMs: null, nowMs: winterNow }),
    {
      remaining: 0,
      remainingPct: 0,
      status: 'out',
    },
  );
  assert.deepEqual(
    evaluateQuotaStatus({
      used: 10,
      limit: 100,
      cooldownUntilMs: winterNow + 42_000,
      nowMs: winterNow,
    }),
    {
      remaining: 90,
      remainingPct: 90,
      status: 'out',
    },
  );
});

test('OpenAI-compatible free-tier adapter pins origin, handles API key / Cloudflare / keyless / single-tool-call, and parses 429 rate-limit headers', async () => {
  const captured: {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
  }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    captured.push({ url, headers, body });

    if (url.includes('rate-limited')) {
      return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: {
          'retry-after': '42',
          'x-ratelimit-limit-requests': '1000',
          'x-ratelimit-remaining-requests': '0',
          'x-ratelimit-reset-requests': '3h45m',
        },
      });
    }

    return new Response(
      JSON.stringify({
        id: 'chatcmpl-free-1',
        object: 'chat.completion',
        created: 1_796_000_000,
        model: String(body.model),
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'ok' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-limit-requests': '1000',
          'x-ratelimit-remaining-requests': '820',
          'x-ratelimit-reset-requests': '2m30s',
        },
      },
    );
  };

  // 1. Groq standard API key + rate-limit header capture
  const groq = createOpenAiCompatibleProviderAdapter({
    providerKind: 'groq',
    origin: 'https://api.groq.com',
    credentialRef: 'provider-account:groq-main',
    resolveSecret: async () => 'synthetic-groq-key-123',
    fetcher: fakeFetch,
  });
  const groqResult = await groq.invoke(
    {
      modelAlias: 'fast/llama',
      upstreamModelId: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: 'hello' }],
      maxTokens: 128,
    },
    1_700_000_000_000,
  );
  assert.equal(groqResult.completion.choices[0].message.content, 'ok');
  assert.equal(groqResult.completion.usage?.total_tokens, 20);
  assert.equal(groqResult.rateLimit?.limitRequests, 1000);
  assert.equal(groqResult.rateLimit?.remainingRequests, 820);
  assert.equal(groqResult.rateLimit?.resetAtMs, 1_700_000_000_000 + 150_000);
  assert.equal(captured[0]?.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(captured[0]?.headers.authorization, 'Bearer synthetic-groq-key-123');

  // 2. NVIDIA NIM enforces parallel_tool_calls: false when tools are supplied
  const nvidia = createOpenAiCompatibleProviderAdapter({
    providerKind: 'nvidia',
    origin: 'https://integrate.api.nvidia.com',
    credentialRef: 'provider-account:nvidia-main',
    resolveSecret: async () => 'synthetic-nvidia-key-123',
    fetcher: fakeFetch,
  });
  await nvidia.invoke(
    {
      modelAlias: 'reason/nim',
      upstreamModelId: 'meta/llama-3.3-70b-instruct',
      messages: [{ role: 'user', content: 'run tool' }],
      maxTokens: 128,
      tools: [{ type: 'function', function: { name: 'ping', parameters: { type: 'object' } } }],
    },
    1_700_000_000_000,
  );
  assert.equal(captured[1]?.url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(captured[1]?.body.parallel_tool_calls, false);

  // 3. Cloudflare Workers AI uses accountId:token from encrypted credential without leaking it
  const cf = createOpenAiCompatibleProviderAdapter({
    providerKind: 'cloudflare',
    origin: 'https://api.cloudflare.com',
    credentialRef: 'provider-account:cf-main',
    resolveSecret: async () => 'cfacct1234567890:synthetic-cf-token-999',
    fetcher: fakeFetch,
  });
  await cf.invoke(
    {
      modelAlias: 'edge/llama',
      upstreamModelId: '@cf/meta/llama-3.1-8b-instruct',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 64,
    },
    1_700_000_000_000,
  );
  assert.equal(
    captured[2]?.url,
    'https://api.cloudflare.com/client/v4/accounts/cfacct1234567890/ai/v1/chat/completions',
  );
  assert.equal(captured[2]?.headers.authorization, 'Bearer synthetic-cf-token-999');

  // 4. Keyless provider (Kilo) omits Authorization when stored sentinel is 'anonymous'
  const kilo = createOpenAiCompatibleProviderAdapter({
    providerKind: 'kilo',
    origin: 'https://api.kilo.ai',
    credentialRef: 'provider-account:kilo-anon',
    resolveSecret: async () => 'anonymous',
    fetcher: fakeFetch,
  });
  await kilo.invoke(
    {
      modelAlias: 'free/kilo',
      upstreamModelId: 'kilo/free-auto',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 64,
    },
    1_700_000_000_000,
  );
  assert.equal(captured[3]?.url, 'https://api.kilo.ai/api/gateway/v1/chat/completions');
  assert.equal(captured[3]?.headers.authorization, undefined);

  // 5. Rejects non-HTTPS or origin mismatch (SSRF defense)
  assert.throws(() =>
    createOpenAiCompatibleProviderAdapter({
      providerKind: 'groq',
      origin: 'http://api.groq.com',
      credentialRef: 'provider-account:bad',
      resolveSecret: async () => 'key',
      fetcher: fakeFetch,
    }),
  );
  assert.throws(() =>
    createOpenAiCompatibleProviderAdapter({
      providerKind: 'groq',
      origin: 'https://evil.example.test',
      credentialRef: 'provider-account:bad',
      resolveSecret: async () => 'key',
      fetcher: fakeFetch,
    }),
  );

  // 6. Rate-limit 429 throws DirectProviderFailure with parsed Retry-After
  const limited = createOpenAiCompatibleProviderAdapter({
    providerKind: 'custom',
    origin: 'https://rate-limited.example.test',
    credentialRef: 'provider-account:custom-rl',
    resolveSecret: async () => 'synthetic-custom-key',
    fetcher: fakeFetch,
  });
  await assert.rejects(
    () =>
      limited.invoke(
        {
          modelAlias: 'custom/rl',
          upstreamModelId: 'test-model',
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 64,
        },
        1_700_000_000_000,
      ),
    (err: unknown) =>
      err instanceof DirectProviderFailure &&
      err.category === 'rate-limit' &&
      err.retryAfterSeconds === 42 &&
      err.upstreamStatus === 429,
  );

  // 7. Standalone rate-limit header parser handles duration strings and epoch seconds
  const parsed = parseRateLimitObservation(
    new Headers({
      'x-ratelimit-limit-tokens': '500000',
      'x-ratelimit-remaining-tokens': '420000',
      'x-ratelimit-reset-tokens': '1h30m',
    }),
    1_700_000_000_000,
  );
  assert.equal(parsed?.limitTokens, 500000);
  assert.equal(parsed?.remainingTokens, 420000);
  assert.equal(parsed?.resetAtMs, 1_700_000_000_000 + 5_400_000);
});

test('review 6405761728 P1: SSRF blocking, DNS validation, protocol gating, redirect blocking, response size cap, and Cloudflare credential checks', async () => {
  // 1. Private / loopback / metadata / link-local / localhost origins are rejected
  for (const badOrigin of [
    'https://127.0.0.1',
    'https://127.0.0.1:8443',
    'https://169.254.169.254',
    'https://10.0.0.1',
    'https://172.16.0.1',
    'https://192.168.1.1',
    'https://[::1]',
    'https://[fe80::1]',
    'https://[fc00::1]',
    'https://localhost',
    'https://api.localhost',
    'https://service.local',
    'https://metadata.internal',
    'https://intranet',
    'http://api.example.com',
  ]) {
    assert.equal(isSafePublicHttpsOrigin(badOrigin), false, `expected reject for ${badOrigin}`);
    assert.throws(() =>
      createOpenAiCompatibleProviderAdapter({
        providerKind: 'custom',
        origin: badOrigin,
        credentialRef: 'provider-account:ssrf',
        resolveSecret: async () => 'synthetic-key',
      }),
    );
  }
  assert.equal(isSafePublicHttpsOrigin('https://api.example.com'), true);

  // 2. Non-OpenAI-compatible protocols are rejected at adapter creation time
  for (const nonOpenAiKind of ['puter', 'aihorde', 'anthropic', 'google'] as const) {
    const entry = getProviderCatalogEntry(nonOpenAiKind);
    assert.ok(entry);
    assert.throws(
      () =>
        createOpenAiCompatibleProviderAdapter({
          providerKind: nonOpenAiKind,
          origin: entry.defaultOrigin,
          credentialRef: `provider-account:${nonOpenAiKind}`,
          resolveSecret: async () => 'synthetic-key',
        }),
      /OpenAI-compatible/i,
    );
  }

  // 3. DNS rebinding / private IP resolution fails closed
  const rebindAdapter = createOpenAiCompatibleProviderAdapter({
    providerKind: 'custom',
    origin: 'https://rebind.example.test',
    credentialRef: 'provider-account:rebind',
    resolveSecret: async () => 'synthetic-key',
    resolveHost: async () => [{ address: '169.254.169.254', family: 4 }],
    fetcher: async () => {
      throw new Error('fetcher must not be called when DNS resolves to private IP');
    },
  });
  await assert.rejects(
    () =>
      rebindAdapter.invoke(
        {
          modelAlias: 'custom/rebind',
          upstreamModelId: 'm1',
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 16,
        },
        1_700_000_000_000,
      ),
    (err: unknown) => err instanceof DirectProviderFailure && err.category === 'other',
  );

  // 4. Redirects are explicitly blocked (redirect: 'error' + 3xx rejected)
  let capturedRedirect: string | undefined;
  const redirectAdapter = createOpenAiCompatibleProviderAdapter({
    providerKind: 'custom',
    origin: 'https://public.example.test',
    credentialRef: 'provider-account:redirect',
    resolveSecret: async () => 'synthetic-key',
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    fetcher: async (_input, init) => {
      capturedRedirect = init?.redirect;
      return new Response('', {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      });
    },
  });
  await assert.rejects(
    () =>
      redirectAdapter.invoke(
        {
          modelAlias: 'custom/redir',
          upstreamModelId: 'm1',
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 16,
        },
        1_700_000_000_000,
      ),
    (err: unknown) => err instanceof DirectProviderFailure && err.httpStatus === 302,
  );
  assert.equal(capturedRedirect, 'error');

  // 5. Oversized response body is capped and rejected
  const oversizedAdapter = createOpenAiCompatibleProviderAdapter({
    providerKind: 'custom',
    origin: 'https://public.example.test',
    credentialRef: 'provider-account:big',
    resolveSecret: async () => 'synthetic-key',
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    maxResponseBytes: 128,
    fetcher: async () => new Response('x'.repeat(256), { status: 200 }),
  });
  await assert.rejects(
    () =>
      oversizedAdapter.invoke(
        {
          modelAlias: 'custom/big',
          upstreamModelId: 'm1',
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 16,
        },
        1_700_000_000_000,
      ),
    (err: unknown) => err instanceof DirectProviderFailure && err.category === 'other',
  );

  // 6. Cloudflare combined credential validation rejects :only-token and malformed account IDs
  assert.equal(isValidCloudflareCombinedCredential(':only-token'), false);
  assert.equal(isValidCloudflareCombinedCredential('a.bc:token'), false);
  assert.equal(isValidCloudflareCombinedCredential('short:token'), false);
  assert.equal(isValidCloudflareCombinedCredential('cfacct1234567890:'), false);
  assert.equal(isValidCloudflareCombinedCredential('cfacct1234567890:tok en'), false);
  assert.equal(isValidCloudflareCombinedCredential('cfacct1234567890:valid-token-value'), true);
});
