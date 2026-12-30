import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import { actor, selfServiceFixture, syntheticUpstream } from './helpers/self-service-fixture.ts';

type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;
const reasonOf = async (operation: Promise<unknown>) => {
  try {
    await operation;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'resolved';
};
function runtimeFor(f: Fixture, extra: Partial<SelfServiceRuntimePorts>) {
  return createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    ...extra,
  });
}

test('34 accounts load in one window with bounded concurrency and leave live tests untouched', async () => {
  const f = await selfServiceFixture();
  try {
    const ids = Array.from({ length: 34 }, (_, index) => `account-${index}`);
    for (const accountId of ids) await f.addAccount({ accountId });
    let running = 0;
    let peak = 0;
    let contacts = 0;
    const runtime = runtimeFor(f, {
      httpsRequest: syntheticUpstream(async () => {
        contacts++;
        peak = Math.max(peak, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return { status: 200, body: '{"data":[{"id":"gpt-4o-mini"}]}' };
      }),
    });
    const load = () =>
      Promise.all(
        ids.map(async (accountId) => {
          runtime.admitDiscovery('user:admin');
          return runtime.discover(accountId);
        }),
      );
    for (const result of await load())
      assert.deepEqual(result.data, [
        {
          id: 'gpt-4o-mini',
          recommended: false,
          modality: 'chat',
          inputModalities: ['text'],
          outputModalities: ['text'],
          supportedEndpoints: ['/v1/chat/completions'],
          classificationSource: 'heuristic',
        },
      ]);
    assert.equal(contacts, 34);
    assert.ok(peak <= 6, `peak ${peak}`);
    await load();
    assert.equal(contacts, 34, 'a page reload is served from the server cache');
    for (let n = 0; n < 12; n++) runtime.admitManagement('user:admin');
    assert.throws(() => runtime.admitManagement('user:admin'));
  } finally {
    await f.close();
  }
});

test('live tests never consume discovery admission, and discovery stays bounded', async () => {
  const f = await selfServiceFixture();
  try {
    const runtime = runtimeFor(f, {});
    for (let n = 0; n < 12; n++) runtime.admitManagement('user:admin');
    for (let n = 0; n < 240; n++) runtime.admitDiscovery('user:admin');
    assert.throws(() => runtime.admitDiscovery('user:admin'));
  } finally {
    await f.close();
  }
});

test('failures are cached briefly, retry bypasses the cache and rotation invalidates it', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    let contacts = 0;
    let status = 500;
    const runtime = runtimeFor(f, {
      httpsRequest: syntheticUpstream(() => {
        contacts++;
        return { status, body: '{"data":[{"id":"gpt-4o-mini"}]}' };
      }),
    });
    assert.equal(await reasonOf(runtime.discover('one')), 'discovery_server_error');
    status = 200;
    assert.equal(await reasonOf(runtime.discover('one')), 'discovery_server_error');
    assert.equal(contacts, 1);
    assert.equal((await runtime.discover('one', { refresh: true })).data.length, 1);
    await runtime.discover('one');
    assert.equal(contacts, 2);
    await f.accounts.write(actor, {
      action: 'rotate-credential',
      accountId: 'one',
      credential: 'synthetic-rotated-secret',
    });
    await runtime.discover('one');
    assert.equal(contacts, 3, 'a new credential never reuses the previous catalogue');
  } finally {
    await f.close();
  }
});

test('each failure class has its own reason code and a secret-free log entry', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one', credential: 'synthetic-log-secret' });
    const failure = (code: string) => Object.assign(new Error('private detail'), { code });
    const cases: [string, Partial<SelfServiceRuntimePorts>, string, number?][] = [
      ...(
        [
          [401, 'discovery_unauthorized'],
          [403, 'discovery_unauthorized'],
          [404, 'discovery_not_found'],
          [429, 'discovery_rate_limited'],
          [503, 'discovery_server_error'],
          [302, 'discovery_rejected'],
        ] as const
      ).map(([status, code]): [string, Partial<SelfServiceRuntimePorts>, string, number] => [
        String(status),
        { httpsRequest: syntheticUpstream(() => ({ status, body: '' })) },
        code,
        status,
      ]),
      [
        'dns',
        { resolveHost: async () => Promise.reject(failure('ENOTFOUND')) },
        'discovery_dns_failed',
      ],
      [
        'blocked',
        { resolveHost: async () => [{ address: '10.0.0.1', family: 4 }] },
        'discovery_address_blocked',
      ],
      [
        'tls',
        {
          httpsRequest: syntheticUpstream(() => ({
            error: failure('ERR_TLS_CERT_ALTNAME_INVALID'),
          })),
        },
        'discovery_tls_failed',
      ],
      [
        'connection',
        { httpsRequest: syntheticUpstream(() => ({ error: failure('ECONNREFUSED') })) },
        'discovery_connection_failed',
      ],
      [
        'timeout',
        { httpsRequest: syntheticUpstream(() => ({ hang: true })), discoveryTimeoutMs: 20 },
        'discovery_timeout',
      ],
      [
        'oversize',
        {
          httpsRequest: syntheticUpstream(() => ({
            status: 200,
            body: 'x'.repeat(8 * 1024 * 1024 + 1),
          })),
        },
        'discovery_response_too_large',
      ],
      [
        'shape',
        { httpsRequest: syntheticUpstream(() => ({ status: 200, body: '{"private":1}' })) },
        'discovery_response_invalid',
      ],
    ];
    for (const [name, ports, code, status] of cases)
      await t.test(name, async () => {
        const entries: unknown[] = [];
        const runtime = runtimeFor(f, { ...ports, log: (entry) => entries.push(entry) });
        assert.equal(await reasonOf(runtime.discover('one')), code);
        assert.deepEqual(entries, [
          {
            event: 'model_discovery_failed',
            accountId: 'one',
            providerKind: 'cerebras',
            reason: code,
            ...(status ? { httpStatus: status } : {}),
          },
        ]);
        assert.doesNotMatch(JSON.stringify(entries), /synthetic-log-secret|private/u);
      });
  } finally {
    await f.close();
  }
});

test('discovery deadline during the post-DNS credential recheck reports timeout', async (t) => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one' });
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, 'timeout', (ms: number) =>
      ms === 20 ? deadline.signal : timeout(ms),
    );
    const entries: unknown[] = [];
    const runtime = runtimeFor(f, {
      discoveryTimeoutMs: 20,
      resolveHost: async () => {
        const account = f.service.account;
        t.mock.method(
          f.service,
          'account',
          (...args: Parameters<typeof account>) => {
            deadline.abort();
            return account(...args);
          },
          { times: 1 },
        );
        return [{ address: '8.8.8.8', family: 4 }];
      },
      log: (entry) => entries.push(entry),
      httpsRequest: syntheticUpstream(() => ({ status: 200, body: '{}' })),
    });
    assert.equal(await reasonOf(runtime.discover('one')), 'discovery_timeout');
    assert.deepEqual(entries, [
      {
        event: 'model_discovery_failed',
        accountId: 'one',
        providerKind: 'cerebras',
        reason: 'discovery_timeout',
      },
    ]);
  } finally {
    await f.close();
  }
});

test('catalogues seen in production parse without discarding valid models', () => {
  const ids = (dialect: Parameters<typeof parseModelCatalog>[0], body: unknown) =>
    parseModelCatalog(dialect, body)?.models.map((model) => model.id);
  // Typhoon: bare array.
  assert.deepEqual(ids('openai', [{ id: 'typhoon-v2.5' }]), ['typhoon-v2.5']);
  // UnoRouter: one unusual ID must not discard the list.
  const mixed = parseModelCatalog('openai', { data: [{ id: 'claude-opus-5[1m]' }, { id: 'ok' }] });
  assert.deepEqual(mixed, {
    models: [
      {
        id: 'ok',
        chat: false,
        modality: 'unknown',
        supportedEndpoints: [],
        classificationSource: 'unknown',
      },
    ],
    skipped: 1,
  });
  // Cohere native shape.
  assert.deepEqual(ids('openai', { models: [{ name: 'command-a' }] }), ['command-a']);
  // Google.
  assert.deepEqual(
    parseModelCatalog('google', {
      models: [
        { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] },
      ],
    })?.models.map(({ id, chat, modality }) => ({
      id,
      ...(chat === false ? { chat: false } : {}),
      modality,
    })),
    [
      { id: 'gemini-3-flash', modality: 'chat' },
      { id: 'text-embedding-9', chat: false, modality: 'embeddings' },
    ],
  );
  // Cloudflare.
  assert.deepEqual(
    parseModelCatalog('cloudflare', {
      result: [
        { name: '@cf/meta/llama-4', task: { name: 'Text Generation' } },
        { name: '@cf/baai/bge', task: { name: 'Text Embeddings' } },
      ],
    })?.models.map(({ id, chat, modality }) => ({
      id,
      ...(chat === false ? { chat: false } : {}),
      modality,
    })),
    [
      { id: '@cf/meta/llama-4', modality: 'chat' },
      { id: '@cf/baai/bge', chat: false, modality: 'embeddings' },
    ],
  );
  // OpenRouter declares output modalities.
  assert.deepEqual(
    parseModelCatalog('openrouter', {
      data: [
        { id: 'openai/gpt-oss-20b', architecture: { output_modalities: ['text'] } },
        { id: 'vendor/painter', architecture: { output_modalities: ['image'] } },
      ],
    })?.models.map(({ id, chat, modality }) => ({
      id,
      ...(chat === false ? { chat: false } : {}),
      modality,
    })),
    [
      { id: 'openai/gpt-oss-20b', modality: 'chat' },
      { id: 'vendor/painter', chat: false, modality: 'image' },
    ],
  );
  assert.equal(parseModelCatalog('openai', { object: 'list' }), undefined);
  assert.deepEqual(parseModelCatalog('openai', { data: [] }), { models: [], skipped: 0 });
});

test('each provider dialect lists models through its own fixed path, header and credential', async () => {
  const f = await selfServiceFixture();
  try {
    const cloudflareAccount = 'cf-account-0001';
    const cases = [
      ['openrouter', 'https://openrouter.ai', 'or-secret', '/api/v1/models', 'Bearer or-secret'],
      [
        'google',
        'https://generativelanguage.googleapis.com',
        'google-secret',
        '/v1beta/models?pageSize=1000',
        'google-secret',
      ],
      [
        'cloudflare',
        'https://api.cloudflare.com',
        `${cloudflareAccount}:cf-secret-token-000000000000`,
        `/client/v4/accounts/${cloudflareAccount}/ai/models/search?per_page=1000`,
        'Bearer cf-secret-token-000000000000',
      ],
      ['ollama', 'https://ollama.com', 'ollama-secret', '/v1/models', 'Bearer ollama-secret'],
      [
        'cohere',
        'https://api.cohere.com',
        'cohere-secret',
        '/compatibility/v1/models',
        'Bearer cohere-secret',
      ],
      ['zhipu', 'https://api.z.ai', 'zhipu-secret', '/api/paas/v4/models', 'Bearer zhipu-secret'],
    ] as const;
    for (const [providerKind, origin, credential, path, auth] of cases) {
      if (providerKind === 'openrouter') {
        const rejected = await f.accounts.write(actor, {
          action: 'create',
          accountId: providerKind,
          providerKind,
          origin,
          label: 'Retired fixture',
          enabled: true,
          credential,
        });
        assert.equal(rejected.status, 'invalid');
        await f.addAccount({ accountId: providerKind });
        await f.connection.query(
          "UPDATE management_provider_accounts SET provider_kind='openrouter',origin='https://openrouter.ai' WHERE account_id='openrouter'",
          [],
        );
        const before = await f.accounts.list(actor);
        const runtime = runtimeFor(f, {
          resolveHost: async () => assert.fail('retired DNS'),
          httpsRequest: () => assert.fail('retired connection'),
        });
        assert.equal(await reasonOf(runtime.discover(providerKind)), 'account_provider_retired');
        assert.deepEqual(await f.accounts.list(actor), before);
        continue;
      }
      await f.addAccount({ accountId: providerKind, providerKind, origin, credential });
      const seen: { path: string; auth: string }[] = [];
      const runtime = runtimeFor(f, {
        httpsRequest: syntheticUpstream(({ options }) => {
          const headers = options.headers as Record<string, string>;
          seen.push({
            path: String(options.path),
            auth: headers.authorization ?? headers['x-goog-api-key'] ?? '',
          });
          assert.equal(options.method, 'GET');
          return {
            status: 200,
            body: JSON.stringify(
              providerKind === 'google'
                ? {
                    models: [
                      {
                        name: 'models/gemini-3-flash',
                        supportedGenerationMethods: ['generateContent'],
                      },
                    ],
                  }
                : providerKind === 'cloudflare'
                  ? { result: [{ name: '@cf/meta/llama-4', task: { name: 'Text Generation' } }] }
                  : providerKind === 'cohere'
                    ? { models: [{ name: 'command-a' }] }
                    : providerKind === 'zhipu'
                      ? { data: [{ id: 'glm-4.5' }] }
                      : { data: [{ id: 'gpt-4o-mini' }] },
            ),
          };
        }),
      });
      const result = await runtime.discover(providerKind);
      assert.equal(result.data.length, 1, providerKind);
      assert.deepEqual(seen, [{ path, auth }], providerKind);
    }
    for (const inactive of ['sealion', 'custom', 'puter', 'openrouter'] as const) {
      const rejected = await f.accounts.write(actor, {
        action: 'create',
        accountId: `closed-${inactive}`,
        providerKind: inactive,
        origin: inactive === 'openrouter' ? 'https://openrouter.ai' : 'https://api.sea-lion.ai',
        label: 'Closed fixture',
        enabled: true,
        credential: 'synthetic-closed-secret',
      });
      assert.equal(rejected.status, 'invalid', inactive);
    }
  } finally {
    await f.close();
  }
});

test('historical OpenRouter final-provider discovery denies before secrets DNS and connect', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'openrouter' });
    await f.connection.query(
      "UPDATE management_provider_accounts SET provider_kind='openrouter',origin='https://openrouter.ai' WHERE account_id='openrouter'",
      [],
    );
    const before = await f.accounts.list(actor);
    const runtime = runtimeFor(f, {
      resolveHost: async () => assert.fail('retired DNS'),
      httpsRequest: () => assert.fail('retired connection'),
    });
    for (const modelId of ['openai/gpt-oss-20b', '../keys'])
      assert.equal(
        await reasonOf(runtime.discover('openrouter', { modelId })),
        modelId === '../keys' ? 'self_service_unavailable' : 'account_provider_retired',
      );
    assert.deepEqual(await f.accounts.list(actor), before);
  } finally {
    await f.close();
  }
});

test('a catalogue that echoes the credential is rejected as a whole', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'one', credential: 'synthetic-echo-secret' });
    const runtime = runtimeFor(f, {
      httpsRequest: syntheticUpstream(() => ({
        status: 200,
        body: '{"data":[{"id":"ok"},{"id":"x-synthetic-echo-secret"}]}',
      })),
    });
    assert.equal(await reasonOf(runtime.discover('one')), 'discovery_response_invalid');
  } finally {
    await f.close();
  }
});
